using RepoNook.Core.Models;
using RepoNook.Platform.Terminal;

namespace RepoNook.Core.Tests;

public sealed class CompletionTests
{
    private readonly Repository repo = new("root", "work", "head", "", "", [],
        [new("work", "hash", "", true, false, true, ""), new("origin/topic", "hash", "", false, true, false, "")],
        [new("backup", "url", "url")], [], [new("v1.0", "hash", "version")]);
    private Completion[] Suggest(string value, int? caret = null) =>
        CommandCompletion.Suggest(value, caret ?? value.Length, [], repo, Environment.CurrentDirectory);

    [Fact]
    public void SuggestUsesReferencesHistoryAndCaret()
    {
        Assert.True(Suggest("git ").Length > 20);
        Assert.Equal("git switch work ", Suggest("git switch w").First().Value);
        Assert.Empty(Suggest("git switch origin"));
        Assert.Equal("git switch --track origin/topic ", Suggest("git switch --track origin").First().Value);
        Assert.Equal("git push backup ", Suggest("git push b").First().Value);
        Assert.Equal("git restore --source=v1.0 ", Suggest("git restore --source=v").First().Value);
        Assert.Equal("git diff --cached README.md", Suggest("git diff --ca README.md", 13).First().Value);
        Assert.Equal("Get-Location; git switch ", Suggest("Get-Location; git sw").First().Value);
        Assert.Single(Suggest("git stash apply --"));
        Assert.Empty(Suggest("git commit -m "));
        var history = CommandCompletion.Suggest("git d", 5, ["git diff --cached", "git diff"], repo, repo.Path);
        Assert.Equal("git diff", history.First().Value);
        Assert.Single(history, h => h.Value.TrimEnd() == "git diff");
    }
    [Fact]
    public void DirectoryNamesAndPackageScriptsAreLiteral()
    {
        var dir = Directory.CreateTempSubdirectory();
        try
        {
            Directory.CreateDirectory(Path.Combine(dir.FullName, "中文 目录"));
            File.WriteAllText(Path.Combine(dir.FullName, "中文 '$x [1].txt"), "");
            File.WriteAllText(Path.Combine(dir.FullName, "package.json"), """{"scripts":{"build":"tsc -b && vite build"}}""");
            Completion[] Get(string s) => CommandCompletion.Suggest(s, s.Length, [], repo, dir.FullName);
            var cd = Assert.Single(Get("cd '中文"));
            Assert.Equal("cd '中文 目录/'", cd.Value);
            Assert.Equal(cd.Value.Length - 1, cd.Caret);
            Assert.Contains(Get("git add 中"), o => o.Value == "git add '中文 ''$x [1].txt' ");
            Assert.Equal("tsc -b && vite build", Assert.Single(Get("npm run b")).Description);
        }
        finally { dir.Delete(true); }
    }
}
