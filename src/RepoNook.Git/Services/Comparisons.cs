using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed record RevisionFile(Change Change, Revision Revision)
{
    public override string ToString() => Change.ToString();
}

public sealed partial class GitClient
{
    public async Task<RevisionFile[]> StashFiles(RefItem stash)
    {
        if (!(await Inspect()).Stashes.Any(s => s.Hash == stash.Hash)) throw new IOException("储藏已移除。");
        var revision = (await History(new(Revision: stash.Hash), count: 1)).Single();
        var files = (await CommitFiles(revision)).Select(c => new RevisionFile(c, revision)).ToList();
        // The third parent is an independent root tree for untracked files.
        if (revision.Parents.Length == 3)
        {
            var untracked = (await History(new(Revision: revision.Parents[2]), count: 1)).Single();
            files.AddRange((await CommitFiles(untracked)).Select(c => new RevisionFile(c, untracked)));
        }
        return [.. files];
    }

    public async Task<Patch> StashDiff(string hash)
    {
        if (!Lines(await Run("stash", "list", "--format=%H")).Contains(hash)) throw new IOException("储藏已移除。");
        var parents = (await Run("rev-list", "--parents", "-n", "1", hash, "--")).Split(' ');
        if (parents.Length < 2) throw new IOException("储藏缺少基准版本");
        var tracked = await CompleteDiff([.. DiffArguments("--find-renames"), parents[1], hash, "--"]);
        if (parents.Length < 4) return tracked with { Revision = hash };
        var extra = parents[3];
        var paths = Names(await Run("ls-tree", "-r", "--name-only", "-z", extra, "--"));
        var added = await CompleteDiff([.. DiffArguments("--find-renames", "show"), "--format=", "--root", extra, "--"]);
        bool fits = Utf8.GetByteCount(tracked.Text) + Utf8.GetByteCount(added.Text) <= DisplayLimit &&
            tracked.Text.Count(c => c == '\n') + added.Text.Count(c => c == '\n') <= DisplayLines;
        return new(fits ? tracked.Text + added.Text : tracked.Text, !fits || tracked.Truncated || added.Truncated,
            tracked.LimitedContext || added.LimitedContext)
        {
            Revision = hash,
            FileRevisions = paths.ToDictionary(path => path, _ => extra, StringComparer.Ordinal)
        };
    }

    public async Task<Patch> CompareCommits(string from, string to)
    {
        var left = await Resolve(from);
        var right = await Resolve(to);
        var patch = await CompleteDiff([.. DiffArguments("--find-renames"), left, right, "--"]);
        return patch with { Revision = right };
    }

    public async Task<(string Before, string After)> HistoricalNames(string file, string from, string to)
    {
        LocalPath(file);
        var fields = Names(await Run("log", "--follow", "--format=%H", "--name-status", "-z", "HEAD", "--", file));
        string? a = null, b = null;
        var current = file;
        for (int i = 0; i < fields.Length; i++)
        {
            var key = fields[i].TrimStart('\n');
            if (key == "") continue;
            if (key.Length is 40 or 64 && key.All(char.IsAsciiHexDigit))
            {
                if (key == from) a = current;
                if (key == to) b = current;
                if (a != null && b != null) return (a, b);
                continue;
            }
            if (++i >= fields.Length) break;
            var old = fields[i];
            if (key[0] is 'R' or 'C' && ++i < fields.Length && fields[i] == current) current = old;
        }
        throw new IOException("所选提交已不在此文件的历史中。");
    }

    public async Task<Patch> CompareFile(string from, string to, string path, bool ignoreSpace = false)
    {
        var (a, b) = await HistoricalNames(path, from, to);
        var left = $"{from}:{a}";
        var right = $"{to}:{b}";
        var before = (await Execute(["cat-file", "-e", left])).ExitCode == 0;
        var after = (await Execute(["cat-file", "-e", right])).ExitCode == 0;
        if (!before && !after) return new("");
        var args = DiffArguments("--find-renames");
        if (ignoreSpace) args.Add("-w");
        if (before && after) args.AddRange([left, right, "--"]);
        else
        {
            var empty = await Run("hash-object", "-t", "tree", "--stdin");
            args.AddRange(before ? [from, empty, "--", a] : [empty, to, "--", b]);
        }
        return (await CompleteDiff(args)) with { Revision = to };
    }

    public async Task<Patch> AgainstHead(string file, bool ignoreSpace = false)
    {
        var absolute = LocalPath(file);
        if (!File.Exists(absolute)) throw new IOException("请选择可与 HEAD 比较的仓库文件");
        var tracked = await Head() != "" && await Run("ls-tree", "-z", "HEAD", "--", file) != "";
        return await Diff(new(file, tracked ? ' ' : '?', 'M'), head: true, ignoreSpace: ignoreSpace);
    }
}
