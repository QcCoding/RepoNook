using Avalonia.Automation;
using Avalonia.VisualTree;
using AvaloniaEdit;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private Border? lineDetails;
    private void DismissLineHistory(object? sender, PointerPressedEventArgs e)
    {
        if (lineDetails == null || e.Source is not Visual source || lineDetails == source || lineDetails.IsVisualAncestorOf(source)) return;
        if (source is Control control && (control as Button ?? control.FindAncestorOfType<Button>()) is { } button &&
            AutomationProperties.GetName(button)?.EndsWith("行提交历史") == true) return;
        active?.HideHistory?.Invoke();
    }

    private async Task Blame(string path, string? text = null, string? revision = null)
    {
        var id = "批注 · " + path;
        var git = vm.Client();
        var workspace = vm.WorkspaceId;
        var list = new ListBox();
        AutomationProperties.SetName(list, "文件批注");
        list.ItemTemplate = RowTemplate<Attribution>(item =>
        {
            var row = new Grid { ColumnDefinitions = new("253,52,*") };
            var number = Label(item.Line.ToString());
            number.Classes.Add("muted");
            var author = Label(item.Author);
            author.Width = 85;
            var origin = ActionButton("", async () =>
            {
                if (item.Local || vm.Locked || workspace != vm.WorkspaceId) return;
                await Browse(new(Revision: item.Hash));
                if (vm.Filter.Revision == item.Hash) vm.Scope = "批注提交 " + item.Short;
            }, tip: $"{item.Author}\n{item.Summary}\n{item.Hash}");
            origin.IsEnabled = !item.Local;
            origin.Content = Row(Label(item.Short), author, Label(item.DisplayDate, 11));
            origin.Padding = new Thickness(3, 0);
            var code = Label(item.Content);
            code.FontFamily = "Cascadia Mono, Consolas, Microsoft YaHei UI";
            Grid.SetColumn(number, 1);
            Grid.SetColumn(code, 2);
            row.Children.AddRange([origin, number, code]);
            return row;
        });
        var notice = Paragraph("正在读取文件批注…");
        var pane = new Grid { RowDefinitions = new("*,Auto"), Children = { list, notice } };
        Grid.SetRow(notice, 1);
        var doc = new Document(id, "批注 · " + Path.GetFileName(path), WithToolbar(pane,
            new Icon { Glyph = "file-code-2" }, PathTitle(path), Label("Git Blame · 当前内容"), ExternalButton(path))) { BlameList = list };
        int request = 0;
        async Task Read()
        {
            int read = ++request;
            bool Current() => workspace == vm.WorkspaceId && request == read && tabs.Contains(doc);
            try
            {
                var lines = await git.Annotations(path, text, revision);
                if (!Current()) return;
                list.ItemsSource = lines.Take(10000).ToArray();
                notice.Text = lines.Length > 10000 ? "文件较大，此处最多显示 1 MiB / 10000 行。" : lines.Length == 0 ? "文件为空。" : "";
                doc.Search?.Refresh();
            }
            catch (Exception e)
            {
                if (!Current()) return;
                notice.Text = GitClient.Redact(e.Message) + (list.ItemsSource != null ? "，当前保留上次读取的内容。" : "");
            }
            notice.IsVisible = notice.Text.Length > 0;
        }
        doc.Reload = Read;
        AddDocument(doc);
        await Read();
    }

    private static int? DiffRowNumber(TextEditor editor, int row)
    {
        var text = editor.Document.GetText(editor.Document.GetLineByNumber(row));
        return text.Length >= 9 && int.TryParse(text.AsSpan(2, 5), out var n) ? n : null;
    }
    private async Task OpenLineEntry(LineEntry entry)
    {
        var workspace = vm.WorkspaceId;
        await ShowCommit(entry.Commit);
        if (workspace != vm.WorkspaceId || viewed?.Hash != entry.Commit.Hash) return;
        CommitSearch.Text = "";
        var file = inspectedFiles.FirstOrDefault(f => f.Change.Path == entry.Path)?.Change ??
            new Change(entry.Path, 'M', ' ', entry.Previous);
        await OpenDiff(file, false, entry.Commit, target: entry);
    }

    private void AttachLineHistory(Document doc, TextEditor editor, string path, string? revision, bool numbered = false,
        string? snapshot = null, Func<int, (string Path, string? Revision)?>? source = null)
    {
        var workspace = vm.WorkspaceId;
        var git = vm.Client();
        var gutter = new Canvas { Width = 21, ClipToBounds = true };
        var icon = new Button { Content = new Icon { Glyph = "info" }, Width = 20, Height = 20, MinHeight = 0,
            MinWidth = 0, Padding = new Thickness(1), Classes = { "icon" } };
        gutter.Children.Add(icon);
        editor.TextArea.LeftMargins.Insert(0, gutter);
        int request = 0, timer = 0;
        Border? popup = null;
        bool history = false;
        int? Line()
        {
            var row = editor.TextArea.Caret.Line;
            if (source != null && source(row) == null) return null;
            return numbered ? DiffRowNumber(editor, row) : row;
        }

        void Hide()
        {
            ++request;
            ++timer;
            if (popup == null) return;
            if (lineDetails == popup) lineDetails = null;
            doc.View.Children.Remove(popup);
            popup = null;
        }
        void Locate()
        {
            var line = Line();
            icon.IsVisible = line.HasValue;
            if (line == null) return;
            AutomationProperties.SetName(icon, $"第 {line} 行提交历史");
            var top = editor.TextArea.TextView.GetVisualTopByDocumentLine(editor.TextArea.Caret.Line);
            if (double.IsFinite(top)) Canvas.SetTop(icon, top - editor.VerticalOffset);
        }

        void Leave()
        {
            var id = ++timer;
            DispatcherTimer.RunOnce(() =>
            {
                if (id == timer && !history && !icon.IsPointerOver && popup?.IsPointerOver != true) Hide();
            }, TimeSpan.FromMilliseconds(200));
        }

        async Task Show(bool all)
        {
            if (active != doc || vm.WorkspaceId != workspace || Line() is not int line) return;
            Hide();
            history = all;
            int id = ++request;
            var title = $"第 {line} 行 · " + (all ? "改动历史" : "最近提交");
            var close = ActionButton("", () => { Hide(); editor.Focus(); return Task.CompletedTask; }, "x", "关闭行历史");
            AutomationProperties.SetName(close, "关闭行历史");
            ToolTip.SetTip(icon, "正在读取行来源…");
            var content = Column(Label("正在读取行来源…"));
            var scroller = new ScrollViewer { Content = content, MaxHeight = all ? 300 : 215 };
            var point = icon.TranslatePoint(new Point(0, 22), doc.View) ?? new Point(0, 30);
            var top = Math.Max(0, Math.Min(point.Y, doc.View.Bounds.Height - (all ? 390 : 300)));
            var left = Math.Max(0, Math.Min(point.X, doc.View.Bounds.Width - 450));
            popup = new Border
            {
                Classes = { "bar" }, BorderThickness = new Thickness(1), Padding = new Thickness(10),
                CornerRadius = new CornerRadius(6), Width = 430, HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(left, top, 0, 0),
                Child = Column(WithAction(Row(new Icon { Glyph = "git-commit-horizontal" }, Label(title)), close), scroller)
            };
            Grid.SetRowSpan(popup, 2);
            AutomationProperties.SetName(popup, $"第 {line} 行提交历史详情");
            popup.PointerEntered += (_, _) => ++timer;
            popup.PointerExited += (_, _) => Leave();
            doc.View.Children.Add(popup);
            lineDetails = popup;
            bool Current() => request == id && workspace == vm.WorkspaceId && active == doc && popup != null;
            Attribution origin;
            try
            {
                var selected = source?.Invoke(editor.TextArea.Caret.Line) ?? (Path: path, Revision: revision);
                origin = await git.Origin(selected.Path, line,
                    selected.Revision != null ? null : numbered ? snapshot : editor.Text, selected.Revision);
            }
            catch (Exception e)
            {
                if (!Current()) return;
                content.Children.Clear();
                if (e.Message is "新增行尚未提交。" or "此行没有可以追溯的提交。")
                {
                    ToolTip.SetTip(icon, "新增行 · 尚无对应历史");
                    content.Children.Add(Paragraph("当前行是新增内容，尚无对应的提交历史。"));
                }
                else
                {
                    ToolTip.SetTip(icon, "行历史读取失败");
                    content.Children.AddRange([Paragraph(GitClient.Redact(e.Message)), ActionButton("重试", () => Show(all))]);
                }
                return;
            }
            if (!Current()) return;
            content.Children.Clear();
            ToolTip.SetTip(icon, origin.Modified ? "未提交修改 · 查看修改前的历史" :
                origin.Local ? "未提交 · 当前行尚无提交归属" : $"{origin.DisplayDate} · {origin.Author} · {origin.Summary}");
            if (origin.Modified) content.Children.Add(Paragraph("当前行有未提交修改，以下展示修改前对应行的历史。"));
            int skip = 0;
            async Task More()
            {
                var loading = Label("正在追溯这一行的改动…");
                content.Children.Add(loading);
                LinePage page;
                try { page = await git.LineHistory(origin, skip); }
                catch (Exception error)
                {
                    if (Current()) content.Children.AddRange([Paragraph(GitClient.Redact(error.Message)), ActionButton("重试", () => Show(all))]);
                    return;
                }
                finally { content.Children.Remove(loading); }
                if (!Current()) return;
                foreach (var entry in page.Entries.Take(all ? 20 : 1))
                {
                    Task Open() { Hide(); return OpenLineEntry(entry); }
                    var rev = entry.Commit;
                    content.Children.AddRange([Row(Label(rev.Author), Label(rev.DisplayDate), ActionButton(rev.Short, Open, tip: "打开提交详情与该行差异")),
                        Label(rev.Email, 12), Paragraph(entry.Message)]);
                    if (all)
                    {
                        foreach (var row in entry.Patch.Split('\n').Where(s => s.StartsWith('+') && !s.StartsWith("+++") ||
                            s.StartsWith('-') && !s.StartsWith("---")).Take(8))
                        {
                            var patch = Label(row);
                            patch.FontFamily = "Cascadia Mono, Consolas";
                            patch.Foreground = Brush.Parse(row.StartsWith('+') ? "#35ac75" : "#de6060");
                            content.Children.Add(patch);
                        }
                    }
                    content.Children.AddRange([ActionButton("查看此次变更", Open), new Separator()]);
                }
                skip += page.Entries.Length;
                if (skip == 0) content.Children.Add(Paragraph("没有可读取的行历史。"));
                if (!all) content.Children.Add(ActionButton("查看此行全部历史", () => Show(true)));
                else if (page.HasMore)
                {
                    var more = new Button { Content = "加载更早的改动" };
                    Bind(more, () => { content.Children.Remove(more); return More(); });
                    content.Children.Add(more);
                }
                if (page.Incomplete) content.Children.Add(Paragraph("历史内容较大，当前仅显示已读取的部分。"));
            }
            await More();
        }

        icon.PointerEntered += (_, _) =>
        {
            var version = ++timer;
            DispatcherTimer.RunOnce(() =>
            {
                if (version == timer && popup == null && icon.IsPointerOver) _ = Guard(() => Show(false));
            }, TimeSpan.FromMilliseconds(250));
        };
        icon.PointerExited += (_, _) => Leave();
        Bind(icon, () =>
        {
            if (popup == null || !history) return Show(true);
            Hide();
            return Task.CompletedTask;
        });
        editor.TextArea.Caret.PositionChanged += (_, _) => { Hide(); ToolTip.SetTip(icon, null); Locate(); };
        editor.TextArea.TextView.ScrollOffsetChanged += (_, _) => { Hide(); Locate(); };
        editor.TextArea.TextView.VisualLinesChanged += (_, _) => Locate();
        editor.TextChanged += (_, _) => Hide();
        editor.AttachedToVisualTree += (_, _) => Locate();
        doc.OpenHistory = Show;
        doc.HideHistory = Hide;
        Locate();
    }
}
