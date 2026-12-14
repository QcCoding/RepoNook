using System.Text.RegularExpressions;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    private sealed class FileIndex
    {
        public HashSet<string> Tracked { get; } = new(StringComparer.Ordinal);
        public HashSet<string> Committed { get; } = new(StringComparer.Ordinal);
        public HashSet<string> Submodules { get; } = new(StringComparer.Ordinal);
    }

    private static void WithParents(HashSet<string> set, string path)
    {
        while (set.Add(path))
        {
            int slash = path.LastIndexOf('/');
            if (slash < 0) break;
            path = path[..slash];
        }
    }

    private async Task<FileIndex> DirectoryIndex(string path, bool recursive)
    {
        var prefix = path.Length == 0 ? "" : path + "/";
        var scope = prefix.Length == 0 ? "." : prefix;
        var index = Run("ls-files", "--stage", "-z", "--", scope);
        async Task<string> Committed()
        {
            if ((await Head()).Length == 0) return "";
            return recursive ? await Run("ls-tree", "-r", "--name-only", "-z", "HEAD", "--", scope)
                : await Run("ls-tree", "--name-only", "-z", "HEAD", "--", scope);
        }
        var tree = Committed();
        await Task.WhenAll(index, tree);
        var result = new FileIndex();
        foreach (var record in Names(await index))
        {
            var separator = record.IndexOf('\t');
            if (separator < 0) throw new InvalidDataException("无法解析索引条目");
            var file = record[(separator + 1)..];
            if (!file.StartsWith(prefix, StringComparison.Ordinal)) continue;
            if (recursive) WithParents(result.Tracked, file);
            else
            {
                var slash = file.IndexOf('/', prefix.Length);
                result.Tracked.Add(slash < 0 ? file : file[..slash]);
            }
            if (record.StartsWith("160000 ", StringComparison.Ordinal)) result.Submodules.Add(file);
        }
        foreach (var file in Names(await tree))
        {
            if (recursive) WithParents(result.Committed, file);
            else result.Committed.Add(file);
        }
        return result;
    }

    private DirectoryEntry[] Children(string directory, FileIndex index)
    {
        var target = directory == "" ? Root : LocalPath(directory);
        if (!Directory.Exists(target) || directory != "" && (index.Submodules.Contains(directory) ||
            Path.Exists(Path.Combine(target, ".git"))))
            throw new IOException("只能浏览当前仓库内的普通目录");
        var result = new List<DirectoryEntry>();
        foreach (var item in new DirectoryInfo(target).EnumerateFileSystemInfos())
        {
            cancel.ThrowIfCancellationRequested();
            if (item.Name.Equals(".git", StringComparison.OrdinalIgnoreCase)) continue;
            var relative = directory == "" ? item.Name : directory + "/" + item.Name;
            var folder = item is DirectoryInfo;
            bool ordinary = (item.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) == 0 &&
                !index.Submodules.Contains(relative) && !(folder && Path.Exists(Path.Combine(item.FullName, ".git")));
            result.Add(new(relative, item.Name, folder, folder && ordinary, false,
                index.Tracked.Contains(relative), index.Committed.Contains(relative), ordinary));
        }
        return result.OrderByDescending(i => i.Directory).ThenBy(i => i.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(i => i.Name, StringComparer.Ordinal).ToArray();
    }

    private async Task<DirectoryEntry[]> MarkIgnored(DirectoryEntry[] entries)
    {
        var ignored = await Ignored(entries.Where(e => !e.Tracked).Select(e => e.Path));
        for (int i = 0; i < entries.Length; i++)
            if (ignored.Contains(entries[i].Path)) entries[i] = entries[i] with { Ignored = true, CanIgnore = false };
        return entries;
    }

    public async Task<DirectoryEntry[]> DirectoryChildren(string path)
    {
        if (path.Length != 0) LocalPath(path);
        var index = await DirectoryIndex(path, false);
        return await MarkIgnored(Children(path, index));
    }

    public async Task<DirectorySearchResult> SearchDirectory(string query, bool includeIgnored, bool searchContent, bool regex)
    {
        Regex? pattern = null;
        if (regex)
        {
            try { pattern = new Regex(query, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking); }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException)
            { throw new ArgumentException("正则表达式无效", ex); }
        }
        bool Matches(string value) => pattern?.IsMatch(value) ?? value.Contains(query, StringComparison.OrdinalIgnoreCase);
        var index = await DirectoryIndex("", true);
        var found = new HashSet<string>(StringComparer.Ordinal);
        var entries = new List<DirectoryEntry>();
        bool incomplete = false;
        var level = await MarkIgnored(Children("", index));
        while (level.Length > 0)
        {
            // Check an entire level at once. Ignored trees are pruned before enumeration.
            var next = new List<DirectoryEntry>();
            foreach (var entry in level)
            {
                cancel.ThrowIfCancellationRequested();
                if (entry.Ignored && !includeIgnored) continue;
                entries.Add(entry);
                try
                {
                    if (entry.Expandable) next.AddRange(Children(entry.Path, index));
                    if (entry.Directory) continue;
                    var matches = Matches(entry.Name);
                    if (!matches && searchContent)
                    {
                        var file = await ReadFile(entry.Path);
                        incomplete |= file.Truncated;
                        matches = !file.Binary && Matches(file.Text);
                    }
                    if (matches) WithParents(found, entry.Path);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
                { incomplete = true; }
            }
            level = await MarkIgnored([.. next]);
        }
        return new(entries.Where(e => found.Contains(e.Path)).ToArray(), incomplete);
    }
}
