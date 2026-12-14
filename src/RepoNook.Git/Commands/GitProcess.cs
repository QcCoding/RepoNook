using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using RepoNook.Core.Models;

namespace RepoNook.Git;

public sealed record Result(int ExitCode, string Output, string Error, bool Truncated)
{
    public string Text => Output.TrimEnd('\r', '\n');
    public string Message => string.Join("\n", new[] { Text, Error.Trim() }.Where(t => t.Length > 0));
    public Result Require(params int[] allowed)
    {
        if (ExitCode != 0 && !allowed.Contains(ExitCode))
            throw new InvalidOperationException(string.IsNullOrWhiteSpace(Message) ? $"Git 退出码 {ExitCode}" : GitClient.Redact(Message));
        return this;
    }
}

public sealed partial class GitClient(string root, GitSettings? settings = null,
    CancellationToken cancellation = default, Action<string>? progress = null)
{
    public string Root { get; } = Path.GetFullPath(root);
    private readonly GitSettings options = settings ?? new();
    private readonly CancellationToken cancel = cancellation;
    public Func<ProcessStartInfo, string, string, Func<string, string>?>? ConfigureNetwork { get; init; }
    public Action<string>? Progress { get; } = progress;
    public const int DisplayLimit = 8 * 1024 * 1024;
    private const int CommandLimit = 64 * 1024 * 1024;
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    [GeneratedRegex(@"(?i)(https?://)[^\s/@]+@", RegexOptions.CultureInvariant)]
    private static partial Regex UserInfo();
    public static string Redact(string message) => UserInfo().Replace(message, "$1***@");

    public async Task<string> Run(params string[] args)
    {
        var r = (await Execute(args)).Require();
        if (r.Truncated) throw new InvalidOperationException("Git 返回的数据量过大，请缩小范围。");
        return r.Text;
    }
    private async Task<string> Optional(params string[] args)
    {
        var r = await Execute(args);
        return r.ExitCode == 0 ? r.Text : "";
    }

    private async Task<Result> Execute(string[] args, string? input = null, int limit = CommandLimit,
        string? index = null, string? url = null, bool report = false, string? sequence = null,
        Func<StreamReader, Task<(string, bool)>>? reader = null)
    {
        cancel.ThrowIfCancellationRequested();
        var start = new ProcessStartInfo(options.GitPath.Length == 0 ? "git" : options.GitPath)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
            StandardInputEncoding = Utf8
        };
        foreach (var value in new[] { "-C", Root, "--literal-pathspecs", "-c", "color.ui=false", "-c",
            "core.quotepath=false", "-c", "protocol.ext.allow=never" }.Concat(args))
            start.ArgumentList.Add(value);
        // check-ignore rejects Git's literal pathspec magic. It reads NUL-delimited
        // paths via stdin instead, so no file name can become an option.
        if (args[0] == "check-ignore") start.ArgumentList.Remove("--literal-pathspecs");
        foreach (var key in new[] { "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX" })
            start.Environment.Remove(key);
        start.Environment["GIT_TERMINAL_PROMPT"] = "0";
        start.Environment["GIT_PAGER"] = "cat";
        start.Environment["GIT_EDITOR"] = "true";
        start.Environment["LC_ALL"] = "C";
        if (index != null) start.Environment["GIT_INDEX_FILE"] = index;
        if (sequence != null)
        {
            start.Environment["GIT_SEQUENCE_EDITOR"] = "\"$REPONOOK_SEQUENCE_APP\" --reponook-sequence";
            start.Environment["REPONOOK_SEQUENCE_APP"] = Environment.ProcessPath;
            start.Environment["REPONOOK_PLAN"] = sequence;
        }
        var scrub = url == null || ConfigureNetwork == null ? null :
            ConfigureNetwork(start, args[0] == "clone" ? "" : await CredentialScope(), url);

        using var child = Process.Start(start) ?? throw new IOException("无法启动 Git。");
        void StopChild()
        {
            try { child.Kill(entireProcessTree: true); }
            catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        }
        using var registration = cancel.Register(StopChild);
        var stdout = reader == null ? Drain(child.StandardOutput, limit, null) : reader(child.StandardOutput);
        // Only emit complete, redacted records for authenticated commands.
        var stderr = Drain(child.StandardError, 1024 * 1024, report && scrub == null ? Progress : null);
        IOException? writeError = null;
        try
        {
            using var writer = child.StandardInput;
            if (input != null) await writer.WriteAsync(input.AsMemory(), cancel);
        }
        catch (IOException e) { writeError = e; }
        // Read-only history and diff readers stop the producer once they have enough data.
        if (reader != null)
        {
            try
            {
                var page = await stdout;
                if (page.Item2)
                {
                    // On Windows git.exe can be a launcher. Close our end too so
                    // a surviving writer cannot block waiting for pipe capacity.
                    child.StandardOutput.Close();
                    StopChild();
                    await child.WaitForExitAsync();
                    await stderr;
                    cancel.ThrowIfCancellationRequested();
                    return new(0, page.Item1, "", true);
                }
            }
            catch
            {
                StopChild();
                throw;
            }
        }
        await child.WaitForExitAsync();
        var (output, truncated) = await stdout;
        var (error, _) = await stderr;
        cancel.ThrowIfCancellationRequested();
        if (child.ExitCode == 0 && writeError != null) throw writeError;
        if (scrub != null)
        {
            error = scrub(error);
            output = scrub(output);
            if (report && error.Length > 0) Progress?.Invoke(Redact(error));
        }
        return new(child.ExitCode, output, error, truncated);
    }

    private static async Task<(string, bool)> Drain(StreamReader reader, int limit, Action<string>? output)
    {
        var text = new StringBuilder();
        var buffer = new char[8192];
        bool cut = false;
        while (await reader.ReadAsync(buffer.AsMemory()).ConfigureAwait(false) is var count && count > 0)
        {
            output?.Invoke(Redact(new string(buffer, 0, count)));
            var n = Math.Min(count, limit - text.Length);
            text.Append(buffer, 0, n);
            cut |= n < count;
        }
        return (text.ToString(), cut);
    }

    private static string Name(string value)
    {
        if (string.IsNullOrWhiteSpace(value) || value.StartsWith('-') || value.Any(char.IsControl))
            throw new ArgumentException("无效的 Git 引用或名称。");
        return value;
    }

    public string LocalPath(string file)
    {
        if (Path.IsPathRooted(file) || file.Contains(':')) throw new ArgumentException("请选择仓库内的相对路径。");
        var path = Root;
        foreach (var segment in file.Split('/', '\\'))
        {
            if (segment is "" or "." or ".." || segment.TrimEnd(' ', '.').Equals(".git", StringComparison.OrdinalIgnoreCase) ||
                OperatingSystem.IsWindows() && (segment.EndsWith(' ') || segment.EndsWith('.') || segment.Equals("git~1", StringComparison.OrdinalIgnoreCase)))
                throw new ArgumentException("不能操作此路径。");
            path = Path.Combine(path, segment);
            if (new FileInfo(path).LinkTarget != null ||
                (File.Exists(path) || Directory.Exists(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("不支持读取或操作链接中的项目\n" + file);
        }
        return path;
    }
}
