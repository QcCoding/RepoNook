namespace RepoNook.Core.Models;

public sealed record DirectoryEntry(string Path, string Name, bool Directory, bool Expandable,
    bool Ignored, bool Tracked, bool Committed, bool CanIgnore);
public sealed record DirectorySearchResult(DirectoryEntry[] Entries, bool Incomplete);

public sealed record PathRow(string Path, string Name, int Depth, bool Folder, bool Expanded, Change[] Changes, bool Ignored = false)
{
    public DirectoryEntry? Entry { get; init; }
    public string? Hint { get; init; }
    public string Code => Changes.FirstOrDefault() is not { } change ? "" :
        change.Conflict ? "U" : change.Untracked ? "?" : (change.Staged && !change.Unstaged ? change.Index : change.Worktree).ToString();
    public bool CanCompare => Entry is { Directory: false, CanIgnore: true } && Code is "A" or "M" or "?";
    public override string ToString() => Path;
}

public static class Paths
{
    // Build only visible rows. Grouping on path components keeps literal file
    // names intact, even when a directory has the same prefix as a sibling.
    public static IEnumerable<PathRow> Tree(IEnumerable<Change> files, bool compact, Func<string, bool> expanded,
        string prefix = "", int depth = 0)
    {
        var entries = files.GroupBy(f => f.Path[prefix.Length..].Split('/')[0], StringComparer.Ordinal)
            .Select(g => (Name: g.Key, Files: g.ToArray(), Folder: g.First().Path.Length > prefix.Length + g.Key.Length))
            .OrderByDescending(e => e.Folder).ThenBy(e => e.Name, StringComparer.OrdinalIgnoreCase);
        foreach (var entry in entries)
        {
            var name = entry.Name;
            if (compact && entry.Folder)
            {
                var first = entry.Files[0].Path;
                int next = first.IndexOf('/', prefix.Length + name.Length + 1);
                while (next > 0 && entry.Files.All(f => f.Path.StartsWith(first[..(next + 1)], StringComparison.Ordinal)))
                {
                    name = first[prefix.Length..next];
                    next = first.IndexOf('/', next + 1);
                }
            }
            var path = prefix + name;
            var open = entry.Folder && expanded(path);
            yield return new(path, name, depth, entry.Folder, open, entry.Files);
            if (open)
                foreach (var row in Tree(entry.Files, compact, expanded, path + "/", depth + 1)) yield return row;
        }
    }
}
