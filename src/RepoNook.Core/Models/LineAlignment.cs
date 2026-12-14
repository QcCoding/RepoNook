using System.Diagnostics;
using System.Text;

namespace RepoNook.Core.Models;

public static class LineAlignment
{
    public static IEnumerable<string> Lines(string text)
    {
        for (int start = 0; start < text.Length;)
        {
            var end = text.IndexOf('\n', start) + 1;
            if (end == 0) end = text.Length;
            yield return text[start..end];
            start = end;
        }
    }

    // Myers' shortest edit path. Store runs of matched lines so a large unchanged
    // section only needs one link, even when line numbers have shifted.
    private sealed record Run(int Old, int Current, int Length, Run? Previous);
    private readonly record struct Path(int Old, Run? Last);

    internal static int[]? Match(string[] before, string[] after, int timeout = 0)
    {
        var timer = Stopwatch.StartNew();
        var map = new int[after.Length];
        Array.Fill(map, -1);
        if (before.Length == 0 || after.Length == 0) return map;
        // Wholly new/deleted lines cannot anchor the alignment.
        var oldSet = before.ToHashSet(StringComparer.Ordinal);
        var newSet = after.ToHashSet(StringComparer.Ordinal);
        var a = Enumerable.Range(0, before.Length).Where(i => newSet.Contains(before[i])).ToArray();
        var b = Enumerable.Range(0, after.Length).Where(i => oldSet.Contains(after[i])).ToArray();
        if (a.Length == 0 || b.Length == 0) return map;
        var frontier = new Dictionary<int, Path> { [1] = new(0, null) };
        int min = -a.Length - b.Length, max = -min;
        for (int d = 0; d <= a.Length + b.Length; d++)
        {
            if (timeout > 0 && timer.ElapsedMilliseconds > timeout) return null;
            for (int k = Math.Max(min, -d); k <= Math.Min(max, d); k += 2)
            {
                bool down = frontier.TryGetValue(k + 1, out var insert);
                bool across = frontier.TryGetValue(k - 1, out var delete);
                if (!down && !across) continue;
                var path = !across || down && delete.Old < insert.Old ? insert : delete with { Old = delete.Old + 1 };
                int x = path.Old, y = x - k;
                if (x > a.Length || y > b.Length) continue;
                int start = x;
                while (x < a.Length && y < b.Length && before[a[x]] == after[b[y]]) { x++; y++; }
                Run? last = start == x ? path.Last : new(start, start - k, x - start, path.Last);
                if (x == a.Length && y == b.Length)
                {
                    for (var run = last; run != null; run = run.Previous)
                        for (int i = 0; i < run.Length; i++) map[b[run.Current + i]] = a[run.Old + i];
                    return map;
                }
                frontier[k] = new(x, last);
                if (x == a.Length) max = k - 1;
                if (y == b.Length) min = k + 1;
            }
        }
        return null;
    }

    public static string RestoreEndings(string before, string after)
    {
        if (before == after) return before;
        int first = before.IndexOfAny(['\n', '\r']);
        var preferred = first < 0 || before[first] == '\n' ? "\n" : before.AsSpan(first).StartsWith("\r\n") ? "\r\n" : "\r";
        if (before.Replace(preferred, "").IndexOfAny(['\r', '\n']) < 0) return after.ReplaceLineEndings(preferred);
        var normalized = after.ReplaceLineEndings("\n");
        var old = Lines(before.ReplaceLineEndings("\n")).ToArray();
        var current = Lines(normalized).ToArray();
        var matches = Match(old, current, 50);
        if (matches == null) return normalized.ReplaceLineEndings(preferred);
        var endings = new List<string>();
        for (int i = 0; i < before.Length; ++i)
        {
            if (before[i] == '\n') endings.Add("\n");
            if (before[i] != '\r') continue;
            bool pair = i + 1 < before.Length && before[i + 1] == '\n';
            endings.Add(pair ? "\r\n" : "\r");
            if (pair) ++i;
        }
        var text = new StringBuilder();
        for (int i = 0; i < current.Length; ++i)
        {
            var line = current[i];
            if (!line.EndsWith('\n')) text.Append(line);
            else text.Append(line.AsSpan(0, line.Length - 1)).Append(matches[i] >= 0 ? endings[matches[i]] : preferred);
        }
        return text.ToString();
    }
}
