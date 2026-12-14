namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task DirectoryRespectsIndexHeadIgnoredFilesAndIndependentRepositories()
    {
        await Initialize();
        directory.CreateSubdirectory("one/two");
        await File.WriteAllTextAsync(Git.LocalPath("one/two/name.txt"), "Needle in a haystack");
        await File.WriteAllTextAsync(Git.LocalPath(".gitignore"), "cache/\n*.ignored\n");
        await Git.Run("add", "-A");
        await Git.Run("commit", "-m", "seed");
        directory.CreateSubdirectory("cache");
        await File.WriteAllTextAsync(Git.LocalPath("cache/file.txt"), "Needle");
        await File.WriteAllTextAsync(Git.LocalPath("one/two/file.ignored"), "Needle");
        await File.WriteAllTextAsync(Git.LocalPath("staged.txt"), "added");
        await Git.Run("add", "staged.txt");
        directory.CreateSubdirectory("nested/.git");
        await File.WriteAllTextAsync(Git.LocalPath("nested/secret.txt"), "Needle");
        var root = await Git.DirectoryChildren("");
        Assert.DoesNotContain(root, e => e.Name == ".git");
        Assert.Contains(root, e => e.Name == "staged.txt" && e.Tracked && !e.Committed);
        Assert.Contains(root, e => e.Name == "one" && e.Expandable && e.Tracked && e.Committed);
        Assert.Contains(root, e => e.Name == "cache" && e.Ignored && !e.CanIgnore);
        Assert.Contains(root, e => e.Name == "nested" && !e.Expandable && !e.CanIgnore);
        await Assert.ThrowsAsync<IOException>(() => Git.DirectoryChildren("nested"));
        var child = await Git.DirectoryChildren("one/two");
        Assert.Contains(child, e => e.Name == "name.txt" && e.Tracked && e.Committed && e.CanIgnore);
        Assert.Contains(child, e => e.Name == "file.ignored" && e.Ignored && !e.CanIgnore);
        Assert.Empty((await Git.SearchDirectory("one/two", false, false, false)).Entries);
        var matched = await Git.SearchDirectory("needle", false, true, false);
        Assert.False(matched.Incomplete);
        Assert.Equal(["one", "one/two", "one/two/name.txt"], matched.Entries.Select(e => e.Path));
        var all = await Git.SearchDirectory("^need.e", true, true, true);
        Assert.Equal(3, all.Entries.Count(e => !e.Directory));
        Assert.DoesNotContain(all.Entries, e => e.Path.StartsWith("nested"));
        var error = await Assert.ThrowsAsync<ArgumentException>(() => Git.SearchDirectory("[", true, true, true));
        Assert.Equal("正则表达式无效", error.Message);
    }
}
