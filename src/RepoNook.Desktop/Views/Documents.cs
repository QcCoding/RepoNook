using AvaloniaEdit;
using AvaloniaEdit.Highlighting;
using Avalonia.Styling;
using System.Diagnostics;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private sealed class Document(string id, string caption, Control view)
    {
        public string Id { get; } = id;
        public string Key { get; init; } = id;
        public string Caption { get; } = caption;
        public Grid View { get; } = Wrap(view);
        private static Grid Wrap(Control content)
        {
            Grid.SetRow(content, 1);
            return new Grid { RowDefinitions = new("Auto,*"), Children = { content } };
        }
        public Button Header { get; } = new();
        public bool Pinned, Dirty;
        public string? Path;
        public TextEditor? Editor;
        public Func<Task>? Save, Reload;
        public TextSearchBar? Search;
        public SearchSource[]? SearchSources;
        public ListBox? BlameList;
        public Action? BeforeSearch, Preview;
        public Action<bool>? Finding;
        public Action<bool>? SetLocked;
        public Func<Task>? CheckDraft;
        public Action? HideHistory;
        public Func<bool, Task>? OpenHistory;
        public Action<LineEntry>? LocateLine;
        public Action<int>? Move;
        public Action? Dispose;
        public bool Conflict => Id.StartsWith("冲突 · ", StringComparison.Ordinal);
        public bool Diff { get; init; }
        public bool Review { get; init; }
        public Button? CloseButton { get; set; }
        public void Update()
        {
            Header.Content = Caption + (Dirty ? " •" : "");
            if (CloseButton != null) CloseButton.IsVisible = !Pinned;
        }
    }
    private readonly List<Document> tabs = [];
    private Document? active;
    private void SetupEditors()
    {
        SetupDirectory();
        vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName != nameof(vm.Locked)) return;
            foreach (var tab in tabs)
            {
                if (tab.CloseButton != null) tab.CloseButton.IsEnabled = !vm.Locked;
                tab.SetLocked?.Invoke(vm.Locked);
            }
        };
        Bind(Compact, async () =>
        {
            vm.Preferences.CompactChanges = !vm.Preferences.CompactChanges;
            BuildChanges();
            if (DetailsTab.IsVisible) RefreshCommitFiles();
            UpdateCompactButton();
            await SavePreferences();
        });
    }
    private void UpdateCompactButton()
    {
        Compact.IsVisible = vm.Open && !DirectoryPage.IsVisible;
        Compact.Classes.Set("selected", vm.Preferences.CompactChanges);
        ToolTip.SetTip(Compact, vm.Preferences.CompactChanges ? "逐层显示目录" : "合并单链目录");
    }

    private static Grid FileRow(PathRow entry, bool staged)
    {
        var row = new Grid { ColumnDefinitions = new("16,21,*,Auto"), Margin = new Thickness(entry.Depth * 16, 0, 0, 0) };
        if (entry.Folder)
            row.Children.Add(new Icon { Glyph = entry.Expanded ? "chevron-down" : "chevron-right", VerticalAlignment = VerticalAlignment.Center });
        var icon = new Icon { Glyph = entry.Folder ? entry.Path == "" ? "folder-git-2" : "folder" : "file-code-2", VerticalAlignment = VerticalAlignment.Center };
        var name = Label(entry.Name);
        Grid.SetColumn(icon, 1);
        Grid.SetColumn(name, 2);
        row.Children.Add(icon);
        row.Children.Add(name);
        if (!entry.Folder && entry.Changes.FirstOrDefault() is { } change)
        {
            var code = Label((staged || !change.Unstaged ? change.Index : change.Worktree).ToString());
            code.Foreground = ChangeColor(code.Text!);
            Grid.SetColumn(code, 3);
            row.Children.Add(code);
        }
        return row;
    }
    private Task QuickOpen() => QuickPicker(true);
    private Task External(string path)
    {
        var settings = vm.Store.Settings;
        var editor = settings.ProjectEditors.GetValueOrDefault(vm.Root, settings.EditorPath);
        if (string.IsNullOrWhiteSpace(editor)) throw new IOException("请先在设置中选择外部编辑器");
        var file = vm.Client().LocalPath(path);
        if (!File.Exists(file)) throw new IOException("此文件不存在或不是普通文件\n" + path);
        try
        {
            using var child = Process.Start(new ProcessStartInfo(editor)
            {
                UseShellExecute = false,
                WorkingDirectory = vm.Root,
                ArgumentList = { file }
            });
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            throw new IOException("无法启动外部编辑器\n" + error.Message, error);
        }
        return Task.CompletedTask;
    }
    private async Task Ignore(string file)
    {
        var workspace = vm.WorkspaceId;
        var plan = await vm.Query("检查忽略和取消跟踪范围", "已检查忽略范围，请确认", g => g.PreviewIgnore(file));
        if (workspace != vm.WorkspaceId) return;
        string message = plan.Count > 0
            ? $"将 {file} 加入根目录 .gitignore，并取消跟踪 {plan.Count} 个文件。磁盘文件保留，取消跟踪会作为删除记录进入暂存区。"
            : $"将 {file} 加入根目录 .gitignore。磁盘文件保留。";
        var tracked = plan.Index.Split('\0', StringSplitOptions.RemoveEmptyEntries).Select(r => r[(r.IndexOf('\t') + 1)..])
            .Where(path => path != file).Distinct().ToArray();
        if (tracked.Length != 0) message += "\n\n" + string.Join("\n", tracked);
        if (!await Confirm("忽略和取消跟踪项目", message, "确定忽略") || workspace != vm.WorkspaceId) return;
        RequireSaved([".gitignore", file, .. tracked]);
        await vm.Modify("忽略和取消跟踪项目", g => g.Ignore(plan),
            $"已忽略 {plan.File}，取消跟踪 {plan.Count} 个文件，磁盘内容保留");
    }
    private void SelectDocument(Document? selected)
    {
        active = selected;
        HistoryPage.IsVisible = selected == null;
        HistoryTab.Classes.Set("selected", selected == null);
        Dispatcher.UIThread.Post(() => (active?.Header ?? HistoryTab).BringIntoView());
        foreach (var item in tabs)
        {
            if (item != selected) item.HideHistory?.Invoke();
            item.View.IsVisible = item == selected;
            item.Header.Classes.Set("selected", item == selected);
        }
    }
    private bool Activate(string id)
    {
        if (tabs.FirstOrDefault(t => t.Id == id) is not { } tab) return false;
        SelectDocument(tab);
        return true;
    }
    // Selecting a tab keeps its draft. Opening the same source from a file list
    // replaces its view only after the active draft has been confirmed.
    private async Task<bool> CanReopen(string key)
    {
        var previous = tabs.FirstOrDefault(t => t.Key == key);
        if (previous is not { Dirty: true }) return true;
        if (previous != active) { SelectDocument(previous); return false; }
        return await ConfirmDiscard([previous]) && tabs.Contains(previous);
    }
    private static int TabGroup(Document tab) => tab.Conflict ? 2 : tab.Review ? 1 : 0;
    private void RemoveDocument(Document doc, int index)
    {
        tabs.RemoveAt(index);
        TabHeaders.Children.RemoveAt(index + 1);
        Documents.Children.Remove(doc.View);
        doc.HideHistory?.Invoke();
        doc.Dispose?.Invoke();
    }
    private void AddDocument(Document doc)
    {
        int position = tabs.FindIndex(t => t.Key == doc.Key);
        if (position >= 0)
        {
            var previous = tabs[position];
            doc.Pinned = previous.Pinned;
            RemoveDocument(previous, position);
        }
        else position = tabs.TakeWhile(t => TabGroup(t) <= TabGroup(doc)).Count();
        doc.Update();
        doc.Header.MaxWidth = 225;
        ToolTip.SetTip(doc.Header, doc.Conflict ? doc.Path : doc.Id);
        doc.Header.Click += async (_, _) =>
        {
            SelectDocument(doc);
            if (!vm.Busy && !ShellBusy) await Guard(RefreshDocument);
        };
        var close = ActionButton("", () => vm.Locked ? Task.CompletedTask : CloseDocument(doc), "x",
            doc.Review ? "关闭" : doc.Conflict ? null : "关闭 " + doc.Id);
        doc.CloseButton = close;
        close.IsEnabled = !vm.Locked;
        doc.SetLocked?.Invoke(vm.Locked);
        close.Padding = new Thickness(3);
        Avalonia.Automation.AutomationProperties.SetName(close, doc.Review ? "关闭比较或储藏标签" : doc.Diff ? "关闭差异标签" :
            doc.Conflict ? "关闭冲突编辑" : "关闭文件内容或批注标签");
        close.IsVisible = !doc.Pinned;
        var glyph = doc.Diff && !doc.Review ? "git-compare" : "file-code-2";
        var pin = new Icon { Glyph = doc.Pinned ? "pin" : glyph, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(4, 0, 0, 0) };
        if (!doc.Conflict && !doc.Review)
        {
            void PinTab() { doc.Pinned = !doc.Pinned; pin.Glyph = doc.Pinned ? "pin" : glyph; doc.Update(); }
            doc.Header.DoubleTapped += (_, _) => PinTab();
            var menu = new ContextMenu();
            menu.Opening += (_, _) => menu.ItemsSource = new MenuItem[] {
                Item(doc.Pinned ? "取消固定" : "固定标签", () => { PinTab(); return Task.CompletedTask; }),
                Item("关闭其他标签", () => CloseUnpinned(doc), !vm.Locked),
                Item("关闭未固定标签", () => CloseUnpinned(null), !vm.Locked)
            };
            doc.Header.ContextMenu = menu;
        }
        var header = Row(pin, doc.Header, close);
        header.Spacing = 0;
        Point? origin = null;
        header.AddHandler(PointerPressedEvent, (_, e) =>
        {
            origin = e.GetCurrentPoint(header).Properties.IsLeftButtonPressed ? e.GetPosition(TabHeaders) : null;
        }, Avalonia.Interactivity.RoutingStrategies.Tunnel);
        header.AddHandler(PointerReleasedEvent, (_, e) =>
        {
            var start = origin;
            origin = null;
            if (doc.Review || doc.Conflict || !tabs.Contains(doc) || start is not { } point) return;
            var end = e.GetPosition(TabHeaders);
            if (Math.Abs(end.X - point.X) < 5) return;
            int target = TabHeaders.Children.Skip(1).TakeWhile(h => !h.Bounds.Contains(end)).Count();
            if (target >= tabs.Count || TabGroup(tabs[target]) != 0 || tabs[target] == doc) return;
            tabs.Remove(doc);
            tabs.Insert(target, doc);
            TabHeaders.Children.Move(TabHeaders.Children.IndexOf(header), target + 1);
        }, Avalonia.Interactivity.RoutingStrategies.Tunnel);
        TabHeaders.Children.Insert(position + 1, header);
        tabs.Insert(position, doc);
        Documents.Children.Add(doc.View);
        SelectDocument(doc);
    }
    private async Task CloseUnpinned(Document? keep)
    {
        var closingTabs = tabs.Where(t => !t.Pinned && !t.Conflict && !t.Review && t != keep).ToArray();
        if (!await ConfirmDiscard(closingTabs)) return;
        var index = active != null && closingTabs.Contains(active) ? tabs.IndexOf(active) : -1;
        foreach (var doc in closingTabs)
        {
            var position = tabs.IndexOf(doc);
            if (position >= 0) RemoveDocument(doc, position);
        }
        if (index >= 0) SelectNeighbor(index);
    }

    private async Task CloseDocument(Document doc, bool force = false)
    {
        if (!force && !await ConfirmDiscard([doc])) return;
        var index = tabs.IndexOf(doc);
        if (index < 0) return;
        RemoveDocument(doc, index);
        if (doc != active) return;
        if (TabGroup(doc) != 0) SelectDocument(null);
        else SelectNeighbor(index);
    }
    private void SelectNeighbor(int index)
    {
        int editors = tabs.TakeWhile(t => TabGroup(t) == 0).Count();
        SelectDocument(editors == 0 ? null : tabs[Math.Min(index, editors - 1)]);
    }
    private void CloseDocuments()
    {
        foreach (var doc in tabs.ToArray()) _ = CloseDocument(doc, true);
    }

    private TextEditor Code(string text, bool readOnly = true)
    {
        var view = new TextEditor
        {
            FontFamily = "Cascadia Mono, Consolas, Microsoft YaHei UI",
            FontSize = vm.Preferences.FontSize,
            Text = text,
            IsReadOnly = readOnly,
            ShowLineNumbers = true,
            Padding = new Thickness(5, 7)
        };
        view[!BackgroundProperty] = this[!BackgroundProperty];
        view[!ForegroundProperty] = this[!ForegroundProperty];
        return view;
    }
    private static Grid WithToolbar(Control view, params Control[] controls)
    {
        var bar = new WrapPanel { Margin = new Thickness(4, 3) };
        foreach (var control in controls)
        {
            if (control.Margin == default) control.Margin = new Thickness(3, 1);
            if (control is Icon) control.VerticalAlignment = VerticalAlignment.Center;
            bar.Children.Add(control);
        }
        var box = new Grid { RowDefinitions = new("Auto,*") };
        Grid.SetRow(view, 1);
        box.Children.Add(new Border { Child = bar, Classes = { "bar" } });
        box.Children.Add(view);
        return box;
    }
    private const string ChangedDraft = "文件已在外部变化，已保留未保存的编辑。重新打开文件可读取最新内容。";
    private static string EditorText(string original, string value) => LineAlignment.RestoreEndings(original, value);
    private Button ExternalButton(string path)
    {
        var settings = vm.Store.Settings;
        var button = ActionButton("在外部编辑器中打开", () => External(path));
        button.IsVisible = !string.IsNullOrWhiteSpace(settings.ProjectEditors.GetValueOrDefault(vm.Root, settings.EditorPath));
        return button;
    }
    private static TextBlock PathTitle(string path)
    {
        var title = Label(path);
        title.MaxWidth = 325;
        title.FontWeight = FontWeight.SemiBold;
        ToolTip.SetTip(title, path);
        return title;
    }
    private async Task SaveEditor(Document doc, long workspace, FileContent original, TextEditor editor, Action<FileContent> saved)
    {
        if (vm.Locked || !doc.Dirty || workspace != vm.WorkspaceId || !tabs.Contains(doc) || doc.Path == null) return;
        var value = editor.Text;
        await vm.Modify("保存工作区文件", async git =>
        {
            var next = await git.SaveFile(doc.Path, original, EditorText(original.Text, value));
            saved(next);
            doc.Dirty = value != editor.Text;
            doc.Update();
            return "已保存工作区文件";
        });
        if (workspace == vm.WorkspaceId && !doc.Dirty && tabs.Contains(doc) && doc.Reload != null) await doc.Reload();
    }

    private async Task OpenFile(string path)
    {
        var id = "文件 · " + path;
        if (!await CanReopen(id)) return;
        var git = vm.Client();
        var workspace = vm.WorkspaceId;
        var ext = Path.GetExtension(path).ToLowerInvariant();
        if (ext is ".png" or ".jpeg" or ".jpg" or ".webp" or ".bmp" or ".gif" or ".avif" or ".ico" or ".pdf")
        {
            await PreviewBinary(path, ext);
            return;
        }
        var data = new FileContent("", false, Binary: true);
        bool loaded = false, historyAttached = false;
        var editor = Code("", true);
        Avalonia.Automation.AutomationProperties.SetName(editor, "编辑文件内容");
        editor.SyntaxHighlighting = HighlightingManager.Instance.GetDefinitionByExtension(ext);
        editor.TextArea.TextView.LineTransformers.Add(new SyntaxContrast());
        editor.IsVisible = false;
        var empty = Paragraph("正在读取文件内容…");
        empty.HorizontalAlignment = HorizontalAlignment.Center;
        empty.VerticalAlignment = VerticalAlignment.Center;
        var preview = new ContentControl { IsVisible = false };
        var dirty = Label("未保存");
        var notice = Paragraph("");
        var save = Primary(ActionButton("保存", SaveActive, "save"));
        var footer = WithAction(dirty, save);
        var toggle = new Button();
        var pane = new Grid { RowDefinitions = new("*,Auto,Auto"), Children = { editor, empty, preview, footer, notice } };
        Grid.SetRow(footer, 1);
        Grid.SetRow(notice, 2);
        var panel = WithToolbar(pane, new Icon { Glyph = "file-code-2" }, PathTitle(path), Label("工作目录"), ExternalButton(path), toggle);
        Avalonia.Automation.AutomationProperties.SetName(panel, "文件内容");
        var doc = new Document(id, Path.GetFileName(path), panel) { Path = path };
        Action? dispose = null;
        int reading = 0;
        bool setting = false;
        bool Editable() => !data.Truncated && !data.Binary;
        void Update()
        {
            doc.Update();
            dirty.IsVisible = doc.Dirty;
            save.IsEnabled = doc.Dirty && !vm.Locked;
            editor.IsReadOnly = !Editable() || vm.Locked;
            footer.IsVisible = Editable() && !preview.IsVisible;
            toggle.IsVisible = Editable() && ext is ".md" or ".markdown" or ".mdx";
            toggle.Content = preview.IsVisible ? "源码" : "预览";
            notice.IsVisible = !string.IsNullOrEmpty(notice.Text);
        }
        void TogglePreview()
        {
            if (!toggle.IsVisible) return;
            if (preview.IsVisible)
            {
                preview.IsVisible = false;
                preview.Content = null;
                dispose?.Invoke();
                dispose = null;
                editor.IsVisible = true;
                editor.Focus();
            }
            else
            {
                doc.HideHistory?.Invoke();
                preview.Content = Markdown(path, editor.Text, out dispose);
                if (doc.Search is { Host.IsVisible: true } search) _ = search.Close();
                preview.IsVisible = true;
                editor.IsVisible = false;
            }
            Update();
        }
        toggle.Click += (_, _) => TogglePreview();
        doc.Preview = TogglePreview;
        doc.Dispose = () => dispose?.Invoke();
        doc.BeforeSearch = () => { if (preview.IsVisible) TogglePreview(); };
        doc.SetLocked = _ => Update();
        void Display(FileContent content)
        {
            var offset = editor.CaretOffset;
            var scroll = editor.VerticalOffset;
            var showing = preview.IsVisible;
            if (showing) TogglePreview();
            data = content;
            loaded = true;
            empty.Text = "二进制或非 UTF-8 文件，无法显示为文本。";
            setting = true;
            var text = data.Truncated ? string.Join('\n', content.Text.ReplaceLineEndings("\n").Split('\n').Take(10000)) : content.Text;
            editor.Text = text;
            editor.CaretOffset = Math.Min(offset, text.Length);
            editor.ScrollToVerticalOffset(scroll);
            editor.IsVisible = !data.Binary;
            empty.IsVisible = data.Binary;
            notice.Text = data.Truncated ? "文件较大，此处最多显示 1 MiB / 10000 行。" : "";
            doc.Editor = data.Binary ? null : editor;
            if (Editable() && !historyAttached)
            {
                AttachLineHistory(doc, editor, path, null);
                historyAttached = true;
            }
            doc.Search?.Refresh();
            doc.Dirty = false;
            setting = false;
            Update();
            if (showing) TogglePreview();
        }
        doc.Save = () => SaveEditor(doc, workspace, data, editor, saved =>
        {
            ++reading;
            notice.Text = "";
            data = saved;
        });
        doc.CheckDraft = doc.Reload = async () =>
        {
            if (workspace != vm.WorkspaceId || !tabs.Contains(doc)) return;
            int request = ++reading;
            try
            {
                var next = await git.ReadFile(path);
                if (request != reading || !tabs.Contains(doc) || workspace != vm.WorkspaceId) return;
                if (doc.Dirty) notice.Text = next == data ? "" : ChangedDraft;
                else if (!loaded || next != data) Display(next);
                else if (!data.Truncated) notice.Text = "";
            }
            catch (Exception e)
            {
                if (request != reading || !tabs.Contains(doc) || workspace != vm.WorkspaceId) return;
                if (loaded) notice.Text = GitClient.Redact(e.Message) + "，当前保留上次读取的内容。";
                else empty.Text = GitClient.Redact(e.Message);
            }
            Update();
        };
        editor.TextChanged += (_, _) =>
        {
            if (setting) return;
            doc.Dirty = Editable() && EditorText(data.Text, editor.Text) != data.Text;
            Update();
        };
        Update();
        AddDocument(doc);
        await doc.Reload();
        if (active == doc && Editable()) editor.Focus();
    }
    private void RequireSaved(IEnumerable<string>? scope = null)
    {
        var paths = scope?.ToHashSet(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
        var pending = tabs.FirstOrDefault(d => d.Dirty && (paths == null || d.Path == null || paths.Contains(d.Path)));
        if (pending == null) return;
        SelectDocument(pending);
        throw new IOException($"请先保存或关闭未保存的编辑。\n{pending.Caption}");
    }
    private Task SaveActive() => active?.Save?.Invoke() ?? Task.CompletedTask;
    private Task MoveDiff(int direction) { active?.Move?.Invoke(direction); return Task.CompletedTask; }
    private async Task Review(string title, Patch patch)
    {
        foreach (var existing in tabs.Where(t => t.Review).ToArray()) await CloseDocument(existing, true);
        await OpenDiff(new(title, ' ', ' '), false, review: patch);
    }
}
