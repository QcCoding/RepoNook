using RepoNook.Core.Models;

namespace RepoNook.Core.Tests;

public sealed class DiffTests
{
    [Fact]
    public void ContextFoldsKeepThreeLinesNextToEachChangeOnlyWhenMoreThanSix()
    {
        static string Lines(int count) => string.Concat(Enumerable.Range(1, count).Select(i => $" row {i}\n"));
        var patch = "@@ -1,27 +1,28 @@\n" + Lines(9) + "-before\n+after\n+extra\n" + Lines(7) + "-next\n+last\n" + Lines(9);
        var lines = DiffLines.Parse(patch);
        Assert.Equal([new DiffFold(1, 1, 1, 6), new(15, 14, 15, 1), new(23, 22, 23, 6)], lines.Folds);
        Assert.Empty(DiffLines.Parse("@@ -1,13 +1,13 @@\n" + Lines(6) + "-old\n+new\n" + Lines(6)).Folds);
        Assert.Empty(DiffLines.Parse("@@ -1,11 +1,11 @@\n" + Lines(11)).Folds);
    }

    [Fact]
    public void ReviewSectionsResolveFilesWithSpacesAndIndependentLineNumbers()
    {
        static string Section(string name) => $"diff --git a/{name} b/{name}\n--- a/{name}\n+++ b/{name}\n@@ -1 +1 @@\n-old\n+new\n";
        var lines = DiffLines.Parse(Section("first.txt") + Section("子目录/a b.md"));
        Assert.Equal("first.txt", lines.FileAt(lines.Starts[0]));
        Assert.Equal("子目录/a b.md", lines.FileAt(lines.Starts[1]));
        Assert.Null(lines.FileAt(1));
    }
}
