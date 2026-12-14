using RepoNook.Core.Models;

namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    private async Task<(GitClient, Remote)> MakeSource(bool single = false)
    {
        await Seed();
        var path = Path.Combine(directory.FullName, ".git", "source");
        await Git.Run("clone", "--no-local", directory.FullName, path);
        var source = new GitClient(path);
        await source.Run("config", "user.name", "Source");
        await source.Run("config", "user.email", "test@example.invalid");
        await source.Run("config", "commit.gpgSign", "false");
        await source.Run("config", "core.hooksPath", Path.Combine(path, "no-hooks"));
        await Git.Run("remote", "add", "origin", path);
        if (single) await Git.Run("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
        await Git.Run("fetch", "origin");
        return (source, Assert.Single(await Git.Remotes()));
    }

    [Fact]
    public async Task PreserveRemoteOrderRejectInvalidUrlsAndShareWorktreeCredentialScope()
    {
        await Seed();
        await Git.SaveRemote(null, new("z", "https://example.invalid/z", ""));
        await Git.SaveRemote(null, new("a", "https://example.invalid/a", ""));
        var names = await Git.Remotes();
        Assert.Equal(["z", "a"], names.Select(r => r.Name));
        await Git.SaveRemote(names[0], new("upstream", names[0].Fetch, "git@example.invalid:team.git"));
        names = await Git.Remotes();
        Assert.Equal(["upstream", "a"], names.Select(r => r.Name));
        await Assert.ThrowsAsync<ArgumentException>(() => Git.SaveRemote(null, new("blocked", "https://test:token@example.invalid/repo", "")));
        await Assert.ThrowsAsync<ArgumentException>(() => Git.SaveRemote(null, new("blocked", "bad://host/repo", "")));
        var linked = Git.LocalPath("worktree");
        await Git.Run("worktree", "add", "-b", "linked", linked);
        var common = await Git.CredentialScope();
        Assert.Equal(common, await new GitClient(linked).CredentialScope());
        if (OperatingSystem.IsWindows()) Assert.Equal(@"\\?\" + Path.Combine(directory.FullName, ".git"), common);
        await Git.RemoveRemote(names[0]);
        Assert.Equal(names[1], Assert.Single(await Git.Remotes()));
    }

    [Fact]
    public async Task ScopedFetchPullPushPreserveHeadAndUnrelatedRefs()
    {
        var (source, remote) = await MakeSource();
        var before = await Git.Head();
        await source.Run("switch", "-c", "shared/topic");
        await source.Run("branch", "other");
        await Git.Run("fetch", "origin");
        await Git.Run("branch", "--track", "local/topic", "origin/shared/topic");
        var fetchFile = Path.Combine(directory.FullName, ".git", "FETCH_HEAD");
        var saved = File.ReadAllBytes(fetchFile);
        await source.Run("commit", "--allow-empty", "-m", "incoming");
        var incoming = await source.Head();
        await source.Run("branch", "-f", "other", incoming);
        var repo = await Git.Inspect();
        Branch Topic(Repository r) => r.Branches.Single(b => b.Name == "local/topic");
        await Git.SyncBranch(repo, Topic(repo), "fetch");
        Assert.Equal(incoming, await Git.Resolve("origin/shared/topic"));
        Assert.Equal(before, await Git.Resolve("origin/other"));
        Assert.Equal(before, await Git.Resolve("local/topic"));
        Assert.Equal(saved, File.ReadAllBytes(fetchFile));
        repo = await Git.Inspect();
        await Git.SyncBranch(repo, Topic(repo), "pull");
        Assert.Equal(incoming, await Git.Resolve("local/topic"));
        Assert.Equal(before, await Git.Head());
        var worktree = Path.Combine(directory.FullName, ".git", "linked");
        await Git.Run("worktree", "add", worktree, "local/topic");
        repo = await Git.Inspect();
        await Assert.ThrowsAsync<IOException>(() => Git.SyncBranch(repo, Topic(repo), "pull"));
        await Git.Run("worktree", "remove", worktree);
        await Git.Run("branch", "publish", incoming);
        repo = await Git.Inspect();
        await Git.SyncBranch(repo, repo.Branches.Single(b => b.Name == "publish"), "push", remote);
        Assert.Equal(incoming, await source.Resolve("publish"));
        Assert.Equal(before, await source.Resolve("main"));
        Assert.Equal("refs/heads/publish", await Git.Run("config", "branch.publish.merge"));
        await Git.Run("commit", "--allow-empty", "-m", "local");
        await Git.Run("branch", "-f", "local/topic", "HEAD");
        repo = await Git.Inspect();
        await Assert.ThrowsAsync<IOException>(() => Git.SyncBranch(repo, Topic(repo), "pull"));
        Assert.Equal(repo.Head, await Git.Resolve("local/topic"));
    }

    [Fact]
    public async Task SingleBranchMappingAddsOnlyRequestedBranch()
    {
        var (source, remote) = await MakeSource(true);
        await source.Run("branch", "other");
        await source.Run("branch", "selected");
        Assert.Contains(await Git.RemoteRefs(remote), r => r.Name == "selected");
        await Git.Sync(await Git.Inspect(), remote, "fetch", "selected");
        var repo = await Git.Inspect();
        var selected = repo.Branches.Single(b => b.Name == "origin/selected");
        Assert.DoesNotContain(repo.Branches, b => b.Name == "origin/other");
        await Git.Checkout(await Git.PreviewCheckout(repo, selected), "carry");
        Assert.Equal("origin/selected", (await Git.Inspect()).Upstream);
    }

    [Fact]
    public async Task FetchKeepsStaleLockButFailsOnActiveLock()
    {
        var (source, remote) = await MakeSource();
        await source.Run("branch", "gone");
        await Git.Run("fetch", "origin");
        await Git.Run("config", "fetch.prune", "true");
        await source.Run("branch", "-d", "gone");
        var locks = Path.Combine(directory.FullName, ".git", "refs", "remotes", "origin");
        var stale = Path.Combine(locks, "gone.lock");
        File.WriteAllText(stale, "keep");
        await source.Run("commit", "--allow-empty", "-m", "incoming");
        var result = await Git.Sync(await Git.Inspect(), remote, "fetch");
        Assert.Contains("未清理", result);
        Assert.Equal("keep", File.ReadAllText(stale));
        Assert.Equal(await source.Head(), await Git.Resolve("origin/main"));
        File.Delete(stale);
        File.WriteAllText(Path.Combine(locks, "main.lock"), "valid lock");
        await source.Run("commit", "--allow-empty", "-m", "again");
        var repo = await Git.Inspect();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Sync(repo, remote, "fetch"));
        Assert.DoesNotContain("未清理", ex.Message);
        Assert.NotEqual(await source.Head(), await Git.Resolve("origin/main"));
    }
}
