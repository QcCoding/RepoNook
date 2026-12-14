using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private sealed record BranchRow(string Title, string Scope, int Depth, bool Open = false, string? Path = null,
        Branch? Branch = null, Remote? Source = null, RefItem? Unfetched = null);
    private readonly Dictionary<Remote, RefItem[]> discovered = [];
    private readonly Dictionary<Remote, string> remoteErrors = [];
    private CancellationTokenSource? remoteQuery;
    private bool remoteExpanded;
    private Remote[]? requestedRemotes;
    private string BranchQuery => BranchSearch.Text?.Trim() ?? "";

    private void SetupExplorer()
    {
        Explorer.ItemTemplate = RowTemplate<BranchRow>(ExplorerRow);
        vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName == nameof(vm.Locked) && vm.Open && !refreshing)
            {
                if (vm.Locked) CancelRemoteRead();
                BuildExplorer();
            }
        };
        BranchSearch.TextChanged += (_, _) =>
        {
            if (vm.Open && !refreshing) BuildExplorer();
        };
    }

    private void BuildExplorer()
    {
        if (!vm.Open) return;
        var state = vm.State;
        var query = BranchQuery;
        var rows = new List<BranchRow>();
        var missing = new Dictionary<string, (Remote Source, RefItem Item)>();
        var remote = state.Branches.Where(b => b.Remote).ToDictionary(b => b.Name);
        foreach (var (source, items) in discovered)
        {
            if (!state.Remotes.Contains(source)) continue;
            foreach (var item in items)
            {
                var name = source.Name + "/" + item.Name;
                if (remote.TryAdd(name, new(name, item.Hash, "", false, true, false, ""))) missing[name] = (source, item);
            }
        }
        void Group(string scope, string title, Branch[] branches)
        {
            bool expanded = query.Length > 0 || !vm.Preferences.CollapsedSections.GetValueOrDefault(scope, scope == "remote");
            if (scope == "remote") remoteExpanded = expanded;
            rows.Add(new($"{title} {branches.Length}", scope, -1, expanded));
            if (!expanded) return;
            if (scope == "remote")
            {
                foreach (var (source, error) in remoteErrors)
                    if (state.Remotes.Contains(source)) rows.Add(new($"{source.Name}：{error}。当前保留已加载的分支。", scope, -2));
                if (branches.Length == 0 && remoteQuery == null)
                    rows.Add(new(state.Remotes.Length == 0 ? "尚未配置远程仓库。" : "没有可显示的远程分支。", scope, -2));
            }
            var matches = branches.Where(b => b.Name.Contains(query, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (branches.Length != 0 && matches.Length == 0) rows.Add(new("没有匹配的分支。", scope, -2));
            void Visit(IEnumerable<Branch> values, string prefix, int depth)
            {
                var groups = values.GroupBy(b => b.Name[prefix.Length..].Split('/')[0])
                    .OrderByDescending(g => g.Any(b => b.Name.Length > prefix.Length + g.Key.Length))
                    .ThenBy(g => g.Key, StringComparer.CurrentCulture);
                foreach (var group in groups)
                {
                    var path = prefix + group.Key;
                    var leaf = group.FirstOrDefault(b => b.Name == path);
                    if (leaf != null)
                    {
                        missing.TryGetValue(leaf.Name, out var unfetched);
                        rows.Add(new(group.Key, scope, depth, Branch: leaf, Source: leaf.Remote ? unfetched.Source : null,
                            Unfetched: leaf.Remote ? unfetched.Item : null));
                    }
                    var children = group.Where(b => b.Name != path).ToArray();
                    if (children.Length == 0) continue;
                    var open = query.Length > 0 || !vm.Preferences.CollapsedBranches.GetValueOrDefault($"{vm.Root}:{scope}:{path}");
                    rows.Add(new(group.Key, scope, depth, open, path));
                    if (open) Visit(children, path + "/", depth + 1);
                }
            }
            Visit(matches, "", 0);
        }
        Group("local", "本地分支", state.Branches.Where(b => !b.Remote).ToArray());
        Group("remote", "远程分支", [.. remote.Values]);
        Explorer.ItemsSource = rows;
        if (!remoteExpanded) CancelRemoteRead();
        else ScheduleRemoteRead();
    }

    private Control ExplorerRow(BranchRow row)
    {
        if (row.Depth == -2)
        {
            var notice = new TextBlock { Text = row.Title, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(8, 5) };
            notice.Classes.Add("muted");
            return notice;
        }
        if (row.Branch is { } branch)
        {
            var name = Label(row.Title);
            var selected = vm.Filter.Revision == null && vm.Filter.Path == null ? branch.Current :
                vm.Filter.Revision == (branch.Remote ? "refs/remotes/" : "refs/heads/") + branch.Name;
            var info = Row(new Icon { Glyph = "git-branch", VerticalAlignment = VerticalAlignment.Center }, name);
            if (branch.Current) info.Children.Add(new Icon { Glyph = "check", VerticalAlignment = VerticalAlignment.Center });
            if (row.Unfetched != null) info.Children.Add(Label("尚未获取", 11));
            if (branch.Tracking.Length > 0) info.Children.Add(Label(branch.Tracking, 11));
            var tip = branch.Name + (branch.Upstream == "" ? "" : " → " + branch.Upstream) + "\n单击浏览历史，双击签出";
            Task Select(bool checkout)
            {
                if (vm.Locked) return Task.CompletedTask;
                if (row.Source != null && row.Unfetched != null) return Discover(row.Source, row.Unfetched, checkout);
                return checkout ? Checkout(branch) : Browse(new(Revision: (branch.Remote ? "refs/remotes/" : "refs/heads/") + branch.Name));
            }
            var button = ActionButton("", () => Select(false), tip: tip);
            button.Content = info;
            button.HorizontalContentAlignment = HorizontalAlignment.Left;
            button.HorizontalAlignment = HorizontalAlignment.Stretch;
            button.Padding = new Thickness(16 + row.Depth * 14, 3, 4, 3);
            button.Classes.Set("selected", selected);
            AutomationProperties.SetName(button, (branch.Remote ? "远程" : "本地") + "分支 " + branch.Name);
            button.DoubleTapped += async (_, e) => { e.Handled = true; await Guard(() => Select(true)); };
            button.ContextMenu = new ContextMenu();
            button.ContextMenu.Opening += (_, e) =>
            {
                if (vm.Locked) { e.Cancel = true; return; }
                button.ContextMenu.ItemsSource = BranchMenu(row, Select);
            };
            return button;
        }
        var toggle = ActionButton("", async () =>
        {
            if (BranchQuery.Length > 0) return;
            if (row.Path == null) vm.Preferences.CollapsedSections[row.Scope] = row.Open;
            else vm.Preferences.CollapsedBranches[$"{vm.Root}:{row.Scope}:{row.Path}"] = row.Open;
            BuildExplorer();
            await SavePreferences();
        });
        toggle.HorizontalContentAlignment = HorizontalAlignment.Left;
        toggle.HorizontalAlignment = HorizontalAlignment.Stretch;
        toggle.Padding = new Thickness(2 + Math.Max(0, row.Depth) * 14, 3, 4, 3);
        toggle.IsEnabled = BranchQuery.Length == 0;
        var title = Label(row.Title);
        var parts = Row(new Icon { Glyph = row.Open ? "chevron-down" : "chevron-right", VerticalAlignment = VerticalAlignment.Center });
        if (row.Path != null) parts.Children.Add(new Icon { Glyph = "folder", VerticalAlignment = VerticalAlignment.Center });
        else title.FontWeight = FontWeight.SemiBold;
        parts.Children.Add(title);
        toggle.Content = parts;
        AutomationProperties.SetName(toggle, row.Path == null ? row.Title : "分支组 " + row.Path);
        if (row.Path != null) return toggle;
        var header = new Grid { ColumnDefinitions = new("*,Auto"), Children = { toggle } };
        bool local = row.Scope == "local";
        AutomationProperties.SetName(header, local ? "本地分支树" : "远程分支树");
        if (local || row.Open && vm.State.Remotes.Length != 0)
        {
            var action = local ? ActionButton("", NewAndSwitch, "plus", "新建分支") :
                ActionButton("", () => { CancelRemoteRead(); ScheduleRemoteRead(); return Task.CompletedTask; }, "refresh-cw", "重新查询远程分支");
            action.IsEnabled = local ? vm.State.Head.Length > 0 && !vm.Locked : remoteQuery == null;
            AutomationProperties.SetName(action, local ? "新建分支" : "重新查询远程分支");
            action.Classes.Add("icon");
            Grid.SetColumn(action, 1);
            header.Children.Add(action);
        }
        return header;
    }

    private void CancelRemoteRead()
    {
        remoteQuery?.Cancel();
        remoteQuery = null;
        requestedRemotes = null;
    }

    private void ScheduleRemoteRead()
    {
        if (!vm.Open || vm.Locked || !remoteExpanded || vm.State.Remotes.Length == 0 ||
            requestedRemotes?.SequenceEqual(vm.State.Remotes) == true) return;
        CancelRemoteRead();
        requestedRemotes = vm.State.Remotes;
        remoteQuery = new CancellationTokenSource();
        _ = ReadRemoteBranches(vm.State, remoteQuery);
    }

    private async Task ReadRemoteBranches(Repository repo, CancellationTokenSource source)
    {
        var git = new GitClient(repo.Path, vm.Store.Settings, source.Token)
            { ConfigureNetwork = Platform.Credentials.WindowsVault.Configure };
        try
        {
            await Task.Delay(300, source.Token);
            foreach (var remote in repo.Remotes)
            {
                try
                {
                    var refs = await git.RemoteRefs(remote);
                    if (remoteQuery != source) return;
                    discovered[remote] = refs;
                    remoteErrors.Remove(remote);
                }
                catch (Exception ex) when (!source.IsCancellationRequested)
                {
                    if (remoteQuery == source) remoteErrors[remote] = GitClient.Redact(ex.Message);
                }
            }
        }
        catch when (source.IsCancellationRequested) { }
        finally
        {
            if (remoteQuery == source)
            {
                remoteQuery = null;
                if (!source.IsCancellationRequested) BuildExplorer();
            }
            source.Dispose();
        }
    }
}
