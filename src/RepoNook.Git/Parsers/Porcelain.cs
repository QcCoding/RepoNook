using RepoNook.Core.Models;

namespace RepoNook.Git;

public static class Porcelain
{
    public static Change[] Changes(string raw)
    {
        var fields = raw.Split('\0', StringSplitOptions.RemoveEmptyEntries);
        var changes = new List<Change>();
        for (int i = 0; i < fields.Length; i++)
        {
            var item = fields[i];
            if (item.Length < 4 || item[2] != ' ') throw new InvalidDataException("Git 状态格式错误。");
            string? from = item.AsSpan(0, 2).IndexOfAny('R', 'C') >= 0 ? fields[++i] : null;
            changes.Add(new(item[3..], item[0], item[1], from));
        }
        return changes.ToArray();
    }

    public static Change[] ChangedPaths(string raw)
    {
        var fields = raw.Split('\0', StringSplitOptions.RemoveEmptyEntries);
        var changes = new List<Change>();
        for (int i = 0; i < fields.Length;)
        {
            var code = fields[i++][0];
            var from = code is 'R' or 'C' ? fields[i++] : null;
            changes.Add(new(fields[i++], code, ' ', from));
        }
        return changes.ToArray();
    }

    public static Revision[] Revisions(string text)
    {
        var parts = text.Split('\0');
        var result = new List<Revision>();
        for (int i = 0; i + 6 < parts.Length; i += 7)
            result.Add(new(parts[i].TrimStart('\n', '\r'), parts[i + 1].Split(' ', StringSplitOptions.RemoveEmptyEntries),
                parts[i + 2], parts[i + 3], parts[i + 4], parts[i + 5], parts[i + 6]));
        return result.ToArray();
    }
}
