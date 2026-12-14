using Avalonia.Automation;
using AvaloniaEdit;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private TextEditor PatchViewer(string content)
    {
        var viewer = Code(content);
        viewer.ShowLineNumbers = false;
        viewer.TextArea.TextView.LineTransformers.Add(new DiffColors(vm.Preferences.Theme != "light"));
        return viewer;
    }

    private async Task OpenDiff(Change change, bool staged, Revision? commit = null, bool head = false,
        string? comparisonLabel = null, LineEntry? target = null,
        Patch? review = null)
    {
        bool comparing = review != null || comparisonLabel != null;
        var scope = review != null ? "提交 / 储藏" :
            comparisonLabel ?? commit?.Short ?? (head ? "HEAD 比较" : staged ? "暂存区" : "工作区");
        var id = review != null ? change.Path : (head ? "HEAD" : scope) + " · " + change.Path;
        var key = review == null ? $"diff\0{commit?.Hash}\0{staged}\0{head}\0{change.Path}\0{change.Original}" : "review";
        if (!await CanReopen(key)) return;
        var workspace = vm.WorkspaceId;
        var git = vm.Client();
        var container = new Grid();
        var doc = new Document(id, review != null ? id : Path.GetFileName(change.Path), container) { Key = key, Diff = true, Review = review != null };
        int request = 0;
        bool split = true, whitespace = false, wrap = true;
        bool readFailed = false;
        int position = -1;
        Patch? displayed = null;
        FileContent? disk = null;
        var notice = Paragraph("");
        var state = Paragraph("正在读取差异…");
        var heading = Label("", 16);
        heading.IsVisible = false;
        var empty = Column(heading, state);
        empty.HorizontalAlignment = HorizontalAlignment.Center;
        empty.VerticalAlignment = VerticalAlignment.Center;
        container.Children.Add(WithToolbar(empty, PathTitle(change.Path), Label(scope), Label("+0"), Label("−0"), Label("0 处差异")));

        Task<Patch> GetPatch() => review != null ? Task.FromResult(review) :
            head ? git.AgainstHead(change.Path) : git.Diff(change, staged, commit);

        async Task Read()
        {
            if (workspace != vm.WorkspaceId || vm.Loading) return;
            int n = ++request;
            bool Current() => workspace == vm.WorkspaceId && n == request && !vm.Loading && tabs.Contains(doc);
            if (displayed != null && commit == null && !head && review == null)
            {
                var next = vm.State.Files.FirstOrDefault(f => f.Path == change.Path && (staged ? f.Staged : f.Unstaged));
                // Keep the tab open after the last hunk is staged or discarded.
                change = next ?? new Change(change.Path, ' ', ' ', change.Original);
            }
            try
            {
                var patch = await GetPatch();
                if (!Current()) return;
                FileContent? working = null;
                if (commit == null && !comparing && !patch.Binary && File.Exists(git.LocalPath(change.Path)))
                {
                    var content = await git.ReadFile(change.Path);
                    if (!Current()) return;
                    if (!content.Binary && !content.Truncated) working = content;
                }
                readFailed = false;
                if (doc.Dirty)
                {
                    notice.Text = patch != displayed || working != disk ? ChangedDraft : "";
                    notice.IsVisible = notice.Text.Length > 0;
                    return;
                }
                if (displayed == patch && disk == working)
                {
                    notice.IsVisible = false;
                    return;
                }
                ShowPatch(patch, working);
                displayed = patch;
                disk = working;
            }
            catch (Exception ex)
            {
                if (!Current()) return;
                readFailed = true;
                if (displayed == null)
                {
                    heading.IsVisible = true;
                    heading.Text = "读取差异失败";
                    state.Text = GitClient.Redact(ex.Message);
                    return;
                }
                notice.Text = GitClient.Redact(ex.Message) + "，当前保留上次读取的内容。";
                notice.IsVisible = true;
            }
            finally
            {
                if (n == request && tabs.Contains(doc)) doc.SetLocked?.Invoke(vm.Locked);
            }
        }

        void ShowPatch(Patch patch, FileContent? working)
        {
            doc.HideHistory?.Invoke();
            doc.HideHistory = null;
            doc.OpenHistory = null;
            doc.LocateLine = null;
            doc.Save = null;
            doc.SetLocked = null;
            doc.Finding = null;
            var scroll = doc.Editor?.VerticalOffset ?? 0;
            var caret = doc.Editor?.CaretOffset ?? 0;
            notice = Paragraph("");
            notice.IsVisible = false;
            container.Children.Clear();
            var path = PathTitle(change.Path);
            var badge = Label(scope);
            if ((patch.Binary && !comparing) || patch.Text.Length == 0 && working == null)
            {
                var info = Column(Label(patch.Binary ? "二进制文件" : "没有文本差异", 16),
                    Label(patch.Binary ? "该文件无法显示为文本差异。" : "文件内容与比较基准相同。"));
                info.HorizontalAlignment = HorizontalAlignment.Center;
                info.VerticalAlignment = VerticalAlignment.Center;
                var body = new Grid { RowDefinitions = new("*,Auto"), Children = { info, notice } };
                Grid.SetRow(notice, 1);
                container.Children.Add(WithToolbar(body, path, badge, Label("+0"), Label("−0"), Label("0 处差异")));
                doc.Editor = null;
                doc.Move = null;
                doc.SearchSources = [];
                doc.Search?.Refresh();
                return;
            }
            var lines = patch.Text == "" && working != null ? DiffLines.Unchanged(working.Text) : DiffLines.Parse(patch.Text);
            var blocks = patch.Hunks;
            var normalized = working?.Text.ReplaceLineEndings("\n");
            if (normalized?.EndsWith('\n') == true) normalized = normalized[..^1];
            string? destination = patch.Text.Length == 0 ? normalized : lines.Destination();
            bool editable = working != null && !patch.Truncated && !patch.LimitedContext && destination == normalized;
            var left = PatchViewer(lines.Left);
            var right = editable ? Code(working!.Text, false) : PatchViewer(lines.Right);
            FoldContext(doc, lines, left, right, editable, target);
            var dim = Paragraph(patch.Truncated || patch.LimitedContext ? "差异过大，当前展示部分内容。按块操作不可用。" :
                staged && editable ? "编辑保存到工作区，暂存内容保持不变。" : working != null && !editable ?
                staged ? "工作区与暂存区不同，可点击“编辑工作区文件”编辑。" : "磁盘文本与 Git 差异中的内容不同，可在目录中打开文件编辑。" : "");
            if (editable)
            {
                doc.Path = change.Path;
                AutomationProperties.SetName(right, "编辑当前内容");
                right.SyntaxHighlighting = AvaloniaEdit.Highlighting.HighlightingManager.Instance.GetDefinitionByExtension(Path.GetExtension(change.Path));
                right.TextArea.TextView.LineTransformers.Add(new SyntaxContrast());
                right.TextArea.TextView.LineTransformers.Add(new AddedLines(blocks, vm.Preferences.Theme != "light"));
                doc.Save = () => readFailed ? Task.CompletedTask : SaveEditor(doc, workspace, working!, right, next =>
                {
                    ++request;
                    working = next;
                    notice.IsVisible = false;
                });
            }
            var rightStarts = editable ? blocks.Select(b => b.After).ToArray() : lines.Starts;
            var full = PatchViewer(patch.Text);
            var side = new Grid { ColumnDefinitions = new("*,2,*") };
            Grid.SetColumn(right, 2);
            var splitter = new GridSplitter { ResizeDirection = GridResizeDirection.Columns };
            Grid.SetColumn(splitter, 1);
            side.Children.AddRange([left, splitter, right]);
            bool syncing = false;
            void Sync(TextEditor from, TextEditor to)
            {
                if (syncing) return;
                syncing = true;
                try
                {
                    double height = from.TextArea.TextView.DefaultLineHeight;
                    int offset = 0;
                    if (editable && height > 0 && lines.Starts.Length == rightStarts.Length)
                    {
                        var fromLines = from == left ? lines.Starts : rightStarts;
                        var toLines = to == left ? lines.Starts : rightStarts;
                        int row = from.TextArea.TextView.GetDocumentLineByVisualTop(from.VerticalOffset).LineNumber;
                        int i = Array.FindLastIndex(fromLines, line => line <= row);
                        if (i >= 0) offset = toLines[i] - fromLines[i];
                    }
                    to.ScrollToVerticalOffset(Math.Max(0, from.VerticalOffset + offset * height));
                    to.ScrollToHorizontalOffset(from.HorizontalOffset);
                }
                finally { syncing = false; }
            }
            left.TextArea.TextView.ScrollOffsetChanged += (_, _) => Sync(left, right);
            right.TextArea.TextView.ScrollOffsetChanged += (_, _) => Sync(right, left);
            var columns = new Grid { ColumnDefinitions = new("*,*"), RowDefinitions = new("Auto,25,*") };
            if (comparing && lines.Files is [var file])
            {
                var fileName = Row(new Icon { Glyph = "file-code-2" }, PathTitle(file.Path));
                fileName.Margin = new(8, 5);
                Grid.SetColumnSpan(fileName, 2);
                columns.Children.Add(fileName);
            }
            var baseline = Label(comparing ? "旧版本" : commit != null ? "父提交" : head || staged ? "HEAD · 未修改版本" : "暂存区");
            var after = Label(comparing ? "新版本" : commit?.Short ?? (staged ? "暂存区" : "工作目录 · 当前内容"));
            baseline.Classes.Add("muted");
            after.Classes.Add("muted");
            baseline.Margin = after.Margin = new Thickness(8, 0);
            Grid.SetColumn(after, 1);
            Grid.SetRow(baseline, 1);
            Grid.SetRow(after, 1);
            Grid.SetRow(side, 2);
            Grid.SetColumnSpan(side, 2);
            columns.Children.AddRange([baseline, after, side]);
            var view = new Grid { RowDefinitions = new("*,Auto,Auto"), Children = { columns, full, dim, notice } };
            Grid.SetRow(dim, 1);
            Grid.SetRow(notice, 2);
            var number = Label("");
            var unsaved = Label("未保存");
            var additions = Label("+" + blocks.Sum(b => b.Added));
            additions.Foreground = Brush.Parse("#32aa74");
            var deletions = Label("−" + blocks.Sum(b => b.Removed));
            deletions.Foreground = Brush.Parse("#dc6464");
            var mode = new Button();
            var wrapBox = Check("自动换行", wrap);
            var hide = Check("忽略空白差异", whitespace);
            var previous = ActionButton("", () => MoveDiff(-1), "arrow-up", "上一处差异");
            var next = ActionButton("", () => MoveDiff(1), "arrow-down", "下一处差异");
            var stage = new Button { Content = "暂存" };
            var discard = new Button { Content = "撤销" };
            var openWorktree = ActionButton("编辑工作区文件", () => OpenFile(change.Path));
            var unifiedStarts = lines.UnifiedStarts;
            var actions = Row(stage, discard);
            actions.HorizontalAlignment = HorizontalAlignment.Center;
            actions.VerticalAlignment = VerticalAlignment.Top;
            actions.IsVisible = false;
            ToolTip.SetTip(stage, "暂存");
            ToolTip.SetTip(discard, "撤销");
            Grid.SetColumnSpan(actions, 3);
            side.Children.Add(actions);
            int hovered = -1;
            Bind(stage, () => Apply("stage"));
            Bind(discard, () => Apply("discard"));
            bool canAct = !patch.LimitedContext && !patch.Truncated && !patch.Binary && !staged && !comparing &&
                !head && commit == null && change.Original == null && blocks.Length != 0;
            void DismissActions()
            {
                hovered = -1;
                actions.IsVisible = false;
            }
            void PlaceActions(TextEditor pane, double y)
            {
                if (!canAct || readFailed || !split || y < 0 || y >= pane.TextArea.TextView.Bounds.Height) { DismissActions(); return; }
                var textView = pane.TextArea.TextView;
                int row = textView.GetDocumentLineByVisualTop(y + pane.VerticalOffset).LineNumber;
                var starts = pane == left ? lines.Starts : rightStarts;
                int index = Array.FindLastIndex(starts, n => n <= row);
                if (index < 0 || index >= blocks.Length) { DismissActions(); return; }
                var block = blocks[index];
                int length = editable && pane == right ? block.Added : Math.Max(block.Added, block.Removed);
                if (row >= starts[index] + length) { DismissActions(); return; }
                var top = textView.GetVisualTopByDocumentLine(starts[index]) - pane.VerticalOffset;
                hovered = index;
                actions.Margin = new Thickness(0, Math.Max(0, top + 1), 0, 0);
                actions.IsVisible = true;
                UpdateActions();
            }
            side.PointerMoved += (_, e) =>
            {
                if (actions.IsPointerOver) return;
                var pane = e.GetPosition(side).X < side.Bounds.Width / 2 ? left : right;
                PlaceActions(pane, e.GetPosition(pane.TextArea.TextView).Y);
            };
            side.PointerExited += (_, _) => DismissActions();
            left.TextArea.TextView.ScrollOffsetChanged += (_, _) => DismissActions();
            right.TextArea.TextView.ScrollOffsetChanged += (_, _) => DismissActions();
            int Count() => split ? Math.Min(lines.Starts.Length, rightStarts.Length) : unifiedStarts.Length;
            int Selected() => hovered;
            void UpdateActions()
            {
                int count = Count();
                if (position >= count) position = -1;
                number.Text = position < 0 || !split ? $"{count} 处差异" : $"{position + 1} / {count}";
                previous.IsEnabled = next.IsEnabled = count != 0;
                unsaved.IsVisible = doc.Dirty;
                if (readFailed) DismissActions();
                stage.IsEnabled = discard.IsEnabled = !doc.Dirty && !vm.Locked && !readFailed;
                openWorktree.IsEnabled = !vm.Locked;
                mode.IsEnabled = !doc.Dirty && patch.Text != "" && !patch.Binary;
                ToolTip.SetTip(mode, doc.Dirty ? "保存后切换视图" : split ? "统一差异" : "并排差异");
                AutomationProperties.SetName(stage, $"暂存第 {Selected() + 1} 个变更块");
                AutomationProperties.SetName(discard, $"撤销第 {Selected() + 1} 个变更块");
                if (editable) right.IsReadOnly = vm.Locked || readFailed;
            }
            doc.SetLocked = _ => UpdateActions();
            if (editable)
            {
                right.TextChanged += (_, _) =>
                {
                    doc.Dirty = EditorText(working!.Text, right.Text) != working.Text;
                    doc.Update();
                    UpdateActions();
                };
            }
            if (review?.Revision != null)
                AttachLineHistory(doc, right, change.Path, null, numbered: true, source: row =>
                    lines.FileAt(row) is { } file ? (file, review.RevisionFor(file)) : null);
            else if (review == null && !patch.Binary && (commit != null || destination != null && !patch.Truncated))
                AttachLineHistory(doc, right, change.Path, commit?.Hash, !editable, destination);
            void UpdateUnified()
            {
                var text = whitespace ? DiffLines.OmitWhitespace(patch.Text) : patch.Text;
                if (full.Text != text) full.Text = text;
                unifiedStarts = whitespace ? new Patch(text).Hunks.Select(b => b.Line).ToArray() : lines.UnifiedStarts;
                position = -1;
                UpdateActions();
            }
            void RefreshMode()
            {
                columns.IsVisible = split;
                full.IsVisible = !split;
                full.WordWrap = wrap;
                wrapBox.IsVisible = hide.IsVisible = !split;
                additions.IsVisible = deletions.IsVisible = split;
                if (patch.Truncated) dim.Text = split ? "差异过大，当前展示部分内容。按块操作不可用。" : "仅展示部分内容";
                dim.IsVisible = (split || patch.Truncated) && !string.IsNullOrEmpty(dim.Text);
                badge.Text = split ? scope : "统一 · 只读";
                mode.Content = split ? "统一差异" : "并排差异";
                mode.IsVisible = target == null;
                doc.SearchSources = split ? [new(left, 9), new(right, editable ? 0 : 9)] : [new(full)];
                doc.Editor = split ? right : full;
                if (!split) { doc.HideHistory?.Invoke(); UpdateUnified(); }
                doc.Search?.Refresh();
                DismissActions();
                openWorktree.IsVisible = split && staged && working != null && !editable;
                UpdateActions();
            }
            void Move(int direction)
            {
                int count = Count();
                if (count == 0) return;
                position = position < 0 ? direction < 0 ? count - 1 : 0 : (position + direction + count) % count;
                if (split)
                {
                    left.ScrollToLine(lines.Starts[position]);
                    right.ScrollToLine(Math.Clamp(rightStarts[position], 1, right.Document.LineCount));
                }
                else full.ScrollToLine(unifiedStarts[position]);
                UpdateActions();
            }
            async Task Apply(string operation)
            {
                bool CurrentPatch() => workspace == vm.WorkspaceId && !vm.Locked && tabs.Contains(doc) &&
                    !readFailed && !doc.Dirty && ReferenceEquals(displayed, patch);
                if (!CurrentPatch() || !actions.IsVisible || hovered < 0) return;
                RequireSaved([change.Path]);
                int hunk = Selected();
                if (operation == "discard" && !await Confirm("撤销变更块",
                    $"将撤销 {change.Path} 的第 {hunk + 1} 个变更块。其他变更块及暂存内容保留。\n被丢弃的内容无法通过 RepoNook 恢复。", "确定撤销")) return;
                if (!CurrentPatch()) return;
                await vm.Modify(operation == "discard" ? "撤销变更块" : "暂存变更块", g => g.ApplyHunk(change, patch, hunk, operation));
                await Read();
            }
            mode.Click += (_, _) =>
            {
                if (doc.Dirty) return;
                split = !split;
                position = -1;
                RefreshMode();
            };
            wrapBox.IsCheckedChanged += (_, _) => { wrap = wrapBox.IsChecked == true; full.WordWrap = wrap; };
            hide.IsCheckedChanged += (_, _) => { whitespace = hide.IsChecked == true; UpdateUnified(); };
            doc.Move = Move;
            void Locate(TextEditor editor)
            {
                editor.TextArea.Caret.PositionChanged += (_, _) =>
                {
                    var offsets = editor == full ? unifiedStarts : editor == right ? rightStarts : lines.Starts;
                    position = Array.FindLastIndex(offsets, n => n <= editor.TextArea.Caret.Line);
                    UpdateActions();
                };
            }
            Locate(left); Locate(right); Locate(full);
            RefreshMode();
            container.Children.Add(WithToolbar(view, path, badge, additions, deletions, number, unsaved, mode, openWorktree,
                hide, wrapBox, previous, next));
            doc.LocateLine = entry =>
            {
                split = true;
                RefreshMode();
                var editor = entry.Left ? left : right;
                for (int row = 1; row <= editor.Document.LineCount; row++)
                {
                    if (DiffRowNumber(editor, row) != entry.Line) continue;
                    var line = editor.Document.GetLineByNumber(row);
                    editor.Select(line.Offset, line.Length);
                    editor.ScrollToLine(row);
                    break;
                }
            };
            if (doc.Editor != null && displayed != null)
            {
                doc.Editor.CaretOffset = Math.Min(caret, doc.Editor.Text.Length);
                doc.Editor.ScrollToVerticalOffset(scroll);
            }
        }
        doc.CheckDraft = doc.Reload = Read;
        AddDocument(doc);
        await Read();
        if (displayed == null || workspace != vm.WorkspaceId || vm.Loading) return;
        if (target != null) doc.LocateLine?.Invoke(target);
    }
}
