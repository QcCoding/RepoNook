using Avalonia.Automation;
using Avalonia.Controls.Primitives;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private async Task Conflict(Change file)
    {
        var id = "冲突 · " + file.Path;
        if (Activate(id)) return;
        var previous = tabs.FirstOrDefault(t => t.Conflict);
        if (previous != null && !await ConfirmDiscard([previous])) return;
        var workspace = vm.WorkspaceId;
        var git = vm.Client();
        var pane = new Grid();
        var document = new Document(id, "冲突 · " + Path.GetFileName(file.Path), pane) { Path = file.Path };
        AutomationProperties.SetName(pane, "合并编辑器");
        int read = 0;
        ConflictState? displayed = null;
        Action<string>? warn = null;

        async Task Read(bool force)
        {
            if (workspace != vm.WorkspaceId || vm.Locked && !vm.Busy) return;
            if (force && !await ConfirmDiscard([document])) return;
            if (!vm.State.Files.Any(f => f.Conflict && f.Path == file.Path) && !document.Dirty)
            {
                await CloseDocument(document, true);
                return;
            }
            var request = ++read;
            try
            {
                var current = await git.ReadConflict(file.Path);
                if (request != read || workspace != vm.WorkspaceId || !tabs.Contains(document)) return;
                if (!force && displayed?.Index == current.Index && displayed.Hash == current.Hash) return;
                if (document.Dirty && !force)
                {
                    warn?.Invoke("冲突文件已在外部变化，已保留未保存的合并结果。可通过“重新读取”获取最新内容。");
                    return;
                }
                Render(current);
            }
            catch (Exception e)
            {
                if (request != read || workspace != vm.WorkspaceId || !tabs.Contains(document)) return;
                if (warn != null) warn(GitClient.Redact(e.Message) + "，当前保留上次读取的内容。");
                else
                {
                    var external = ExternalButton(file.Path);
                    external.Content = "外部编辑器";
                    pane.Children.Clear();
                    pane.Children.Add(Column(Label("无法打开冲突"), Paragraph(GitClient.Redact(e.Message)),
                        Row(ActionButton("重新读取", () => Read(true)), external)));
                }
            }
        }

        void Render(ConflictState state)
        {
            pane.Children.Clear();
            displayed = state;
            var draft = new MergeDraft(state.Merge);
            var ranges = draft.Ranges;
            var result = Code(draft.Initial, false);
            AutomationProperties.SetName(result, "合并结果");
            document.Editor = result;
            document.Search?.Refresh();
            var notice = Paragraph("");
            notice.IsVisible = false;
            var sources = new Grid();
            var only = Check("仅显示冲突", false);
            only.IsEnabled = ranges.Count > 0;
            var layout = new ComboBox { ItemsSource = new[] { "混合视图", "三列视图", "堆叠视图" },
                SelectedIndex = vm.Preferences.ConflictLayout switch { "columns" => 1, "stacked" => 2, _ => 0 } };
            AutomationProperties.SetName(layout, "合并编辑器布局");
            var deletedLabel = Label("接受合并后将删除此文件。");
            var output = WithToolbar(new Grid { Children = { result, deletedLabel } }, Label("合并结果"));
            var position = Label("");
            var status = Label("");
            var manual = Label("");
            var external = ExternalButton(file.Path);
            external.Content = "外部编辑器";
            var reload = ActionButton("重新读取", () => Read(true));
            var accept = new Button { Content = "接受合并", Classes = { "primary" } };
            var incoming = new Button { Content = ranges.Count > 0 ? "全部采用传入" : "采用传入文件" };
            var ours = new Button { Content = ranges.Count > 0 ? "全部采用当前" : "采用当前文件" };
            var unconfirmed = new Button { Content = "下一处未确认" };
            var checks = new List<(CheckBox Box, MergeChoice Side, int Index)>();
            var rows = new List<(ScrollViewer Pane, Control[] Blocks)>();
            var context = new List<Control>();
            bool changing = false, syncing = false, deleted = state.Working == null;
            int current = 0;
            bool Locked() => vm.Locked || deleted;
            void Update()
            {
                int count = ranges.Count(r => r.Choice == MergeChoice.Base);
                int edited = ranges.Count(r => r.Choice == MergeChoice.Manual);
                int remaining = deleted ? 0 : MergeText.Parse(result.Text, state.MarkerSize).Parts.Count(p => p.Ours != null);
                document.Dirty = deleted != (state.Working == null) || result.Text != draft.Initial || count != ranges.Count;
                document.Update();
                position.IsVisible = ranges.Count > 0;
                position.Text = $"第 {current + 1} 处 / 共 {ranges.Count} 处";
                status.Text = ranges.Count > 0 && remaining == 0 ? $"{count} 处使用旧版本" : $"剩余 {remaining} 处冲突";
                unconfirmed.IsVisible = count > 0;
                manual.IsVisible = edited > 0;
                manual.Text = $"手动修改 {edited} 处";
                result.IsVisible = !deleted;
                result.IsReadOnly = Locked();
                deletedLabel.IsVisible = deleted;
                external.IsEnabled = !vm.Locked && !document.Dirty;
                reload.IsEnabled = !vm.Locked;
                accept.IsEnabled = !vm.Locked && remaining == 0 && !notice.IsVisible;
                bool CanTake(MergeChoice side) => !vm.Locked && (ranges.Count == 0 ||
                    !deleted && ranges.Any(r => r.Choice != side && r.Choice != MergeChoice.Manual));
                incoming.IsEnabled = CanTake(MergeChoice.Theirs);
                ours.IsEnabled = CanTake(MergeChoice.Ours);
                changing = true;
                foreach (var (box, side, index) in checks)
                {
                    var choice = ranges[index].Choice;
                    box.IsChecked = (choice & side) != 0;
                    box.IsEnabled = !Locked() && choice != MergeChoice.Manual;
                    if (choice == MergeChoice.Manual) ToolTip.SetTip(box, "此处已手动编辑");
                }
                changing = false;
            }
            document.SetLocked = _ => Update();
            warn = text => { notice.Text = text; notice.IsVisible = true; Update(); };
            void Take(MergeChoice side, int? index = null)
            {
                if (changing || vm.Locked) return;
                changing = true;
                try
                {
                    if (ranges.Count == 0)
                    {
                        var version = side == MergeChoice.Ours ? state.Ours : state.Theirs;
                        deleted = version == null;
                        if (version != null) result.Text = version;
                    }
                    else
                    {
                        var offset = result.VerticalOffset;
                        result.Text = draft.Choose(result.Text, side, index);
                        result.ScrollToVerticalOffset(offset);
                        if (index != null) current = index.Value;
                    }
                }
                finally { changing = false; }
                Update();
            }
            result.Document.Changing += (_, e) =>
            {
                if (!changing) draft.Edit(e.Offset, e.RemovalLength, e.InsertionLength, result.Document.TextLength);
            };
            result.TextChanged += (_, _) => { if (!changing) Update(); };
            incoming.Click += (_, _) => Take(MergeChoice.Theirs);
            ours.Click += (_, _) => Take(MergeChoice.Ours);

            void Sync(double top, double height, object from)
            {
                if (syncing || height <= 0) return;
                syncing = true;
                try
                {
                    foreach (var (scroll, _) in rows)
                        if (scroll != from) scroll.Offset = new(scroll.Offset.X,
                            top / height * Math.Max(0, scroll.Extent.Height - scroll.Viewport.Height));
                    if (result != from) result.ScrollToVerticalOffset(top / height * Math.Max(0, result.ExtentHeight - result.ViewportHeight));
                }
                finally { syncing = false; }
            }
            result.TextArea.TextView.ScrollOffsetChanged += (_, _) =>
                Sync(result.VerticalOffset, result.ExtentHeight - result.ViewportHeight, result);

            Control Side(MergeChoice side, string title, string? version)
            {
                var body = Column();
                body.Spacing = 1;
                var scroll = new ScrollViewer { Content = body, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto };
                List<Control> markers = [];
                var font = new FontFamily("Cascadia Mono, Consolas, Microsoft YaHei UI");
                TextBlock Text(string text) => new() { Text = text.EndsWith('\n') ? text[..^1].TrimEnd('\r') : text, FontFamily = font };
                if (ranges.Count == 0) body.Children.Add(version == null ? Label("此版本没有文件") : Text(version));
                else foreach (var part in state.Merge.Parts)
                {
                    if (part.Ours == null)
                    {
                        var section = Text(part.Common);
                        section.Margin = new Thickness(34, 0, 0, 0);
                        context.Add(section);
                        body.Children.Add(section);
                        continue;
                    }
                    var index = markers.Count;
                    var box = Check("", false);
                    box.VerticalAlignment = VerticalAlignment.Top;
                    box.Padding = default;
                    AutomationProperties.SetName(box, $"第 {index + 1} 处采用{title}");
                    ToolTip.SetTip(box, $"采用{title}");
                    box.IsCheckedChanged += (_, _) => Take(side, index);
                    checks.Add((box, side, index));
                    var value = side == MergeChoice.Ours ? part.Ours : part.Theirs!;
                    var block = new Border { Classes = { "group" }, Child = Row(box, Text(value.Length == 0 ? "删除此段" : value)) };
                    markers.Add(block);
                    body.Children.Add(block);
                }
                scroll.ScrollChanged += (_, _) => Sync(scroll.Offset.Y, scroll.Extent.Height - scroll.Viewport.Height, scroll);
                rows.Add((scroll, [.. markers]));
                return WithToolbar(scroll, Label(title));
            }

            var panes = new[] { Side(MergeChoice.Theirs, "传入", state.Theirs), Side(MergeChoice.Ours, "当前", state.Ours), output };
            void Navigate(int index)
            {
                if (ranges.Count == 0) return;
                current = (index + ranges.Count) % ranges.Count;
                syncing = true;
                try
                {
                    foreach (var (scroll, blocks) in rows) scroll.Offset = new(0, blocks[current].Bounds.Y);
                    result.ScrollToLine(result.Document.GetLineByOffset(Math.Min(ranges[current].From, result.Document.TextLength)).LineNumber);
                }
                finally { syncing = false; }
                Update();
            }
            only.IsCheckedChanged += (_, _) =>
            {
                foreach (var c in context) c.IsVisible = only.IsChecked != true;
            };
            unconfirmed.Click += (_, _) =>
            {
                int next = ranges.FindIndex(current + 1, r => r.Choice == MergeChoice.Base);
                Navigate(next >= 0 ? next : ranges.FindIndex(r => r.Choice == MergeChoice.Base));
            };
            void Arrange()
            {
                int mode = layout.SelectedIndex;
                sources.ColumnDefinitions = new(mode == 0 ? "*,*" : mode == 1 ? "*,*,*" : "*");
                sources.RowDefinitions = new(mode == 0 ? "*,*" : mode == 1 ? "*" : "*,*,*");
                for (int i = 0; i < panes.Length; i++)
                {
                    Grid.SetColumn(panes[i], mode == 0 ? i % 2 : mode == 1 ? i : 0);
                    Grid.SetRow(panes[i], mode == 0 ? i / 2 : mode == 1 ? 0 : i);
                    Grid.SetColumnSpan(panes[i], mode == 0 && i == 2 ? 2 : 1);
                    panes[i].Margin = new(1);
                }
            }
            sources.Children.AddRange(panes);
            layout.SelectionChanged += async (_, _) =>
            {
                vm.Preferences.ConflictLayout = layout.SelectedIndex switch { 1 => "columns", 2 => "stacked", _ => "mixed" };
                Arrange();
                await Guard(SavePreferences);
            };
            Arrange();
            var prev = ActionButton("", () => { Navigate(current - 1); return Task.CompletedTask; }, "arrow-up", "上一处");
            var next = ActionButton("", () => { Navigate(current + 1); return Task.CompletedTask; }, "arrow-down", "下一处");
            prev.IsEnabled = next.IsEnabled = ranges.Count > 1;

            Bind(accept, async () =>
            {
                if (vm.Locked || !accept.IsEnabled || workspace != vm.WorkspaceId || displayed != state) return;
                int count = ranges.Count(r => r.Choice == MergeChoice.Base);
                if (count > 0 && !await Confirm("确认保留旧版本",
                    $"有 {count} 处未选择任一方。将使用共同祖先的内容（可能为空），不保留双方在这些位置的修改，并暂存合并结果。",
                    "保留旧版本并暂存", "返回检查"))
                {
                    Navigate(ranges.FindIndex(r => r.Choice == MergeChoice.Base));
                    return;
                }
                var chosen = deleted ? null : result.Text;
                try { await vm.Modify("接受合并", g => g.AcceptConflict(state, chosen, true)); }
                catch
                {
                    if (workspace == vm.WorkspaceId && vm.State.Files.Any(f => f.Conflict && f.Path == file.Path))
                    {
                        var currentState = await git.ReadConflict(file.Path);
                        if (currentState.Index == state.Index && currentState.Working?.Text == chosen) state = displayed = currentState;
                        else warn("冲突文件已在外部变化，已保留未保存的合并结果。可通过“重新读取”获取最新内容。");
                    }
                    throw;
                }
                await CloseDocument(document, true);
            });

            var controls = WithToolbar(sources, prev, next, only, incoming, ours, layout, position, status, unconfirmed, manual);
            var area = new Grid { RowDefinitions = new("Auto,*"), Children = { notice, controls } };
            Grid.SetRow(controls, 1);
            pane.Children.Add(WithToolbar(area, PathTitle(file.Path), external, reload, accept));
            Update();
        }
        document.CheckDraft = document.Reload = () => Read(false);
        pane.Children.Add(Label("正在读取冲突版本…"));
        if (previous != null) await CloseDocument(previous, true);
        AddDocument(document);
        await Read(false);
    }
}
