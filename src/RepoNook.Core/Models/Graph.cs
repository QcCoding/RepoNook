namespace RepoNook.Core.Models;

public sealed record Edge(int From, int To, int Color, bool Top);
public sealed record GraphRow(Revision Commit, int Lane, int Color, Edge[] Edges)
{
    public int Width { get; init; } = 1;
    public bool Outgoing { get; init; }
    public string Description => (Outgoing ? "↑   " : "") + Commit.Summary;
    public override string ToString() => Commit.ToString();

    public static GraphRow[] Build(IEnumerable<Revision> commits, HashSet<string>? outgoing = null, bool searching = false)
    {
        var lanes = new List<string>();
        var result = new List<GraphRow>();
        foreach (var commit in commits)
        {
            bool pending = outgoing?.Contains(commit.Hash) == true;
            if (searching)
            {
                result.Add(new(commit, 0, 0, []) { Outgoing = pending });
                continue;
            }
            var index = lanes.IndexOf(commit.Hash);
            if (index < 0) { index = lanes.Count; lanes.Add(commit.Hash); }
            var before = lanes.ToArray();
            lanes.RemoveAt(index);
            int insert = index;
            foreach (var parent in commit.Parents)
                if (!lanes.Contains(parent)) lanes.Insert(Math.Min(insert++, lanes.Count), parent);
            var edges = new List<Edge>();
            for (int i = 0; i < before.Length; i++)
            {
                edges.Add(new(i, i, i, true));
                if (i != index) edges.Add(new(i, lanes.IndexOf(before[i]), i, false));
            }
            for (int i = 0; i < commit.Parents.Length; i++)
                edges.Add(new(index, lanes.IndexOf(commit.Parents[i]), index + i, false));
            result.Add(new(commit, index, index, [.. edges]) { Width = Math.Max(before.Length, lanes.Count), Outgoing = pending });
        }
        return [.. result];
    }
}
