using System.IO.Compression;
using System.Text.RegularExpressions;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    private const long Large = 64L * 1024 * 1024;

    // Git can change HEAD before reporting an error (e.g. a hook). In this case
    // retain the index corresponding to that commit, even after cancellation.
    private async Task<string> WithPrivateIndex(Func<string, Task<string>> action, bool committing = false)
    {
        var real = await Run("rev-parse", "--path-format=absolute", "--git-path", "index");
        var guard = real + ".lock";
        var draft = real + ".reponook-" + Guid.NewGuid().ToString("N");
        var head = committing ? await Head() : null;
        try { using var acquired = File.Open(guard, FileMode.CreateNew, FileAccess.Write, FileShare.None); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new IOException("无法锁定暂存区，请稍后重试\n" + e.Message, e);
        }
        bool keepDraft = false;
        try
        {
            if (File.Exists(real)) File.Copy(real, draft);
            bool publish = false;
            try
            {
                var result = await action(draft);
                if (!committing) cancel.ThrowIfCancellationRequested();
                publish = true;
                return result;
            }
            finally
            {
                if (!publish && committing) publish = await new GitClient(Root, options).Head() != head;
                if (publish && File.Exists(draft))
                {
                    keepDraft = true;
                    try { File.Move(draft, real, true); }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        throw new IOException($"写回暂存区失败\n{ex.Message}\n索引副本：{draft}", ex);
                    }
                }
            }
        }
        finally
        {
            File.Delete(guard);
            if (!keepDraft) File.Delete(draft);
            File.Delete(draft + ".lock");
        }
    }

    public async Task<string> Stage(IEnumerable<string> paths, bool unstage = false)
    {
        var files = paths.Distinct().ToArray();
        if (files.Length == 0) throw new InvalidOperationException("请选择文件");
        foreach (var file in files) LocalPath(file);
        return await WithPrivateIndex(async index =>
        {
            if (unstage)
            {
                string[] args = (await Head()).Length == 0
                    ? ["rm", "--cached", "--ignore-unmatch", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"]
                    : ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul", "HEAD"];
                return (await Execute(args, string.Join('\0', files) + "\0", index: index)).Require().Message;
            }
            return await Add(index, files);
        });
    }

    private async Task<string> Add(string index, string[] paths)
    {
        var normal = new List<string>();
        var large = new List<(string Name, long Size)>();
        var conflicts = (await Changes()).Where(f => f.Conflict).Select(f => f.Path).ToHashSet();
        foreach (string file in paths)
        {
            string local = LocalPath(file);
            if (Directory.Exists(local)) throw new IOException($"请选择具体文件，不能整目录暂存 {file}");
            var info = new FileInfo(local);
            if (info.Exists && conflicts.Contains(file))
            {
                // Git honors conflict-marker-size and only reports markers introduced by the merge.
                var check = await Execute(["diff", "--no-ext-diff", "--check", "--", file], index: index);
                if (Lines(check.Output).Any(line => line.EndsWith(": leftover conflict marker", StringComparison.Ordinal)))
                    throw new IOException("请先处理剩余的冲突标记");
                check.Require(2);
            }
            if (!info.Exists || info.Length < Large) normal.Add(file);
            else large.Add((file, info.Length));
        }
        var output = new List<string>();
        if (normal.Count != 0)
            output.Add((await Execute(["add", "--pathspec-from-file=-", "--pathspec-file-nul"], string.Join('\0', normal) + "\0",
                index: index, report: true)).Require().Message);
        for (int i = 0; i < large.Count; ++i)
        {
            var (file, size) = large[i];
            Progress?.Invoke($"暂存大文件 {i + 1}/{large.Count} · {size / 1048576} MiB · {file}");
            output.Add(await AddLarge(index, file, size));
        }
        return string.Join("\n", output.Where(line => line.Length != 0));
    }

    private async Task<string> AddLarge(string index, string file, long size)
    {
        var attrs = Names(await Run("check-attr", "-z", "filter", "text", "crlf", "eol", "ident", "working-tree-encoding", "--", file));
        var values = attrs.Chunk(3).ToDictionary(a => a[1], a => a[2]);
        List<string> args = [];
        var lfs = values["filter"] == "lfs";
        bool stream = false;
        if (lfs)
        {
            if ((await Optional("config", "--get", "filter.lfs.process")).Length == 0 &&
                (await Optional("config", "--get", "filter.lfs.clean")).Length == 0)
                throw new IOException($"Git LFS 过滤器尚未启用，暂存区未更改\n{file}\n请安装 Git LFS，在仓库根目录运行 git lfs install --local 后重试。");
            args.AddRange(["-c", "filter.lfs.required=true"]);
        }
        else if ((OperatingSystem.IsWindows() || !Environment.Is64BitProcess) && size > uint.MaxValue)
            throw new IOException($"单个文件达到 4 GiB，请先配置 Git LFS\n{file}（{size} 字节）\n" +
                "当前平台的 Git 可能截断此文件或无法读回。暂存区未更改。\n" +
                "请确认远程仓库支持该大小的 Git LFS 文件，然后在仓库根目录用 PowerShell 运行\n" +
                $"git lfs install --local\ngit lfs track --filename -- '{file.Replace("'", "''")}'\n" +
                "刷新后将 .gitattributes 和文件一起暂存。");
        else if (values.Values.All(v => v is "unspecified" or "unset"))
        {
            var sample = new byte[65536];
            await using var input = File.OpenRead(LocalPath(file));
            await input.ReadExactlyAsync(sample, cancel);
            if (sample.AsSpan(0, 8192).Contains((byte)0))
            {
                stream = true;
                args.AddRange(["-c", "core.autocrlf=false", "-c", "core.bigFileThreshold=32m"]);
                using var compressed = new MemoryStream();
                using (var deflate = new DeflateStream(compressed, CompressionLevel.Fastest, true)) deflate.Write(sample);
                if (compressed.Length >= sample.Length * 98 / 100) args.AddRange(["-c", "pack.compression=0"]);
            }
        }
        var result = (await Execute([.. args, "add", "--", file], index: index, report: true)).Require();
        if (lfs)
        {
            var pointer = (await Execute(["show", ":" + file], limit: 1024, index: index)).Require();
            if (pointer.Truncated || !pointer.Text.StartsWith("version https://git-lfs.github.com/spec/v1\n") ||
                !Lines(pointer.Text).Contains($"size {size}") || !LfsHash().IsMatch(pointer.Text))
                throw new IOException("Git LFS 指针校验失败，暂存区未更改\n" + file);
        }
        else if (stream && (await Execute(["cat-file", "-s", ":" + file], index: index)).Require().Text != size.ToString())
            throw new IOException("大文件大小校验失败，暂存区未更改\n" + file);
        return result.Message;
    }

    [GeneratedRegex(@"(?m)^oid sha256:[a-fA-F0-9]{64}$")]
    private static partial Regex LfsHash();

    public async Task<string> Commit(Repository expected, string message, bool amend, bool stagedOnly)
    {
        if (string.IsNullOrWhiteSpace(message)) throw new ArgumentException("提交信息不能为空");
        var all = !stagedOnly && !expected.Files.Any(f => f.Staged) && expected.Files.Any(f => f.Unstaged);
        if (expected.Operation.Length > 0 && all) throw new InvalidOperationException("请先完成当前 Git 操作\n冲突解决后请暂存文件并使用继续操作。");
        return await WithPrivateIndex(async index =>
        {
            await CheckHead(expected);
            var files = await Changes();
            if (files.Any(f => f.Conflict)) throw new InvalidOperationException("请先解决冲突");
            if (all && files.Any(f => f.Staged))
                throw new IOException("暂存区已变化，请刷新后确认提交范围\n已有暂存内容时只提交暂存区。");
            if (!files.SequenceEqual(expected.Files)) throw new IOException("待提交文件已变化，请重新确认提交范围");
            if (all)
            {
                var selected = files.SelectMany(RelatedPaths).Distinct().ToArray();
                await Add(index, selected);
                var staged = await Execute(["diff", "--cached", "--name-only", "--no-renames", "-z", "--"], index: index);
                if (staged.ExitCode != 0 || staged.Truncated) throw new IOException("无法检查待提交的暂存区");
                if (Names(staged.Output).Except(selected).Any()) throw new IOException("待提交文件已变化，请重新确认提交范围");
            }
            var args = await DefaultIdentity();
            args.Add("commit");
            if (amend) args.Add("--amend");
            return (await Execute([.. args, "-F", "-"], message, index: index, report: true)).Require().Message;
        }, true);
    }
    private async Task<List<string>> DefaultIdentity()
    {
        List<string> args = [];
        foreach (var (key, value) in new[] { ("user.name", options.UserName), ("user.email", options.UserEmail) })
            if (value.Length > 0 && (await Execute(["config", "--get", key])).ExitCode == 1)
                args.AddRange(["-c", key + "=" + value]);
        return args;
    }
    public async Task CheckHead(Repository expected)
    {
        if (expected.Path != Root || expected.Branch != await Current() || expected.Head != await Head())
            throw new IOException("分支或 HEAD 已发生变化，请刷新后重试。");
    }
}
