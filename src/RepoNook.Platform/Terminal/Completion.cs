using RepoNook.Core.Models;

namespace RepoNook.Platform.Terminal;

public sealed record Completion(string Value, int Caret, string Label, string Description)
{
    public override string ToString() => $"{Label}    {Description}";
}

public static class CommandCompletion
{
    // Return replacement spans instead of writing to the shell. Only Enter submits.
    private static (string[] Tokens, int Start, int End) Tokenize(string input, int caret)
    {
        List<string> previous = [];
        int start = 0;
        char quote = '\0';
        for (int i = 0; i < input.Length; i++)
        {
            char c = input[i];
            if (c == '\u0060' && quote != '\'') { i++; continue; }
            if (quote != '\0')
            {
                if (c == quote) quote = '\0';
                continue;
            }
            if (c is '\'' or '"') { quote = c; continue; }
            if (!char.IsWhiteSpace(c) && c is not ('|' or ';' or '&')) continue;
            if (i >= caret) return ([.. previous], start, i);
            if (!char.IsWhiteSpace(c)) previous.Clear();
            else if (i > start) previous.Add(input[start..i]);
            start = i + 1;
        }
        return ([.. previous], start, input.Length);
    }
    private static string Quote(string word) =>
        word.All(c => char.IsLetterOrDigit(c) || "-_./:\\@".Contains(c)) && !word.StartsWith('@')
            ? word : "'" + word.Replace("'", "''") + "'";

    public static Completion[] Suggest(string input, int caret, IReadOnlyList<string> history,
        Repository? repo, string cwd, bool explicitRequest = false, Action<string>? warning = null)
    {
        if (!explicitRequest && input.Length == 0) return [];
        var (tokens, start, end) = Tokenize(input, caret);
        string prefix = input[start..caret].Trim('\'', '"').Replace("''", "'");
        var options = new List<Completion>();
        bool Match(string candidate) => candidate.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        void Offer(string name, string label, bool directory = false, string before = "")
        {
            if (!Match(name) || name.Any(char.IsControl)) return;
            var value = before + Quote(name);
            if (!directory && end == input.Length) value += " ";
            int next = start + value.Length - (directory && value.EndsWith('\'') ? 1 : 0);
            options.Add(new(input[..start] + value + input[end..], next, name, label));
        }
        void Words(string words, string description)
        {
            foreach (var word in words.Split(' ', StringSplitOptions.RemoveEmptyEntries)) Offer(word, description);
        }
        if (caret == input.Length)
            foreach (var command in history.Reverse().Distinct().Where(s => s.StartsWith(input, StringComparison.OrdinalIgnoreCase) && s != input))
                options.Add(new(command, command.Length, command, "本次会话历史"));
        string commandName = tokens.FirstOrDefault()?.ToLowerInvariant() ?? "";
        string verb = tokens.ElementAtOrDefault(1) ?? "";
        bool folders = commandName is "cd" or "set-location" or "push-location" || tokens.LastOrDefault() == "-C";
        bool files = tokens.Length != 0;
        if (tokens.Length == 0) Words("git npm dotnet cd dir ls Get-ChildItem Get-Content Set-Location Clear-Host", "命令");
        if (commandName is "npm" or "pnpm" or "yarn")
        {
            files = false;
            if (tokens.Length == 1) Words("run install test start build", "包管理器");
            if (verb == "run" || commandName == "yarn")
                foreach (var pair in Shell.PackageScripts(cwd)) Offer(pair.Key, pair.Value);
        }
        if (commandName == "git" && !folders && !tokens.Contains("--"))
        {
            files = false;
            if (tokens.Length == 1)
                Words("add am apply archive bisect blame branch bundle checkout cherry cherry-pick clean clone commit config describe diff fetch format-patch gc grep init log ls-files ls-remote merge mv pull push range-diff rebase reflog remote reset restore revert rm show sparse-checkout stash status submodule switch tag worktree", "Git 子命令");
            else if (tokens.Last() is not ("-m" or "-c" or "-b" or "--message"))
            {
                string sub = tokens.ElementAtOrDefault(2) ?? "";
                if (verb == "stash" && tokens.Length == 2) Words("push list show pop apply drop clear branch", "储藏");
                if (verb == "worktree" && tokens.Length == 2) Words("add list lock move prune remove repair unlock", "工作树");
                if (verb == "remote" && tokens.Length == 2) Words("add remove rename set-url get-url show prune", "远程库");
                if (prefix.StartsWith('-') && !prefix.StartsWith("--source="))
                {
                    Words(verb switch
                    {
                        "pull" => "--ff-only --rebase --no-rebase --prune",
                        "push" => "--set-upstream --force-with-lease --dry-run --tags",
                        "commit" => "--amend --no-edit --message --signoff --verbose -m",
                        "diff" => "--cached --stat --name-only --name-status --staged --ignore-all-space",
                        "switch" or "checkout" => "--track --detach --create",
                        "restore" => "--source --staged --worktree --patch",
                        "log" => "--oneline --graph --all --decorate --follow --stat",
                        "stash" when sub is "apply" or "pop" => "--index",
                        "stash" => "--include-untracked --keep-index --patch",
                        "add" => "--all --patch --update --verbose",
                        "fetch" => "--all --prune --tags",
                        "branch" => "--all --merged --remotes --delete --show-current",
                        _ => "--help --verbose"
                    }, "Git 参数");
                }
                else
                {
                    bool source = prefix.StartsWith("--source=");
                    if (source) prefix = prefix[9..];
                    bool remote = verb is "pull" or "push" or "fetch" or "remote";
                    if (remote && (tokens.Length == 2 || verb == "remote"))
                        foreach (var r in repo?.Remotes ?? []) Offer(r.Name, "远程库");
                    else if (source || remote || verb is "switch" or "checkout" or "show" or "log" or "rebase" or "merge" or "cherry-pick" or "revert" or "diff" or "branch" or "reset")
                    {
                        var leading = source ? "--source=" : "";
                        foreach (var b in repo?.Branches ?? [])
                        {
                            if (verb == "switch" && b.Remote != (tokens.Contains("--track") || tokens.Contains("-t"))) continue;
                            Offer(b.Name, b.Remote ? "远程分支" : b.Current ? "当前本地分支" : "本地分支", before: leading);
                        }
                        if (verb != "switch") foreach (var t in repo?.Tags ?? []) Offer(t.Name, "标签", before: leading);
                    }
                    files = !source && verb is "add" or "restore" or "rm" or "mv" or "blame" or "diff" or "ls-files";
                }
            }
        }
        if ((files || folders) && !prefix.StartsWith('-') && !prefix.StartsWith(@"\\") && !prefix.StartsWith("//"))
        {
            var parent = prefix[..(prefix.LastIndexOfAny(['/', '\\']) + 1)];
            try
            {
                var dir = Path.GetFullPath(parent == "" ? "." : parent, cwd);
                foreach (var entry in new DirectoryInfo(dir).EnumerateFileSystemInfos().Take(10000))
                {
                    if (entry is DirectoryInfo) Offer(parent + entry.Name + "/", "目录", true);
                    else if (!folders) Offer(parent + entry.Name, "文件");
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) { warning?.Invoke(e.Message); }
        }
        return options.DistinctBy(o => o.Value.TrimEnd()).Take(500).ToArray();
    }
}
