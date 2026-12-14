using Avalonia.Automation;
using Avalonia.Interactivity;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, DirectoryEntry[]> directoryCache = [];
    private readonly Dictionary<string, string> directoryErrors = [];
    private readonly HashSet<string> directoryLoaded = [];
    private readonly HashSet<string> searchCollapsed = [];
    private Dictionary<string, DirectoryEntry[]>? searchTree;
    private CancellationTokenSource? readingDirectory;
    private string? selectedFile;
    private bool SearchingFiles => !string.IsNullOrEmpty(FileSearch.Text);
    private bool DirectoryExpanded(string path) => SearchingFiles ? !searchCollapsed.Contains(path) :
        !vm.Preferences.CollapsedFiles.GetValueOrDefault($"{vm.Root}:directory:{path}", path.Length != 0);

    private void SetupDirectory()
    {
        FileList.ItemTemplate = RowTemplate<PathRow>(DirectoryRow);
        Bind(DirectoryRoot, () => ToggleDirectory(""));
        Bind(DirectoryRetry, ShowDirectory);
        DirectoryRoot.KeyDown += async (_, e) =>
        {
            if (e.Key == Key.Left && DirectoryExpanded("") || e.Key == Key.Right && !DirectoryExpanded(""))
            {
                e.Handled = true;
                await Guard(() => ToggleDirectory(""));
            }
        };
        FileList.AddHandler(KeyDownEvent, async (_, e) =>
        {
            if (FileList.SelectedItem is not PathRow { Entry: { } item } row) return;
            if (e.Key is Key.Enter or Key.Space || item.Expandable &&
                (e.Key == Key.Left && row.Expanded || e.Key == Key.Right && !row.Expanded))
            {
                e.Handled = true;
                await Guard(() => ActivateEntry(row));
            }
        }, RoutingStrategies.Tunnel);
        FileSearch.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape) { e.Handled = true; FileSearch.Text = ""; }
        };
        FileSearch.TextChanged += async (_, _) =>
        {
            ClearFileSearch.IsVisible = SearchingFiles;
            if (vm.Open && DirectoryPage.IsVisible && !refreshing) await Guard(ShowDirectory);
        };
        ClearFileSearch.Click += (_, _) => FileSearch.Text = "";
        DirectorySettings.Click += (_, _) => DirectoryPopup.IsOpen = !DirectoryPopup.IsOpen;
        DirectoryPopup.Opened += (_, _) => Dispatcher.UIThread.Post(() =>
        {
            if (DirectoryPopup.IsOpen) IncludeIgnored.Focus();
        }, DispatcherPriority.Input);
        DirectoryOptions.AddHandler(KeyDownEvent, (_, e) =>
        {
            if (e.Key != Key.Escape) return;
            DirectoryPopup.IsOpen = false;
            DirectorySettings.Focus();
            e.Handled = true;
        }, RoutingStrategies.Tunnel);
        foreach (var option in new[] { IncludeIgnored, ContentSearch, RegexSearch })
            option.IsCheckedChanged += async (_, _) =>
            {
                FileSearch.PlaceholderText = ContentSearch.IsChecked == true ? "搜索文件名或内容…" : "搜索文件名…";
                if (!refreshing && vm.Open && DirectoryPage.IsVisible)
                    await Guard(SearchingFiles ? ShowDirectory : () => LoadDirectory(false));
            };
        vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName == nameof(vm.Locked) && vm.Locked) DirectoryPopup.IsOpen = false;
        };
    }

    private void CancelDirectory()
    {
        DirectoryPopup.IsOpen = false;
        readingDirectory?.Cancel();
        readingDirectory = null;
    }

    private void ResetDirectory()
    {
        CancelDirectory();
        directoryCache.Clear();
        directoryErrors.Clear();
        directoryLoaded.Clear();
        searchCollapsed.Clear();
        searchTree = null;
        selectedFile = null;
        FileList.ItemsSource = null;
        DirectoryIncomplete.IsVisible = DirectoryNotice.IsVisible = false;
    }

    private async Task ToggleDirectory(string path)
    {
        if (SearchingFiles)
        {
            if (!searchCollapsed.Remove(path)) searchCollapsed.Add(path);
            RenderDirectory();
            return;
        }
        var collapsed = DirectoryExpanded(path);
        vm.Preferences.CollapsedFiles[$"{vm.Root}:directory:{path}"] = collapsed;
        if (collapsed) directoryLoaded.RemoveWhere(p => path == "" || p == path || p.StartsWith(path + "/", StringComparison.Ordinal));
        var load = LoadDirectory(false, path);
        await SavePreferences();
        await load;
    }

    private Task ActivateEntry(PathRow row)
    {
        if (vm.Locked || row.Entry == null) return Task.CompletedTask;
        FileList.SelectedItem = row;
        selectedFile = row.Path;
        if (row.Entry.Expandable) return ToggleDirectory(row.Path);
        return row.Folder ? Task.CompletedTask : OpenFile(row.Path);
    }

    private Control DirectoryRow(PathRow row)
    {
        var inset = new Thickness(row.Depth * 16, 0, 0, 0);
        if (row.Entry is not { } item)
        {
            var hint = Label(row.Hint ?? "此目录为空。");
            hint.Classes.Add("muted");
            hint.MaxWidth = 210;
            ToolTip.SetTip(hint, row.Hint);
            var container = Row(hint);
            container.Margin = inset;
            if (row.Hint != null) container.Children.Add(ActionButton("重试", ShowDirectory));
            return container;
        }
        var title = Label(row.Name);
        var code = Label(row.Code == "" && row.Ignored ? "已忽略" : row.Code, 12);
        if (row.Ignored) { title.Classes.Add("muted"); code.Classes.Add("muted"); }
        if (row.Code.Length > 0) title.Foreground = code.Foreground = ChangeColor(row.Code);
        var arrow = new Icon { Glyph = row.Expanded ? "chevron-down" : "chevron-right", IsVisible = item.Expandable, VerticalAlignment = VerticalAlignment.Center };
        var icon = new Icon { Glyph = row.Folder ? "folder" : "file-code-2", VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(icon, 1);
        Grid.SetColumn(title, 2);
        Grid.SetColumn(code, 3);
        var button = ActionButton("", () => ActivateEntry(row), tip: row.Path + (item.Ignored ? "\n已忽略" : "") +
            (item.Directory && !item.Expandable ? "\n链接或独立仓库，不能展开" : ""));
        button.Content = new Grid { ColumnDefinitions = new("16,21,*,Auto"), Children = { arrow, icon, title, code } };
        button.HorizontalAlignment = button.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        button.Height = 24;
        button.Padding = inset;
        button.Focusable = false;
        AutomationProperties.SetName(button, row.Name);
        var compare = Item("与未修改版本比较", () => OpenDiff(row.Changes[0], false, head: true), row.CanCompare);
        ToolTip.SetTip(compare, row.CanCompare ? "与 HEAD 比较，包含暂存和未暂存更改" : "仅新增或修改的普通文件可用");
        button.ContextMenu = new ContextMenu
        {
            ItemsSource = new Control[]
            {
                Item("查看历史记录", () => FileHistory(row.Path, row.Folder), item.Committed || item.Tracked),
                compare, new Separator(),
                Item("忽略和取消跟踪项目", () => Ignore(row.Path), item.CanIgnore && vm.State.Operation == ""),
                Item("批注（Git Blame）", () => Blame(row.Path), !item.Directory && item.Committed)
            }
        };
        button.ContextMenu.Opening += (_, e) =>
        {
            if (vm.Locked) { e.Cancel = true; return; }
            selectedFile = row.Path;
            FileList.SelectedItem = row;
        };
        return button;
    }

    private static IBrush ChangeColor(string code) => Brush.Parse(code switch
    {
        "A" or "?" => "#70bd87", "D" or "U" => "#e27377", _ => "#ce9e50"
    });

    private void DirectoryMessage(string? message = null, bool retry = false)
    {
        DirectoryStatus.Text = message;
        ToolTip.SetTip(DirectoryStatus, message);
        DirectoryRetry.IsVisible = retry;
        DirectoryNotice.IsVisible = message != null;
        DirectoryRoot.IsVisible = message == null || !SearchingFiles;
    }

    private List<string> RenderDirectory()
    {
        var wanted = new List<string>();
        var tree = SearchingFiles ? searchTree : directoryCache;
        var changes = vm.State.Files.ToLookup(f => f.Path, StringComparer.Ordinal);
        var rows = new List<PathRow>();
        void Visit(string path, int depth)
        {
            if (!SearchingFiles) wanted.Add(path);
            string? error = SearchingFiles ? null : directoryErrors.GetValueOrDefault(path);
            if (path != "" && error != null) rows.Add(new(path, "", depth, false, false, []) { Hint = error });
            if (tree == null || !tree.TryGetValue(path, out var children)) return;
            int start = rows.Count;
            foreach (var entry in children)
            {
                if (entry.Ignored && IncludeIgnored.IsChecked != true) continue;
                bool expanded = entry.Expandable && DirectoryExpanded(entry.Path);
                rows.Add(new(entry.Path, entry.Name, depth, entry.Directory, expanded,
                    changes[entry.Path].ToArray(), entry.Ignored) { Entry = entry });
                if (expanded) Visit(entry.Path, depth + 1);
            }
            if (rows.Count == start && error == null) rows.Add(new(path, "", depth, false, false, []));
        }
        var open = DirectoryExpanded("");
        RootArrow.Glyph = open ? "chevron-down" : "chevron-right";
        AutomationProperties.SetName(DirectoryRoot, "文件夹 " + vm.Root);
        if (!SearchingFiles) DirectoryMessage(directoryErrors.GetValueOrDefault(""), directoryErrors.ContainsKey(""));
        if (open) Visit("", 1);
        var selected = (FileList.SelectedItem as PathRow)?.Path ?? selectedFile;
        FileList.ItemsSource = rows;
        if (selected != null) FileList.SelectedItem = rows.FirstOrDefault(r => r.Entry != null && r.Path == selected);
        return wanted;
    }

    private Task ShowDirectory() => LoadDirectory(true);

    private async Task LoadDirectory(bool refresh, string? priority = null)
    {
        readingDirectory?.Cancel();
        if (!vm.Open || !DirectoryPage.IsVisible) return;
        using var read = new CancellationTokenSource();
        readingDirectory = read;
        var token = read.Token;
        var git = new GitClient(vm.Root, vm.Store.Settings, token);
        var query = FileSearch.Text ?? "";
        var include = IncludeIgnored.IsChecked == true;
        var content = ContentSearch.IsChecked == true;
        var regex = RegexSearch.IsChecked == true;
        if (refresh) directoryLoaded.Clear();
        DirectoryIncomplete.IsVisible = false;
        try
        {
            if (query.Length > 0)
            {
                searchCollapsed.Clear();
                searchTree = null;
                FileList.ItemsSource = null;
                DirectoryMessage("正在搜索文件…");
                await Task.Delay(250, token);
                var result = await Task.Run(() => git.SearchDirectory(query, include, content, regex), token);
                token.ThrowIfCancellationRequested();
                DirectoryIncomplete.IsVisible = result.Incomplete;
                if (result.Entries.Length == 0) { DirectoryMessage("没有匹配的文件。"); return; }
                searchTree = result.Entries.GroupBy(e => e.Path.Contains('/') ? e.Path[..e.Path.LastIndexOf('/')] : "")
                    .ToDictionary(g => g.Key, g => g.ToArray());
                DirectoryMessage();
                RenderDirectory();
                return;
            }
            // Keep the visible rows while cached folders are being revalidated.
            var attempted = new HashSet<string>(directoryLoaded);
            while (true)
            {
                var paths = RenderDirectory().Where(p => !attempted.Contains(p))
                    .OrderBy(p => p == priority ? 0 : directoryCache.ContainsKey(p) ? 2 : 1).Take(2).ToArray();
                if (paths.Length == 0) break;
                async Task ReadLevel(string path)
                {
                    attempted.Add(path);
                    try
                    {
                        var items = await Task.Run(() => git.DirectoryChildren(path), token);
                        token.ThrowIfCancellationRequested();
                        directoryCache[path] = items;
                        directoryLoaded.Add(path);
                        directoryErrors.Remove(path);
                    }
                    catch (Exception ex) when (!token.IsCancellationRequested) { directoryErrors[path] = GitClient.Redact(ex.Message); }
                }
                await Task.WhenAll(paths.Select(ReadLevel));
                token.ThrowIfCancellationRequested();
            }
        }
        catch when (token.IsCancellationRequested) { }
        catch (Exception ex) { DirectoryMessage(GitClient.Redact(ex.Message), true); }
        finally { if (readingDirectory == read) readingDirectory = null; }
    }
}
