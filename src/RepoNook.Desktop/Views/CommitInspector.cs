using Avalonia.Automation;
using Avalonia.Input.Platform;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private int commitRead, contentSearch;
    private HashSet<string>? commitMatches;
    private readonly Dictionary<string, (string[] Lines, bool Truncated)> changeText = [];

    private void SetupCommitInspector()
    {
        CommitFiles.ItemTemplate = RowTemplate<PathRow>(CommitFileRow);
        AutomationProperties.SetName(CommitFiles, "提交文件目录树");
        CommitSearch.TextChanging += async (_, _) =>
        {
            ClearCommitSearch.IsVisible = !string.IsNullOrEmpty(CommitSearch.Text);
            if (!refreshing && viewed != null) await Guard(SearchCommitFiles);
        };
        CommitSearch.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape) { CommitSearch.Text = ""; e.Handled = true; }
        };
        ClearCommitSearch.Click += (_, _) => CommitSearch.Text = "";
        Bind(CopyCommit, async () =>
        {
            if (viewed == null) return;
            await Clipboard!.SetTextAsync(viewed.Hash);
            CopyGlyph.Glyph = "check";
        });
        CloseDetails.Click += (_, _) =>
        {
            viewed = null;
            ResetCommitSearch();
            DetailsTab.IsVisible = false;
            if (DetailsPage.IsVisible) Right(ChangesPage);
        };
    }

    private void ResetCommitSearch()
    {
        ++commitRead;
        ++contentSearch;
        changeText.Clear();
        commitMatches = null;
        collapsedCommits.Clear();
        CommitSearch.Text = "";
        CopyGlyph.Glyph = "copy";
        CommitNotice.IsVisible = false;
    }

    private void InspectorNotice(string text)
    {
        CommitNotice.Text = text;
        CommitNotice.IsVisible = text != "";
    }

    private async Task ShowCommit(Revision commit)
    {
        SelectDocument(null);
        var same = viewed?.Hash == commit.Hash && comparisonTitle == null;
        DetailsTab.IsVisible = true;
        Right(DetailsPage);
        if (same) return;
        viewed = null;
        ResetCommitSearch();
        comparisonTitle = null;
        viewed = commit;
        inspectedFiles = [];
        CommitFiles.ItemsSource = null;
        CommitInfo.Text = commit.Subject;
        ToolTip.SetTip(CommitInfo, commit.Subject);
        CommitMeta.Text = $"{commit.Author}    {commit.DisplayDate}    {commit.Hash[..Math.Min(12, commit.Hash.Length)]}";
        ToolTip.SetTip(CommitMeta, commit.Hash);
        InspectorNotice("正在读取提交文件…");
        var request = ++commitRead;
        var workspace = vm.WorkspaceId;
        try
        {
            var files = await vm.Client().CommitFiles(commit);
            if (request != commitRead || workspace != vm.WorkspaceId) return;
            inspectedFiles = files.Select(f => new RevisionFile(f, commit)).ToArray();
            await SearchCommitFiles();
        }
        catch (Exception ex)
        {
            if (request == commitRead && workspace == vm.WorkspaceId)
            {
                InspectorNotice(GitClient.Redact(ex.Message));
                vm.Log(ex.Message);
            }
        }
    }

    private static (string[] Lines, bool Truncated) ChangedLines(Patch patch)
    {
        if (patch.Binary) return ([], patch.Truncated);
        var lines = new List<string>();
        bool inHunk = false;
        foreach (var line in patch.Text.Split('\n'))
        {
            if (line.StartsWith("diff --git ", StringComparison.Ordinal)) inHunk = false;
            else if (line.StartsWith("@@ ", StringComparison.Ordinal)) inHunk = true;
            else if (inHunk && line.Length != 0 && line[0] is '+' or '-') lines.Add(line[1..]);
        }
        return ([.. lines], patch.Truncated);
    }

    private async Task SearchCommitFiles()
    {
        int request = ++contentSearch;
        collapsedCommits.Clear();
        var query = CommitSearch.Text ?? "";
        if (query.Length == 0)
        {
            commitMatches = null;
            InspectorNotice(inspectedFiles.Length == 0 ? "此提交没有可显示的变更文件。" : "");
            RefreshCommitFiles();
            return;
        }
        var files = inspectedFiles;
        var git = vm.Client();
        CommitFiles.ItemsSource = null;
        InspectorNotice("正在搜索变更内容…");
        await Task.Delay(200);
        if (request != contentSearch) return;
        var matched = new HashSet<string>();
        int next = 0, failures = 0;
        bool truncated = false;
        async Task Scan()
        {
            // All four continuations return to the UI dispatcher before touching shared state.
            while (request == contentSearch && next < files.Length)
            {
                var file = files[next++];
                try
                {
                    if (!changeText.TryGetValue(file.Change.Path, out var data))
                    {
                        var diff = await git.Diff(file.Change, commit: file.Revision);
                        if (request != contentSearch) return;
                        changeText[file.Change.Path] = data = ChangedLines(diff);
                    }
                    truncated |= data.Truncated;
                    if (data.Lines.Any(line => line.Contains(query, StringComparison.OrdinalIgnoreCase))) matched.Add(file.Change.Path);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException)
                { failures++; }
            }
        }
        await Task.WhenAll(Enumerable.Range(0, Math.Min(4, files.Length)).Select(_ => Scan()));
        if (request != contentSearch) return;
        commitMatches = matched;
        string notice = (failures > 0 ? $"{failures} 个文件读取失败。" : "") +
            (truncated ? "部分差异过大，搜索仅覆盖已加载内容。" : "");
        if (notice.Length > 0) notice += "搜索结果可能不完整。";
        if (matched.Count == 0) notice += "没有匹配的变更内容。";
        InspectorNotice(notice);
        RefreshCommitFiles();
    }

    private bool CommitExpanded(string path) => commitMatches != null ? !collapsedCommits.Contains(path) :
        !vm.Preferences.CollapsedFiles.GetValueOrDefault($"{vm.Root}:history:{path}");

    private void RefreshCommitFiles()
    {
        var files = inspectedFiles.Select(item => item.Change).Where(f => commitMatches?.Contains(f.Path) ?? true).ToArray();
        var rows = new List<PathRow>();
        if (files.Length > 0)
        {
            var open = CommitExpanded("");
            rows.Add(new("", vm.Root, 0, true, open, files));
            if (open) rows.AddRange(Paths.Tree(files, vm.Preferences.CompactChanges, CommitExpanded, depth: 1));
        }
        CommitFiles.ItemsSource = rows;
    }

    private Control CommitFileRow(PathRow row)
    {
        async Task Choose()
        {
            if (!row.Folder)
            {
                var item = inspectedFiles.FirstOrDefault(i => i.Change == row.Changes[0]);
                if (item != null) await OpenDiff(item.Change, false, item.Revision, comparisonLabel: comparisonTitle);
                return;
            }
            if (commitMatches != null)
            {
                if (!collapsedCommits.Remove(row.Path)) collapsedCommits.Add(row.Path);
            }
            else
            {
                vm.Preferences.CollapsedFiles[$"{vm.Root}:history:{row.Path}"] = row.Expanded;
                await SavePreferences();
            }
            RefreshCommitFiles();
        }
        var button = ActionButton("", Choose, tip: row.Folder ? row.Name : row.Changes[0].Label);
        button.HorizontalContentAlignment = button.HorizontalAlignment = HorizontalAlignment.Stretch;
        button.Padding = new Thickness(0);
        button.Content = FileRow(row, true);
        if (row.Folder)
        {
            AutomationProperties.SetName(button, "文件夹 " + (row.Path == "" ? vm.Root : row.Path));
            button.KeyDown += async (_, e) =>
            {
                if (e.Key == Key.Left && row.Expanded || e.Key == Key.Right && !row.Expanded)
                { e.Handled = true; await Guard(Choose); }
            };
        }
        return button;
    }
}
