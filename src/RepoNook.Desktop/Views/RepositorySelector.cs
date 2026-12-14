using Avalonia.Automation;
using Avalonia.Interactivity;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private IEnumerable<RecentRepository> Recent => vm.Preferences.Recent
        .OrderByDescending(r => vm.Preferences.Pinned.Contains(r.Path));
    private readonly List<Button> repositoryButtons = [];

    private void SetupRepositorySelector()
    {
        RepoSelect.Click += (_, _) =>
        {
            if (vm.Locked) return;
            if (RepositoryPopup.IsOpen) { RepositoryPopup.IsOpen = false; return; }
            RepositoryFilter.Text = "";
            FillDropdown();
            RepositoryScroll.Offset = default;
            RepositoryPopup.IsOpen = true;
        };
        RepositoryPopup.Opened += (_, _) => Dispatcher.UIThread.Post(() =>
        {
            if (RepositoryPopup.IsOpen) RepositoryFilter.Focus();
        }, DispatcherPriority.Input);
        RepositoryFilter.TextChanged += (_, _) => { if (RepositoryPopup.IsOpen) FillDropdown(); };
        RepositoryDropdown.AddHandler(KeyDownEvent, (_, e) =>
        {
            if (e.Key == Key.Escape)
            {
                RepositoryPopup.IsOpen = false;
                RepoSelect.Focus();
                e.Handled = true;
                return;
            }
            if (repositoryButtons.Count == 0 || vm.Locked) return;
            if (e.Key == Key.Enter && RepositoryFilter.IsKeyboardFocusWithin)
            {
                repositoryButtons[0].RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                e.Handled = true;
            }
            if (e.Key is not (Key.Up or Key.Down)) return;
            var i = repositoryButtons.FindIndex(b => b.IsKeyboardFocusWithin);
            var n = repositoryButtons.Count;
            var next = e.Key == Key.Down ? (i + 1) % n : i <= 0 ? n - 1 : i - 1;
            repositoryButtons[next].Focus(NavigationMethod.Directional);
            repositoryButtons[next].BringIntoView();
            e.Handled = true;
        }, RoutingStrategies.Tunnel);
        Bind(OpenOtherRepository, () => ChooseRepository(null));
    }

    private Task ChooseRepository(string? path)
    {
        RepositoryPopup.IsOpen = false;
        return OpenPath(path);
    }

    private void ShowRecent()
    {
        RecentList.Children.Clear();
        EmptyRecent.IsVisible = vm.Preferences.Recent.Count == 0;
        foreach (var recent in Recent)
        {
            var open = ActionButton(recent.Name, () => OpenPath(recent.Path), "folder-git-2", recent.Path);
            var path = Label(recent.Path, 12);
            path.Classes.Add("muted");
            path.MaxWidth = 300;
            ((StackPanel)open.Content!).Children.Add(path);
            open.Classes.Add("section");
            RecentList.Children.Add(open);
        }
        if (RepositoryPopup.IsOpen) FillDropdown();
    }

    private void FillDropdown()
    {
        repositoryButtons.Clear();
        RepositoryItems.Children.Clear();
        var query = RepositoryFilter.Text?.Trim() ?? "";
        RecentCount.Text = vm.Preferences.Recent.Count.ToString();
        NoRepositories.IsVisible = vm.Preferences.Recent.Count == 0;
        foreach (var recent in Recent)
        {
            if (!(recent.Name + " " + recent.Path).Contains(query, StringComparison.OrdinalIgnoreCase)) continue;
            var pinned = vm.Preferences.Pinned.Contains(recent.Path);
            var open = ActionButton("", () => ChooseRepository(recent.Path), tip: recent.Path);
            AutomationProperties.SetName(open, "打开仓库 " + recent.Name);
            open.HorizontalAlignment = open.HorizontalContentAlignment = HorizontalAlignment.Stretch;
            open.Padding = new Thickness(9, 6);
            var title = Label(recent.Name);
            title.FontWeight = FontWeight.SemiBold;
            var path = Label(recent.Path, 12);
            path.Classes.Add("muted");
            var description = new StackPanel { Spacing = 1, Children = { title, path } };
            var check = new Icon { Glyph = "check", IsVisible = recent.Path == vm.Root, VerticalAlignment = VerticalAlignment.Center };
            open.Classes.Set("selected", check.IsVisible);
            Grid.SetColumn(description, 1);
            Grid.SetColumn(check, 2);
            open.Content = new Grid
            {
                ColumnDefinitions = new("23,*,18"),
                Children = { new Icon { Glyph = "folder-git-2", VerticalAlignment = VerticalAlignment.Center }, description, check }
            };
            var pin = ActionButton("", () => Pin(recent), "pin", pinned ? "取消置顶" : "置顶仓库");
            var remove = ActionButton("", () => Forget(recent), "x", "从最近打开移除");
            AutomationProperties.SetName(pin, pinned ? "取消置顶" : "置顶仓库");
            AutomationProperties.SetName(remove, "从最近打开移除 " + recent.Name);
            pin.Classes.Set("selected", pinned);
            pin.Classes.Add("icon");
            remove.Classes.Add("icon");
            Grid.SetColumn(pin, 1);
            Grid.SetColumn(remove, 2);
            RepositoryItems.Children.Add(new Grid
            {
                ColumnDefinitions = new("*,Auto,Auto"), Margin = new Thickness(3, 2, 7, 2),
                Children = { open, pin, remove }
            });
            repositoryButtons.Add(open);
        }
        NoMatches.IsVisible = !NoRepositories.IsVisible && repositoryButtons.Count == 0;
    }

    private Task Pin(RecentRepository recent)
    {
        var pins = vm.Preferences.Pinned;
        if (!pins.Remove(recent.Path)) pins.Insert(0, recent.Path);
        ShowRecent();
        return SavePreferences();
    }

    private async Task Forget(RecentRepository recent)
    {
        RepositoryPopup.IsOpen = false;
        if (!await Confirm("移除最近仓库", $"从最近打开中移除 {recent.Name}？\n{recent.Path}\n仅移除访问记录，保留磁盘仓库和当前会话。", "确定移除")) return;
        vm.Preferences.Recent.RemoveAll(item => item.Path == recent.Path);
        ShowRecent();
        await SavePreferences();
    }
}
