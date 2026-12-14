using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private static int MatchScore(string value, string query)
    {
        int offset = value.IndexOf(query, StringComparison.OrdinalIgnoreCase);
        if (offset >= 0) return offset;
        int position = 0;
        foreach (var c in query)
        {
            int i = value.IndexOf(c.ToString(), position, StringComparison.OrdinalIgnoreCase);
            if (i < 0) return -1;
            position = i + 1;
        }
        return 10000 + position;
    }

    private async Task QuickPicker(bool files)
    {
        string[] ids = ["openRepository", "quickOpen", "refresh", "openTerminal", "branch", "theme", "copyRoot",
            "settings", "keys", "remote", "worktree", "branches", "reflog", "tags"];
        string[] names = files ? [] : ids.Where(EnabledCommand).Select(id => commands[id].Title).ToArray();
        var query = new TextBox { PlaceholderText = files ? "文件名或路径" : "搜索命令" };
        AutomationProperties.SetName(query, "筛选结果");
        var list = new StackPanel();
        var status = Label("");
        status.Classes.Add("muted");
        string notice = files ? "正在读取目录…" : "";
        var caption = files ? "快速打开文件" : "命令面板";
        var picker = new Window
        {
            Title = caption, Icon = Icon, Width = 585, Height = 475, CanResize = false, ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.CenterOwner
        };
        var body = new Grid { RowDefinitions = new("Auto,Auto,*,Auto"), RowSpacing = 8, Margin = new Thickness(16) };
        var scroll = new ScrollViewer { Content = list };
        var close = new Button { Content = new Icon { Glyph = "x" }, HorizontalAlignment = HorizontalAlignment.Right };
        AutomationProperties.SetName(close, "关闭对话框");
        ToolTip.SetTip(close, "关闭对话框");
        close.Click += (_, _) => picker.Close();
        Grid.SetRow(query, 1);
        Grid.SetRow(scroll, 2);
        Grid.SetRow(status, 3);
        body.Children.AddRange([Label(caption, 16), close, query, scroll, status]);
        picker.Content = body;
        int index = 0;
        string[] matches = [];
        void Select(int next)
        {
            if (matches.Length == 0) return;
            list.Children[index].Classes.Remove("selected");
            index = (next + matches.Length) % matches.Length;
            list.Children[index].Classes.Add("selected");
            list.Children[index].BringIntoView();
        }
        void Update()
        {
            var key = (query.Text ?? "").Trim().Replace('\\', '/');
            matches = names.Select(label => (label, score: MatchScore(label, key))).Where(p => p.score >= 0)
                .OrderBy(p => p.score).Take(100).Select(p => p.label).ToArray();
            list.Children.Clear();
            foreach (var label in matches)
            {
                var button = ActionButton(label, () => { picker.Close(label); return Task.CompletedTask; },
                    files ? "file-code-2" : "command", label);
                button.Classes.Add("section");
                list.Children.Add(button);
            }
            status.Text = notice != "" ? notice : "没有匹配结果";
            status.IsVisible = notice.Length != 0 || matches.Length == 0;
            index = 0;
            Select(0);
        }
        query.TextChanging += (_, _) => Update();
        picker.AddHandler(KeyDownEvent, (_, e) =>
        {
            if (e.Key == Key.Escape) { picker.Close(); return; }
            if (matches.Length == 0) return;
            if (e.Key == Key.Enter) picker.Close(matches[index]);
            else if (e.Key is Key.Down or Key.Up) Select(index + (e.Key == Key.Down ? 1 : -1));
            else return;
            e.Handled = true;
        }, Avalonia.Interactivity.RoutingStrategies.Tunnel);
        using var read = new CancellationTokenSource();
        var workspace = vm.WorkspaceId;
        picker.Opened += async (_, _) =>
        {
            query.Focus();
            if (!files) return;
            var git = new GitClient(vm.Root, vm.Store.Settings, read.Token);
            try
            {
                var result = await Task.Run(() => git.SearchDirectory("", false, false, false));
                names = result.Entries.Where(e => !e.Directory).Select(e => e.Path).ToArray();
                notice = result.Incomplete ? "部分目录无法读取" : "";
            }
            catch (Exception ex) { notice = GitClient.Redact(ex.Message); }
            if (picker.IsVisible) Update();
        };
        Update();
        var selected = await picker.ShowDialog<string?>(this);
        read.Cancel();
        if (selected == null || workspace != vm.WorkspaceId) return;
        if (files) await OpenFile(selected);
        else await commands[ids.First(id => commands[id].Title == selected)].Run();
    }
}
