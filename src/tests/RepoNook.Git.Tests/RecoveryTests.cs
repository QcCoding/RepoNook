namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task RecoveryRetriesOnlyUnfinishedPathsAndRejectsExternalWrites()
    {
        await Seed();
        const string added = "untracked file.txt";
        File.WriteAllText(FileName, "edit\n");
        var extra = Git.LocalPath(added);
        File.WriteAllText(extra, "temporary\n");
        var changes = (await Git.Changes()).OrderBy(f => f.Untracked).ToArray();
        var plan = await Git.PreviewDiscard(changes);
        var snapshot = Assert.IsType<Recovery>(await Git.Discard(plan, true));
        Assert.False(File.Exists(extra));
        var original = File.ReadAllText(FileName);
        File.WriteAllText(extra, "external");
        var error = await Assert.ThrowsAsync<IOException>(() => Git.Recover(snapshot));
        Assert.StartsWith("撤销后文件已变化，拒绝覆盖", error.Message);
        Assert.Equal("external", File.ReadAllText(extra));
        Assert.Equal(original, File.ReadAllText(FileName));
        File.Delete(extra);
        if (OperatingSystem.IsWindows())
        {
            using (File.Open(FileName, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                var locked = await Record.ExceptionAsync(() => Git.Recover(snapshot));
                Assert.True(locked is IOException or UnauthorizedAccessException);
            }
            Assert.Equal("temporary\n", File.ReadAllText(extra));
            Assert.Equal(original, File.ReadAllText(FileName));
            Assert.Equal(Name, Assert.Single(snapshot.Files.Keys));
            Assert.Empty(directory.EnumerateFiles(".reponook-*"));
            File.WriteAllText(extra, "changed after first attempt");
        }
        await Git.Recover(snapshot);
        Assert.Empty(snapshot.Files);
        Assert.Equal("edit\n", File.ReadAllText(FileName));
        Assert.Equal(OperatingSystem.IsWindows() ? "changed after first attempt" : "temporary\n", File.ReadAllText(extra));
        Assert.Equal("", await Git.Run("diff", "--cached"));
    }

    [Fact]
    public async Task DiscardChecksOnlyTheSelectedPathsAndRecoveryRequiresTheOriginalIndex()
    {
        await Seed();
        File.WriteAllText(FileName, "selected");
        var plan = await Git.PreviewDiscard(await Git.Changes());
        var unrelated = Git.LocalPath("unrelated.txt");
        File.WriteAllText(unrelated, "not selected");
        await Git.Stage(["unrelated.txt"]);
        var snapshot = Assert.IsType<Recovery>(await Git.Discard(plan, true));
        Assert.Equal("not selected", await Git.Run("show", ":unrelated.txt"));
        await Git.Stage(["unrelated.txt"], true);
        var error = await Assert.ThrowsAsync<IOException>(() => Git.Recover(snapshot));
        Assert.Equal("分支、HEAD 或暂存区已变化，未恢复", error.Message);
        Assert.NotEqual("selected", File.ReadAllText(FileName));
        await Git.Stage(["unrelated.txt"]);
        await Git.Recover(snapshot);
        Assert.Equal("selected", File.ReadAllText(FileName));
    }

    [Fact]
    public async Task ResetGuardsBranchChangedContentsAndPreservesReflogRecovery()
    {
        await Seed();
        var first = (await Git.History(new())).Single();
        File.WriteAllText(FileName, "second\n");
        await Git.Commit(await Git.Inspect(), "second", false, false);
        var second = (await Git.History(new())).First();
        var parent = Assert.Single(await Git.Related(second, false));
        Assert.Equal(first.Hash, parent.Hash);
        Assert.Equal(second.Hash, Assert.Single(await Git.Related(first, true)).Hash);
        File.WriteAllText(FileName, "pending\n");
        var repo = await Git.Inspect();
        var stale = await Git.PreviewHardReset(repo);
        File.WriteAllText(FileName, "later\n");
        await Assert.ThrowsAsync<IOException>(() => Git.Reset(repo, first.Hash, stale));
        Assert.Equal("later\n", File.ReadAllText(FileName));
        await Git.Run("switch", "-c", "same-tip");
        await Assert.ThrowsAsync<IOException>(() => Git.Reset(repo, first.Hash));
        await Git.Run("switch", "main");
        await Git.Reset(repo, first.Hash, await Git.PreviewHardReset(repo));
        Assert.Equal(first.Hash, await Git.Head());
        Assert.StartsWith("one\n", File.ReadAllText(FileName));
        var entry = (await Git.Reflog("refs/heads/main")).First(e => e.Hash == second.Hash);
        await Git.Run("branch", "recovered", entry.Hash);
        Assert.Equal(second.Hash, await Git.Resolve("recovered"));
        Assert.Equal(first.Hash, await Git.Head());
    }

    [Fact]
    public async Task FailedPopKeepsConflictAndOriginalStash()
    {
        await Seed();
        File.WriteAllText(FileName, "stored\n");
        await Git.Stash("changes");
        var item = Assert.Single((await Git.Inspect()).Stashes);
        File.WriteAllText(FileName, "edit\n");
        await Git.Commit(await Git.Inspect(), "other", false, false);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Git.ChangeStash(item, "pop"));
        var result = await Git.Inspect();
        Assert.True(Assert.Single(result.Files).Conflict);
        Assert.Equal(item.Hash, Assert.Single(result.Stashes).Hash);
    }

    [Fact]
    public async Task AbortAndContinueCherryPickAndRevert()
    {
        await Seed();
        await Git.Run("switch", "-c", "topic");
        File.WriteAllText(FileName, "topic\n");
        await Git.Commit(await Git.Inspect(), "topic", false, false);
        await Git.Run("switch", "main");
        File.WriteAllText(FileName, "main\n");
        await Git.Commit(await Git.Inspect(), "main", false, false);
        foreach (var op in new[] { "cherry-pick", "revert" })
        {
            var original = await Git.Head();
            await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Run(op, "topic"));
            Assert.Equal(op, (await Git.Inspect()).Operation);
            await Git.Run(op, "--abort");
            Assert.Equal(original, await Git.Head());
            await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Run(op, "topic"));
            var conflict = await Git.ReadConflict(Name);
            await Git.AcceptConflict(conflict, $"resolved for {op}\n", true);
            await Git.Run(op, "--continue");
            Assert.Empty((await Git.Inspect()).Operation);
            Assert.Empty(await Git.Changes());
        }
    }
}
