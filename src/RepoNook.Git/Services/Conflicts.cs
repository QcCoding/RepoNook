using System.Security.Cryptography;
using System.Text;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed record ConflictState(string Path, string Index, string Hash, FileContent? Working, string? Ours, string? Theirs, MergeText Merge, int MarkerSize);

public sealed partial class GitClient
{
    private const string ConflictSizeMessage = "冲突编辑支持 1 MiB 以内的文本";
    private static string ConflictText(byte[] data)
    {
        if (data.Contains((byte)0)) throw new IOException(ConflictSizeMessage);
        try { return new UTF8Encoding(false, true).GetString(data); }
        catch (DecoderFallbackException e) { throw new IOException("冲突编辑需要 UTF-8 文本", e); }
    }

    public async Task<ConflictState> ReadConflict(string path)
    {
        var file = LocalPath(path);
        var index = await Run("ls-files", "--unmerged", "-z", "--", path);
        if (index.Length == 0) throw new IOException("此文件已无未解决的冲突");
        if (Directory.Exists(file)) throw new IOException("冲突编辑仅支持普通文本文件");
        FileContent? working = null;
        string hash = "-";
        if (File.Exists(file))
        {
            await using var input = File.OpenRead(file);
            var bytes = await ReadTextBytes(input, ConflictSizeMessage);
            hash = Convert.ToHexString(SHA256.HashData(bytes));
            working = new(ConflictText(bytes), false);
        }
        var versions = new string?[4];
        foreach (var record in Names(index))
        {
            var tab = record.IndexOf('\t');
            if (tab < 0 || record[(tab + 1)..] != path || record[..tab].Split(' ') is not [var mode, var oid, var number] ||
                !int.TryParse(number, out int stage) || stage is < 1 or > 3)
                throw new IOException("无法解析冲突阶段");
            if (mode is not ("100644" or "100755")) throw new IOException("冲突编辑仅支持普通文本文件");
            var blob = await Execute(["cat-file", "blob", oid], reader: async reader =>
                (ConflictText(await ReadTextBytes(reader.BaseStream, ConflictSizeMessage)), false));
            versions[stage] = blob.Require().Output;
        }
        var ancestor = versions[1];
        var ours = versions[2];
        var theirs = versions[3];
        var attribute = Names(await Run("check-attr", "-z", "conflict-marker-size", "--", path)).LastOrDefault();
        int width = int.TryParse(attribute, out var configured) && configured is > 0 and <= TextLimit ? configured : 7;
        MergeText? reference = null;
        if (ours != null && theirs != null && !string.IsNullOrEmpty(ancestor) && working?.Text.Contains(new string('<', width)) == true)
        {
            var temp = Directory.CreateTempSubdirectory("RepoNook-merge-");
            string baseFile = Path.Combine(temp.FullName, "base"), a = Path.Combine(temp.FullName, "ours"), b = Path.Combine(temp.FullName, "theirs");
            try
            {
                await File.WriteAllTextAsync(baseFile, ancestor ?? "", cancel);
                await File.WriteAllTextAsync(a, ours, cancel);
                await File.WriteAllTextAsync(b, theirs, cancel);
                Task<Result> Reference(string style) => Execute(["merge-file", "-p", style, "--marker-size", width.ToString(),
                    "-L", "ours", "-L", "base", "-L", "theirs", a, baseFile, b]);
                var result = await Reference("--zdiff3");
                if (result.ExitCode == 129) result = await Reference("--diff3");
                if (result.ExitCode is >= 1 and <= 127 && !result.Truncated)
                {
                    var canonical = result.Output;
                    var original = working.Text;
                    if (!original.Contains("\r\n")) canonical = canonical.Replace("\r\n", "\n");
                    else if (!original.Replace("\r\n", "").Contains('\n'))
                        canonical = canonical.Replace("\r\n", "\n").Replace("\n", "\r\n");
                    reference = MergeText.Parse(canonical, width);
                }
            }
            finally
            {
                File.Delete(a); File.Delete(b); File.Delete(baseFile); temp.Delete();
            }
        }
        var merge = MergeText.Parse(working?.Text ?? "", width, reference, ancestor, ours, theirs);
        return new(path, index, hash, working, ours, theirs, merge, width);
    }
    public async Task<string> AcceptConflict(ConflictState expected, string? text, bool stage)
    {
        string path = expected.Path, local = LocalPath(path);
        async Task Verify(string expectedHash)
        {
            if (await Run("ls-files", "--unmerged", "-z", "--", path) != expected.Index ||
                Directory.Exists(local) || await Digest(LocalPath(path), cancel) != expectedHash)
                throw new IOException("冲突内容或暂存区已变化，请重新读取");
        }
        await Verify(expected.Hash);
        var hash = expected.Hash;
        if (text != expected.Working?.Text)
        {
            if (text == null)
            {
                File.Delete(local);
                hash = "-";
            }
            else
            {
                if (expected.Working?.Text is { } previous && previous.Contains("\r\n") && !previous.Replace("\r\n", "").Contains('\n'))
                    text = text.Replace("\r\n", "\n").Replace("\n", "\r\n");
                if (text.Contains('\0') || Utf8.GetByteCount(text) > TextLimit) throw new IOException(ConflictSizeMessage);
                var data = Utf8.GetBytes(text);
                var temp = Path.Combine(Path.GetDirectoryName(local)!, ".reponook-" + Guid.NewGuid().ToString("N"));
                try
                {
                    await File.WriteAllBytesAsync(temp, data, cancel);
                    if (!OperatingSystem.IsWindows())
                    {
                        var mode = File.Exists(local) ? File.GetUnixFileMode(local) :
                            (UnixFileMode)(expected.Index.Contains("100755 ") ? 493 : 420);
                        File.SetUnixFileMode(temp, mode);
                    }
                    await Verify(expected.Hash);
                    File.Move(temp, local, expected.Working != null);
                }
                finally { File.Delete(temp); }
                hash = Convert.ToHexString(SHA256.HashData(data));
            }
        }
        if (!stage) return "已保存合并草稿";
        await Verify(hash);
        return await Stage([path]);
    }
}
