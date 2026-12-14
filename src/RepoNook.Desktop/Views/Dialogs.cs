using Avalonia.Platform.Storage;
using Avalonia.Styling;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    // A ContentPresenter can be asked to build its explicit template with null
    // while VirtualizingStackPanel clears or reuses a container.
    private static Avalonia.Controls.Templates.FuncDataTemplate RowTemplate<T>(Func<T, Control> build) where T : class =>
        new(typeof(T), (value, _) => value is T item ? build(item) : null);

    private static TextBlock Label(string value, int size = 0)
    {
        var label = new TextBlock { Text = value, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        if (size > 0) label.FontSize = size;
        return label;
    }

    private static StackPanel Row(params Control[] items)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        row.Children.AddRange(items);
        return row;
    }
    private static StackPanel Column(params Control[] items)
    {
        var col = new StackPanel { Spacing = 7 };
        col.Children.AddRange(items);
        return col;
    }

    private async Task Guard(Func<Task> operation)
    {
        try { await operation(); }
        catch (OperationCanceledException) { vm.Status = "操作已取消"; }
        catch (Exception ex) { ReportError(ex); }
    }

    private void Bind(Button button, Func<Task> action) => button.Click += async (_, _) => await Guard(action);

    private Button ActionButton(string caption, Func<Task> action, string? icon = null, string? tip = null)
    {
        var button = new Button();
        if (icon == null) button.Content = caption;
        else
        {
            var glyph = new Icon { Glyph = icon, VerticalAlignment = VerticalAlignment.Center };
            button.Content = caption.Length > 0 ? Row(glyph, Label(caption)) : glyph;
        }
        if (tip != null) ToolTip.SetTip(button, tip);
        Bind(button, action);
        return button;
    }

    private MenuItem Item(string caption, Func<Task> action, bool enabled = true)
    {
        var menu = new MenuItem { Header = caption, IsEnabled = enabled };
        menu.Click += async (_, _) => await Guard(action);
        return menu;
    }
    private static void Context(Control control, params MenuItem[] items) =>
        control.ContextMenu = new ContextMenu { ItemsSource = items };

    private async Task<bool> Dialog(string title, Control body, string accept = "确定", bool cancel = true, double width = 490, bool requireIdle = false, string cancelText = "取消", Window? owner = null)
    {
        var popup = new Window
        {
            Title = title,
            Icon = Icon,
            Width = width,
            SizeToContent = SizeToContent.Height,
            MaxHeight = Math.Max(400, Bounds.Height - 40),
            MinWidth = 340,
            CanResize = true,
            WindowStartupLocation = WindowStartupLocation.CenterOwner,
            ShowInTaskbar = false
        };
        var ok = new Button { Content = accept, Classes = { "primary" }, MinWidth = 82 };
        var back = new Button { Content = cancelText, IsCancel = true, IsVisible = cancel, MinWidth = 68 };
        ok.Click += (_, _) => popup.Close(true);
        back.Click += (_, _) => popup.Close(false);
        var buttons = Row(back, ok);
        buttons.HorizontalAlignment = HorizontalAlignment.Right;
        var heading = Label(title, 17);
        heading.FontWeight = FontWeight.SemiBold;
        popup.Content = new Border
        {
            Padding = new Thickness(20),
            Child = new StackPanel
            {
                Spacing = 16,
                Children ={heading,
                new ScrollViewer { Content=body,MaxHeight=Math.Max(230,Bounds.Height-210) },buttons}
            }
        };
        popup.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape) popup.Close(false);
            if (e.Key == Key.Enter && ok.IsEnabled && e.Source is TextBox { AcceptsReturn: false }) popup.Close(true);
        };
        if (!requireIdle) return await popup.ShowDialog<bool>(owner ?? this);
        void RefreshButton(object? sender, System.ComponentModel.PropertyChangedEventArgs args) => ok.IsEnabled = !vm.Locked;
        ok.IsEnabled = !vm.Locked;
        vm.PropertyChanged += RefreshButton;
        try { return await popup.ShowDialog<bool>(owner ?? this); }
        finally { vm.PropertyChanged -= RefreshButton; }
    }
    private Task<bool> Confirm(string title, string text, string ok = "确定", string cancelText = "取消", Window? owner = null) =>
        Dialog(title, new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap }, ok, cancelText: cancelText, owner: owner);

    private async Task<string?> Prompt(string title, string label, string value = "", bool multiline = false, string ok = "确定")
    {
        var input = Field(value, multiline);
        input.AttachedToVisualTree += (_, _) => Dispatcher.UIThread.Post(() => { input.Focus(); input.SelectAll(); });
        return await Dialog(title, Column(new TextBlock { Text = label, TextWrapping = TextWrapping.Wrap }, input), ok)
            ? input.Text?.Trim() ?? "" : null;
    }
    private static TextBox Field(string value, bool multiline = false) => new()
    {
        Text = value,
        AcceptsReturn = multiline,
        MinHeight = multiline ? 105 : 30,
        VerticalContentAlignment = multiline ? VerticalAlignment.Top : VerticalAlignment.Center,
        TextWrapping = multiline ? TextWrapping.Wrap : TextWrapping.NoWrap
    };
    private static CheckBox Check(string title, bool value) => new() { Content = title, IsChecked = value };
    private async Task<T?> Pick<T>(string title, IEnumerable<T> values, Func<T, string>? search = null, bool fuzzy = false) where T : class
    {
        var entries = values.ToArray();
        var filter = new TextBox { PlaceholderText = "输入关键字筛选" };
        var list = new ListBox { Height = 308, ItemsSource = entries, SelectedIndex = entries.Length > 0 ? 0 : -1 };
        filter.TextChanged += (_, _) =>
        {
            var q = filter.Text?.Trim() ?? "";
            bool Match(T entry)
            {
                string value = search?.Invoke(entry) ?? entry.ToString() ?? "";
                if (!fuzzy || q == "") return value.Contains(q, StringComparison.OrdinalIgnoreCase);
                int pos = 0;
                foreach (var c in q)
                {
                    var next = value.IndexOf(c.ToString(), pos, StringComparison.OrdinalIgnoreCase);
                    if (next < 0) return false;
                    pos = next + 1;
                }
                return true;
            }
            var matches = entries.Where(Match).ToArray();
            list.ItemsSource = matches;
            list.SelectedIndex = matches.Length > 0 ? 0 : -1;
        };
        filter.KeyDown += (_, e) =>
        {
            if (e.Key is Key.Down or Key.Up && list.ItemCount > 0)
            {
                list.SelectedIndex = Math.Clamp(list.SelectedIndex + (e.Key == Key.Up ? -1 : 1), 0, list.ItemCount - 1);
                list.ScrollIntoView(list.SelectedIndex);
                e.Handled = true;
            }
        };
        list.DoubleTapped += (_, _) => (TopLevel.GetTopLevel(list) as Window)?.Close(true);
        filter.AttachedToVisualTree += (_, _) => Dispatcher.UIThread.Post(() => filter.Focus());
        if (await Dialog(title, Column(filter, list), width: 660)) return list.SelectedItem as T;
        return null;
    }

    private async Task<string?> Folder(string title)
    {
        var selected = await StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = title, AllowMultiple = false });
        return selected.FirstOrDefault()?.TryGetLocalPath();
    }
    private async Task<string?> ChooseFile(string title)
    {
        var selected = await StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions { Title = title, AllowMultiple = false });
        return selected.FirstOrDefault()?.TryGetLocalPath();
    }
    private void ApplyTheme()
    {
        var dark = vm.Preferences.Theme != "light";
        Application.Current!.RequestedThemeVariant = dark ? ThemeVariant.Dark : ThemeVariant.Light;
        ThemeSwitch.Content = new Icon { Glyph = dark ? "sun" : "moon" };
        FontSize = Math.Clamp(vm.Preferences.FontSize, 11, 16);
    }
    private Task ChangeTheme()
    {
        vm.Preferences.Theme = vm.Preferences.Theme == "dark" ? "light" : "dark";
        ApplyTheme();
        return SavePreferences();
    }
    private Task SavePreferences()
    {
        vm.Store.Save(vm.Preferences);
        return Task.CompletedTask;
    }
}
