namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private static TextBlock Paragraph(string text) => new() { Text = text, TextWrapping = TextWrapping.Wrap };
    private static Grid WithAction(Control content, Control actions)
    {
        Grid.SetColumn(actions, 1);
        return new Grid { ColumnDefinitions = new("*,Auto"), ColumnSpacing = 8, Children = { content, actions } };
    }
    private static Button Primary(Button button)
    {
        button.Classes.Add("primary");
        return button;
    }
    private static Button SimpleButton(string caption, Action action, bool enabled = true)
    {
        var button = new Button { Content = caption, IsEnabled = enabled };
        button.Click += (_, _) => action();
        return button;
    }

    // These dialogs have their own actions and remain open across repository refreshes.
    private Window ManagementDialog(string title, Control body, double width = 660)
    {
        var popup = new Window
        {
            Title = title, Icon = Icon, Width = width, MinWidth = 390, SizeToContent = SizeToContent.Height,
            MaxHeight = Math.Max(400, Bounds.Height - 30), WindowStartupLocation = WindowStartupLocation.CenterOwner,
            ShowInTaskbar = false, Content = new Border
            {
                Padding = new Thickness(18),
                Child = new ScrollViewer { MaxHeight = Math.Max(290, Bounds.Height - 135), Content = body }
            }
        };
        var workspace = vm.WorkspaceId;
        popup.Closing += (_, e) => e.Cancel = vm.Busy;
        popup.KeyDown += (_, e) => { if (e.Key == Key.Escape && !e.Handled && !vm.Locked) popup.Close(); };
        void Update(object? sender, System.ComponentModel.PropertyChangedEventArgs args)
        {
            if (vm.WorkspaceId != workspace && !vm.Busy) popup.Close();
            else body.IsEnabled = !vm.Locked;
        }
        vm.PropertyChanged += Update;
        popup.Closed += (_, _) => vm.PropertyChanged -= Update;
        return popup;
    }

    private static async Task<string?> ChooseDirectory(Window owner, string title)
    {
        var selected = await owner.StorageProvider.OpenFolderPickerAsync(new() { Title = title, AllowMultiple = false });
        return selected.FirstOrDefault()?.Path.LocalPath;
    }
}
