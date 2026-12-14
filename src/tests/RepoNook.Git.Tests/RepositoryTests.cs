using RepoNook.Core.Models;

namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests : IDisposable
{
    private readonly DirectoryInfo directory = Directory.CreateTempSubdirectory("RepoNook.Tests-");
    private GitClient Git => new(directory.FullName);
    private string FileName => Path.Combine(directory.FullName, "测试 [a].txt");
    private const string Name = "测试 [a].txt";

    private async Task Initialize()
    {
        await Git.Run("init", "-b", "main");
        await Git.Run("config", "user.name", "Test");
        await Git.Run("config", "user.email", "test@example.invalid");
        await Git.Run("config", "commit.gpgSign", "false");
        await Git.Run("config", "core.autocrlf", "false");
        await Git.Run("config", "core.hooksPath", Path.Combine(directory.FullName, "no-hooks"));
    }

    private async Task Seed()
    {
        await Initialize();
        await File.WriteAllTextAsync(FileName, "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
        await Git.Commit(await Git.Inspect(), "初始提交", false, false);
    }

    [Fact]
    public async Task EmptyRepoStageUnstageCommitAmend()
    {
        await Initialize();
        var client = Git;
        Assert.Empty(await client.History(new()));
        await File.WriteAllTextAsync(FileName, "before\n");
        var repo = await client.Inspect();
        var file = Assert.Single(repo.Files);
        Assert.True(file.Untracked);
        Assert.Contains("+before", (await client.Diff(file)).Text);
        await client.Stage([Name]);
        Assert.True(Assert.Single(await client.Changes()).Staged);
        await client.Stage([Name], true);
        Assert.True(Assert.Single(await client.Changes()).Untracked);
        await client.Commit(repo, "首次", false, false);
        var saved = await client.Inspect();
        Assert.Equal("main", saved.Branch);
        Assert.True(Assert.Single(saved.Branches).Current);
        await client.Commit(saved, "修正", true, true);
        var commit = Assert.Single(await client.History(new("修正")));
        Assert.Equal(Name, Assert.Single(await client.CommitFiles(commit)).Path);
        Assert.Empty(await client.History(new("首次")));
        Assert.Contains(Name, await client.DirectoryFiles());
        Assert.Single(await client.Worktrees());
    }

    [Fact]
    public async Task PartialStageAndRejectStalePatch()
    {
        await Seed();
        var text = (await File.ReadAllTextAsync(FileName)).Replace("one", "ONE").Replace("ten", "TEN");
        await File.WriteAllTextAsync(FileName, text);
        var file = Assert.Single(await Git.Changes());
        var patch = await Git.Diff(file);
        Assert.Equal(2, patch.Hunks.Length);
        await Git.ApplyHunk(file, patch, 1, "stage");
        await Assert.ThrowsAsync<IOException>(() => Git.ApplyHunk(file, patch, 0, "discard"));
        Assert.Contains("+TEN", await Git.Run("diff", "--cached"));
        Assert.Contains("+ONE", await Git.Run("diff"));
        await Git.Commit(await Git.Inspect(), "partial", false, false);
        Assert.Contains("+ONE", await Git.Run("diff"));
    }

    [Fact]
    public async Task StaleScopeAndUndoAreChecked()
    {
        await Seed();
        var content = await Git.ReadFile(Name);
        await Git.SaveFile(Name, content, "changed");
        await Assert.ThrowsAsync<IOException>(() => Git.SaveFile(Name, content, "clobber"));
        var repo = await Git.Inspect();
        var plan = await Git.PreviewDiscard(repo.Files);
        await File.WriteAllTextAsync(Path.Combine(directory.FullName, "new"), "new");
        await Assert.ThrowsAsync<IOException>(() => Git.Commit(repo, "unexpected scope", false, false));
        var snapshot = await Git.Discard(plan, true);
        Assert.Equal(content.Text, await File.ReadAllTextAsync(FileName));
        await Git.Recover(snapshot!);
        Assert.Equal("changed", await File.ReadAllTextAsync(FileName));
        await File.WriteAllTextAsync(FileName, "external");
        await Assert.ThrowsAsync<IOException>(() => Git.Recover(snapshot!));
        Assert.Equal("external", await File.ReadAllTextAsync(FileName));
    }

    [Fact]
    public async Task FailedAndCancelledAddsKeepIndex()
    {
        await Seed();
        await File.AppendAllTextAsync(FileName, "more");
        await Git.Stage([Name]);
        var before = await Git.Run("ls-files", "-s");
        await Assert.ThrowsAnyAsync<Exception>(() => Git.Stage([Name, "missing.txt"]));
        var cancel = new CancellationTokenSource();
        var large = Path.Combine(directory.FullName, "large");
        using (var f = File.Create(large)) f.SetLength(64L * 1024 * 1024);
        var client = new GitClient(directory.FullName, cancellation: cancel.Token, progress: _ => cancel.Cancel());
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.Stage(["large"]));
        Assert.False(File.Exists(Path.Combine(directory.FullName, ".git", "index.lock")));
        Assert.Equal(before, await Git.Run("ls-files", "-s"));
    }

    [Theory]
    [InlineData("../outside")]
    [InlineData("sub/../config")]
    [InlineData(".Git/config")]
    [InlineData("c:/unsafe")]
    public void RejectUnsafePath(string name) => Assert.Throws<ArgumentException>(() => Git.LocalPath(name));

    [Fact]
    public void ParseRenames()
    {
        var a = Porcelain.Changes("RM new file\0old file\0UU merge\0?? 新建\0");
        Assert.Equal("old file", a[0].Original);
        Assert.True(a[0].Staged && a[0].Unstaged && a[1].Conflict && a[2].Untracked);
    }

    [Fact]
    public async Task BranchStashAndWorktree()
    {
        await Seed();
        await Git.Run("branch", "test");
        await File.AppendAllTextAsync(FileName, "changed\n");
        var repo = await Git.Inspect();
        var preview = await Git.PreviewCheckout(repo, repo.Branches.Single(b => b.Name == "test"));
        await Git.Checkout(preview, "stash");
        var after = await Git.Inspect();
        Assert.Equal("test", after.Branch);
        Assert.Empty(after.Files);
        await Git.ChangeStash(Assert.Single(after.Stashes), "pop");
        Assert.Single(await Git.Changes());
        await Git.Stash("subset", [Name]);
        Assert.Empty(await Git.Changes());
        await Git.Run("worktree", "add", Path.Combine(directory.FullName, "test-tree"), "main");
        var linked = (await Git.Worktrees()).Single(w => !w.Main);
        await Git.RemoveWorktree(linked);
        Assert.Single(await Git.Worktrees());
    }
    [Fact]
    public async Task RejectStaleLeaseWithLocalRemote()
    {
        await Seed();
        var bare = Path.Combine(directory.FullName, ".git", "test-remote.git");
        await Git.Run("init", "--bare", bare);
        await Git.SaveRemote(null, new Remote("origin", bare, ""));
        var state = await Git.Inspect();
        var remote = Assert.Single(state.Remotes);
        await Git.Sync(state, remote, "push");
        var first = await Git.PreviewPush(state, remote);
        await File.AppendAllTextAsync(FileName, "after");
        await Git.Commit(await Git.Inspect(), "after", false, false);
        state = await Git.Inspect();
        var next = await Git.PreviewPush(state, remote);
        Assert.Equal(first.Expected, next.Expected);
        await Git.PushWithLease(next, "main");
        await Assert.ThrowsAsync<IOException>(() => Git.PushWithLease(next, "main"));
    }
    [Fact]
    public async Task PartialActionsSplitSingleContextAndMissingNewline()
    {
        await Initialize();
        await File.WriteAllTextAsync(FileName, "A\r\nB\r\nC\r\nD");
        await Git.Commit(await Git.Inspect(), "start", false, false);
        await File.WriteAllTextAsync(FileName, "A\r\nX\r\nY\r\nC\r\nE");
        async Task Apply(string action, int index)
        {
            var file = Assert.Single(await Git.Changes());
            var diff = await Git.Diff(file, action == "unstage");
            await Git.ApplyHunk(file, diff, index, action);
        }
        await Apply("stage", 1);
        Assert.Equal("A\r\nB\r\nC\r\nE", await Git.Run("show", ":" + Name));
        await Apply("stage", 0);
        await Apply("unstage", 0);
        Assert.Equal("A\r\nB\r\nC\r\nE", await Git.Run("show", ":" + Name));
        await Apply("discard", 0);
        Assert.Equal("A\r\nB\r\nC\r\nE", await File.ReadAllTextAsync(FileName));
    }

    [Fact]
    public async Task MergeConflictRequiresFreshWorktree()
    {
        await Seed();
        await Git.Run("switch", "-c", "topic");
        await File.WriteAllTextAsync(FileName, "theirs\n");
        await Git.Commit(await Git.Inspect(), "topic", false, false);
        await Git.Run("switch", "main");
        await File.WriteAllTextAsync(FileName, "ours\n");
        await Git.Commit(await Git.Inspect(), "main", false, false);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Run("merge", "topic"));
        Assert.Equal("merge", (await Git.Inspect()).Operation);
        var state = await Git.ReadConflict(Name);
        Assert.Contains(state.Merge.Parts, p => p.Theirs == "theirs\n" && p.Ours == "ours\n");
        await File.AppendAllTextAsync(FileName, "edit");
        await Assert.ThrowsAsync<IOException>(() => Git.AcceptConflict(state, state.Ours, true));
        state = await Git.ReadConflict(Name);
        await Git.AcceptConflict(state, "resolved\n", true);
        Assert.False(Assert.Single(await Git.Changes()).Conflict);
        await Git.Run("merge", "--continue");
        Assert.Equal(2, (await Git.History(new()))[0].Parents.Length);
    }

    [Fact]
    public async Task NewAndDeletedPathsRoundTrip()
    {
        await Initialize();
        await File.WriteAllTextAsync(FileName, "one\n");
        async Task Apply(string action)
        {
            var file = Assert.Single(await Git.Changes());
            await Git.ApplyHunk(file, await Git.Diff(file, action == "unstage"), 0, action);
        }
        await Apply("stage");
        await Apply("unstage");
        Assert.True(Assert.Single(await Git.Changes()).Untracked);
        await Git.Commit(await Git.Inspect(), "base", false, false);
        File.Delete(FileName);
        await Apply("stage");
        await Apply("unstage");
        await Apply("discard");
        Assert.Equal("one\n", await File.ReadAllTextAsync(FileName));
    }
    [Fact]
    public async Task SquashRejectsNonContiguousAndRollsBackFailedHook()
    {
        await Seed();
        var root = await Git.Head();
        for (int i = 0; i < 2; i++)
        {
            await File.AppendAllTextAsync(FileName, $"{i}\n");
            await Git.Commit(await Git.Inspect(), "change " + i, false, false);
        }
        var state = await Git.Inspect();
        await Assert.ThrowsAsync<IOException>(() => Git.Squash(state, [root, state.Head], "bad"));
        var commits = (await Git.History(new())).Select(c => c.Hash).ToArray();
        var folder = Path.Combine(directory.FullName, ".git", "tests-hooks");
        Directory.CreateDirectory(folder);
        var hook = Path.Combine(folder, "pre-commit");
        await File.WriteAllTextAsync(hook, "#!/bin/sh\nexit 1\n");
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(hook, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        await Git.Run("config", "core.hooksPath", folder);
        await Assert.ThrowsAnyAsync<Exception>(() => Git.Squash(state, commits, "reject"));
        Assert.Equal(state.Head, await Git.Head());
        Assert.Empty(await Git.Changes());
        File.Delete(hook);
        await Git.Squash(state, commits, "squashed");
        Assert.Equal("squashed", Assert.Single(await Git.History(new())).Subject);
        Assert.Empty(await Git.Changes());
    }
    [Fact]
    public async Task SyncKeepsUpstreamAndRejectsAmbiguousPush()
    {
        await Seed();
        var git = Git;
        foreach (string id in new[] { "first", "second" })
        {
            var bare = Path.Combine(directory.FullName, ".git", id + ".git");
            await git.Run("init", "--bare", bare);
            await git.SaveRemote(null, new(id, bare, ""));
            var state = await git.Inspect();
            await git.Sync(state, state.Remotes.First(r => r.Name == id), "push");
        }
        var repo = await git.Inspect();
        Assert.Equal("first/main", repo.Upstream);
        await git.Sync(repo, repo.Remotes.Last(), "pull");
        await git.Sync(repo, repo.Remotes.First(), "fetch");
        await git.Run("config", "--add", "remote.second.pushurl", repo.Remotes.Last().Push);
        await git.Run("config", "--add", "remote.second.pushurl", repo.Remotes.First().Push);
        await Assert.ThrowsAsync<IOException>(() => git.Sync(repo, repo.Remotes.Last(), "push"));
    }
    [Fact]
    public async Task IgnoreRequiresConsistentIndexAndPreservesFiles()
    {
        await Seed();
        var path = Path.Combine(directory.FullName, ".gitignore");
        var plan = await Git.PreviewIgnore(Name);
        await File.AppendAllTextAsync(FileName, "staged");
        await Git.Stage([Name]);
        await Assert.ThrowsAsync<IOException>(() => Git.Ignore(plan));
        await File.AppendAllTextAsync(FileName, "more");
        plan = await Git.PreviewIgnore(Name);
        await Assert.ThrowsAnyAsync<Exception>(() => Git.Ignore(plan));
        Assert.False(File.Exists(path));
        await Git.Stage([Name], true);
        await Git.Ignore(await Git.PreviewIgnore(Name));
        Assert.Contains(Name, await Git.Ignored([Name]));
        Assert.EndsWith("stagedmore", await File.ReadAllTextAsync(FileName));
        Assert.DoesNotContain(Name, await Git.DirectoryFiles());
    }

    [Fact]
    public async Task LargeFileAndFilteredTextUseIndependentSettings()
    {
        await Initialize();
        var path = Path.Combine(directory.FullName, "large.bin");
        var seed = new Random(921);
        var bytes = new byte[1048576];
        await using (var f = File.Create(path))
        {
            for (int i = 0; i < 64; i++)
            {
                seed.NextBytes(bytes);
                await f.WriteAsync(bytes);
            }
        }
        await File.WriteAllTextAsync(Path.Combine(directory.FullName, ".gitattributes"), "*.txt text eol=lf\n");
        await File.WriteAllTextAsync(FileName, "first\r\nsecond\r\n");
        var progress = new List<string>();
        await new GitClient(directory.FullName, progress: progress.Add).Stage([Name, "large.bin"]);
        Assert.Contains(progress, s => s.Contains("64 MiB"));
        Assert.Equal("67108864", await Git.Run("cat-file", "-s", ":large.bin"));
        Assert.Equal("first\nsecond", await Git.Run("show", ":" + Name));
    }

    [Fact]
    public async Task FailedHooksDoNotStageOrCommitFiles()
    {
        await Seed();
        var original = await Git.Head();
        var path = Path.Combine(directory.FullName, ".git", "test-hooks");
        Directory.CreateDirectory(path);
        await Git.Run("config", "core.hooksPath", path);
        var hook = Path.Combine(path, "pre-commit");
        await File.WriteAllTextAsync(hook, "#!/bin/sh\nexit 11\n");
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(hook, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        await File.AppendAllTextAsync(FileName, "uncommitted");
        var state = await Git.Inspect();
        await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Commit(state, "test", false, false));
        Assert.Equal(original, await Git.Head());
        Assert.False(Assert.Single(await Git.Changes()).Staged);
    }

    [Fact]
    public async Task LiveAnnotationsTraceRenameAndNeverWriteDraft()
    {
        await Seed();
        var first = await Git.Head();
        const string renamed = "new.txt";
        await Git.Run("mv", "--", Name, renamed);
        await Git.Commit(await Git.Inspect(), "move", false, true);
        var file = await Git.ReadFile(renamed);
        var lines = await Git.Annotations(renamed, "local\n" + file.Text);
        Assert.True(lines[0].Local);
        Assert.Equal(first, lines[1].Hash);
        Assert.Equal(Name, lines[1].OriginPath);
        Assert.Equal(1, lines[1].OriginLine);
        Assert.Equal("初始提交", (await Git.LineHistory(lines[1])).Entries[0].Message);
        Assert.Equal(file, await Git.ReadFile(renamed));
        var old = await Git.Annotations(Name, revision: first);
        Assert.Equal("one", old[0].Content);
        Assert.Empty(await Git.Changes());
    }
    [Fact]
    public async Task CheckoutCarriesOrRejectsStaleStateAndRetainsSafetyStash()
    {
        await Seed();
        await Git.Run("switch", "-c", "feature");
        await File.WriteAllTextAsync(FileName, "on feature\n");
        await Git.Commit(await Git.Inspect(), "change", false, false);
        await Git.Run("switch", "main");
        await File.WriteAllTextAsync(FileName, "local\n");
        var state = await Git.Inspect();
        var branch = state.Branches.Single(b => b.Name == "feature");
        var plan = await Git.PreviewCheckout(state, branch);
        Assert.Contains(Name, plan.Overlaps);
        await File.WriteAllTextAsync(FileName, "newer\n");
        await Assert.ThrowsAsync<IOException>(() => Git.Checkout(plan, "discard"));
        Assert.Equal("newer\n", await File.ReadAllTextAsync(FileName));
        var updated = await Git.PreviewCheckout(state, branch);
        await Assert.ThrowsAsync<IOException>(() => Git.Checkout(updated, "carry"));
        var after = await Git.Inspect();
        Assert.Single(after.Stashes);
        Assert.Equal("feature", after.Branch);
    }
    [Fact]
    public async Task FilterAppliesBeforePagingWithAuthorLocalDates()
    {
        await Initialize();
        var start = new System.Diagnostics.ProcessStartInfo("git")
        {
            WorkingDirectory = directory.FullName,
            UseShellExecute = false,
            RedirectStandardInput = true,
            StandardInputEncoding = new System.Text.UTF8Encoding(false),
            ArgumentList = { "fast-import", "--quiet" }
        };
        using var import = System.Diagnostics.Process.Start(start)!;
        for (int i = 0; i < 1200; i++)
        {
            var label = (i % 3 == 0 ? "needle" : "other") + " " + i;
            await import.StandardInput.WriteAsync("commit refs/heads/main\n" +
                $"committer Test <test@example.invalid> {1704067200 + i} -0800\n" +
                $"data {label.Length}\n{label}\n\n");
        }
        import.StandardInput.Close();
        await import.WaitForExitAsync();
        Assert.Equal(0, import.ExitCode);
        var filter = new HistoryFilter("needle", Author: "Test", Since: "2023-12-31", Until: "2023-12-31");
        var pages = new List<Revision>();
        for (int page = 0; page < 4; page++)
        {
            var commits = await Git.History(filter, page * 100);
            Assert.Equal(100, commits.Length);
            pages.AddRange(commits);
        }
        Assert.Equal(400, pages.DistinctBy(c => c.Hash).Count());
        Assert.Empty(await Git.History(filter, 400));
        Assert.Empty(await Git.History(filter with { Since = "2024-01-01", Until = "" }));
        Assert.Equal("needle 0", pages[^1].Subject);
        Assert.Equal("needle 1197", pages[0].Subject);
    }
    public void Dispose()
    {
        foreach (var file in directory.EnumerateFiles("*", SearchOption.AllDirectories))
            if (file.IsReadOnly) file.IsReadOnly = false;
        directory.Delete(true);
    }
}
