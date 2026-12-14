using Avalonia.Automation;
using Avalonia.Interactivity;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private void AddSection(string key, string title, int count, Control body, Button? action, StackPanel? batch = null)
    {
        var section = new Grid { RowDefinitions = new("30,Auto,*") };
        if (body is ListBox)
            AutomationProperties.SetName(section, key == "unmerged" ? "未合并文件" : key == "working" ? "更改文件" : "暂存文件");
        var row = new RowDefinition();
        var closed = vm.Preferences.CollapsedSections;
        var arrow = new Icon { VerticalAlignment = VerticalAlignment.Center };
        var caption = Label(title);
        caption.FontWeight = FontWeight.SemiBold;
        var toggle = new Button { Content = Row(arrow, caption, Label(count.ToString(), 12)),
            HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left };
        AutomationProperties.SetName(toggle, title + " " + count);
        void Apply()
        {
            bool open = !closed.GetValueOrDefault(key);
            arrow.Glyph = open ? "chevron-down" : "chevron-right";
            body.IsVisible = open && count > 0;
            if (batch != null) batch.IsVisible = open && batch.Children.Count > 0;
            row.Height = !body.IsVisible ? new GridLength(30) : body is ScrollViewer ? GridLength.Auto :
                new GridLength(Math.Min(16, count + 2), GridUnitType.Star);
            if (body is ListBox list)
            {
                var headerHeight = 30 + (batch?.IsVisible == true ? 34 : 0);
                row.MinHeight = body.IsVisible ? headerHeight + Math.Min(2, list.ItemCount) * 28 : 30;
                row.MaxHeight = body.IsVisible ? headerHeight + list.ItemCount * 28 : 30;
            }
        }
        Bind(toggle, () =>
        {
            closed[key] = !closed.GetValueOrDefault(key);
            Apply();
            return SavePreferences();
        });
        var header = new Grid { ColumnDefinitions = new("*,Auto"), Children = { toggle } };
        if (action != null)
        {
            Grid.SetColumn(action, 1);
            action.Classes.Add("icon");
            AutomationProperties.SetName(action, ToolTip.GetTip(action)?.ToString() ?? "");
            header.Children.Add(action);
        }
        section.Children.Add(new Border { Classes = { "group" }, Child = header });
        if (batch != null)
        {
            Grid.SetRow(batch, 1);
            section.Children.Add(batch);
        }
        Grid.SetRow(body, 2);
        section.Children.Add(body);
        Grid.SetRow(section, ChangeGroups.RowDefinitions.Count);
        ChangeGroups.RowDefinitions.Add(row);
        ChangeGroups.Children.Add(section);
        if (body is ListBox files)
        {
            files.PropertyChanged += (_, e) => { if (e.Property.Name == nameof(files.ItemCount)) Apply(); };
            if (batch != null) batch.PropertyChanged += (_, e) => { if (e.Property == IsVisibleProperty) Apply(); };
        }
        Apply();
    }

    private void ChangeGroup(string key, string title, Change[] files)
    {
        bool staged = key == "staged", conflict = key == "unmerged";
        string verb = staged ? "取消暂存" : "暂存";
        var closed = vm.Preferences.CollapsedFiles;
        string KeyFor(string path) => $"{vm.Root}:{key}:{path}";
        var list = new ListBox { SelectionMode = SelectionMode.Multiple, AutoScrollToSelectedItem = false };
        AutomationProperties.SetName(list, conflict ? "未合并目录树" : staged ? "暂存目录树" : "更改目录树");
        var batch = Row();
        batch.Margin = new Thickness(8, 1);
        if (!groupSelection.TryGetValue(key, out var selection)) groupSelection[key] = selection = [];
        selection.IntersectWith(files.Select(f => f.Path));
        Change[] Selected() => files.Where(f => selection.Contains(f.Path)).ToArray();
        bool synchronizing = false;
        string? anchor = null;

        void SyncSelection()
        {
            synchronizing = true;
            try
            {
                list.SelectedItems!.Clear();
                foreach (var entry in list.Items.OfType<PathRow>().Where(e => !e.Folder && selection.Contains(e.Path)))
                    list.SelectedItems.Add(entry);
            }
            finally { synchronizing = false; }
            batch.Children.Clear();
            if (selection.Count > 1)
            {
                batch.Children.Add(Label($"已选 {selection.Count} 个文件", 12));
                if (!conflict)
                {
                    batch.Children.Add(ActionButton(verb, () => StageFiles(Selected(), staged)));
                    if (CanStash) batch.Children.Add(ActionButton("储藏", () => StashChanges(Selected())));
                    if (!staged) batch.Children.Add(ActionButton("撤销", () => Discard(Selected())));
                }
            }
            batch.IsVisible = selection.Count > 1 && !vm.Preferences.CollapsedSections.GetValueOrDefault(key);
        }
        refreshSelections[key] = SyncSelection;

        void Choose(IEnumerable<Change> items)
        {
            var paths = items.Select(f => f.Path).ToArray();
            foreach (var group in groupSelection.Where(g => g.Key != key && g.Value.Count != 0))
            {
                group.Value.Clear();
                refreshSelections.GetValueOrDefault(group.Key)?.Invoke();
            }
            selection.Clear();
            selection.UnionWith(paths);
            SyncSelection();
        }
        list.Tag = (Action)(() => { anchor = files.FirstOrDefault()?.Path; Choose(files); });
        void Populate()
        {
            synchronizing = true;
            var rows = new List<PathRow>();
            if (files.Length > 0)
            {
                bool rootOpen = !closed.GetValueOrDefault(KeyFor(""));
                rows.Add(new("", vm.Root, 0, true, rootOpen, files));
                if (rootOpen) rows.AddRange(Paths.Tree(files, vm.Preferences.CompactChanges, path =>
                    !closed.GetValueOrDefault(KeyFor(path)), depth: 1));
            }
            list.ItemsSource = rows;
            SyncSelection();
        }

        Task Expand(PathRow row)
        {
            closed[KeyFor(row.Path)] = row.Expanded;
            Populate();
            return SavePreferences();
        }
        async Task Open(Change file)
        {
            if (conflict) await Conflict(file);
            else await OpenDiff((staged ? file.Index : file.Worktree) is 'R' or 'C' ? file : file with { Original = null }, staged);
        }
        Task ClickFile(Change file, KeyModifiers keys)
        {
            var visible = list.Items.OfType<PathRow>().Where(e => !e.Folder).Select(e => e.Changes[0]).ToArray();
            var from = Array.FindIndex(visible, f => f.Path == anchor);
            int to = Array.IndexOf(visible, file);
            if (keys.HasFlag(KeyModifiers.Shift) && from >= 0 && to >= 0)
                Choose(visible[Math.Min(from, to)..(Math.Max(from, to) + 1)]);
            else
            {
                anchor = file.Path;
                if (keys.HasFlag(KeyModifiers.Control) || keys.HasFlag(KeyModifiers.Meta))
                {
                    if (!selection.Remove(file.Path)) selection.Add(file.Path);
                    Choose(Selected());
                }
                else Choose([file]);
            }
            return Open(file);
        }
        list.ItemTemplate = RowTemplate<PathRow>(row =>
        {
            var file = row.Folder ? null : row.Changes[0];
            var keys = KeyModifiers.None;
            var line = new Grid { ColumnDefinitions = new("*,Auto") };
            var name = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Padding = new Thickness(row.Depth * 16 + (row.Folder ? 0 : 18), 0, 3, 0), Height = 24
            };
            name.AddHandler(PointerPressedEvent, (_, e) => keys = e.KeyModifiers, RoutingStrategies.Tunnel);
            var text = Label(row.Name);
            var icon = new Icon { Glyph = !row.Folder ? "file-code-2" : row.Path.Length == 0 ? "folder-git-2" : "folder",
                VerticalAlignment = VerticalAlignment.Center };
            var content = new Grid { ColumnDefinitions = new(row.Folder ? "16,20,*" : "20,*,Auto") };
            if (file == null)
            {
                content.Children.Add(new Icon { Glyph = row.Expanded ? "chevron-down" : "chevron-right", VerticalAlignment = VerticalAlignment.Center });
                Grid.SetColumn(icon, 1);
                Grid.SetColumn(text, 2);
                ToolTip.SetTip(name, row.Name);
                AutomationProperties.SetName(name, "文件夹 " + (row.Path == "" ? vm.Root : row.Path));
                Bind(name, () => Expand(row));
                name.KeyDown += async (_, e) =>
                {
                    if (e.Key == Key.Left && row.Expanded || e.Key == Key.Right && !row.Expanded)
                    { e.Handled = true; await Guard(() => Expand(row)); }
                };
            }
            else
            {
                Grid.SetColumn(text, 1);
                var code = Label(conflict ? "U" : file.Untracked ? "?" : (staged ? file.Index : file.Worktree).ToString());
                code.Foreground = ChangeColor(code.Text!);
                Grid.SetColumn(code, 2);
                content.Children.Add(code);
                ToolTip.SetTip(name, file.Label);
                AutomationProperties.SetName(name, row.Name);
                Bind(name, () => { var previous = keys; keys = KeyModifiers.None; return ClickFile(file, previous); });
                var action = ActionButton("", () => StageFiles([file], staged), staged ? "minus" : "plus",
                    (conflict ? "解决冲突后暂存" : verb) + " " + file.Path);
                AutomationProperties.SetName(action, verb + " " + file.Path);
                action.Padding = new Thickness(4, 1);
                Grid.SetColumn(action, 1);
                line.Children.Add(action);
            }
            content.Children.Add(icon);
            content.Children.Add(text);
            name.Content = content;
            line.Children.Add(name);
            var menu = new ContextMenu();
            line.ContextMenu = menu;
            menu.Opening += (_, e) =>
            {
                if (vm.Locked) { e.Cancel = true; return; }
                var chosen = file != null && selection.Contains(file.Path) ? Selected() : row.Changes;
                Choose(chosen);
                anchor = file?.Path ?? chosen[0].Path;
                bool single = chosen.Length == 1;
                var items = new List<MenuItem>();
                if (file != null)
                {
                    items.Add(conflict ? Item("打开合并编辑器", () => Conflict(file)) : Item("打开", () => OpenFile(file.Path), single));
                    items.Add(Item("查看历史记录", () => FileHistory(file.Original ?? file.Path), single && !file.Untracked && file.Index != 'A'));
                }
                var stage = Item(verb, () => StageFiles(chosen, staged));
                if (conflict) ToolTip.SetTip(stage, "包含冲突文件，暂存会将磁盘上的内容标记为已解决");
                items.Add(stage);
                items.Add(Item("储藏", () => StashChanges(chosen), CanStash && !conflict));
                if (!staged) items.Add(Item("撤销更改", () => Discard(chosen), !conflict));
                menu.ItemsSource = items;
            };
            return line;
        });
        list.SelectionChanged += async (_, e) =>
        {
            if (synchronizing || refreshing || vm.Locked || e.AddedItems.Count != 1 || e.AddedItems[0] is not PathRow row) return;
            if (row.Folder) return;
            var chosen = list.SelectedItems!.OfType<PathRow>().Where(r => !r.Folder).Select(r => r.Changes[0]).ToArray();
            Choose(chosen);
            await Guard(() => Open(row.Changes[0]));
        };
        Populate();
        var all = conflict ? null : ActionButton("", () => StageFiles(files, staged), staged ? "minus" : "plus",
            staged ? "取消全部暂存" : "暂存所有更改");
        if (all != null) all.IsEnabled = files.Length > 0;
        AddSection(key, title, files.Length, list, all, batch);
    }
}
