using System.Text;

namespace RepoNook.Core.Models;

public sealed record MergePart(string Common, string? Ours = null, string? Theirs = null, string Newline = "\n");
public sealed record MergeText(MergePart[] Parts)
{
    // Only consume complete marker lines. Preserve the actual working context,
    // including edits made outside a conflict by another editor.
    public static MergeText Parse(string text, int size, MergeText? reference = null, string? ancestor = null,
        string? ours = null, string? theirs = null)
    {
        var parts = new List<MergePart>();
        var missing = new List<int>();
        int start = -1, context = 0, current = -1, common = -1, split = -1, incoming = -1;
        int oursEnd = 0;
        bool Marker(ReadOnlySpan<char> row, char c) =>
            row.Length >= size && (row.Length == size || row[size] == ' ') && !row[..size].ContainsAnyExcept(c);
        for (int at = 0; at < text.Length;)
        {
            int next = text.IndexOf('\n', at);
            next = next < 0 ? text.Length : next + 1;
            var row = text.AsSpan(at, next - at).TrimEnd("\r\n");
            if (Marker(row, '<')) { start = at; current = next; common = split = incoming = -1; }
            else if (start >= 0 && Marker(row, '|') && common < 0 && split < 0) { common = next; oursEnd = at; }
            else if (start >= 0 && Marker(row, '=') && split < 0) { split = at; incoming = next; if (common < 0) oursEnd = at; }
            else if (start >= 0 && Marker(row, '>') && split >= 0)
            {
                if (context < start) parts.Add(new(text[context..start]));
                var a = text[current..oursEnd];
                var b = text[incoming..at];
                var newline = current >= 2 && text[current - 2] == '\r' ? "\r\n" : "\n";
                if (common < 0) missing.Add(parts.Count);
                parts.Add(new(common >= 0 ? text[common..split] : "", a, b, newline));
                context = next;
                start = -1;
            }
            at = next;
        }
        if (context < text.Length || parts.Count == 0) parts.Add(new(text[context..]));
        if (missing.Count != 0 && reference != null)
        {
            static string Project(IEnumerable<MergePart> source, bool current) =>
                string.Concat(source.Select(p => (current ? p.Ours : p.Theirs) ?? p.Common));
            var canonical = reference.Parts;
            if (canonical.Any(p => p.Ours != null) && Project(parts, true) == Project(canonical, true) &&
                Project(parts, false) == Project(canonical, false))
            {
                parts = [.. canonical];
                missing.Clear();
            }
            else
            {
                var known = canonical.Where(p => p.Ours != null).GroupBy(p => (p.Ours, p.Theirs))
                    .Where(g => g.Select(p => p.Common).Distinct().Count() == 1)
                    .ToDictionary(g => g.Key, g => g.First().Common);
                missing.RemoveAll(i =>
                {
                    var part = parts[i];
                    if (!known.TryGetValue((part.Ours, part.Theirs), out var original)) return false;
                    parts[i] = part with { Common = original };
                    return true;
                });
            }
        }
        if (missing.Count > 0 && !string.IsNullOrEmpty(ancestor))
            RecoverAncestor(parts, missing.ToHashSet(), ancestor, text.Contains("\r\n") && !text.Replace("\r\n", "").Contains('\n'));
        for (int i = 0; i < parts.Count; i++)
        {
            var part = parts[i];
            if (part.Ours == null) continue;
            string Ending(string section, string? file)
            {
                if (i != parts.Count - 1 || !section.EndsWith('\n') || file == null || file.EndsWith('\n')) return section;
                var trimmed = section.EndsWith("\r\n") ? section[..^2] : section[..^1];
                return file.Replace("\r\n", "\n").EndsWith(trimmed.Replace("\r\n", "\n"), StringComparison.Ordinal)
                    ? trimmed : section;
            }
            var original = part.Common;
            if (original.Length > 0 && !original.EndsWith('\n') && i != parts.Count - 1) original += part.Newline;
            parts[i] = part with { Common = Ending(original, ancestor), Ours = Ending(part.Ours, ours), Theirs = Ending(part.Theirs!, theirs) };
        }
        return new([.. parts]);
    }

    private static void RecoverAncestor(List<MergePart> parts, HashSet<int> missing, string ancestor, bool crlf)
    {
        static string Body(string line) => line.EndsWith("\r\n") ? line[..^2] : line.TrimEnd('\n');
        var old = LineAlignment.Lines(ancestor).ToArray();
        var projected = new List<string>();
        var spans = new List<(int Index, int Start, int End)>();
        for (int i = 0; i < parts.Count; ++i)
        {
            var start = projected.Count;
            var part = parts[i];
            projected.AddRange(LineAlignment.Lines(part.Ours ?? part.Common).Select(Body));
            if (part.Ours != null) spans.Add((i, start, projected.Count));
        }
        var map = LineAlignment.Match(old.Select(Body).ToArray(), [.. projected]) ??
            throw new IOException("无法解析冲突阶段");
        var anchors = new List<(int Projected, int Original)> { (-1, -1) };
        for (int i = 0; i < map.Length; ++i)
            if (map[i] >= 0) anchors.Add((i, map[i]));
        anchors.Add((map.Length, old.Length));
        int cursor = 1, consumed = 0;
        foreach (var (index, start, end) in spans)
        {
            while (anchors[cursor].Projected < start) cursor++;
            int from = Math.Max(consumed, anchors[cursor - 1].Original + 1);
            while (anchors[cursor].Projected < end) cursor++;
            consumed = anchors[cursor].Original;
            if (!missing.Contains(index)) continue;
            var text = string.Concat(old[from..consumed]);
            parts[index] = parts[index] with { Common = crlf ? text.Replace("\r\n", "\n").Replace("\n", "\r\n") : text };
        }
    }
}

[Flags]
public enum MergeChoice { Base = 0, Ours = 1, Theirs = 2, Both = Ours | Theirs, Manual = 4 }

public sealed class MergeDraft
{
    public sealed record Range(MergePart Part, int From, int To, MergeChoice Choice);
    public List<Range> Ranges { get; } = [];
    public string Initial { get; }
    public MergeDraft(MergeText source)
    {
        var text = new StringBuilder();
        foreach (var part in source.Parts)
        {
            int from = text.Length;
            text.Append(part.Common);
            if (part.Ours != null) Ranges.Add(new(part, from, text.Length, MergeChoice.Base));
        }
        Initial = text.ToString();
    }

    public void Edit(int start, int removed, int inserted, int oldLength)
    {
        int end = start + removed;
        int Map(int position, bool after) => position < start ? position :
            position > end ? position + inserted - removed : start + (after ? inserted : 0);
        for (int i = 0; i < Ranges.Count; i++)
        {
            var r = Ranges[i];
            bool touched = removed == 0 ? start >= r.From && (start < r.To || start == r.From ||
                start == r.To && r.To == oldLength) : start < r.To && end > r.From;
            int from = Map(r.From, true);
            Ranges[i] = r with { From = from, To = Math.Max(from, Map(r.To, false)), Choice = touched ? MergeChoice.Manual : r.Choice };
        }
    }

    public string Choose(string text, MergeChoice side, int? index = null)
    {
        var output = new StringBuilder();
        int copied = 0;
        for (int i = 0; i < Ranges.Count; ++i)
        {
            var r = Ranges[i];
            if (r.Choice == MergeChoice.Manual || index != null && index != i)
            {
                int shift = output.Length - copied;
                Ranges[i] = r with { From = r.From + shift, To = r.To + shift };
                continue;
            }
            var selected = index == null ? side : r.Choice ^ side;
            var part = r.Part;
            output.Append(text, copied, r.From - copied);
            int from = output.Length;
            if (selected == MergeChoice.Base) output.Append(part.Common);
            if ((selected & MergeChoice.Ours) != 0) output.Append(part.Ours);
            if (selected == MergeChoice.Both && part.Ours!.Length > 0 && part.Theirs!.Length > 0 && !part.Ours.EndsWith('\n'))
                output.Append(part.Newline);
            if ((selected & MergeChoice.Theirs) != 0) output.Append(part.Theirs);
            copied = r.To;
            Ranges[i] = new(part, from, output.Length, selected);
        }
        return output.Append(text, copied, text.Length - copied).ToString();
    }
}
