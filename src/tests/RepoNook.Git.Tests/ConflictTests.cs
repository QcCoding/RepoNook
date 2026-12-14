using RepoNook.Core.Models;

namespace RepoNook.Git.Tests;

public sealed partial class RepositoryTests
{
    [Fact]
    public async Task CustomConflictMarkersRefusePartialMarkersAndPreserveCrLf()
    {
        await Seed();
        File.WriteAllText(Git.LocalPath(".gitattributes"), "*.txt conflict-marker-size=5 -text\n");
        await Git.Run("add", ".gitattributes");
        await Git.Run("commit", "-m", "attrs");
        await Git.Run("switch", "-c", "other");
        File.WriteAllText(FileName, "theirs\r\n");
        await Git.Run("commit", "-am", "incoming");
        await Git.Run("switch", "main");
        File.WriteAllText(FileName, "ours\r\n");
        await Git.Run("commit", "-am", "current");
        await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Run("merge", "other"));
        var state = await Git.ReadConflict(Name);
        Assert.Equal(5, state.MarkerSize);
        Assert.Equal("ours\r\n", Assert.Single(new MergeDraft(state.Merge).Ranges).Part.Ours);
        File.WriteAllText(FileName, "<<<<< leftover\r\n");
        var failure = await Assert.ThrowsAsync<IOException>(() => Git.Stage([Name]));
        Assert.Equal("请先处理剩余的冲突标记", failure.Message);
        Assert.True(Assert.Single(await Git.Changes()).Conflict);
        state = await Git.ReadConflict(Name);
        await Git.AcceptConflict(state, "resolved\nnext\n", true);
        Assert.Equal("resolved\r\nnext\r\n", File.ReadAllText(FileName));
        Assert.False(Assert.Single(await Git.Changes()).Conflict);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DeleteModifyCanAcceptEitherVersionWithoutRecreatingDeletedFiles(bool delete)
    {
        await Seed();
        await Git.Run("switch", "-c", "other");
        await Git.Run("rm", "--", Name);
        await Git.Run("commit", "-m", "delete");
        await Git.Run("switch", "main");
        File.WriteAllText(FileName, "edited\n");
        await Git.Run("commit", "-am", "modify");
        await Assert.ThrowsAsync<InvalidOperationException>(() => Git.Run("merge", "other"));
        var state = await Git.ReadConflict(Name);
        Assert.Null(state.Theirs);
        Assert.Equal("edited\n", state.Ours);
        Assert.Empty(new MergeDraft(state.Merge).Ranges);
        await Git.AcceptConflict(state, delete ? state.Theirs : state.Ours, true);
        Assert.Equal(!delete, File.Exists(FileName));
        Assert.Empty(await Git.Run("ls-files", "--unmerged"));
        if (delete) Assert.Equal('D', Assert.Single(await Git.Changes()).Index);
        else Assert.Equal("edited", await Git.Run("show", ":" + Name));
    }
}
