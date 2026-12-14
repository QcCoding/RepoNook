namespace RepoNook.Core.Models;

public sealed class GitSettings
{
    public string GitPath { get; set; } = "";
    public string UserName { get; set; } = "";
    public string UserEmail { get; set; } = "";
    public string EditorPath { get; set; } = "";
    public Dictionary<string, string> ProjectEditors { get; set; } = [];
}

public sealed record RecentRepository(string Path, string Name, DateTimeOffset OpenedAt)
{
    public override string ToString() => $"{Name}     {Path}";
}
public sealed class ProjectPreferences
{
    public string? Remote { get; set; }
    public bool StagedOnly { get; set; }
    public string Template { get; set; } = "";
    public double LeftWidth { get; set; } = 232;
    public double RightWidth { get; set; } = 360;
    public double OutputHeight { get; set; } = 240;
    public bool HideBottom { get; set; }
    public bool HideLeft { get; set; }
    public bool HideRight { get; set; }
    public List<string> FavoriteBranches { get; set; } = [];
    public List<string> RecentBranches { get; set; } = [];
}
public sealed class Preferences
{
    public string Theme { get; set; } = "dark";
    public int FontSize { get; set; } = 13;
    public string? LastRepositoryPath { get; set; }
    public List<RecentRepository> Recent { get; set; } = [];
    public List<string> Pinned { get; set; } = [];
    public Dictionary<string, ProjectPreferences> Projects { get; set; } = [];
    public Dictionary<string, string> Shortcuts { get; set; } = [];
    public string ConflictLayout { get; set; } = "mixed";
    public bool CompactChanges { get; set; } = true;
    public Dictionary<string, bool> CollapsedSections { get; set; } = [];
    public Dictionary<string, bool> CollapsedBranches { get; set; } = [];
    public Dictionary<string, bool> CollapsedFiles { get; set; } = [];
    public bool ShowOutput { get; set; } = true;

    public ProjectPreferences For(string path)
    {
        if (!Projects.TryGetValue(path, out var prefs)) Projects[path] = prefs = new();
        return prefs;
    }

    public void Opened(Repository repo, bool recent = true)
    {
        LastRepositoryPath = repo.Path;
        if (recent)
        {
            Recent.RemoveAll(item => item.Path == repo.Path);
            Recent.Insert(0, new(repo.Path, repo.Name, DateTimeOffset.Now));
            Recent = Recent.Take(20).ToList();
        }
        RememberBranch(repo);
    }

    public void RememberBranch(Repository repo)
    {
        if (repo.Detached) return;
        var branches = For(repo.Path).RecentBranches;
        branches.Remove(repo.Branch);
        branches.Insert(0, repo.Branch);
        if (branches.Count > 10) branches.RemoveRange(10, branches.Count - 10);
    }
}
