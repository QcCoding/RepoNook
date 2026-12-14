using RepoNook.Core.Models;
using System.Text;

namespace RepoNook.Git;

public sealed record IgnorePlan(string File, bool Directory, string Pattern, string Index, FileContent? Original, int Count);

public sealed partial class GitClient
{
    public async Task<HashSet<string>> Ignored(IEnumerable<string> files)
    {
        var input = string.Join('\0', files.Select(f => "./" + f));
        if (input.Length == 0) return [];
        var result = (await Execute(["check-ignore", "-z", "--stdin"], input + "\0")).Require(1);
        return Names(result.Output).Select(f => f[2..]).ToHashSet(StringComparer.Ordinal);
    }
    public async Task<IgnorePlan> PreviewIgnore(string file)
    {
        string path = LocalPath(file);
        bool directory = Directory.Exists(path);
        if (!File.Exists(path) && !directory || directory && Path.Exists(Path.Combine(path, ".git")) ||
            file.Contains('\r') || file.Contains('\n'))
            throw new IOException("此项目不支持忽略和取消跟踪");
        var ignore = LocalPath(".gitignore");
        var contents = File.Exists(ignore) ? await ReadFile(".gitignore") : null;
        if (Directory.Exists(ignore) || contents?.Truncated == true) throw new IOException(".gitignore 必须是普通文本文件且不超过 1 MiB");
        if (contents?.Binary == true) throw new IOException(".gitignore 必须是 UTF-8 文本");
        var pattern = new StringBuilder("/");
        foreach (var c in file)
        {
            if ("\\*?[]#! \t".Contains(c)) pattern.Append('\\');
            pattern.Append(c);
        }
        if (directory) pattern.Append('/');
        var index = await Run("ls-files", "--stage", "-z", "--", file);
        var count = Names(index).Select(record => record[(record.IndexOf('\t') + 1)..]).Distinct().Count();
        return new(file, directory, pattern.ToString(), index, contents, count);
    }
    public async Task<string> Ignore(IgnorePlan expected)
    {
        var path = LocalPath(".gitignore");
        var before = expected.Original?.Text ?? "";
        var newline = before.Contains("\r\n") ? "\r\n" : "\n";
        var result = before;
        if (!Lines(before).Contains(expected.Pattern))
        {
            if (result.Length > 0 && !result.EndsWith('\n')) result += newline;
            result += expected.Pattern + newline;
        }
        bool written = false;
        try
        {
            return await WithPrivateIndex(async draft =>
            {
                if (await PreviewIgnore(expected.File) != expected) throw new IOException("跟踪状态或 .gitignore 已变化，请重新确认");
                if (expected.Count != 0)
                {
                    var check = await Execute(["rm", "--cached", "-r", "--dry-run", "--", expected.File], index: draft);
                    if (check.ExitCode != 0) throw new IOException("暂存内容与本地版本不一致，取消跟踪前请先处理暂存更改\n" + Redact(check.Message));
                    var remove = await Execute(["rm", "--cached", "-r", "--", expected.File], index: draft);
                    if (remove.ExitCode != 0) throw new IOException("取消跟踪失败，请刷新检查索引\n" + Redact(remove.Message));
                }
                if (before != result)
                {
                    if (expected.Original == null)
                    {
                        await using var stream = new FileStream(path, FileMode.CreateNew);
                        await stream.WriteAsync(Utf8.GetBytes(result));
                    }
                    else await SaveFile(".gitignore", expected.Original, result);
                    written = true;
                }
                return ".gitignore 已更新，请审查并提交这些更改。";
            });
        }
        catch
        {
            if (written && File.Exists(path) && await File.ReadAllTextAsync(path) == result)
            {
                if (expected.Original == null) File.Delete(path);
                else await File.WriteAllTextAsync(path, before, new UTF8Encoding(expected.Original.Bom));
            }
            throw;
        }
    }
}
