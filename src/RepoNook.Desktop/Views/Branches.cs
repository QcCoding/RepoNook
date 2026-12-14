namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private string LocalTrackingName(Branch branch, Remote? remote)
    {
        var shortName = remote == null ? branch.Name : branch.Name[(remote.Name.Length + 1)..];
        bool Available(string name) => !name.Equals("HEAD", StringComparison.OrdinalIgnoreCase) && !name.StartsWith('-') &&
            !vm.State.Branches.Any(b => !b.Remote && (b.Name == name || b.Name.StartsWith(name + "/") || name.StartsWith(b.Name + "/")));
        if (Available(shortName)) return shortName;
        var prefix = "remote-" + branch.Name.Replace('/', '-');
        var result = prefix;
        for (int i = 2; !Available(result); i++) result = prefix + "-" + i;
        return result;
    }

    private Control[] BranchMenu(BranchRow row, Func<bool, Task> select)
    {
        var branch = row.Branch!;
        var repo = vm.State;
        bool operating = repo.Operation.Length > 0;
        if (branch.Remote)
        {
            var remote = row.Source ?? repo.Remotes.OrderByDescending(r => r.Name.Length)
                .FirstOrDefault(r => branch.Name.StartsWith(r.Name + "/", StringComparison.Ordinal));
            return [
                Item("签出", () => select(true), !operating),
                Item("新建本地分支", async () =>
                {
                    var name = Field(LocalTrackingName(branch, remote));
                    if (!await Dialog("新建本地分支", Column(Label($"新分支将跟踪 {branch.Name}。"), Label("本地分支名称"), name), "确定新建")) return;
                    await vm.Modify("新建本地分支", async git =>
                    {
                        if (row.Unfetched != null && remote != null) await git.Sync(repo, remote, "fetch", row.Unfetched.Name);
                        return await git.Run("branch", "--track", "--", name.Text?.Trim() ?? "", "refs/remotes/" + branch.Name);
                    });
                }, !operating),
                Item("删除", () => DeleteRemoteBranch(branch), remote != null)
            ];
        }
        bool canSync = branch.Hash != "" && !operating;
        bool canFetch = repo.Remotes.Any(remote => branch.Upstream.StartsWith(remote.Name + "/", StringComparison.Ordinal));
        bool localUpstream = repo.Branches.Any(b => !b.Remote && b.Name == branch.Upstream);
        var delete = Item("删除", async () =>
        {
            var merged = await vm.Query("检查本地分支", "已检查本地分支", g => g.IsMerged(branch), branch.Name);
            if (vm.State != repo) return;
            string message = merged ? $"分支 {branch.Name} 的提交已合入当前分支。" :
                $"分支 {branch.Name} 还有未合入当前分支的提交。删除后，未被其他分支或标签保留的提交可能无法找回。";
            if (await Confirm("删除本地分支", message, "确定删除"))
                await vm.Modify("删除本地分支", g => g.DeleteLocal(branch, !merged));
        }, !branch.Current && !branch.InUse && !operating);
        if (branch.InUse || branch.Current) ToolTip.SetTip(delete, "此分支正在工作树中使用");
        var pull = Item("拉取", () => SyncBranch(branch, "pull"), canSync && (canFetch || localUpstream) && (branch.Current || !branch.InUse));
        ToolTip.SetTip(pull, "仅快进");
        return [
            Item("查看提交历史", () => select(false)),
            Item("签出分支", () => Checkout(branch), !branch.Current && !operating),
            Item("基于此分支新建分支", () => CreateBranch(branch.Hash), canSync),
            Item("合并到当前分支", () => Merge(branch), !branch.Current && repo.Head != "" && !operating),
            new Separator(), Item("推送", () => SyncBranch(branch, "push"), canSync && repo.Remotes.Length != 0),
            pull, Item("提取", () => SyncBranch(branch, "fetch"), canSync && canFetch),
            new Separator(),
            Item("重命名", async () =>
            {
                var name = await Prompt("重命名本地分支", "新分支名称", branch.Name, ok: "确定重命名");
                if (name != null) await vm.Modify("重命名本地分支", g => g.Run("branch", "-m", "--", branch.Name, name));
            }, canSync),
            Item("设置跟踪分支", async () =>
            {
                var names = repo.Branches.Where(b => b.Remote).Select(b => b.Name).ToArray();
                var box = new ComboBox { ItemsSource = names, SelectedIndex = Math.Max(0, Array.IndexOf(names, branch.Upstream)), HorizontalAlignment = HorizontalAlignment.Stretch };
                if (await Dialog("设置跟踪分支", Column(Label("远程跟踪分支"), box), "确定跟踪"))
                    await vm.Modify("设置跟踪分支", g => g.Run("branch", "--set-upstream-to=" + box.SelectedItem, "--", branch.Name));
            }, branch.Hash != "" && repo.Branches.Any(b => b.Remote)),
            Item("取消跟踪分支", () => vm.Modify("取消跟踪分支", g => g.Run("branch", "--unset-upstream", "--", branch.Name)), branch.Upstream != ""),
            delete
        ];
    }

    private async Task SyncBranch(Branch branch, string action)
    {
        var repo = vm.State;
        var target = action == "push" ? Target : null;
        if (action == "pull" && branch.Current) RequireSaved();
        var label = action == "fetch" ? "提取" : action == "pull" ? "拉取（仅快进）" : "推送提交";
        await vm.Modify($"{label} · {branch.Name}", g => g.SyncBranch(repo, branch, action, target));
    }

    private Task? fetching;
    private async Task Discover(Remote remote, RefItem item, bool checkout)
    {
        var workspace = vm.WorkspaceId;
        var name = remote.Name + "/" + item.Name;
        if (fetching != null) await fetching;
        if (vm.WorkspaceId != workspace || vm.Locked) return;
        if (!vm.State.Branches.Any(b => b.Remote && b.Name == name))
        {
            try { await (fetching = vm.Modify(checkout ? "获取目标远程分支" : "获取远程分支", g => g.Sync(vm.State, remote, "fetch", item.Name))); }
            finally { fetching = null; }
        }
        if (vm.WorkspaceId != workspace || vm.State.Branches.FirstOrDefault(b => b.Remote && b.Name == name) is not { } branch) return;
        if (checkout) await Checkout(branch);
        else await Browse(new(Revision: "refs/remotes/" + name));
    }

    private async Task CreateBranch(string start)
    {
        var name = Field("");
        var checkout = Check("创建后签出新分支", false);
        if (!await Dialog("新建分支", Column(Label("分支名称"), name, checkout), "确定新建")) return;
        await vm.Modify("新建分支", async g =>
        {
            var branch = name.Text!.Trim();
            await g.Run("check-ref-format", "--branch", branch);
            if (checkout.IsChecked == true) RequireSaved();
            return checkout.IsChecked == true ? await g.Run("switch", "-c", branch, start) : await g.Run("branch", "--", branch, start);
        });
    }
    private async Task Checkout(Branch b)
    {
        if (b.Current || vm.Locked) return;
        RequireSaved();
        var repo = vm.State;
        if (b.Remote)
        {
            var tracked = repo.Branches.Where(local => !local.Remote && local.Upstream == b.Name && (!local.InUse || local.Current))
                .OrderByDescending(local => local.Current).FirstOrDefault();
            if (tracked != null) b = tracked;
        }
        if (b.Current) return;
        var remote = repo.Remotes.OrderByDescending(r => r.Name.Length).FirstOrDefault(r => b.Name.StartsWith(r.Name + "/", StringComparison.Ordinal));
        var local = b.Remote ? LocalTrackingName(b, remote) : b.Name;
        var preview = repo.Files.Length == 0 ? await vm.Client().PreviewCheckout(repo, b) :
            await vm.Query("签出分支", "等待选择签出方式", g => g.PreviewCheckout(repo, b), local);
        if (vm.State != repo) return;
        string strategy = "carry";
        if (repo.Files.Length != 0)
        {
            RadioButton Option(string title, string hint) => new() { GroupName = "checkout", Content = Column(Label(title), Label(hint, 12)) };
            var carry = Option($"将更改带入 '{local}'", "签出后，在目标分支继续处理本地更改。");
            carry.IsChecked = true;
            var stash = Option("储藏更改", "签出前储藏更改，之后可从储藏列表重新应用。");
            var discard = Option("放弃更改（强制签出）", "签出后丢弃未提交的更改，包括未跟踪文件。");
            var body = Column(Label($"有 {repo.Files.Length} 个文件尚未提交。"), carry);
            if (preview.Overlaps.Length > 0)
                body.Children.Add(new Expander { IsExpanded = true, Header = $"{preview.Overlaps.Length} 个文件可能发生冲突",
                    Content = new TextBlock { Text = string.Join("\n", preview.Overlaps), TextWrapping = TextWrapping.Wrap } });
            body.Children.AddRange([stash, discard]);
            if (!await Dialog($"签出 '{local}'", body, "确定签出")) return;
            strategy = stash.IsChecked == true ? "stash" : discard.IsChecked == true ? "discard" : "carry";
        }
        await vm.Modify("签出分支", g => g.Checkout(preview, strategy, local));
        await Browse(new());
    }
    private async Task Merge(Branch b)
    {
        var state = vm.State;
        if (await Confirm("合并分支", $"将 {b.Name} 合并到当前分支 {state.Branch}。需要干净的工作区。", "确定合并")) await vm.Modify("合并分支", async g =>
        {
            await g.CheckHead(state);
            if ((await g.Changes()).Length > 0) throw new IOException("需要干净的工作区。");
            return await g.Run("merge", "--no-edit", b.Hash);
        });
    }
    private async Task DeleteRemoteBranch(Branch b)
    {
        var remote = vm.State.Remotes.OrderByDescending(r => r.Name.Length).First(r => b.Name.StartsWith(r.Name + "/"));
        if (await Confirm("删除远程分支", $"将向远程发送删除 {b.Name} 的请求，其他协作者将受到影响。", "确定删除"))
            await vm.Modify("删除远程分支", g => g.PushRef(remote, "refs/heads/" + b.Name[(remote.Name.Length + 1)..], ""));
    }
}
