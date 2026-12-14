using System.Text;
using System.Text.RegularExpressions;

namespace RepoNook.Core.Models;

public sealed partial record Patch(string Text, bool Truncated = false, bool LimitedContext = false)
{
    public string? Revision { get; init; }
    public IReadOnlyDictionary<string, string>? FileRevisions { get; init; }
    public string? RevisionFor(string path) => FileRevisions?.GetValueOrDefault(path) ?? Revision;

    public bool Binary => Text.StartsWith("Binary files ") || Text.Contains("\nBinary files ") || Text.Contains("\nGIT binary patch");
    public sealed record Block(int Before, int Removed, int After, int Added, string Body, int Line);
    public Block[] Hunks => Parse().ToArray();

    [GeneratedRegex(@"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")]
    private static partial Regex Range();
    // Git may group several independent changes and context lines in a single @@ range.
    private IEnumerable<Block> Parse()
    {
        int a = 0, b = 0;
        var lines = Text.Split('\n');
        for (int i = 0; i < lines.Length; i++)
        {
            var line = lines[i];
            if (line.StartsWith("@@ ") && Range().Match(line) is { Success: true } m)
            {
                a = int.Parse(m.Groups[1].Value) + (m.Groups[2].Value == "0" ? 1 : 0);
                b = int.Parse(m.Groups[3].Value) + (m.Groups[4].Value == "0" ? 1 : 0);
            }
            else if (line.StartsWith("diff --git ")) { a = b = 0; }
            else if (a > 0 && line.StartsWith(' ')) { a++; b++; }
            else if (a > 0 && line.Length > 0 && line[0] is '+' or '-')
            {
                int old = a, now = b, first = i;
                var body = new StringBuilder();
                while (i < lines.Length && lines[i].Length > 0 && (lines[i][0] is '+' or '-' || lines[i].StartsWith("\\ No newline")))
                {
                    if (lines[i][0] == '-') a++;
                    else if (lines[i][0] == '+') b++;
                    body.Append(lines[i++]).Append('\n');
                }
                --i;
                yield return new(old, a - old, now, b - now, body.ToString(), first + 1);
            }
        }
    }
    public string Select(int index, bool reverse = false)
    {
        if (Truncated || Binary || Text.Contains("\ndiff --git ") || Text.Contains("\nrename from "))
            throw new InvalidOperationException("无法对不完整、重命名或多文件差异应用更改。");
        var header = Text.IndexOf("\n@@ ", StringComparison.Ordinal);
        if (header < 0 || index < 0 || Parse().ElementAtOrDefault(index) is not { } block)
            throw new InvalidOperationException("无法定位差异块。");
        var result = new StringBuilder();
        foreach (var line in Text[..header].Split('\n'))
        {
            if (line.StartsWith("old mode ") || line.StartsWith("new mode ")) continue;
            if ((line.StartsWith("index ") || line.Contains("file mode ")) &&
                (line.EndsWith("120000") || line.EndsWith("160000"))) throw new IOException("不支持链接或子模块。");
            result.Append(line).Append('\n');
        }
        int start = reverse ? block.After : block.Before;
        int old = start - (block.Removed == 0 ? 1 : 0), next = start - (block.Added == 0 ? 1 : 0);
        result.Append($"@@ -{old},{block.Removed} +{next},{block.Added} @@\n").Append(block.Body);
        return result.ToString();
    }
}
