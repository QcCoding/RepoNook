namespace RepoNook.Core.Models;

public sealed record Change(string Path, char Index, char Worktree, string? Original = null)
{
    public bool Untracked => Index == '?';
    public bool Conflict => $"{Index}{Worktree}" is "DD" or "AU" or "UD" or "UA" or "DU" or "AA" or "UU";
    public bool Staged => !Untracked && !Conflict && Index != ' ';
    public bool Unstaged => !Conflict && Worktree != ' ';
    public string Label => Original is null ? Path : $"{Original} → {Path}";
    public override string ToString() => $"{Index}{Worktree}   {Label}";
}

public sealed record Branch(string Name, string Hash, string Upstream, bool Current, bool Remote, bool InUse, string Tracking)
{
    public override string ToString() => $"{(Current ? "●  " : "    ")}{Name}  {Tracking}";
}
public sealed record Remote(string Name, string Fetch, string Push)
{
    // Keep value equality stable for polling, including multiple addresses.
    public string? FetchList { get; init; }
    public string? PushList { get; init; }
    public string[] FetchUrls => (FetchList ?? Fetch).Split('\n');
    public string[] PushUrls => (PushList ?? Push).Split('\n');
    public override string ToString() => Name;
}
public sealed record RefItem(string Name, string Hash, string Description)
{
    public override string ToString() => $"{Name}   {Description}";
}
public sealed record Revision(string Hash, string[] Parents, string Author, string Email, string Date,
    string Subject, string Refs)
{
    public string Short => Hash[..Math.Min(8, Hash.Length)];
    public string Abbreviated => Hash[..Math.Min(7, Hash.Length)];
    public static string FormatDate(DateTimeOffset stamp) =>
        stamp.ToLocalTime().ToString("MM/dd HH:mm", System.Globalization.CultureInfo.InvariantCulture);
    public string DisplayDate => DateTimeOffset.TryParse(Date, out var stamp) ? FormatDate(stamp) : Date;
    public string Day => Date[..Math.Min(10, Date.Length)];
    public string Badge
    {
        get
        {
            if (Refs.Length == 0) return "";
            var all = Refs.Split(", ");
            return all[0].Replace("HEAD -> ", "") + (all.Length > 1 ? $" +{all.Length - 1}" : "");
        }
    }
    public bool HasRefs => Refs.Length > 0;
    public string Summary => HasRefs ? $"[{Badge}]   {Subject}" : Subject;
    public override string ToString() => $"{Short}   {Subject}";
}
public sealed record HistoryFilter(string Query = "", string? Revision = null, string? Path = null,
    string Author = "", string Since = "", string Until = "", bool Follow = false, bool Divergence = false, bool Directory = false);

public sealed record Repository(string Path, string Branch, string Head, string Upstream, string Operation,
    Change[] Files, Branch[] Branches, Remote[] Remotes, RefItem[] Stashes, RefItem[] Tags)
{
    public string HeadMessage { get; init; } = "";
    public string Name => new DirectoryInfo(Path).Name;
    public bool Detached => Branch.Length == 0;
    public string Title => Detached ? $"HEAD · {Head[..Math.Min(8, Head.Length)]}" : Branch;
}

public sealed record Worktree(string Path, string Hash, string Branch, bool Main, bool Locked, bool Prunable, bool Current, bool? Dirty)
{
    public bool CanRemove => !Main && !Current && !Locked && !Prunable && Dirty == false;
    public bool CanOpen => !Current && !Prunable && Dirty.HasValue;
}
public sealed record ReflogEntry(string Hash, string Date, string Action, string Subject);
public sealed record GitTag(string Name, string Oid, string Hash, bool Commit, string? Annotation);
public sealed record FileContent(string Text, bool Bom, bool Binary = false, bool Truncated = false);
