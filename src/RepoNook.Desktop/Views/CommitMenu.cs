namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private void BuildCommitMenu(ContextMenu menu, Revision commit)
    {
        var repo = vm.State;
        var filter = vm.Filter;
        var details = Item("查看提交详情", () => ShowCommit(commit));
        var compare = Item("比较提交", () => Compare(), vm.Rows.Length >= 2);
        if (filter.Follow)
        {
            menu.ItemsSource = new Control[] { details, Item("比较", () => Compare(true), vm.Rows.Length >= 2), compare };
            return;
        }
        var chosen = History.SelectedItems!.OfType<GraphRow>().Select(row => row.Commit).ToArray();
        bool operating = repo.Operation != "";
        bool canChange = !repo.Detached && repo.Head.Length > 0 && !operating;
        bool other = filter.Revision is { } rev && (rev.StartsWith("refs/heads/") || rev.StartsWith("refs/remotes/"))
            && rev != "refs/heads/" + repo.Branch;
        bool check = canChange && !other;
        bool current = check && repo.Head == commit.Hash;
        bool canSquash = check && chosen.Length >= 2 && repo.Files.Length == 0;
        string target = repo.Head;
        for (int i = 0; canSquash && i < chosen.Length; i++)
        {
            var next = chosen.FirstOrDefault(c => c.Hash == target);
            if (next == null || next.Parents.Length > 1) canSquash = false;
            target = next?.Parents.FirstOrDefault() ?? "";
        }
        var revert = Item("还原", () => EditCommit("revert"), current);
        var reset = new MenuItem { Header = "重置", IsEnabled = current };
        reset.Items.Add(Item("保留更改（--mixed）", () => EditCommit("reset")));
        reset.Items.Add(Item("删除更改（--hard）", () => EditCommit("reset", true)));
        ToolTip.SetTip(reset, "适用于当前本地分支历史中的提交");
        ToolTip.SetTip(revert, "适用于当前本地分支历史中的提交");
        var squash = Item("Squash 提交", Squash, canSquash);
        ToolTip.SetTip(squash, "选择当前本地分支末尾连续的至少两项普通提交，包含 HEAD；工作区需干净。");
        menu.ItemsSource = new Control[]
        {
            Item("签出（分离 HEAD）", () => EditCommit("switch"), !operating), details, compare, new Separator(),
            Item("新建分支", () => CreateBranch(commit.Hash), !operating), Item("新建标签", CreateTag), new Separator(),
            revert, reset, Item("挑拣", () => EditCommit("cherry-pick"), canChange), squash, new Separator(),
            Item("转到子级", () => Navigate(true)), Item("转到父级", () => Navigate(false), commit.Parents.Length > 0),
            new Separator(), Item("刷新", Reload),
            Item((filter.Divergence ? "✓ " : "") + "仅显示传出/传入", () => Browse(new(Divergence: !filter.Divergence)),
                repo.Upstream != "" && !repo.Detached && !other), new Separator(),
            Item("新建工作树", () => CreateWorktree(commit.Hash), !operating)
        };
        if (check && !current) _ = CheckMembership();
        async Task CheckMembership()
        {
            try
            {
                if (await vm.Client().ContainsCommit(repo, commit.Hash) && vm.State == repo && !vm.Locked)
                    revert.IsEnabled = reset.IsEnabled = true;
            }
            catch (Exception e) { vm.Log(e.Message); }
        }
    }
}
