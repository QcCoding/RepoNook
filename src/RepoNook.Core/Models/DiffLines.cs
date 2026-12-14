using System.Text;
using System.Text.RegularExpressions;

namespace RepoNook.Core.Models;

public sealed record DiffFold(int Row, int OldLine, int NewLine, int Count);
public sealed record DiffFile(int Row, string Path);

public sealed partial record DiffLines(string Left, string Right, int[] Starts, int[] UnifiedStarts)
{
    public DiffFold[] Folds { get; init; } = [];
    public DiffFile[] Files { get; init; } = [];
    public string? FileAt(int row) => Array.FindLast(Files, file => file.Row <= row)?.Path;

    public string? Destination()
    {
        var result = new List<string>();
        foreach (var line in Right.Split('\n'))
        {
            if (line.Length <= 1) continue;
            if (line.Length < 9 || !int.TryParse(line.AsSpan(2, 5), out var number) || number != result.Count + 1) return null;
            result.Add(line[9..].TrimEnd('\r'));
        }
        return string.Join('\n', result);
    }
    public static DiffLines Unchanged(string text)
    {
        var lines = text.ReplaceLineEndings("\n").Split('\n');
        var value = string.Join('\n', lines.Select((s, i) => $"  {i + 1,5}  {s}"));
        return new(value, value, [], []);
    }

    public static string OmitWhitespace(string patch)
    {
        var source = patch.Split('\n');
        var output = new List<string>();
        var inside = false;
        for (int i = 0; i < source.Length;)
        {
            var line = source[i];
            if (line.StartsWith("diff --git ")) inside = false;
            else if (line.StartsWith("@@ ")) inside = true;
            if (!inside || !(line.StartsWith('-') || line.StartsWith('+'))) { output.Add(line); i++; continue; }
            int start = i;
            while (i < source.Length && source[i].StartsWith('-')) i++;
            int middle = i;
            while (i < source.Length && source[i].StartsWith('+')) i++;
            static IEnumerable<string> Normalize(string[] rows) =>
                rows.Select(row => new string(row.Skip(1).Where(c => !char.IsWhiteSpace(c)).ToArray())).Where(x => x.Length > 0);
            if (Normalize(source[start..middle]).SequenceEqual(Normalize(source[middle..i])))
                output.AddRange(source[middle..i].Select(s => " " + s[1..]));
            else output.AddRange(source[start..i]);
        }
        return string.Join('\n', output);
    }

    [GeneratedRegex(@"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")]
    private static partial Regex Header();
    public static DiffLines Parse(string patch)
    {
        StringBuilder left = new(), right = new();
        List<int> starts = [];
        List<string> removed = [], added = [];
        int row = 1, a = 0, b = 0;
        int sectionStart = 1, context = 0, firstA = 0, firstB = 0;
        var folds = new List<DiffFold>();
        var files = new List<DiffFile>();
        void EndContext(bool endOfFile)
        {
            // Each file has its own first/last context run. Keep three rows next to each change.
            if (context > 6 && (sectionStart < row - context || !endOfFile))
            {
                int keep = row - context > sectionStart ? 3 : 0;
                folds.Add(new(row - context + keep, firstA + keep, firstB + keep, context - keep - (endOfFile ? 0 : 3)));
            }
            context = 0;
        }
        bool multi = patch.Contains("\ndiff --git "), inSection = false;
        void Append(string x, string y) { left.AppendLine(x.TrimEnd('\r')); right.AppendLine(y.TrimEnd('\r')); row++; }
        void Flush()
        {
            if (removed.Count + added.Count == 0) return;
            starts.Add(row);
            for (var i = 0; i < Math.Max(removed.Count, added.Count); i++)
                Append(i < removed.Count ? $"- {a++,5}  {removed[i]}" : "",
                    i < added.Count ? $"+ {b++,5}  {added[i]}" : "");
            removed.Clear();
            added.Clear();
        }
        foreach (var line in patch.Split('\n'))
        {
            if (line.StartsWith("diff --git "))
            {
                EndContext(true);
                Flush();
                inSection = false;
                var index = line.LastIndexOf(" b/", StringComparison.Ordinal);
                var name = line[(index >= 0 ? index + 3 : 11)..].TrimEnd('\r');
                if (multi) Append("  " + name, "  " + name);
                sectionStart = row;
                files.Add(new(row, name));
            }
            else if (!inSection && line.StartsWith("+++ b/") && files.Count > 0)
                files[^1] = new(sectionStart, line[6..].TrimEnd('\r', '\t'));
            else if (line.StartsWith("@@ ") && Header().Match(line) is { Success: true } m)
            {
                EndContext(true);
                Flush();
                inSection = true;
                a = int.Parse(m.Groups[1].Value);
                b = int.Parse(m.Groups[2].Value);
                // Only the unified view needs Git range headers.
            }
            else if (!inSection || line.Length == 0) continue;
            else if (line[0] == '-') { EndContext(false); removed.Add(line[1..]); }
            else if (line[0] == '+') { EndContext(false); added.Add(line[1..]); }
            else if (line[0] == ' ')
            {
                Flush();
                if (context++ == 0) { firstA = a; firstB = b; }
                Append($"  {a++,5}  {line[1..]}", $"  {b++,5}  {line[1..]}");
            }
        }
        EndContext(true);
        Flush();
        return new(left.ToString(), right.ToString(), [.. starts], new Patch(patch).Hunks.Select(h => h.Line).ToArray())
        {
            Folds = starts.Count == 0 ? [] : [.. folds],
            Files = [.. files]
        };
    }
}
