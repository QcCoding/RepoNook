using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    public async Task<ReflogEntry[]> Reflog(string? branch = null, int skip = 0)
    {
        if (branch == null && (await Head()).Length == 0) return [];
        var reference = branch == null ? "HEAD" : branch.StartsWith("refs/heads/") ? branch : "refs/heads/" + branch;
        if (branch != null) await Run("check-ref-format", reference);
        var data = await Run("reflog", "show", "-z", "--date=iso-strict", "--format=%H%x00%gD%x00%gs%x00%s",
            "-n", "100", $"--skip={skip}", reference, "--");
        return data.Split('\0').Chunk(4).Where(row => row.Length == 4).Select(row =>
        {
            int start = row[1].LastIndexOf("@{", StringComparison.Ordinal);
            var date = start < 0 ? row[1] : row[1][(start + 2)..].TrimEnd('}');
            return new ReflogEntry(row[0], date, row[2], row[3]);
        }).ToArray();
    }

    public async Task<Worktree[]> Worktrees()
    {
        var result = await Execute(["worktree", "list", "--porcelain", "-z", "--expire", "now"]);
        var data = result.ExitCode == 129
            ? (await Run("worktree", "list", "--porcelain", "--expire", "now")).Replace('\n', '\0')
            : result.Require().Text;
        if (result.Truncated) throw new IOException("无法读取工作树");
        var items = new List<Worktree>();
        foreach (var record in data.Split("\0\0", StringSplitOptions.RemoveEmptyEntries))
        {
            var fields = Names(record);
            string Get(string prefix) => fields.FirstOrDefault(s => s.StartsWith(prefix, StringComparison.Ordinal))?[prefix.Length..] ?? "";
            string path = Get("worktree ");
            if (!Path.IsPathFullyQualified(path)) throw new IOException("无法解析工作树路径");
            bool locked = false, prunable = false, bare = false;
            foreach (var field in fields.Skip(1))
                switch (field.Split(' ')[0])
                {
                    case "locked": locked = true; break;
                    case "prunable": prunable = true; break;
                    case "bare": bare = true; break;
                    case "branch": case "HEAD": case "detached": break;
                    default: throw new IOException("无法识别工作树记录");
                }
            bool current = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)).Equals(Path.TrimEndingDirectorySeparator(Root),
                OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
            bool? dirty = null;
            if (!bare && !prunable && Directory.Exists(path))
            {
                var git = new GitClient(path, options, cancel);
                var status = await git.Execute(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"]);
                if (status.ExitCode == 0) dirty = status.Output.Length != 0;
            }
            items.Add(new(path, Get("HEAD "), Get("branch refs/heads/"), items.Count == 0, locked, prunable, current, dirty));
        }
        return [.. items];
    }

    public async Task<string> AddWorktree(string branch, string directory, string commit)
    {
        await Run("check-ref-format", "--branch", Name(branch));
        if (!Path.IsPathFullyQualified(directory)) throw new IOException("工作树目录必须为绝对路径");
        await Run("worktree", "add", "-b", branch, "--", directory, await Resolve(commit));
        return "创建工作树及本地分支";
    }

    public async Task<string> RemoveWorktree(Worktree expected)
    {
        if (!(await Worktrees()).Contains(expected)) throw new IOException("工作树状态已变化，请重新确认");
        if (!expected.CanRemove) throw new IOException("只能移除干净且未锁定的其他附加工作树");
        await Run("worktree", "remove", "--", expected.Path);
        return "已移除工作树";
    }

    public async Task<string> PruneWorktrees(string[] expected)
    {
        var stale = (await Worktrees()).Where(w => w.Prunable && !w.Locked).Select(w => w.Path);
        if (expected.Length == 0 || !stale.Order(StringComparer.Ordinal).SequenceEqual(expected.Order(StringComparer.Ordinal)))
            throw new IOException("失效工作树列表已变化，请重新预览");
        await Run("worktree", "prune", "--expire", "now", "--verbose");
        return "已清理失效记录";
    }

    public async Task<GitTag[]> Tags()
    {
        var data = await Run("for-each-ref", "--sort=refname",
            "--format=%(refname:strip=2)%00%(objecttype)%00%(objectname)%00%(objectname:short)%00%(*objecttype)%00%(*objectname:short)%00%(if:equals=tag)%(objecttype)%(then)%(contents)%(end)%00",
            "refs/tags/");
        return data.Split('\0').Chunk(7).Where(f => f.Length == 7).Select(f =>
            new GitTag(f[0].TrimStart('\r','\n'), f[2], f[5].Length == 0 ? f[3] : f[5], f[1] == "commit" || f[4] == "commit",
                f[1] == "tag" ? f[6].TrimEnd() : null)).ToArray();
    }

    public async Task<string> CreateTag(string name, string? note, string commit)
    {
        if (name.StartsWith('-') || (await Execute(["check-ref-format", "refs/tags/" + name])).ExitCode != 0)
            throw new IOException("标签名称无效");
        string[] annotation = string.IsNullOrWhiteSpace(note) ? ["--no-sign"] : ["-a", "-m", note];
        await Run([.. await DefaultIdentity(), "tag", .. annotation, "--", name, await Resolve(commit)]);
        return "创建本地标签";
    }

    private async Task<string> CheckedTag(GitTag tag)
    {
        var reference = "refs/tags/" + tag.Name;
        await Run("check-ref-format", reference);
        if (tag.Oid.Length is not (40 or 64) || await Optional("show-ref", "--verify", "--hash", reference) != tag.Oid)
            throw new IOException("本地标签已变化，请刷新");
        return reference;
    }

    public async Task<string> DeleteTag(GitTag tag)
    {
        await Run("update-ref", "-d", await CheckedTag(tag), tag.Oid);
        return "已删除本地标签";
    }

    public async Task<string> PublishTag(GitTag tag, Remote remote)
    {
        var reference = await CheckedTag(tag);
        if (await Optional("config", "--bool", "--get", $"remote.{remote.Name}.mirror") == "true")
            throw new IOException("镜像远程不支持单标签发布");
        await PushRef(remote, reference, tag.Oid);
        return "已发布标签";
    }
}
