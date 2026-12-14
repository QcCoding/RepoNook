using Avalonia.VisualTree;
using Avalonia.Interactivity;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private Revision? viewed;
    private string? comparisonTitle;
    private RevisionFile[] inspectedFiles = [];
    private readonly HashSet<string> collapsedCommits = [];
    private GraphRow? contextRow;
    private Revision SelectedCommit => (contextRow ?? History.SelectedItem as GraphRow)?.Commit ?? throw new IOException("请选择提交。");
    private readonly int[] widths = [80, 105, 70];
    private int historySearchId;
    private bool browsing, settingSearch;
    private void SetColumns(bool file)
    {
        int graph = file ? 0 : Math.Max(46, vm.Rows.Length == 0 ? 0 : vm.Rows.Max(r => r.Width) * 16 + 18) + 20;
        HistoryTable.MinWidth = graph + widths.Sum() + 150;
        Resources["GraphWidth"] = new GridLength(graph);
        Resources["AuthorWidth"] = new GridLength(widths[0]);
        Resources["DateWidth"] = new GridLength(widths[1]);
        Resources["HashWidth"] = new GridLength(widths[2]);
    }
    private void SetupHistory()
    {
        SetColumns(false);
        vm.HistoryPublished += reset =>
        {
            var selected = reset ? [] : History.SelectedItems!.OfType<GraphRow>().Select(r => r.Commit.Hash).ToHashSet();
            if (reset)
            {
                ++historySearchId;
                browsing = false;
                More.Content = "加载更多提交";
                settingSearch = true;
                try { Search.Text = vm.Filter.Query; }
                finally { settingSearch = false; }
            }
            contextRow = null;
            History.ItemsSource = vm.Rows;
            foreach (var row in vm.Rows)
                if (selected.Contains(row.Commit.Hash)) History.SelectedItems!.Add(row);
            if (History.SelectedIndex < 0 && vm.Rows.Length > 0) History.SelectedIndex = 0;
            ShowHistoryState();
        };
        Bind(HistoryTab, () => { SelectDocument(null); return Task.CompletedTask; });
        Bind(More, () => Browse(vm.Filter, true));
        Bind(FilterHistory, Filters);
        Search.TextChanging += async (_, _) =>
        {
            if (settingSearch || refreshing || !vm.Open || vm.Loading) return;
            var request = ++historySearchId;
            var workspace = vm.WorkspaceId;
            var query = Search.Text?.Trim() ?? "";
            vm.InvalidateHistory();
            ShowHistoryState(true);
            if (query != "") await Task.Delay(250);
            if (request != historySearchId || vm.WorkspaceId != workspace) return;
            await Guard(() => Browse(vm.Filter with { Query = query }, typing: true));
        };
        History.SelectionChanged += (_, _) =>
        {
            int count = History.SelectedItems?.Count ?? 0;
            SelectedCount.Text = count > 1 ? $"已选 {count} 项" : "";
        };
        History.DoubleTapped += async (_, _) => await Guard(CommitDetails);
        History.KeyDown += async (_, e) =>
        {
            if (e.Key == Key.Enter) { e.Handled = true; await Guard(CommitDetails); }
        };
        SetupCommitInspector();
        History.AddHandler(PointerPressedEvent, (_, e) =>
        {
            contextRow = null;
            if (e.GetCurrentPoint(History).Properties.IsRightButtonPressed && e.Source is Visual visual)
            {
                var item = visual as ListBoxItem ?? visual.FindAncestorOfType<ListBoxItem>();
                contextRow = item?.DataContext as GraphRow;
                if (contextRow != null && !History.SelectedItems!.Contains(contextRow)) History.SelectedItem = contextRow;
            }
        }, RoutingStrategies.Tunnel);
        var menu = new ContextMenu();
        History.ContextMenu = menu;
        menu.Opening += (_, e) =>
        {
            if (vm.Locked || !vm.Open || History.SelectedItem == null) { e.Cancel = true; return; }
            if (contextRow != null && !History.Items.Contains(contextRow)) contextRow = null;
            BuildCommitMenu(menu, SelectedCommit);
        };
        menu.Closed += (_, _) => contextRow = null;
    }
    private void ShowHistoryState(bool pending = false)
    {
        HistoryNotice.Text = vm.HistoryNotice;
        HistoryNotice.IsVisible = vm.HistoryNotice.Length > 0;
        bool searching = vm.Filter.Query.Length > 0;
        var hasHead = vm.Repository?.Head.Length > 0;
        LoadedCount.Text = pending ? "正在加载…" : $"{vm.Rows.Length} 条已加载";
        NoHistory.IsVisible = !pending && vm.Rows.Length == 0;
        NoHistoryTitle.IsVisible = !searching;
        NoHistoryTitle.Text = hasHead ? "此范围没有提交" : "历史从第一次提交开始";
        NoHistoryHint.Text = searching ? "此范围没有匹配的提交。" : hasHead ?
            "可在左侧选择其他分支。" : "在右侧填写提交信息，直接提交更改或先暂存文件。";
        bool filtered = vm.Filter.Author != "" || vm.Filter.Since != "" || vm.Filter.Until != "" ||
            vm.Filter.Path != null && !vm.Filter.Directory && !vm.Filter.Follow;
        FilterHistory.Classes.Set("selected", filtered);
        SetColumns(filtered || vm.Filter.Follow);
        More.IsEnabled = !pending;
    }

    private Task FileHistory(string path, bool folder = false) => Browse(new(Path: path, Follow: !folder, Directory: folder));
    private async Task Browse(HistoryFilter filter, bool more = false, bool typing = false)
    {
        if (!vm.Open || vm.Loading || !typing && vm.Busy || more && browsing) { ShowHistoryState(); return; }
        if (!typing)
        {
            SelectDocument(null);
            settingSearch = true;
            try { Search.Text = filter.Query; }
            finally { settingSearch = false; }
        }
        var request = ++historySearchId;
        browsing = true;
        if (more) More.Content = "正在加载…";
        ShowHistoryState(true);
        try
        {
            if (!await vm.Browse(filter, more)) return;
            if (!more && History.ItemCount > 0) History.ScrollIntoView(0);
        }
        finally
        {
            if (historySearchId == request)
            {
                More.Content = "加载更多提交";
                browsing = false;
                ShowHistoryState();
            }
        }
    }

    private async Task Filters()
    {
        var f = vm.Filter;
        var author = Field(f.Author);
        var from = Field(f.Since);
        var to = Field(f.Until);
        var path = Field(f.Path ?? "");
        var fileScope = f.Follow || f.Directory;
        var columns = Column();
        var sliders = widths.Select(w => new Slider { Minimum = 65, Maximum = 230, Width = 270, Value = w > 0 ? w : 100 }).ToArray();
        var names = new[] { "作者", "时间", "提交编号" };
        var visible = widths.Select((w, i) => Check(names[i], w != 0)).ToArray();
        for (int i = 0; i < 3; i++)
        {
            int index = i;
            visible[i].Width = 100;
            Avalonia.Automation.AutomationProperties.SetName(sliders[i], new[] { "author", "date", "hash" }[i] + " 列宽");
            sliders[i].IsEnabled = widths[i] > 0;
            visible[i].IsCheckedChanged += (_, _) => { sliders[index].IsEnabled = visible[index].IsChecked == true; if (sliders[index].IsEnabled) sliders[index].Value = 110; };
            columns.Children.Add(Row(visible[i], sliders[i]));
        }
        columns.Children.Add(ActionButton("重置", () =>
        {
            author.Text = from.Text = to.Text = "";
            path.Text = fileScope ? f.Path : "";
            for (int i = 0; i < 3; i++) { visible[i].IsChecked = true; sliders[i].Value = new[] { 80, 105, 70 }[i]; }
            return Task.CompletedTask;
        }));
        var form = Column(Label(vm.Scope), Label("作者或邮箱"), author, Label("起始日期"), from,
            Label("结束日期"), to);
        if (!fileScope) form.Children.Add(Column(Label("仓库相对路径"), path));
        form.Children.Add(columns);
        if (!await Dialog("筛选与显示", form, "应用", false)) return;
        foreach (var date in new[] { from.Text, to.Text })
            if (!string.IsNullOrWhiteSpace(date) && !DateOnly.TryParseExact(date, "yyyy-MM-dd", out _))
                throw new ArgumentException("日期格式应为 yyyy-MM-dd。");
        if (!string.IsNullOrWhiteSpace(to.Text) && string.CompareOrdinal(from.Text, to.Text) > 0) throw new IOException("起始日期晚于截止日期。");
        for (int i = 0; i < 3; i++) widths[i] = visible[i].IsChecked == true ? (int)sliders[i].Value : 0;
        var filter = f with
        {
            Author = author.Text ?? "",
            Since = from.Text ?? "",
            Until = to.Text ?? "",
            Path = string.IsNullOrWhiteSpace(path.Text) ? null : path.Text
        };
        if (filter == f) ShowHistoryState();
        else await Browse(filter);
    }
    private async Task InspectStash(RefItem stash)
    {
        var workspace = vm.WorkspaceId;
        var patch = await vm.Query("读取储藏详情", "已打开储藏详情", g => g.StashDiff(stash.Hash), stash.Hash);
        if (vm.WorkspaceId == workspace) await Review(stash.Name + " · " + stash.Description, patch);
    }
    private Task CommitDetails() => History.SelectedItem is GraphRow row ? ShowCommit(row.Commit) : Task.CompletedTask;
    private static ComboBox RevisionPicker(Revision[] commits, Revision selected) => new()
    {
        ItemsSource = commits.Select(c => $"{c.Short} · {c.Subject}").ToArray(),
        SelectedIndex = Math.Max(0, Array.FindIndex(commits, c => c.Hash == selected.Hash)),
        HorizontalAlignment = HorizontalAlignment.Stretch
    };

    private async Task Navigate(bool child)
    {
        if (History.SelectedItem is not GraphRow || !HistoryPage.IsVisible) return;
        var workspace = vm.WorkspaceId;
        var commit = SelectedCommit;
        var targets = await vm.Query("查找关联提交", "已查找关联提交", async git =>
        {
            var related = await git.Related(commit, child);
            if (related.Length == 0) throw new IOException(child ? "没有可见的子级提交" : "此提交没有父级");
            return related;
        });
        if (workspace != vm.WorkspaceId) return;
        var target = targets[0];
        var label = child ? "选择子级提交" : "选择父级提交";
        if (targets.Length > 1)
        {
            var picker = RevisionPicker(targets, target);
            if (!await Dialog(label, Column(Label("提交"), picker), "确定定位")) return;
            target = targets[picker.SelectedIndex];
            vm.Log("开始 · " + label);
        }
        await Browse(new(Revision: target.Hash));
        if (workspace != vm.WorkspaceId || vm.Rows.FirstOrDefault(r => r.Commit.Hash == target.Hash) is not { } row) return;
        History.SelectedItem = row;
        History.ScrollIntoView(row);
        await ShowCommit(target);
        if (targets.Length > 1 && workspace == vm.WorkspaceId) vm.Complete(label, "已定位提交", target.Hash);
    }

    private async Task Compare(bool fileOnly = false)
    {
        var commits = vm.Rows.Select(r => r.Commit).ToArray();
        var chosen = vm.Rows.Where(r => History.SelectedItems!.Contains(r)).Select(r => r.Commit).ToArray();
        var commit = SelectedCommit;
        var from = chosen.Length == 2 ? chosen[1] : commits.FirstOrDefault(c => c.Hash == commit.Parents.FirstOrDefault())
            ?? commits.FirstOrDefault(c => c.Hash != commit.Hash) ?? commit;
        var to = chosen.Length == 2 ? chosen[0] : commit;
        var source = RevisionPicker(commits, from);
        var destination = RevisionPicker(commits, to);
        var file = fileOnly ? vm.Filter.Path : null;
        var body = Column(Label("起始提交"), source, Label("目标提交"), destination);
        if (file != null) body.Children.Insert(0, Label(file));
        var label = file == null ? "比较提交" : "比较文件版本";
        if (!await Dialog(label, body, "确定比较")) return;
        var a = commits[source.SelectedIndex];
        var b = commits[destination.SelectedIndex];
        if (a.Hash == b.Hash) throw new IOException("请选择两个不同的提交");
        var workspace = vm.WorkspaceId;
        var patch = await vm.Query(label, "已比较提交", g => file == null ?
            g.CompareCommits(a.Hash, b.Hash) : g.CompareFile(a.Hash, b.Hash, file), $"{a.Hash}\n{b.Hash}");
        var prefix = file == null ? "" : file + " · ";
        if (workspace == vm.WorkspaceId) await Review($"比较 {prefix}{a.Short} → {b.Short}", patch);
    }
    private async Task Squash()
    {
        var repo = vm.State;
        var commits = History.SelectedItems!.Cast<GraphRow>().Select(r => r.Commit).ToArray();
        if (commits.Length < 2) throw new IOException("请按 Ctrl 选择包含 HEAD 的连续提交。");
        var message = await Prompt("Squash 提交", $"将所选 {commits.Length} 项提交合并为一个提交，重写当前分支历史，保留最终文件内容。请确认这些提交尚未共享。\n\n合并后的提交信息", string.Join("\n\n", commits.Reverse().Select(c => c.Subject)), true, "确定压缩");
        if (message != null) await vm.Modify("合并提交", g => g.Squash(repo, commits.Select(c => c.Hash).ToArray(), message));
    }
    private async Task CreateTag()
    {
        var revision = SelectedCommit;
        var name = Field("");
        var note = Field("", true);
        if (!await Dialog("新建本地标签", Column(Label("标签名称"), name, Label("附注（轻量标签留空）"), note), "确定新建")) return;
        await vm.Modify("新建标签", g => g.CreateTag(name.Text?.Trim() ?? "", note.Text, revision.Hash));
    }
    private async Task EditCommit(string operation, bool hard = false)
    {
        var revision = SelectedCommit;
        RequireSaved();
        var repo = vm.State;
        List<string> args = [operation];
        if (operation == "reset") args.Add(hard ? "--hard" : "--mixed");
        if (operation == "switch") args.Add("--detach");
        var preview = hard ? await vm.Client().PreviewHardReset(repo) : null;
        if (repo != vm.Repository) return;
        var (title, message, action) = operation switch
        {
            "reset" when hard => ("重置并删除更改", $"将 {repo.Branch} 重置到 {revision.Hash}，重置暂存区和工作区。受影响的本地更改将丢失，阻碍检出目标内容的未跟踪文件也可能被移除。", "重置"),
            "reset" => ("重置并保留更改", $"将 {repo.Branch} 重置到 {revision.Hash}。暂存区会重置，工作区内容保留，差异变为未暂存更改。", "重置"),
            "switch" => ("签出提交", $"签出 {revision.Hash}，进入分离 HEAD 状态。若需要保留后续新提交，请创建分支。", "签出"),
            "revert" => ("还原提交", $"{revision.Subject}（{revision.Short}）\n在 {repo.Branch} 创建反向提交，撤销所选提交的影响。需要干净的工作区。", "还原"),
            _ => ("挑拣提交", $"{revision.Subject}（{revision.Short}）\n将所选提交的更改应用到 {repo.Branch} 并创建提交。需要干净的工作区。", "挑拣")
        };
        var body = Column(new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap });
        var parent = new ComboBox { ItemsSource = revision.Parents.Select((p, i) => $"{i + 1} · {p[..12]}").ToArray(), SelectedIndex = 0 };
        bool mainline = operation is "revert" or "cherry-pick" && revision.Parents.Length > 1;
        if (mainline) body.Children.AddRange([Label("主线父提交"), parent]);
        if (!await Dialog(title, body, "确定" + action)) return;
        if (mainline) args.AddRange(["-m", (parent.SelectedIndex + 1).ToString()]);
        args.Add(revision.Hash);
        await vm.Modify(title, async g =>
        {
            if (operation == "reset") return await g.Reset(repo, revision.Hash, preview);
            if (operation == "switch") await g.CheckHead(repo);
            else await g.CheckHistoryEdit(repo, revision.Hash, operation == "revert");
            return await g.Run([.. args]);
        });
    }
}
