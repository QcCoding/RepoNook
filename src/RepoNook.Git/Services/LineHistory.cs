using RepoNook.Core.Models;
using System.Text.RegularExpressions;

namespace RepoNook.Git;

public sealed record Attribution(int Line, string Hash, int OriginLine, string OriginPath, string Author, string Email, string Summary, string Content)
{
    public bool Local => Hash.All(c => c == '0');
    public string Short => Local ? "未提交" : Hash[..8];
    public long Timestamp { get; init; }
    public string DisplayDate => Local || Timestamp is < -62135596800 or > 253402300799 ? "" :
        Revision.FormatDate(DateTimeOffset.FromUnixTimeSeconds(Timestamp));
    public bool Modified { get; init; }
    public Attribution? Previous { get; init; }
}

public sealed record LineEntry(Revision Commit, string Message, string Path, string? Previous, int Line, bool Left, string Patch);
public sealed record LinePage(LineEntry[] Entries, bool HasMore, bool Incomplete);

public sealed partial class GitClient
{
    private static string Unquote(string value)
    {
        if (!value.StartsWith('"') || !value.EndsWith('"')) return value;
        return Regex.Unescape(value[1..^1]);
    }

    private const string LineSizeError = "行历史仅支持不超过 1 MiB 的文本文件";
    private static int LineCount(string text) =>
        text.Count(c => c == '\n') + (text.Length > 0 && !text.EndsWith('\n') ? 1 : 0);

    private async Task<string?> HistoricalContent(string commit, string file, bool previous)
    {
        var blob = commit + ":" + file;
        var size = await Execute(["cat-file", "-s", blob]);
        if (size.ExitCode != 0) throw new IOException(previous ? "无法读取修改前文件大小" : "无法读取历史文件大小");
        if (!int.TryParse(size.Text, out var length) || length > TextLimit)
        {
            if (previous) return null;
            throw new IOException(LineSizeError);
        }
        var raw = await Execute(["cat-file", "blob", blob], reader: async input =>
        {
            var bytes = await ReadTextBytes(input.BaseStream, LineSizeError);
            return (Utf8.GetString(bytes), !System.Text.Unicode.Utf8.IsValid(bytes));
        });
        if (raw.ExitCode != 0) throw new IOException(previous ? "无法读取修改前文件" : "无法读取历史文件");
        if (previous && (raw.Truncated || raw.Output.Contains('\0'))) return null;
        if (raw.Truncated) throw new IOException("历史文件不是 UTF-8 文本");
        if (!previous && (raw.Output.Contains('\0') || LineCount(raw.Output) > DisplayLines))
            throw new IOException("行历史仅支持不超过 60000 行的文本文件");
        return raw.Output;
    }

    public async Task<Attribution[]> Annotations(string file, string? content = null, string? revision = null)
    {
        LocalPath(file);
        if (revision != null)
        {
            var hash = await Resolve(revision);
            if (await HistoricalContent(hash, file, false) == "") return [];
            return await BlameLines(file, null, hash, "无法读取历史行来源");
        }
        if (content == null)
        {
            var disk = await ReadFile(file);
            if (disk.Binary || disk.Truncated) throw new IOException("二进制或超过 1 MiB 的文件不支持批注");
            return await BlameLines(file, null, null, "无法读取文件批注（文件须已有提交记录）");
        }
        if (Utf8.GetByteCount(content) > TextLimit || content.Contains('\0')) throw new IOException(LineSizeError);
        if (LineCount(content) > DisplayLines) throw new IOException("文件行数较多，行历史预览最多支持 60000 行");
        if (content == "") return [];
        var head = await Head();
        if (head == "" || await Run("ls-tree", "-z", head, "--", file) == "") return [];
        var entries = await BlameLines(file, content, null, "无法读取行提交来源");
        if (await Head() != head) throw new IOException("仓库提交已变化，请刷新后重试");
        if (entries.Any(line => line.Local)) await PreviousOrigins(file, head, content, entries);
        return entries;
    }

    private async Task<Attribution[]> BlameLines(string file, string? content, string? revision, string error)
    {
        List<string> args = ["blame", "--line-porcelain", "--encoding=UTF-8"];
        if (revision != null) args.Add(revision);
        else if (content != null) args.AddRange(["--contents", "-"]);
        args.AddRange(["--", file]);
        var raw = await Execute([.. args], content);
        if (raw.ExitCode != 0) throw new IOException(error);
        if (raw.Truncated) throw new IOException("文件过大，无法完整读取逐行批注。");
        var lines = raw.Output.Split('\n');
        List<Attribution> result = [];
        for (int i = 0; i < lines.Length && lines[i].Length > 0; i++)
        {
            var parts = lines[i].Split(' ');
            var path = file;
            string author = "", mail = "", summary = "";
            long timestamp = 0;
            while (++i < lines.Length && !lines[i].StartsWith('\t'))
            {
                var field = lines[i];
                if (field.StartsWith("author ")) author = field[7..];
                else if (field.StartsWith("author-mail ")) mail = field[12..].Trim('<', '>');
                else if (field.StartsWith("author-time ")) long.TryParse(field.AsSpan(12), out timestamp);
                else if (field.StartsWith("summary ")) summary = field[8..];
                else if (field.StartsWith("filename ")) path = Unquote(field[9..]);
            }
            if (i == lines.Length || parts.Length < 3) throw new IOException("逐行批注不完整。");
            if (content == null && revision == null && parts[0].All(c => c == '0'))
            {
                author = "未提交";
                summary = "本地未提交更改";
            }
            result.Add(new(int.Parse(parts[2]), parts[0], int.Parse(parts[1]), path, author, mail, summary, lines[i][1..].TrimEnd('\r')) { Timestamp = timestamp });
        }
        return result.ToArray();
    }
    private async Task PreviousOrigins(string path, string head, string content, Attribution[] entries)
    {
        var old = await HistoricalContent(head, path, true);
        if (old == null) return;
        static string Normalize(string text) => text.Replace("\r\n", "\n").Replace('\r', '\n');
        var folder = Directory.CreateTempSubdirectory("RepoNook-lines-");
        var original = Path.Combine(folder.FullName, "before");
        try
        {
            await File.WriteAllTextAsync(original, Normalize(old), Utf8, cancel);
            var diff = (await Execute(["diff", "--no-index", "-U0", "--inter-hunk-context=0", "--no-ext-diff", "--no-textconv",
                "--no-color", "--", original, "-"], Normalize(content), reader: ReadDiff)).Require(1);
            if (diff.Truncated) return;
            var previous = await BlameLines(path, null, head, "无法读取修改前行来源");
            foreach (var block in new Patch(diff.Output).Hunks)
            {
                for (int offset = 0; offset < Math.Min(block.Removed, block.Added); ++offset)
                {
                    var current = block.After + offset - 1;
                    var before = block.Before + offset - 1;
                    if (current >= entries.Length || before >= previous.Length || !entries[current].Local) continue;
                    entries[current] = entries[current] with { Previous = previous[before] };
                }
            }
        }
        finally { File.Delete(original); folder.Delete(); }
    }

    public async Task<Attribution> Origin(string path, int line, string? snapshot = null, string? revision = null)
    {
        if (snapshot == null && revision == null)
        {
            var disk = await ReadFile(path);
            if (disk.Binary || disk.Truncated) throw new IOException(LineSizeError);
            snapshot = disk.Text;
        }
        var annotations = await Annotations(path, snapshot, revision);
        var result = annotations.FirstOrDefault(a => a.Line == line) ?? throw new IOException("此行没有可以追溯的提交。");
        if (!result.Local || revision != null) return result;
        if (result.Previous == null) throw new IOException("新增行尚未提交。");
        return result.Previous with { Modified = true };
    }

    public async Task<LinePage> LineHistory(Attribution origin, int skip = 0)
    {
        LocalPath(origin.OriginPath);
        if (origin.Hash.Length is < 7 or > 64 || !origin.Hash.All(char.IsAsciiHexDigit)) throw new IOException("无效的提交编号");
        if (origin.Local || origin.OriginLine is < 1 or > TextLimit || skip is < 0 or > 10000)
            throw new IOException("无效的行历史范围");
        var data = (await Execute(["log", "--first-parent", "--no-ext-diff", "--no-textconv", "--no-color",
            "--src-prefix=a/", "--dst-prefix=b/", "--format=%x00%H%x00%P%x00%an%x00%ae%x00%aI%x00%B%x00",
            $"--max-count={skip + 21}", "-L", $"{origin.OriginLine},{origin.OriginLine}:{origin.OriginPath}", Name(origin.Hash)],
            reader: ReadDiff)).Require();
        var entries = new List<LineEntry>();
        foreach (var f in data.Output.Split('\0').Skip(1).Chunk(7).Skip(skip))
        {
            if (f.Length != 7) break;
            string? path = null, previous = null;
            int oldLine = 0, newLine = 0, target = 0, fallback = 0;
            foreach (var line in Lines(f[6]))
            {
                if (line.StartsWith("@@ "))
                {
                    var fields = line.Split(' ');
                    int.TryParse(fields[1][1..].Split(',')[0], out oldLine);
                    int.TryParse(fields[2][1..].Split(',')[0], out newLine);
                }
                else if (oldLine == 0 && newLine == 0)
                {
                    if (line.StartsWith("+++ ")) path = Unquote(line[4..].TrimEnd('\t'));
                    if (line.StartsWith("--- ")) previous = Unquote(line[4..].TrimEnd('\t'));
                }
                else if (line[0] == '+') { if (target == 0) target = newLine; newLine++; }
                else if (line[0] == '-') { if (fallback == 0) fallback = oldLine; oldLine++; }
                else if (line[0] == ' ') { oldLine++; newLine++; }
            }
            if (path == null || (target == 0 && fallback == 0)) continue;
            previous = previous?.StartsWith("a/") == true ? previous[2..] : null;
            path = path.StartsWith("b/") ? path[2..] : previous ?? throw new IOException("无法定位行历史文件");
            var message = f[5].TrimEnd();
            var commit = new Revision(f[0], f[1].Split(' ', StringSplitOptions.RemoveEmptyEntries), f[2], f[3], f[4],
                message.Split('\n')[0], "");
            entries.Add(new(commit, message, path, path == previous ? null : previous, target != 0 ? target : fallback, target == 0, f[6].Trim()));
        }
        return new(entries.Take(20).ToArray(), entries.Count > 20 && !data.Truncated, data.Truncated);
    }
}
