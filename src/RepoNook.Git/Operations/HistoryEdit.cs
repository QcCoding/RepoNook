using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    public async Task<bool> ContainsCommit(Repository expected, string hash)
    {
        await CheckHead(expected);
        return (await Execute(["merge-base", "--is-ancestor", Name(hash), expected.Head])).Require(1).ExitCode == 0;
    }

    public async Task CheckHistoryEdit(Repository expected, string target, bool requireAncestor)
    {
        await CheckHead(expected);
        if (expected.Detached || expected.Operation != "" || (await Inspect()).Operation != "")
            throw new IOException("请签出本地分支并完成当前 Git 操作。");
        if (requireAncestor && (await Execute(["merge-base", "--is-ancestor", Name(target), expected.Head])).Require(1).ExitCode == 1)
            throw new IOException("目标提交不在当前分支历史中。");
    }
    public async Task<string> Squash(Repository expected, string[] hashes, string message)
    {
        if (hashes.Length < 2 || string.IsNullOrWhiteSpace(message)) throw new ArgumentException("请选择连续提交并填写合并信息。");
        await CheckHistoryEdit(expected, expected.Head, false);
        var selected = hashes.ToHashSet();
        var log = await History(new(), 0, hashes.Length);
        if (selected.Count != hashes.Length || log.Length != hashes.Length || log.Any(r => !selected.Contains(r.Hash) || r.Parents.Length > 1))
            throw new IOException("只能合并包含 HEAD 的连续非合并提交。");
        if ((await Changes()).Length != 0) throw new IOException("合并提交要求工作区及暂存区干净。");
        var reference = "refs/heads/" + expected.Branch;
        var before = log[^1].Parents.FirstOrDefault();
        // Once the ref has moved, finish or roll back even if the UI cancels.
        var revert = new GitClient(Root, options);
        cancel.ThrowIfCancellationRequested();
        if (before == null) await revert.Run("update-ref", "-d", reference, expected.Head);
        else await revert.Run("update-ref", "-m", "RepoNook: prepare squash", reference, before, expected.Head);
        try
        {
            var snapshot = await Inspect();
            if (snapshot.Branch != expected.Branch || snapshot.Head != (before ?? "") || snapshot.Files.Any(f => f.Unstaged))
                throw new IOException("整理期间工作区发生变化。");
            return await Commit(snapshot, message, false, true);
        }
        catch
        {
            if (await revert.Head() == (before ?? "") && await revert.Current() == expected.Branch)
                await revert.Run("update-ref", "-m", "RepoNook: restore squash", reference, expected.Head, before ?? new string('0', expected.Head.Length));
            throw;
        }
    }
    public static Dictionary<string, string> ValidatePlan(string text)
    {
        var result = new Dictionary<string, string>();
        bool picked = false;
        foreach (var line in Lines(text))
        {
            var parts = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length != 2 || parts[0] is not ("pick" or "drop" or "fixup") ||
                parts[0] == "fixup" && !picked || parts[1].Length is not (40 or 64) ||
                !parts[1].All(Uri.IsHexDigit) || !result.TryAdd(parts[1], parts[0]))
                throw new ArgumentException("整理计划无效。每行只能使用 pick、fixup、drop 和完整提交号。");
            picked |= parts[0] == "pick";
        }
        if (!picked || result.Count > 50) throw new ArgumentException("需保留至少一条提交，最多整理 50 条。");
        return result;
    }

    public static int EditSequence(string file, string plan)
    {
        try
        {
            var todo = new FileInfo(file);
            if (todo.Name != "git-rebase-todo" || todo.Directory?.Name != "rebase-merge" ||
                !todo.Exists || todo.Attributes.HasFlag(FileAttributes.ReparsePoint)) return 1;
            var steps = ValidatePlan(plan);
            HashSet<string> seen = [];
            foreach (var line in File.ReadLines(file).Select(l => l.Trim()).Where(l => l != "" && !l.StartsWith('#')))
            {
                var tokens = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (tokens.Length < 2 || tokens[0] != "pick") return 1;
                var id = steps.Keys.Single(k => k.StartsWith(tokens[1], StringComparison.Ordinal));
                if (!seen.Add(id)) return 1;
            }
            if (seen.Count != steps.Count) return 1;
            File.WriteAllText(file, string.Concat(steps.Select(s => $"{s.Value} {s.Key}\n")));
            return 0;
        }
        catch { return 1; }
    }
    public async Task<string> Reorder(Repository repo, string plan)
    {
        await CheckHead(repo);
        if (repo.Detached || (await Changes()).Length != 0) throw new IOException("请先签出分支并清理工作区。");
        var steps = ValidatePlan(plan);
        string start = await Resolve($"HEAD~{steps.Count}");
        var commits = Lines(await Run("rev-list", "--parents", "--max-count=51", start + "..HEAD"));
        if (commits.Length != steps.Count || commits.Any(c => c.Split(' ') is not [var hash, _] || !steps.ContainsKey(hash)))
            throw new IOException("只能整理 HEAD 末尾连续的非根、非合并提交。");
        return (await Execute(["-c","rebase.abbreviateCommands=false","-c","core.commentChar=#","rebase","-i",
            "--no-autostash","--no-update-refs","--no-autosquash","--no-rebase-merges","--reapply-cherry-picks",start],
            sequence: plan)).Require().Message;
    }
}
