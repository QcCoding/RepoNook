using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed record PushPreview(Repository State, Remote Remote, string Expected);

public sealed partial class GitClient
{
    public async Task<string> Clone(string url, string destination)
    {
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(destination) || url.Contains("::"))
            throw new IOException("请输入有效的远程地址和目标目录");
        return (await Execute(["clone", "--progress", "--", Name(url), destination], url: url, report: true)).Require().Message;
    }

    public async Task<string> Sync(Repository state, Remote remote, string action, string? branch = null)
    {
        await CheckHead(state);
        var name = Name(remote.Name);
        if (!state.Remotes.Contains(remote) || !(await Remotes()).SequenceEqual(state.Remotes)) throw new IOException("远程库地址已变化，请刷新。");
        if (action == "fetch" && branch == null)
        {
            var messages = new List<string>();
            foreach (var r in state.Remotes)
            {
                var result = await Execute(["fetch", "--progress", "--prune", "--", Name(r.Name)], url: r.Fetch, report: true);
                if (result.ExitCode != 0 && Lines(result.Error).Any(line =>
                    line.StartsWith("error: could not delete reference", StringComparison.Ordinal) &&
                    line.Contains("cannot lock ref 'refs/remotes/") && line.Contains(".lock': File exists.")))
                {
                    var first = result.Message;
                    result = await Execute(["fetch", "--progress", "--no-prune", "--", r.Name], url: r.Fetch, report: true);
                    if (result.ExitCode != 0) throw new IOException(Redact($"{first}\n跳过清理后的获取仍失败\n{result.Message}"));
                    messages.Add($"警告：远程 {r.Name} 部分失效引用因锁冲突未清理，已跳过清理重新获取。\n{first}");
                }
                messages.Add(result.Require().Message);
            }
            return string.Join("\n", messages);
        }
        if (action == "fetch" && branch != null)
            return await FetchNamedBranch(remote, branch);
        var local = Name(branch ?? state.Branch);
        var upstream = await Optional("config", "--get", $"branch.{local}.remote");
        var merge = await Optional("config", "--get", $"branch.{local}.merge");
        if (action == "pull")
        {
            if (upstream == "" || merge == "") throw new IOException("请先为当前分支设置上游。");
            var source = state.Remotes.FirstOrDefault(r => r.Name == upstream);
            if (branch != null && local != state.Branch) throw new IOException("请先切换到要拉取的分支。");
            return (await Execute(["pull", "--ff-only", "--progress"], url: source?.Fetch, report: true)).Require().Message;
        }
        if (action != "push") throw new ArgumentException(nameof(action));
        if (branch != null && !state.Branches.Any(b => !b.Remote && b.Name == branch))
            throw new IOException("本地分支已不存在。");
        await CheckPushUrl(remote);
        string target = upstream == name && merge.StartsWith("refs/heads/") ? merge : "refs/heads/" + local;
        await Run("check-ref-format", target);
        List<string> push = ["push", "--progress"];
        if (branch != null) push.AddRange(["--no-follow-tags", "--no-recurse-submodules"]);
        if (upstream == "" || merge == "") push.Add("--set-upstream");
        string from = branch == null ? "HEAD" : "refs/heads/" + local;
        return (await Execute([.. push, "--", name, $"{from}:{target}"], url: remote.Push, report: true)).Require().Message;
    }

    private async Task CheckPushUrl(Remote remote)
    {
        if (await Run("remote", "get-url", "--push", "--all", Name(remote.Name)) != remote.Push ||
            await Optional("config", "--bool", "--get", $"remote.{remote.Name}.mirror") == "true")
            throw new IOException("无法安全推送，请检查远程库的推送地址与镜像设置。");
    }

    public async Task<RefItem[]> RemoteRefs(Remote remote, string? branch = null)
    {
        var r = (await Execute(["ls-remote","--heads",Name(remote.Name),.. (branch == null ? Array.Empty<string>()
            : new[]{"refs/heads/"+Name(branch)})], url: remote.Fetch, report: true)).Require();
        return Lines(r.Text).Select(x => x.Split('\t')).Where(a => a.Length == 2 && a[1].StartsWith("refs/heads/"))
            .Select(a => new RefItem(a[1][11..], a[0], a[0][..8])).ToArray();
    }
    public async Task<PushPreview> PreviewPush(Repository repo, Remote remote)
    {
        await CheckHead(repo);
        if (repo.Detached || repo.Head == "" || remote.Fetch != remote.Push ||
            await Run("remote", "get-url", "--all", Name(remote.Name)) != remote.Fetch ||
            await Run("remote", "get-url", "--push", "--all", remote.Name) != remote.Fetch ||
            await Optional("config", "--bool", "--get", $"remote.{remote.Name}.mirror") == "true")
            throw new IOException("受保护推送需要已提交的本地分支及唯一且相同的收发地址。");
        var result = (await RemoteRefs(remote, repo.Branch)).SingleOrDefault(b => b.Name == repo.Branch)
            ?? throw new IOException("远程没有同名分支。");
        return new(repo, remote, result.Hash);
    }
    public async Task<string> PushWithLease(PushPreview preview, string typed)
    {
        var repo = preview.State;
        if (typed != repo.Branch || (await PreviewPush(repo, preview.Remote)).Expected != preview.Expected)
            throw new IOException("分支名不匹配或远程分支已变化。");
        var target = "refs/heads/" + repo.Branch;
        return (await Execute(["-c","push.followTags=false","push","--progress","--no-follow-tags","--recurse-submodules=no",
            $"--force-with-lease={target}:{preview.Expected}",preview.Remote.Name,$"{repo.Head}:{target}"],
            url: preview.Remote.Push, report: true)).Require().Message;
    }

    public async Task<string> SaveRemote(Remote? old, Remote remote)
    {
        Name(remote.Name);
        Name(remote.Fetch);
        await Run("check-ref-format", "refs/remotes/" + remote.Name + "/HEAD");
        if (remote.Name == "." || remote.Name.Any(char.IsWhiteSpace)) throw new ArgumentException("无效的远程库名称。");
        ValidateAddress(remote.Fetch);
        if (remote.Push != "") ValidateAddress(remote.Push);
        var order = (await OrderedRemoteNames()).ToList();
        if (old?.Name != remote.Name && order.Contains(remote.Name)) throw new IOException("远程名称已存在");
        if (old == null) await Run("remote", "add", "--", remote.Name, remote.Fetch);
        else
        {
            if (!(await Remotes()).Contains(old)) throw new IOException("远程库已改变。");
            if (old.Name != remote.Name) await Run("remote", "rename", Name(old.Name), remote.Name);
            await Run("config", "--local", "--replace-all", $"remote.{remote.Name}.url", remote.Fetch);
        }
        var key = $"remote.{remote.Name}.pushurl";
        if (remote.Push != "") await Run("config", "--local", "--replace-all", key, remote.Push);
        else (await Execute(["config", "--local", "--unset-all", key])).Require(5);
        if (old == null) order.Add(remote.Name);
        else order[order.IndexOf(old.Name)] = remote.Name;
        await SaveOrder(order);
        return "远程库配置已保存";
    }
    public async Task<string> PushRef(Remote remote, string reference, string hash)
    {
        await CheckPushUrl(remote);
        if (!reference.StartsWith("refs/heads/") && !reference.StartsWith("refs/tags/")) throw new ArgumentException(nameof(reference));
        if (hash != "" && await Run("rev-parse", "--verify", reference) != hash) throw new IOException("引用已变化。");
        return (await Execute(["push", "--progress", "--no-follow-tags", "--no-recurse-submodules", "--", Name(remote.Name), hash + ":" + reference], url: remote.Push, report: true)).Require().Message;
    }
}
