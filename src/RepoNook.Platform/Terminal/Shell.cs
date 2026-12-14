using System.Text.Json;

namespace RepoNook.Platform.Terminal;

public static class Shell
{
    public const string Prefix = "RepoNook | ";
    // PSReadLine owns the input buffer, including history, quoting and native
    // shell path completion. The terminal stays interactive for child programs.
    public const string Initialize = """
        $ErrorActionPreference = 'Continue'
        if (Get-Module -ListAvailable PSReadLine) {
          Import-Module PSReadLine -ErrorAction SilentlyContinue
          Set-PSReadLineOption -HistorySaveStyle SaveNothing
          Set-PSReadLineKeyHandler -Key Tab -Function MenuComplete
        }
        function global:prompt {
          $global:RepoNookPrompt += 1
          $Host.UI.RawUI.WindowTitle = 'RepoNook | ' + $global:RepoNookPrompt + ' | ' + $pwd.ProviderPath
          'PS ' + $pwd.Path + '> '
        }
        Register-ArgumentCompleter -Native -CommandName git -ScriptBlock {
          param($wordToComplete, $commandAst, $cursorPosition)
          $verb = $commandAst.CommandElements[1].Value
          $names = if ($commandAst.CommandElements.Count -le 2 -and $wordToComplete) {
            'add','branch','checkout','cherry-pick','clone','commit','diff','fetch','log','merge','pull','push','rebase','remote','restore','revert','show','stash','status','switch','tag','worktree'
          } elseif ($verb -in 'switch','checkout','branch','merge','rebase','diff','show','log','cherry-pick','revert') {
            git for-each-ref '--format=%(refname:short)' refs/heads refs/remotes refs/tags 2>$null
          } elseif ($verb -in 'pull','push','fetch','remote') { git remote 2>$null }
          $names | Where-Object { $_ -and $_.StartsWith($wordToComplete,[StringComparison]::OrdinalIgnoreCase) }
        }
        """;

    public static IEnumerable<string> Scripts(string directory) => PackageScripts(directory).Select(s => "npm run " + s.Key);
    public static IEnumerable<KeyValuePair<string, string>> PackageScripts(string directory)
    {
        var file = new FileInfo(Path.Combine(directory, "package.json"));
        if (!file.Exists || file.Length > 1024 * 1024 || file.LinkTarget != null) return [];
        try
        {
            using var json = JsonDocument.Parse(File.ReadAllBytes(file.FullName));
            if (json.RootElement.ValueKind != JsonValueKind.Object ||
                !json.RootElement.TryGetProperty("scripts", out var scripts) || scripts.ValueKind != JsonValueKind.Object) return [];
            return scripts.EnumerateObject().Where(s => s.Name.All(c => char.IsAsciiLetterOrDigit(c) || "_-.:".Contains(c)))
                .Where(s => s.Value.ValueKind == JsonValueKind.String)
                .Select(s => KeyValuePair.Create(s.Name, s.Value.GetString() ?? "")).ToArray();
        }
        catch (Exception e) when (e is JsonException or UnauthorizedAccessException or IOException) { return []; }
    }
}
