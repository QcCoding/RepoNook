using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed record CheckoutPreview(Repository State, Branch Target, Dictionary<string, string> Fingerprints, string Index, string[] Overlaps);

public sealed partial class GitClient
{
    public async Task<CheckoutPreview> PreviewCheckout(Repository repo, Branch target)
    {
        await CheckHead(repo);
        if (repo.Operation != "" || repo.Files.Any(f => f.Conflict)) throw new IOException("请先完成当前 Git 操作。");
        var hashes = new Dictionary<string, string>();
        foreach (var change in repo.Files)
            hashes[change.Path] = await Digest(LocalPath(change.Path), cancel);
        var changed = repo.Head.Length != 0 ? Names(await Run("diff", "--name-only", "-z", repo.Head, target.Hash, "--"))
            : Names(await Run("ls-tree", "-r", "-z", "--name-only", target.Hash));
        return new(repo, target, hashes, await IndexIdentity(), changed.Intersect(hashes.Keys).ToArray());
    }
    public async Task<string> Checkout(CheckoutPreview preview, string strategy, string? localName = null)
    {
        var repo = preview.State;
        var target = preview.Target;
        await CheckHead(repo);
        await CheckPreview(new(Root, preview.Index, repo.Files, preview.Fingerprints));
        string reference = (target.Remote ? "refs/remotes/" : "refs/heads/") + target.Name;
        if (await Resolve(reference) != target.Hash || !(await Changes()).SequenceEqual(repo.Files))
            throw new IOException("目标分支或工作区已变化。");
        string[] args = target.Remote
            ? ["switch", "-c", Name(localName ?? target.Name[(target.Name.IndexOf('/') + 1)..]), "--track", reference]
            : ["switch", "--no-guess", Name(target.Name)];
        if (repo.Files.Length == 0) return (await Execute(args)).Require().Message;
        if (strategy is not ("carry" or "stash" or "discard")) throw new ArgumentException(nameof(strategy));
        if (strategy == "carry")
        {
            var direct = await Execute(args);
            if (direct.ExitCode == 0) return direct.Message;
            await CheckHead(repo);
            await CheckPreview(new(Root, preview.Index, repo.Files, preview.Fingerprints));
        }
        var previous = await Optional("rev-parse", "--verify", "refs/stash");
        await Run("stash", "push", "-u", "-m", "RepoNook 签出 " + target.Name);
        var stash = await Resolve("refs/stash");
        if (stash == previous) throw new IOException("未能储藏当前更改。");
        var switched = await Execute(args);
        if (switched.ExitCode != 0)
        {
            if (await Current() == repo.Branch && await Head() == repo.Head &&
                (await Execute(["stash", "apply", "--index", stash])).ExitCode == 0) await DropTemporary(stash);
            else throw new IOException($"{switched.Message}\n更改保存在储藏 {stash}");
            return switched.Require().Message;
        }
        if (strategy == "stash") return "更改已储藏，已签出 " + target.Name;
        if (strategy == "carry" && (await Execute(["stash", "apply", "--index", stash])).ExitCode != 0)
            throw new IOException("签出成功，带入更改时发生冲突。原储藏已保留 " + stash);
        await DropTemporary(stash);
        return switched.Message;
    }
    private async Task DropTemporary(string hash)
    {
        if (await Optional("rev-parse", "--verify", "refs/stash") == hash) await Run("stash", "drop", "stash@{0}");
    }
    public async Task<bool> IsMerged(Branch b)
    {
        var r = (await Execute(["merge-base", "--is-ancestor", b.Hash, "HEAD"])).Require(1);
        return r.ExitCode == 0;
    }
    public async Task<string> DeleteLocal(Branch b, bool allowUnmerged)
    {
        if (b.Remote || b.InUse || await Resolve("refs/heads/" + b.Name) != b.Hash || (!allowUnmerged && !await IsMerged(b)))
            throw new IOException("无法删除正在使用、已改变或尚未合入的分支。");
        return await Run("branch", "-D", "--", b.Name);
    }
    public async Task<string> Rebase(Repository repo, Branch b)
    {
        await CheckHead(repo);
        if (b.Current || b.Remote || await Resolve("refs/heads/" + b.Name) != b.Hash || (await Changes()).Length != 0)
            throw new IOException("变基要求工作区干净，目标为其他未变化的本地分支。");
        return await Run("rebase", "--no-autostash", "--no-update-refs", "--no-autosquash", "--rebase-merges", b.Hash);
    }
}
