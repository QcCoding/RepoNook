namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private async Task Reflog()
    {
        var git = vm.Client();
        var references = vm.State.Branches.Where(b => !b.Remote && b.Hash.Length > 0).Select(b => b.Name).ToArray();
        var source = new ComboBox { ItemsSource = references.Prepend("当前工作树 HEAD").ToArray(), SelectedIndex = 0 };
        var list = new ListBox
        {
            MaxHeight = 215,
            ItemTemplate = RowTemplate<ReflogEntry>(item =>
                WithAction(Label($"{item.Hash[..12]}  {item.Action}"), Label(item.Date, 11)))
        };
        var empty = Label("正在读取日志…");
        var detail = Column();
        int page = 0, read = 0, selection = 0;
        var previous = new Button { Content = "上一页" };
        var next = new Button { Content = "下一页" };
        var popup = ManagementDialog("Reflog 恢复", Column(Label("日志来源"), source, list, empty, Row(previous, next), detail), 735);
        var name = Field("");
        Avalonia.Automation.AutomationProperties.SetName(name, "恢复分支名称");
        Bind(previous, () => Load(--page));
        Bind(next, () => Load(++page));
        async Task Load(int index)
        {
            int id = ++read;
            ++selection;
            list.ItemsSource = null;
            detail.Children.Clear();
            name.Clear();
            previous.IsEnabled = index > 0;
            next.IsEnabled = false;
            empty.IsVisible = true;
            empty.Text = "正在读取日志…";
            try
            {
                var entries = await git.Reflog(source.SelectedIndex <= 0 ? null : "refs/heads/" + references[source.SelectedIndex - 1], index * 100);
                if (id != read || !popup.IsVisible) return;
                list.ItemsSource = entries;
                empty.IsVisible = entries.Length == 0;
                empty.Text = "没有更多日志";
                next.IsEnabled = entries.Length == 100;
            }
            catch when (id != read || !popup.IsVisible) { }
            catch { empty.IsVisible = false; throw; }
        }
        source.SelectionChanged += async (_, _) => await Guard(() => Load(page = 0));
        list.SelectionChanged += async (_, _) =>
        {
            var id = ++selection;
            detail.Children.Clear();
            if (list.SelectedItem is not ReflogEntry entry) return;
            var files = new ListBox { MaxHeight = 135 };
            var create = Primary(ActionButton("创建恢复分支", async () =>
            {
                var branch = name.Text?.Trim() ?? "";
                if (branch.Length == 0 || id != selection) return;
                await vm.Modify("创建恢复分支", async g =>
                {
                    if (vm.State.Operation.Length > 0) throw new IOException("请先完成当前 Git 操作。");
                    await g.Run("check-ref-format", "--branch", branch);
                    await g.Run("branch", "--", branch, entry.Hash);
                    return "创建本地分支";
                });
                popup.Close();
            }));
            create.IsEnabled = false;
            detail.Children.AddRange([Paragraph(entry.Subject), new SelectableTextBlock { Text = entry.Hash }, files,
                Label("恢复分支名称"), name, create]);
            await Guard(async () =>
            {
                var rev = (await git.History(new(Revision: entry.Hash), count: 1)).Single();
                var changes = await git.CommitFiles(rev);
                if (selection != id || !popup.IsVisible) return;
                files.ItemsSource = changes.Select(f => $"{(f.Index == ' ' ? f.Worktree : f.Index)}　{f.Path}").ToArray();
                create.IsEnabled = !string.IsNullOrWhiteSpace(name.Text);
            });
        };
        name.TextChanging += (_, _) =>
        {
            if (detail.Children.LastOrDefault() is Button create && detail.Children.OfType<ListBox>().First().ItemsSource != null)
                create.IsEnabled = !string.IsNullOrWhiteSpace(name.Text);
        };
        popup.Opened += async (_, _) => await Guard(() => Load(0));
        await popup.ShowDialog(this);
    }

    private async Task CreateWorktree(string commit)
    {
        var name = Field("");
        var directory = Field("");
        var browse = ActionButton("", async () =>
        {
            if (TopLevel.GetTopLevel(directory) is Window window && await ChooseDirectory(window, "选择工作树目录") is { } path)
                directory.Text = path;
        }, "folder", "选择工作树目录");
        var body = Column(Label("新分支名称"), name, Label("工作树目录"), WithAction(directory, browse));
        if (!await Dialog("新建工作树", body, "确定新建")) return;
        await vm.Modify("新建工作树", g => g.AddWorktree(name.Text?.Trim() ?? "", directory.Text?.Trim() ?? "", commit));
    }

    private async Task ManageWorktrees()
    {
        var items = Column();
        var detail = Column();
        var name = Field("");
        var directory = Field("");
        var body = Column(new ScrollViewer { Content = items, MaxHeight = 285 });
        var popup = ManagementDialog("工作树管理", body);
        int revision = 0;
        string[] stale = [];
        var prune = new Button { Content = "清理失效记录", IsEnabled = false };
        prune.Click += (_, _) => ConfirmRemoval(null);
        var create = SimpleButton("从当前 HEAD 新建", () =>
        {
            detail.Children.Clear();
            var head = vm.State.Head;
            var choose = ActionButton("选择目录", async () =>
            {
                if (await ChooseDirectory(popup, "选择工作树目录") is { } path) directory.Text = path;
            });
            var submit = Primary(ActionButton("确定新建", async () =>
            {
                if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrEmpty(directory.Text)) return;
                await vm.Modify("新建工作树", g => g.AddWorktree(name.Text.Trim(), directory.Text, head));
                name.Clear();
                directory.Clear();
                detail.Children.Clear();
                await Refresh();
            }));
            detail.Children.AddRange([Label("新分支名称"), name, Label("工作树目录"), directory, Row(choose, submit)]);
        }, vm.State.Head.Length > 0);
        body.Children.AddRange([Row(ActionButton("刷新", Refresh), create, prune), detail]);

        void ConfirmRemoval(Worktree? tree)
        {
            var expected = stale;
            detail.Children.Clear();
            detail.Children.AddRange([Label(tree == null ? "清理以下失效工作树记录" : "移除工作树目录，保留本地分支"),
                Paragraph(tree?.Path ?? string.Join('\n', expected)), Row(SimpleButton("取消", detail.Children.Clear),
                ActionButton(tree == null ? "确定清理" : "确定移除", async () =>
                {
                    await vm.Modify("移除工作树记录", g => tree == null ? g.PruneWorktrees(expected) : g.RemoveWorktree(tree));
                    detail.Children.Clear();
                    await Refresh();
                }))]);
        }

        async Task Refresh()
        {
            var request = ++revision;
            if (!detail.Children.Contains(name)) detail.Children.Clear();
            var trees = await vm.Client().Worktrees();
            if (!popup.IsVisible || request != revision) return;
            items.Children.Clear();
            stale = trees.Where(t => t.Prunable && !t.Locked).Select(t => t.Path).ToArray();
            prune.IsEnabled = stale.Length != 0;
            foreach (var tree in trees)
            {
                List<string> status = [];
                if (tree.Main) status.Add("主工作树");
                if (tree.Current) status.Add("当前打开");
                if (tree.Locked) status.Add("已锁定");
                status.Add(tree.Prunable ? "记录已失效" : tree.Dirty switch { null => "状态不可读", true => "有未提交更改", false => "干净" });
                var open = ActionButton("打开", async () => { popup.Close(); await OpenPath(tree.Path); });
                open.IsEnabled = tree.CanOpen;
                var remove = SimpleButton("移除", () => ConfirmRemoval(tree), tree.CanRemove);
                var branch = tree.Branch.Length == 0 ? "分离 HEAD" : tree.Branch;
                items.Children.Add(Column(Label($"{branch}　{tree.Hash[..Math.Min(10, tree.Hash.Length)]}"),
                    Paragraph(tree.Path), Label(string.Join(" · ", status), 12), Row(open, remove), new Separator()));
            }
        }
        popup.Opened += async (_, _) => await Guard(Refresh);
        await popup.ShowDialog(this);
    }
}
