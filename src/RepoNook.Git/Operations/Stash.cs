using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    private static IEnumerable<string> RelatedPaths(Change change)
    {
        yield return change.Path;
        if (change.Original != null && (change.Index == 'R' || change.Worktree == 'R')) yield return change.Original;
    }
    private async Task ResetPaths(string index, string tree, IEnumerable<string> paths)
    {
        var names = paths.Distinct().ToArray();
        if (names.Length == 0) return;
        (await Execute(["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul", tree],
            string.Join('\0', names) + "\0", index: index)).Require();
    }

    public Task<string> Stash(string message, IEnumerable<string>? paths = null, bool untracked = true)
    {
        return WithPrivateIndex(async index =>
        {
            var repo = await Inspect();
            if (repo.Files.Any(f => f.Conflict) || repo.Head.Length == 0)
                throw new IOException("请先提交初始版本并解决冲突。");
            var requested = paths?.ToHashSet() ?? repo.Files.Select(f => f.Path).ToHashSet();
            if (requested.Except(repo.Files.Select(f => f.Path)).Any()) throw new IOException("储藏范围已改变。");
            var scope = repo.Files.Where(f => requested.Contains(f.Path) && (untracked || !f.Untracked))
                .SelectMany(RelatedPaths).ToHashSet();
            if (scope.Count == 0) throw new IOException("没有符合条件的文件。");
            var tracked = repo.Files.Where(f => !f.Untracked).SelectMany(RelatedPaths).ToHashSet();
            var extra = repo.Files.Where(f => f.Untracked && scope.Contains(f.Path)).Select(f => f.Path).ToHashSet();
            if (!untracked && extra.Count != 0) throw new IOException("删除或重命名处存在新文件，请包含未跟踪文件。");
            extra.ExceptWith(tracked);
            var before = new Dictionary<string, string>();
            foreach (var file in scope) before[file] = await Digest(LocalPath(file), cancel);
            string temp = index + ".tree";
            async Task<string> Tree(string path) => (await Execute(["write-tree"], index: path)).Require().Text;
            async Task<string> Parent(string tree, string title, params string[] parents) => await Run(
                ["commit-tree", tree, .. parents.SelectMany(p => new[] { "-p", p }), "-m", title]);
            try
            {
                var original = await Tree(index);
                // Isolate staged changes before creating the second parent of the stash.
                File.Copy(index, temp);
                var unrelated = repo.Files.Where(f => f.Staged).SelectMany(RelatedPaths).Except(scope).ToArray();
                await ResetPaths(temp, repo.Head, unrelated);
                var savedIndex = await Parent(await Tree(temp), "index on selected paths", repo.Head);
                var indexed = Names(await Run("ls-files", "-z")).ToHashSet();
                await Add(index, scope.Where(f => indexed.Contains(f) || before[f] != "-").ToArray());
                var working = await Tree(index);
                await ResetPaths(temp, working, scope.Except(extra));
                var workTree = await Tree(temp);
                List<string> parents = [repo.Head, savedIndex];
                if (extra.Count > 0)
                {
                    (await Execute(["read-tree", "--empty"], index: temp)).Require();
                    await ResetPaths(temp, working, extra);
                    parents.Add(await Parent(await Tree(temp), "untracked files on selected paths"));
                }
                var note = $"On {repo.Title}: {(string.IsNullOrWhiteSpace(message) ? "RepoNook" : message.Trim())}";
                var hash = await Parent(workTree, note, [.. parents]);
                await CheckHead(repo);
                foreach (var (path, digest) in before)
                    if (await Digest(LocalPath(path), cancel) != digest) throw new IOException($"储藏期间文件已变化 {path}");
                await Run("stash", "store", "-m", note, hash);
                // Only clean paths that differ from the base in this working tree snapshot.
                var changes = Names(await Run("diff", "--name-only", "--no-renames", "-z", repo.Head, working, "--"))
                    .Where(scope.Contains).ToArray();
                if (changes.Length > 0)
                    (await Execute(["restore", "--staged", "--worktree", $"--source={repo.Head}",
                        "--pathspec-from-file=-", "--pathspec-file-nul"], string.Join('\0', changes) + "\0", index: index)).Require();
                if (unrelated.Length > 0) await ResetPaths(index, original, unrelated);
                return $"已储藏 {scope.Count} 个路径";
            }
            finally { File.Delete(temp); File.Delete(temp + ".lock"); }
        });
    }

    public async Task<string> ChangeStash(RefItem item, string operation)
    {
        async Task<string> Lookup() => (await Inspect()).Stashes.FirstOrDefault(s => s.Hash == item.Hash)?.Name
            ?? throw new IOException("储藏已变化。");
        var reference = await Lookup();
        if (operation == "drop") return await Run("stash", "drop", reference);
        if (operation is not ("apply" or "pop")) throw new ArgumentException(nameof(operation));
        Result? result = null;
        await WithPrivateIndex(async index =>
        {
            var touched = new HashSet<string>();
            foreach (var rev in new[] { item.Hash, item.Hash + "^2" })
                touched.UnionWith(Names(await Run("diff", "--name-only", "--no-renames", "-z", item.Hash + "^1", rev, "--")));
            var untracked = await Optional("rev-parse", "--verify", item.Hash + "^3");
            if (untracked.Length > 0) touched.UnionWith(Names(await Run("ls-tree", "-r", "-z", "--name-only", untracked)));
            var other = Names(await Run("diff", "--cached", "--no-renames", "--name-only", "-z")).Except(touched).ToArray();
            var original = (await Execute(["write-tree"], index: index)).Require().Text;
            await ResetPaths(index, "HEAD", other);
            result = await Execute(["stash", "apply", "--index", item.Hash], index: index);
            await ResetPaths(index, original, other);
            // Publish the conflict stages on failure. A failed pop always keeps its stash.
            return result.Message;
        });
        var output = result!.Require().Message;
        if (operation == "pop") await Run("stash", "drop", await Lookup());
        return output;
    }
}
