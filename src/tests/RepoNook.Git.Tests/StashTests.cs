namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task PartialStashSeparatesBothParentsAndRestoresUnrelatedIndex()
    {
        await Seed();
        var other = Git.LocalPath("other");
        File.WriteAllText(other, "base\n");
        await Git.Run("add", "--", "other");
        await Git.Run("commit", "-m", "second");
        foreach (var file in new[] { FileName, other }) File.WriteAllText(file, "index\n");
        await Git.Stage([Name, "other"]);
        foreach (var file in new[] { FileName, other }) File.WriteAllText(file, "work\n");
        File.WriteAllText(Git.LocalPath("new"), "untracked");
        File.WriteAllText(Git.LocalPath("leave"), "keep");
        await Git.Stash("selected", [Name, "new"]);
        Assert.Equal("base", await Git.Run("show", "stash:other"));
        Assert.Equal("base", await Git.Run("show", "stash^2:other"));
        Assert.Equal("index", await Git.Run("show", "stash^2:" + Name));
        Assert.Equal("work", await Git.Run("show", "stash:" + Name));
        Assert.Equal("index", await Git.Run("show", ":other"));
        Assert.Equal("work\n", File.ReadAllText(other));
        Assert.False(File.Exists(Git.LocalPath("new")));
        Assert.True(File.Exists(Git.LocalPath("leave")));
        await Git.ChangeStash(Assert.Single((await Git.Inspect()).Stashes), "pop");
        Assert.Equal("work\n", File.ReadAllText(FileName));
        Assert.Equal("index", await Git.Run("show", ":" + Name));
        Assert.Equal("index", await Git.Run("show", ":other"));
        Assert.Equal("untracked", File.ReadAllText(Git.LocalPath("new")));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SelectedStashRoundTripsStagedRenameAndDeletion(bool rename)
    {
        await Seed();
        if (rename) await Git.Run("mv", "--", Name, "moved");
        else await Git.Run("rm", "--", Name);
        var changes = await Git.Changes();
        await Git.Stash("round trip", [rename ? "moved" : Name]);
        Assert.Empty(await Git.Changes());
        Assert.True(File.Exists(FileName));
        await Git.ChangeStash(Assert.Single((await Git.Inspect()).Stashes), "apply");
        Assert.Equal(changes, await Git.Changes());
        Assert.False(File.Exists(FileName));
    }
}
