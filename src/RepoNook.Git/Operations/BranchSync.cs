using RepoNook.Core.Models;
namespace RepoNook.Git;

public sealed partial class GitClient
{
    private async Task<string> FetchOne(Remote remote, string source, string target)
    {
        if (!source.StartsWith("refs/heads/") || !target.StartsWith("refs/remotes/") ||
            await Optional("symbolic-ref", "-q", target) != "")
            throw new IOException("不能更新此跟踪引用。");
        await Run("check-ref-format", source);
        await Run("check-ref-format", target);
        return (await Execute(["fetch", "--progress", "--no-tags", "--no-prune", "--no-prune-tags",
            "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--", Name(remote.Name),
            $"+{source}:{target}"], url: remote.Fetch, report: true)).Require().Message;
    }

    private async Task<string> FetchNamedBranch(Remote remote, string branch)
    {
        var source = "refs/heads/" + Name(branch);
        var target = $"refs/remotes/{remote.Name}/{branch}";
        var output = await FetchOne(remote, source, target);
        // Single-branch clones have no wildcard mapping. Add only the requested upstream.
        var key = $"remote.{remote.Name}.fetch";
        foreach (var mapping in Lines(await Optional("config", "--get-all", key)))
        {
            var parts = mapping.TrimStart('+').Split(':');
            if (parts.Length != 2) continue;
            if (parts[0] == source && parts[1] == target) return output;
            var rule = parts[0].Split('*');
            if (rule.Length == 2 && source.Length >= rule[0].Length + rule[1].Length &&
                source.StartsWith(rule[0], StringComparison.Ordinal) && source.EndsWith(rule[1], StringComparison.Ordinal) &&
                parts[1].Replace("*", source[rule[0].Length..^rule[1].Length]) == target) return output;
        }
        await Run("config", "--local", "--add", key, $"+{source}:{target}");
        return output;
    }

    public async Task<string> SyncBranch(Repository expected, Branch branch, string action, Remote? pushTo = null)
    {
        var state = await Inspect();
        if (branch.Remote || expected.Path != Root || !expected.Branches.Contains(branch) ||
            !state.Branches.Contains(branch) || state.Operation != "" || !expected.Remotes.SequenceEqual(state.Remotes))
            throw new IOException("分支、上游或仓库状态已改变，请刷新。");
        if (action == "push")
            return await Sync(state, pushTo ?? throw new IOException("请选择推送目标。"), action, branch.Name);
        if (action is not ("fetch" or "pull")) throw new ArgumentException(nameof(action));
        if (action == "pull" && !branch.Current && branch.InUse) throw new IOException("此分支正在其他工作树中使用。");
        var reference = "refs/heads/" + Name(branch.Name);
        var tracking = (await Run("for-each-ref", "--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)", reference)).Split('\0');
        if (tracking.Length != 3 || tracking[0] == "") throw new IOException("请先设置上游。");
        var result = "";
        if (!(action == "pull" && tracking[1] == "." && tracking[0].StartsWith("refs/heads/")))
        {
            var remote = state.Remotes.SingleOrDefault(r => r.Name == tracking[1]) ?? throw new IOException("找不到上游远程库。");
            result = await FetchOne(remote, tracking[2], tracking[0]);
        }
        if (action == "fetch") return result;
        var incoming = await Resolve(tracking[0]);
        var after = await Inspect();
        if (after.Operation != "" || !after.Branches.Any(b => !b.Remote && b.Name == branch.Name && b.Hash == branch.Hash &&
            b.Current == branch.Current && b.InUse == branch.InUse && b.Upstream == branch.Upstream))
            throw new IOException("获取期间分支状态已改变。");
        if (branch.Current) return result + "\n" + await Run("merge", "--ff-only", "--no-autostash", incoming);
        if ((await Execute(["merge-base", "--is-ancestor", incoming, branch.Hash])).Require(1).ExitCode == 0) return result;
        if ((await Execute(["merge-base", "--is-ancestor", branch.Hash, incoming])).Require(1).ExitCode != 0)
            throw new IOException("所选分支已分叉，无法快进。");
        return result + "\n" + await Run("update-ref", "--no-deref", "-m", "pull: fast-forward", reference, incoming, branch.Hash);
    }
}
