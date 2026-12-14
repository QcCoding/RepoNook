namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task DiffLimitsCountLinesAndUtf8BytesAndDoNotPermitPartialActions()
    {
        await Seed();
        foreach (var text in new[] { string.Concat(Enumerable.Repeat("line\n", 60_001)), new string('文', 2_900_000) + "\n" })
        {
            File.WriteAllText(FileName, text);
            var change = Assert.Single(await Git.Changes());
            var patch = await Git.Diff(change);
            Assert.True(patch.Truncated);
            Assert.True(patch.LimitedContext);
            Assert.True(patch.Text.Count(c => c == '\n') <= 60000);
            Assert.True(System.Text.Encoding.UTF8.GetByteCount(patch.Text) <= GitClient.DisplayLimit);
            Assert.EndsWith("\n", patch.Text);
            await Assert.ThrowsAsync<IOException>(() => Git.ApplyHunk(change, patch, 0, "stage"));
        }
        File.WriteAllText(FileName, "valid \uFFFD\n");
        Assert.False((await Git.Diff(Assert.Single(await Git.Changes()))).Truncated);
        File.WriteAllBytes(FileName, [0xfe, 0xff, 10]);
        Assert.True((await Git.Diff(Assert.Single(await Git.Changes()))).Truncated);
    }

    [Fact]
    public async Task BlameAndHistoryValidateDiskDraftAndCommittedContentSeparately()
    {
        await Seed();
        var first = await Git.Head();
        File.AppendAllText(FileName, "local\n");
        var blame = await Git.Annotations(Name);
        Assert.Equal(first, blame[0].Hash);
        Assert.True(blame[^1].Local);
        Assert.Equal("未提交", blame[^1].Author);
        Assert.Equal("本地未提交更改", blame[^1].Summary);
        Assert.Equal("", blame[^1].DisplayDate);
        await Assert.ThrowsAsync<ArgumentException>(() => Git.LineHistory(blame[0] with { OriginPath = "../outside.txt" }));
        var longText = new string('文', 350000);
        var longLines = new string('\n', 60000) + "end";
        foreach (var text in new[] { longText, "test\0data", longLines })
        {
            var draft = await Assert.ThrowsAsync<IOException>(() => Git.Annotations(Name, text));
            Assert.Equal(text == longLines ? "文件行数较多，行历史预览最多支持 60000 行" : "行历史仅支持不超过 1 MiB 的文本文件", draft.Message);
            File.WriteAllText(FileName, text);
            if (text != longLines)
            {
                var disk = await Assert.ThrowsAsync<IOException>(() => Git.Annotations(Name));
                Assert.Equal("二进制或超过 1 MiB 的文件不支持批注", disk.Message);
            }
            await Git.Run("commit", "-am", "limit");
            var history = await Assert.ThrowsAsync<IOException>(() => Git.Annotations(Name, revision: "HEAD"));
            Assert.Equal(text == longText ? "行历史仅支持不超过 1 MiB 的文本文件" : "行历史仅支持不超过 60000 行的文本文件", history.Message);
        }
        File.WriteAllBytes(FileName, [0xff, 0xfe, 10]);
        await Git.Run("commit", "-am", "invalid");
        var invalid = await Assert.ThrowsAsync<IOException>(() => Git.Annotations(Name, revision: "HEAD"));
        Assert.Equal("历史文件不是 UTF-8 文本", invalid.Message);
        var original = await Git.Annotations(Name, revision: first);
        Assert.Equal("one", original[0].Content);
    }

    [Fact]
    public async Task DraftOriginsDistinguishReplacedFromInsertedLines()
    {
        await Seed();
        const string draft = "one\nchanged\ninserted\nthree\nfour\nfive\n";
        var entries = await Git.Annotations(Name, draft.ReplaceLineEndings("\r\n"));
        Assert.Equal("two", entries[1].Previous?.Content);
        Assert.Null(entries[2].Previous);
        var old = await Git.Origin(Name, 2, draft);
        Assert.Equal("two", old.Content);
        Assert.Equal(2, old.OriginLine);
        var entry = Assert.Single((await Git.LineHistory(old)).Entries);
        Assert.True(old.Modified);
        Assert.Equal(old.Hash, entry.Commit.Hash);
        Assert.Equal(Name, entry.Path);
        Assert.Equal(2, entry.Line);
        Assert.False(entry.Left);
        await Assert.ThrowsAsync<IOException>(() => Git.Origin(Name, 3, draft));
        Assert.Empty(await Git.Changes());
    }
    [Fact]
    public async Task ComparisonFollowsRenameAndIgnoresReusedPathsInEitherDirection()
    {
        await Seed();
        var initial = await Git.Head();
        const string renamed = "新 [x].txt";
        File.WriteAllText(FileName, File.ReadAllText(FileName).Replace("two\n", "updated\n"));
        await Git.Run("commit", "-am", "edit");
        var edited = await Git.Head();
        await Git.Run("mv", "--", Name, renamed);
        File.WriteAllText(FileName, "unrelated\n");
        await Git.Run("add", "--", Name);
        await Git.Run("commit", "-m", "rename");
        var moved = await Git.Head();
        var comparison = await Git.CompareCommits(initial, moved);
        Assert.Equal(moved, comparison.Revision);
        Assert.Contains("unrelated", comparison.Text);
        Assert.Contains("+updated", comparison.Text);
        foreach (var target in new[] { edited, moved })
        {
            var forward = await Git.CompareFile(initial, target, renamed);
            Assert.Contains("-two", forward.Text);
            Assert.Contains("+updated", forward.Text);
            Assert.DoesNotContain("unrelated", forward.Text);
            var reverse = await Git.CompareFile(target, initial, renamed);
            Assert.Contains("+two", reverse.Text);
            Assert.Contains("-updated", reverse.Text);
        }
        await Git.Run("rm", "--", renamed);
        await Git.Run("commit", "-m", "delete");
        var removed = await Git.CompareFile(initial, await Git.Head(), renamed);
        Assert.Contains("-two", removed.Text);
        Assert.DoesNotContain("unrelated", removed.Text);
    }

    [Fact]
    public async Task StashAttributionReadsUntrackedParentWithoutTouchingDisk()
    {
        await Seed();
        File.WriteAllText(FileName, "stored\n");
        File.WriteAllText(Git.LocalPath("added.txt"), "untracked snapshot\n");
        await Git.Stash("test");
        var stash = Assert.Single((await Git.Inspect()).Stashes);
        var review = await Git.StashDiff(stash.Hash);
        Assert.Contains("+stored", review.Text);
        Assert.Contains("+untracked snapshot", review.Text);
        Assert.Equal(stash.Hash, review.RevisionFor(Name));
        var files = await Git.StashFiles(stash);
        Assert.Equal(2, files.Length);
        foreach (var f in files)
        {
            Assert.Equal(f.Revision.Hash, review.RevisionFor(f.Change.Path));
            var lines = await Git.Annotations(f.Change.Path, revision: f.Revision.Hash);
            var line = Assert.Single(lines);
            Assert.Equal(f.Change.Path == Name ? "stored" : "untracked snapshot", line.Content);
            // git log -L can emit only the commit header for a stash merge.
            var page = await Git.LineHistory(line);
            Assert.NotEmpty(page.Entries);
            Assert.Equal(f.Change.Path, page.Entries[0].Path);
            if (f.Revision.Parents.Length == 0) Assert.Contains(line.Content, page.Entries[0].Patch);
            Assert.Contains("+" + line.Content, (await Git.Diff(f.Change, commit: f.Revision)).Text);
        }
        Assert.False(File.Exists(Git.LocalPath("added.txt")));
        Assert.StartsWith("one\n", File.ReadAllText(FileName));
    }

    [Fact]
    public async Task HeadComparisonAndUtf8PreviewSupportUnbornRepositoriesAndPartialCharacters()
    {
        await Initialize();
        File.WriteAllText(FileName, "new\n");
        var patch = await Git.AgainstHead(Name);
        Assert.Contains("+new", patch.Text);
        await Git.Stage([Name]);
        var index = await Git.Run("ls-files", "-s");
        File.WriteAllText(FileName, "again\n");
        Assert.Contains("+again", (await Git.AgainstHead(Name)).Text);
        Assert.Equal(index, await Git.Run("ls-files", "-s"));
        var prefix = new string('a', GitClient.TextLimit - 1);
        File.WriteAllText(FileName, prefix + "汉字");
        var content = await Git.ReadFile(Name);
        Assert.False(content.Binary);
        Assert.True(content.Truncated);
        Assert.Equal(prefix.Length, content.Text.Length);
    }

    [Fact]
    public async Task HistoryPagesKeepOriginalPathAfterRenameAndMatchTheSelectedLine()
    {
        await Seed();
        const string moved = "renamed 测试.txt";
        await Git.Run("mv", "--", Name, moved);
        await Git.Run("commit", "-m", "rename");
        for (int i = 1; i <= 21; i++)
        {
            await File.WriteAllTextAsync(Git.LocalPath(moved), $"one\nchange {i}\nthree\n");
            await Git.Run("commit", "-am", $"subject {i}", "-m", $"body {i}");
        }
        var line = await Git.Origin(moved, 2);
        var page = await Git.LineHistory(line);
        Assert.True(page.HasMore);
        Assert.Equal(20, page.Entries.Length);
        Assert.Equal("subject 21\n\nbody 21", page.Entries[0].Message);
        Assert.Equal(moved, page.Entries[0].Path);
        Assert.Equal(2, page.Entries[0].Line);
        var earlier = await Git.LineHistory(line, 20);
        Assert.False(earlier.HasMore);
        Assert.Equal(Name, earlier.Entries.Last().Path);
        Assert.Equal("初始提交", earlier.Entries.Last().Message);
        Assert.Empty(page.Entries.Select(e => e.Commit.Hash).Intersect(earlier.Entries.Select(e => e.Commit.Hash)));
    }

    [Fact]
    public async Task FileSaveRejectsOversizedBinaryOrNestedRepositoryContent()
    {
        await Seed();
        var file = await Git.ReadFile(Name);
        await Assert.ThrowsAsync<IOException>(() => Git.SaveFile(Name, file, new string('汉', GitClient.TextLimit / 3 + 1)));
        await Assert.ThrowsAsync<IOException>(() => Git.SaveFile(Name, file, "one\0two"));
        Assert.Equal(file, await Git.ReadFile(Name));
        await Git.Run("init", "nested");
        File.WriteAllText(Git.LocalPath("nested/inner.txt"), "inside");
        await Assert.ThrowsAsync<IOException>(() => Git.SaveFile("nested/inner.txt", new("inside", false), "outside"));
        Assert.Equal("inside", File.ReadAllText(Git.LocalPath("nested/inner.txt")));
    }
}
