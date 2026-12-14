using RepoNook.Core.Models;
using System.Text;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    public const int PageSize = 100;
    private static string[] Lines(string text) => text.Split(['\n', '\r'], StringSplitOptions.RemoveEmptyEntries);
    private static string[] Names(string text) => text.Split('\0', StringSplitOptions.RemoveEmptyEntries);
    public Task<string> TopLevel() => Run("rev-parse", "--show-toplevel");
    public Task<string> Head() => Optional("rev-parse", "--verify", "HEAD");
    public Task<string> Current() => Optional("symbolic-ref", "--short", "-q", "HEAD");
    public Task<string> Resolve(string revision) => Run("rev-parse", "--verify", "--end-of-options", Name(revision) + "^{commit}");
    public async Task<Change[]> Changes() => Porcelain.Changes(await Run("--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall"));

    private async Task<(string Hash, string Message)> HeadWithMessage()
    {
        // Use one revision for both the amend draft and the head it belongs to.
        var result = await Execute(["log", "-1", "--no-show-signature", "--no-notes", "--format=%H%x00%B", "HEAD", "--"]);
        if (result.ExitCode != 0) return (await Head(), "");
        if (result.Truncated) throw new InvalidOperationException("Git 返回的数据量过大，请缩小范围。");
        var fields = result.Text.Split('\0', 2);
        return fields.Length == 2 ? (fields[0], fields[1]) : (await Head(), "");
    }

    public async Task<Repository> Inspect()
    {
        var root = Path.GetFullPath(await TopLevel());
        if (!string.Equals(root, Root, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
            return await new GitClient(root, options, cancel, Progress).Inspect();

        var status = Changes();
        var head = HeadWithMessage();
        var current = Current();
        var gitDirectory = Run("rev-parse", "--absolute-git-dir");
        var refs = Run("for-each-ref", "--sort=refname",
            "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(worktreepath)%00%(symref)%00%(subject)",
            "refs/heads", "refs/remotes", "refs/tags");
        var remotes = Remotes();
        var stash = Run("stash", "list", "--format=%gd%x00%H%x00%gs");
        await Task.WhenAll(status, head, current, gitDirectory, refs, remotes, stash);
        var branches = new List<Branch>();
        var tags = new List<RefItem>();
        foreach (var line in Lines(await refs))
        {
            var a = line.Split('\0');
            if (a[6] != "") continue;
            if (a[0].StartsWith("refs/tags/")) tags.Add(new(a[0][10..], a[1], a[7]));
            else
            {
                bool remote = a[0].StartsWith("refs/remotes/");
                branches.Add(new(a[0][(remote ? 13 : 11)..], a[1], a[3], a[2] == "*", remote, a[5] != "",
                    a[4].Replace("ahead ", "↑").Replace("behind ", "↓").Replace(", ", " ")));
            }
        }
        string operation = "";
        foreach (var (marker, action) in new[] { ("rebase-merge","rebase"), ("rebase-apply","rebase"),
                     ("MERGE_HEAD","merge"), ("CHERRY_PICK_HEAD","cherry-pick"), ("REVERT_HEAD","revert") })
            if (Path.Exists(Path.Combine(await gitDirectory, marker))) { operation = action; break; }
        var (hash, message) = await head;
        return new(root, await current, hash, branches.FirstOrDefault(b => b.Current)?.Upstream ?? "", operation,
            await status, [.. branches], await remotes, Lines(await stash).Select(line =>
            {
                var f = line.Split('\0');
                return new RefItem(f[0], f[1], f[2]);
            }).ToArray(), [.. tags]) { HeadMessage = message };
    }

    public async Task<Remote[]> Remotes()
    {
        var names = await OrderedRemoteNames();
        return await Task.WhenAll(names.Select(async name =>
        {
            var fetch = (await Run("remote", "get-url", "--all", "--", Name(name))).Replace("\r\n", "\n");
            var push = (await Run("remote", "get-url", "--all", "--push", "--", name)).Replace("\r\n", "\n");
            return new Remote(name, fetch.Split('\n')[0], push.Split('\n')[0])
            {
                FetchList = fetch.Contains('\n') ? fetch : null,
                PushList = push.Contains('\n') ? push : null
            };
        }));
    }

    public async Task<Revision[]> History(HistoryFilter filter, int skip = 0, int count = PageSize)
    {
        if (filter.Revision is null && (await Head()).Length == 0) return [];
        var rev = await Resolve(filter.Revision ?? "HEAD");
        if (filter.Divergence)
        {
            if (filter.Revision != null && !filter.Revision.StartsWith("refs/heads/")) throw new IOException("请选择有上游的本地分支。");
            rev += "..." + await Resolve((filter.Revision?[11..] ?? "") + "@{upstream}");
        }
        List<string> args = ["log", "--topo-order", "-z", "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D"];
        if (filter.Follow && filter.Path?.Length > 0) args.Add("--follow");
        var searching = filter.Query.Length + filter.Author.Length + filter.Since.Length + filter.Until.Length > 0;
        if (!searching) args.AddRange([$"--skip={skip}", $"-n{count}"]);
        args.AddRange([rev, "--"]);
        if (!string.IsNullOrWhiteSpace(filter.Path))
        {
            LocalPath(filter.Path);
            args.Add(filter.Path);
        }
        if (!searching) return Porcelain.Revisions(await Run([.. args]));
        var page = (await Execute([.. args], reader: r => ReadHistoryPage(r, filter, skip, count))).Require();
        return Porcelain.Revisions(page.Output);
    }

    private static async Task<(string, bool)> ReadHistoryPage(StreamReader reader, HistoryFilter filter, int skip, int count)
    {
        var record = new StringBuilder();
        var output = new StringBuilder();
        var buffer = new char[16384];
        int fields = 0;
        var query = filter.Query.Trim();
        while (await reader.ReadAsync(buffer.AsMemory()).ConfigureAwait(false) is var n && n != 0)
        {
            int start = 0;
            for (int i = 0; i < n; i++)
            {
                if (buffer[i] != '\0' || ++fields < 7) continue;
                record.Append(buffer, start, i - start + 1);
                start = i + 1;
                fields = 0;
                var c = Porcelain.Revisions(record.ToString())[0];
                if ($"{c.Author} {c.Email} {c.Subject} {c.Hash}".Contains(query, StringComparison.OrdinalIgnoreCase) &&
                    $"{c.Author} {c.Email}".Contains(filter.Author, StringComparison.OrdinalIgnoreCase) &&
                    string.CompareOrdinal(c.Day, filter.Since) >= 0 &&
                    (filter.Until == "" || string.CompareOrdinal(c.Day, filter.Until) <= 0) && skip-- <= 0)
                {
                    output.Append(record);
                    if (--count == 0) return (output.ToString(), true);
                }
                record.Clear();
            }
            record.Append(buffer, start, n - start);
            if (record.Length > DisplayLimit) throw new InvalidDataException("单条历史记录过大。");
        }
        return (output.ToString(), false);
    }

    public async Task<HashSet<string>> Outgoing(string? revision)
    {
        if (revision != null && !revision.StartsWith("refs/heads/")) return [];
        var branch = revision?[11..] ?? "";
        string tip = branch == "" ? "HEAD" : branch;
        var upstream = await Optional("rev-parse", "--verify", branch + "@{upstream}");
        if (upstream == "") return [];
        return Lines(await Run("rev-list", tip, "^" + upstream, "--")).ToHashSet();
    }

    public async Task<Revision[]> Related(Revision rev, bool children)
    {
        var hashes = rev.Parents;
        if (children)
        {
            string? family = Lines(await Run("rev-list", "--exclude=refs/stash", "--all", "HEAD", "--children"))
                .FirstOrDefault(line => line.StartsWith(rev.Hash + " ", StringComparison.Ordinal));
            hashes = family?.Split(' ').Skip(1).ToArray() ?? [];
        }
        var result = new List<Revision>();
        foreach (var hash in hashes) result.Add((await History(new(Revision: hash), count: 1)).Single());
        return [.. result];
    }
    public async Task<Change[]> CommitFiles(Revision rev)
    {
        string[] args = rev.Parents.Length == 0
            ? ["diff-tree", "-r", "--root", "--no-commit-id", "--name-status", "-z", "-M", rev.Hash, "--"]
            : ["diff", "--name-status", "-z", "-M", rev.Parents[0], rev.Hash, "--"];
        return Porcelain.ChangedPaths(await Run(args));
    }
    public async Task<string[]> DirectoryFiles(bool ignored = false) => Names(await Run(["ls-files", "-z",
        "--cached", "--others", .. (ignored ? Array.Empty<string>() : new[] { "--exclude-standard" })]));
}
