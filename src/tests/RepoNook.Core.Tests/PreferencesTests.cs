using RepoNook.Core.Models;
using RepoNook.Platform.Storage;

namespace RepoNook.Core.Tests;

public sealed class PreferencesTests
{
    [Fact]
    public void AcceptsLegacyLocalStorageAndExplicitlyForgottenRepositories()
    {
        var folder = Directory.CreateTempSubdirectory();
        var file = Path.Combine(folder.FullName, "preferences.json");
        try
        {
            File.WriteAllText(file, """{"recent":[{"name":"repo","path":"UNC\\host\\data\\repo","openedAt":""}],"fontSize":99,"theme":"light"}""");
            var p = SettingsStore.Import(file);
            Assert.Equal(@"\\host\data\repo", p.LastRepositoryPath);
            Assert.Equal("light", p.Theme);
            Assert.Equal(16, p.FontSize);
            p.LastRepositoryPath = null;
            new SettingsStore(folder.FullName).Save(p);
            Assert.Null(SettingsStore.Import(file).LastRepositoryPath);
            File.WriteAllText(file, """{"userName":"test"}""");
            Assert.Throws<InvalidDataException>(() => SettingsStore.Import(file));
        }
        finally { folder.Delete(true); }
    }

    [Fact]
    public void CorruptOptionalFilesDoNotBlockOtherPreferencesOrWriteOnLoad()
    {
        var folder = Directory.CreateTempSubdirectory();
        var settings = Path.Combine(folder.FullName, "settings.json");
        var preferences = Path.Combine(folder.FullName, "preferences.json");
        try
        {
            File.WriteAllText(settings, """{"userName":null,"projectEditors":null}""");
            File.WriteAllText(preferences, """
                {
                    "recent":[null,{"path":"bad"},{"path":"UNC\\host\\share\\repo","name":"repo"}],
                    "pinned":["repo",null,5],"collapsedSections":{"local":true,"bad":1},
                    "projects":{"repo":{"template":null,"hideLeft":"yes","leftWidth":10,"rightWidth":999,
                      "outputHeight":0,"favoriteBranches":[null,"feature"],"recentBranches":false},"missing":null},
                    "shortcuts":{"saveFile":"F5","bad":1},"theme":"light","conflictLayout":"invalid"
                }
                """);
            var store = new SettingsStore(folder.FullName);
            store.Load();
            Assert.Empty(store.Settings.ProjectEditors);
            var p = store.Preferences;
            Assert.Equal("light", p.Theme);
            Assert.Equal("mixed", p.ConflictLayout);
            Assert.Equal(["repo"], p.Pinned);
            Assert.True(p.CollapsedSections["remote"] && p.CollapsedSections["local"]);
            Assert.False(p.CollapsedSections.ContainsKey("bad"));
            Assert.Equal("F5", Assert.Single(p.Shortcuts).Value);
            Assert.Equal(@"\\host\share\repo", p.LastRepositoryPath);
            Assert.Equal("repo", Assert.Single(p.Recent).Name);
            var project = Assert.Single(p.Projects).Value;
            Assert.False(project.HideLeft);
            Assert.Equal("", project.Template);
            Assert.Equal(["feature"], project.FavoriteBranches);
            Assert.Empty(project.RecentBranches);
            Assert.Equal((180d, 560d, 90d), (project.LeftWidth, project.RightWidth, project.OutputHeight));
            File.WriteAllText(settings, """{"userName":"测试"}""");
            File.WriteAllText(preferences, "{");
            var again = new SettingsStore(folder.FullName);
            again.Load();
            Assert.Equal("测试", again.Settings.UserName);
            Assert.Empty(again.Preferences.Recent);
            Assert.Equal("{", File.ReadAllText(preferences));
        }
        finally { folder.Delete(true); }
    }

    [Fact]
    public void ImportsOldSettingsAndKeepsRepositoryPreferences()
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var store = new SettingsStore(folder.FullName);
            File.WriteAllText(Path.Combine(folder.FullName, "settings.json"), """{"userName":"用户","userEmail":"test@localhost"}""");
            store.Load();
            Assert.Equal("用户", store.Settings.UserName);
            store.Preferences.For("repo").StagedOnly = true;
            store.Save(store.Preferences);
            var again = new SettingsStore(folder.FullName);
            again.Load();
            Assert.True(again.Preferences.For("repo").StagedOnly);
            Assert.False(again.Preferences.For("other").StagedOnly);
        }
        finally { folder.Delete(true); }
    }
}
