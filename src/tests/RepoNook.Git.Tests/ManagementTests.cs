namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task ReflogIncludesDateActionSubjectAndRespectsSourceAndOffset()
    {
        await Initialize();
        Assert.Empty(await Git.Reflog());
        await Git.Run("commit", "--allow-empty", "-m", "首次");
        await Git.Run("switch", "-c", "topic");
        await Git.Run("commit", "--allow-empty", "-m", "第二次");
        var head = await Git.Reflog();
        Assert.Equal("第二次", head[0].Subject);
        Assert.Contains("commit:", head[0].Action);
        Assert.True(DateTimeOffset.TryParse(head[0].Date, out _));
        Assert.Equal(head.Skip(1), await Git.Reflog(skip: 1));
        Assert.Equal("首次", Assert.Single(await Git.Reflog("main")).Subject);
        Assert.Empty(await Git.Reflog("main", 100));
    }

    [Fact]
    public async Task WorktreeGuardsRecheckStatusLocksAndStaleSet()
    {
        await Seed();
        var head = await Git.Head();
        await Assert.ThrowsAsync<IOException>(() => Git.AddWorktree("topic", "relative", head));
        var root = Path.Combine(directory.FullName, "another tree");
        await Git.AddWorktree("topic", root, head);
        async Task<Core.Models.Worktree> Other() => (await Git.Worktrees()).Single(w => !w.Main);
        var clean = await Other();
        Assert.True(clean.CanRemove && clean.CanOpen);
        var linked = new GitClient(root);
        Assert.True((await linked.Worktrees()).Single(w => !w.Main).Current);
        await Assert.ThrowsAsync<IOException>(() => linked.RemoveWorktree(clean));
        File.WriteAllText(Path.Combine(root, "local"), "new");
        await Assert.ThrowsAsync<IOException>(() => Git.RemoveWorktree(clean));
        var dirty = await Other();
        Assert.False(dirty.CanRemove);
        await Assert.ThrowsAsync<IOException>(() => Git.RemoveWorktree(dirty));
        File.Delete(Path.Combine(root, "local"));
        await Git.Run("worktree", "lock", root);
        Assert.False((await Other()).CanRemove);
        await Git.Run("worktree", "unlock", root);
        Directory.Delete(root, true);
        var stale = await Other();
        Assert.True(stale.Prunable);
        await Assert.ThrowsAsync<IOException>(() => Git.PruneWorktrees([clean.Path, "unknown"]));
        await Git.PruneWorktrees([stale.Path]);
        Assert.True(Assert.Single(await Git.Worktrees()).Current);
        Assert.Equal(head, await Git.Resolve("refs/heads/topic"));
    }

    [Fact]
    public async Task TagListDistinguishesObjectsAndVerifiesOidBeforeDeleteOrPublish()
    {
        await Seed();
        var head = await Git.Head();
        await Git.CreateTag("alpha", "说明\n\n第二段", head);
        await Git.CreateTag("beta", null, head);
        await Git.Run("tag", "--no-sign", "tree", "HEAD^{tree}");
        var tags = await Git.Tags();
        Assert.Equal(["alpha", "beta", "tree"], tags.Select(t => t.Name));
        Assert.Equal("说明\n\n第二段", tags[0].Annotation);
        Assert.True(tags[0].Commit);
        Assert.NotEqual(head, tags[0].Oid);
        Assert.StartsWith(tags[0].Hash, head);
        Assert.Null(tags[1].Annotation);
        Assert.False(tags[2].Commit);
        string destination = Path.Combine(directory.FullName, "local.git");
        await Git.Run("init", "--bare", destination);
        await Git.SaveRemote(null, new("testing", destination, ""));
        var remote = Assert.Single(await Git.Remotes());
        await Git.Run("config", "remote.testing.mirror", "true");
        await Assert.ThrowsAsync<IOException>(() => Git.PublishTag(tags[0], remote));
        await Git.Run("config", "remote.testing.mirror", "false");
        await Git.PublishTag(tags[0], remote);
        var bare = new GitClient(destination);
        Assert.Equal(tags[0], Assert.Single(await bare.Tags()));
        await Git.Run("tag", "--no-sign", "-f", "alpha", head);
        await Assert.ThrowsAsync<IOException>(() => Git.DeleteTag(tags[0]));
        await Assert.ThrowsAsync<IOException>(() => Git.PublishTag(tags[0], remote));
        await Git.DeleteTag(tags[1]);
        Assert.Equal(["alpha", "tree"], (await Git.Tags()).Select(t => t.Name));
    }
}
