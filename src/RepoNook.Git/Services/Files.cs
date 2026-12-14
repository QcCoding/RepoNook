using System.Security.Cryptography;
using System.Text;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed partial class GitClient
{
    public const int TextLimit = 1024 * 1024;
    private static async Task<byte[]> ReadTextBytes(Stream stream, string limitMessage)
    {
        using var output = new MemoryStream();
        var buffer = new byte[8192];
        while (await stream.ReadAsync(buffer).ConfigureAwait(false) is var count && count > 0)
        {
            if (output.Length + count > TextLimit) throw new IOException(limitMessage);
            output.Write(buffer, 0, count);
        }
        return output.ToArray();
    }

    public async Task<FileContent> ReadFile(string file)
    {
        var target = LocalPath(file);
        if (Directory.Exists(target)) throw new IOException("请选择普通文件");
        await using var stream = File.OpenRead(target);
        var size = stream.Length;
        byte[] bytes = new byte[Math.Min(size, TextLimit)];
        await stream.ReadExactlyAsync(bytes, cancel);
        bool bom = bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble);
        try
        {
            if (!bytes.Contains((byte)0))
            {
                var offset = bom ? 3 : 0;
                var utf8 = new UTF8Encoding(false, true);
                if (size <= bytes.Length) return new(utf8.GetString(bytes, offset, bytes.Length - offset), bom);
                // A read limit can bisect the last UTF-8 sequence. Keep validation strict for all complete characters.
                var chars = new char[bytes.Length];
                int count = utf8.GetDecoder().GetChars(bytes, offset, bytes.Length - offset, chars, 0, flush: false);
                return new(new string(chars, 0, count), bom, false, true);
            }
        }
        catch (DecoderFallbackException) { }
        return new("", false, true, size > TextLimit);
    }

    public async Task<FileContent> SaveFile(string file, FileContent expected, string text)
    {
        var target = LocalPath(file);
        if (text.Contains('\0') || Utf8.GetByteCount(text) + (expected.Bom ? 3 : 0) > TextLimit)
            throw new IOException("编辑器支持 1 MiB 以内的 UTF-8 文本");
        for (var parent = Path.GetDirectoryName(target); parent != null && Path.GetRelativePath(Root, parent) != "."; parent = Path.GetDirectoryName(parent))
            if (Path.Exists(Path.Combine(parent, ".git"))) throw new IOException("只能保存当前仓库中的普通文件");
        async Task Verify()
        {
            if (expected.Binary || expected.Truncated || await ReadFile(file) != expected)
                throw new IOException("磁盘内容已变化，请重新打开文件后再保存");
        }
        await Verify();
        if (text == expected.Text) return expected;
        var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            await File.WriteAllTextAsync(temp, text, new UTF8Encoding(expected.Bom), cancel);
            await Verify();
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(temp, File.GetUnixFileMode(target));
            File.Move(temp, target, true);
            return new(text, expected.Bom);
        }
        finally { File.Delete(temp); }
    }

    private const int DisplayLines = 60000;

    private static async Task<(string, bool)> ReadDiff(StreamReader input)
    {
        // Apply the byte limit before decoding and never leave a partial line in the patch.
        var bytes = new System.Buffers.ArrayBufferWriter<byte>();
        int lines = 0, end = 0;
        while (true)
        {
            var buffer = bytes.GetMemory(8192);
            var count = await input.BaseStream.ReadAsync(buffer[..8192]).ConfigureAwait(false);
            if (count == 0) break;
            var start = bytes.WrittenCount;
            bytes.Advance(count);
            for (var i = start; i < bytes.WrittenCount; ++i)
            {
                if (i >= DisplayLimit) return (Utf8.GetString(bytes.WrittenSpan[..end]), true);
                if (bytes.WrittenSpan[i] != (byte)'\n') continue;
                if (++lines > DisplayLines) return (Utf8.GetString(bytes.WrittenSpan[..end]), true);
                end = i + 1;
            }
        }
        return (Utf8.GetString(bytes.WrittenSpan), !System.Text.Unicode.Utf8.IsValid(bytes.WrittenSpan));
    }

    private async Task<Patch> CompleteDiff(List<string> command, bool noIndex = false)
    {
        var args = new List<string>(command);
        args.InsertRange(1, ["--unified=2147483647", "--inter-hunk-context=0", "--full-index"]);
        async Task<Patch> Read()
        {
            var result = (await Execute([.. args], reader: ReadDiff)).Require(noIndex ? 1 : 0);
            return new(result.Output, result.Truncated);
        }
        var full = await Read();
        if (!full.Truncated) return full;
        args[1] = "--unified=3";
        return (await Read()) with { Truncated = true, LimitedContext = true };
    }

    private static List<string> DiffArguments(string rename, string action = "diff") =>
        [action, "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", rename, "--src-prefix=a/", "--dst-prefix=b/"];

    public async Task<Patch> Diff(Change change, bool staged = false, Revision? commit = null, bool ignoreSpace = false, bool head = false)
    {
        LocalPath(change.Path);
        if (change.Original != null) LocalPath(change.Original);
        var args = DiffArguments(change.Original != null ? "--find-copies-harder" : "--no-renames");
        if (ignoreSpace) args.Add("-w");
        bool noIndex = commit == null && change.Untracked;
        if (noIndex) args.AddRange(["--no-index", "--", "/dev/null", change.Path]);
        else
        {
            if (commit != null)
            {
                if (commit.Parents.Length == 0)
                {
                    args[0] = "show";
                    args.Add("--format=");
                }
                else args.Add(commit.Parents[0]);
                args.Add(commit.Hash);
            }
            else if (head) args.Add("HEAD");
            else if (staged) args.Add("--cached");
            args.Add("--");
            if (change.Original != null) args.Add(change.Original);
            args.Add(change.Path);
        }
        return await CompleteDiff(args, noIndex);
    }

    public async Task<string> ApplyHunk(Change change, Patch expected, int hunk, string operation)
    {
        if (operation is not ("stage" or "unstage" or "discard")) throw new ArgumentException(nameof(operation));
        LocalPath(change.Path);
        if (change.Conflict || change.Original != null || !(await Changes()).Contains(change) ||
            !(operation == "unstage" ? change.Staged : change.Unstaged))
            throw new IOException("文件状态已变化或不支持按块操作\n" + change.Path);
        if (expected.LimitedContext || expected.Truncated || expected.Binary || await Diff(change, operation == "unstage") != expected)
            throw new IOException("差异已变化或无法完整读取，请重新打开差异\n" + change.Path);
        if (hunk < 0 || hunk >= expected.Hunks.Length) throw new IOException("无法定位所选差异块\n" + change.Path);
        List<string> args = ["apply", "--unidiff-zero", "--whitespace=nowarn"];
        if (operation != "discard") args.Add("--cached");
        if (operation != "stage") args.Add("--reverse");
        (await Execute([.. args, "-"], expected.Select(hunk, operation != "stage"))).Require();
        return operation switch { "stage" => "已暂存差异块", "unstage" => "已取消暂存差异块", _ => "已撤销差异块" };
    }

    private static async Task<string> Digest(string file, CancellationToken token)
    {
        if (!File.Exists(file)) return "-";
        await using var data = File.OpenRead(file);
        return Convert.ToHexString(await SHA256.HashDataAsync(data, token));
    }
    private async Task<string> IndexIdentity() => $"{await Current()}\0{await Head()}\0{await Run("ls-files", "-s", "-z")}";

    public async Task<DiscardPreview> PreviewHardReset(Repository state)
    {
        await CheckHead(state);
        if (!(await Changes()).SequenceEqual(state.Files)) throw new IOException("工作区已改变，请刷新。");
        var hashes = new Dictionary<string, string>();
        foreach (var file in state.Files) hashes[file.Path] = await Digest(LocalPath(file.Path), cancel);
        return new(Root, await IndexIdentity(), state.Files, hashes);
    }
    public async Task<string> Reset(Repository repo, string hash, DiscardPreview? hard = null)
    {
        await CheckHistoryEdit(repo, hash, true);
        if (hard != null)
        {
            if (!(await Changes()).SequenceEqual(hard.Files)) throw new IOException("重置范围已改变，请重新确认。");
            await CheckPreview(hard);
        }
        return await Run("reset", hard != null ? "--hard" : "--mixed", await Resolve(hash));
    }

    public async Task<DiscardPreview> PreviewDiscard(IEnumerable<Change> changes)
    {
        var files = changes.DistinctBy(change => change.Path).ToArray();
        if (files.Length == 0) throw new IOException("请选择要撤销的文件");
        var state = (await Changes()).Where(f => f.Unstaged && !f.Conflict).ToDictionary(f => f.Path);
        var index = Names(files.Length == 1
            ? await Run("ls-files", "--stage", "-z", "--", files[0].Path)
            : await Run("ls-files", "--stage", "-z", "--"));
        var selected = files.Select(f => f.Path).ToHashSet();
        var versions = new Dictionary<string, string>();
        foreach (var record in index)
        {
            var path = record[(record.IndexOf('\t') + 1)..];
            if (!selected.Contains(path)) continue;
            if (record.StartsWith("160000 ", StringComparison.Ordinal)) throw new IOException("子模块不支持文件级撤销\n" + path);
            versions[path] = record;
        }
        var hashes = new Dictionary<string, string>();
        foreach (var change in files)
        {
            var path = LocalPath(change.Path);
            if (state.GetValueOrDefault(change.Path) != change)
                throw new IOException("文件状态已变化，或包含未解决冲突，请重新选择\n" + change.Path);
            if (Directory.Exists(path)) throw new IOException("只能撤销所选文件，不支持目录或子模块\n" + change.Path);
            var readOnly = File.Exists(path) && new FileInfo(path).IsReadOnly;
            hashes[change.Path] = $"{readOnly}\0{versions.GetValueOrDefault(change.Path)}\0{await Digest(path, cancel)}";
        }
        return new(Root, "", files, hashes);
    }

    public async Task<Recovery?> Discard(DiscardPreview preview, bool backup)
    {
        var files = new Dictionary<string, SavedFile>();
        var remaining = 16 * 1024 * 1024;
        var identity = backup ? await IndexIdentity() : "";
        if (backup)
        {
            foreach (var f in preview.Files)
            {
                var path = LocalPath(f.Path);
                var info = new FileInfo(path);
                if (!info.Exists) throw new IOException("快照只支持仍存在的普通文件\n" + f.Path);
                if (info.Length > remaining) throw new IOException("仅支持总计 16 MiB 内的普通文件，未执行撤销\n" + f.Path);
                await using var stream = File.OpenRead(path);
                if (stream.Length > remaining) throw new IOException("快照超出 16 MiB");
                var data = new byte[(int)stream.Length];
                await stream.ReadExactlyAsync(data, cancel);
                remaining -= data.Length;
                files.Add(f.Path, new(data, info.IsReadOnly, OperatingSystem.IsWindows() ? null : File.GetUnixFileMode(path)));
            }
        }
        var current = await PreviewDiscard(preview.Files);
        foreach (var (name, hash) in current.Hashes)
            if (preview.Root != Root || preview.Hashes.GetValueOrDefault(name) != hash)
                throw new IOException("文件或暂存版本已变化，请重新确认撤销\n" + name);
        var tracked = preview.Files.Where(f => !f.Untracked).Select(f => f.Path).ToArray();
        if (tracked.Length > 0)
        {
            var restore = await Execute(["restore", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], string.Join('\0', tracked) + "\0");
            if (restore.ExitCode != 0) throw new IOException("撤销失败，请刷新检查文件状态\n" + Redact(restore.Message));
        }
        foreach (var file in preview.Files.Where(f => f.Untracked))
        {
            try { File.Delete(LocalPath(file.Path)); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                throw new IOException($"部分撤销未完成，请刷新检查文件状态\n{file.Path}: {e.Message}", e);
            }
        }
        if (!backup) return null;
        var hashes = new Dictionary<string, string>();
        foreach (var f in files.Keys) hashes.Add(f, await Digest(LocalPath(f), CancellationToken.None));
        return new(preview with { Index = identity, Hashes = hashes }, files);
    }

    private async Task CheckPreview(DiscardPreview preview)
    {
        if (Root != preview.Root || preview.Index != await IndexIdentity()) throw new IOException("仓库、分支或暂存区已变化。");
        foreach (var (name, hash) in preview.Hashes)
            if (hash != await Digest(LocalPath(name), cancel)) throw new IOException($"文件已变化 {name}");
    }

    public async Task Recover(Recovery recovery)
    {
        var expected = recovery.Expected;
        if (Root != expected.Root || recovery.Files.Count == 0) throw new IOException("当前仓库没有可用快照");
        if (expected.Index != await IndexIdentity()) throw new IOException("分支、HEAD 或暂存区已变化，未恢复");
        async Task<string> Verify(string name)
        {
            var path = LocalPath(name);
            if (Directory.Exists(path)) throw new IOException("快照只支持普通文件\n" + name);
            if (expected.Hashes[name] != await Digest(path, cancel)) throw new IOException("撤销后文件已变化，拒绝覆盖\n" + name);
            return path;
        }
        // Check every destination before replacing the first one. A failed retry must
        // only revisit files that were not already restored successfully.
        foreach (var name in recovery.Files.Keys) await Verify(name);
        foreach (var name in recovery.Files.Keys.Reverse().ToArray())
        {
            var file = recovery.Files[name];
            var path = await Verify(name);
            var temp = Path.Combine(Path.GetDirectoryName(path)!, ".reponook-" + Guid.NewGuid().ToString("N"));
            try
            {
                await File.WriteAllBytesAsync(temp, file.Data, cancel);
                if (!OperatingSystem.IsWindows() && file.Mode is { } mode) File.SetUnixFileMode(temp, mode);
                else if (file.ReadOnly) new FileInfo(temp).IsReadOnly = true;
                await Verify(name);
                File.Move(temp, path, overwrite: expected.Hashes[name] != "-");
                recovery.Files.Remove(name);
            }
            finally
            {
                if (File.Exists(temp))
                {
                    if (file.ReadOnly) new FileInfo(temp).IsReadOnly = false;
                    File.Delete(temp);
                }
            }
        }
    }
}

public sealed record DiscardPreview(string Root, string Index, Change[] Files, Dictionary<string, string> Hashes);
public sealed record SavedFile(byte[] Data, bool ReadOnly, UnixFileMode? Mode);
public sealed record Recovery(DiscardPreview Expected, Dictionary<string, SavedFile> Files);
