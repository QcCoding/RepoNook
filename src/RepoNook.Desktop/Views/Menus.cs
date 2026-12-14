using Avalonia.Automation;
using Avalonia.Input.Platform;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, MenuItem> menuEntries = [];
    private bool EnabledCommand(string id) => id switch
    {
        "openRepository" or "clone" or "init" or "settings" => !vm.Locked,
        "saveFile" => vm.CanManage && active is { Dirty: true, Save: not null },
        "recover" => vm.CanManage && vm.Snapshot?.Expected.Root == vm.Root && !tabs.Any(t => t.Dirty),
        "copyRoot" or "openTerminal" => vm.Open && !vm.Loading,
        "revealRoot" => vm.Open,
        "branch" or "branches" => vm.CanManage && vm.State.Head.Length > 0,
        "refresh" or "reflog" or "worktree" or "tags" or "remote" or "quickOpen" or "head" => vm.CanManage,
        _ => true
    };

    private void UpdateMenus()
    {
        foreach (var (id, item) in menuEntries)
        {
            item.IsEnabled = EnabledCommand(id);
            ToolTip.SetTip(item, item.IsEnabled ? null :
                vm.Locked ? "当前任务尚未结束" : !vm.Open ? "请先打开仓库" : "当前状态不可用");
            if (defaults.ContainsKey(id))
            {
                try { item.InputGesture = KeyGesture.Parse(Gesture(id)); }
                catch (Exception e) when (e is FormatException or ArgumentException) { item.InputGesture = KeyGesture.Parse(NativeGesture(defaults[id])); }
            }
        }
        menuEntries["head"].Header = vm.Repository?.Detached == true ? "查看当前 HEAD 历史" : "查看当前分支历史";
        menuEntries["output"].Header = vm.Preferences.ShowOutput ? "关闭输出标签" : "显示输出标签";
    }

    private void SetupMenus()
    {
        void Group(string name, params (string Id, string Label, Func<Task> Run)?[] actions)
        {
            var menu = new MenuItem { Header = name };
            menu.SubmenuOpened += (_, _) => UpdateMenus();
            foreach (var action in actions)
            {
                if (action == null) { menu.Items.Add(new Separator()); continue; }
                var (id, label, run) = action.Value;
                commands[id] = (label, () => EnabledCommand(id) ? run() : Task.CompletedTask);
                var entry = Item(label, commands[id].Run);
                menuEntries[id] = entry;
                menu.Items.Add(entry);
            }
            MainMenu.Items.Add(menu);
        }
        Group("文件", ("openRepository", "打开仓库", () => OpenPath()), ("clone", "克隆仓库", Clone),
            ("init", "初始化仓库", InitializeRepository), null,
            ("saveFile", "保存当前文件", SaveActive), null, ("settings", "设置", Settings));
        Group("仓库", ("refresh", "刷新仓库", Reload), ("recover", "恢复上次撤销快照", Recover),
            ("copyRoot", "复制仓库路径", async () => { await Clipboard!.SetTextAsync(vm.State.Path); vm.Log("已复制仓库路径  " + vm.Root); }),
            ("revealRoot", "在文件管理器中显示", () =>
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(vm.State.Path) { UseShellExecute = true });
                return Task.CompletedTask;
            }), null, ("branch", "新建并切换分支", NewAndSwitch),
            ("reflog", "Reflog 恢复", Reflog), ("branches", "分支与历史管理", BranchTools),
            ("worktree", "工作树管理", ManageWorktrees), ("tags", "本地标签", LocalTags),
            ("remote", "远程库与凭据", ManageRemotes));
        Group("视图", ("commandPalette", "命令面板", Palette), ("quickOpen", "快速打开文件", QuickOpen),
            ("head", "查看当前分支历史", () => { BranchSearch.Text = ""; return Browse(new()); }), null,
            ("openTerminal", "打开命令行", OpenTerminal), ("output", "关闭输出标签", ToggleOutput),
            null, ("resetLayout", "恢复默认布局", ResetLayout));
        Group("帮助", ("keys", "自定义快捷键", EditShortcuts), ("about", "关于 RepoNook", async () =>
            await Dialog("关于 RepoNook", Column(Label("RepoNook  " + vm.Version, 18),
                Label("管理仓库、审查差异、追踪提交历史。"), Label("使用系统 Git，兼容现有配置与凭据。"), Label(vm.GitVersion)), "确定", false)));
        commands["submit"] = ("提交更改", Submit);
        commands["find"] = ("查找文本", FindText);
        commands["previousDiff"] = ("上一处差异", () => MoveDiff(-1));
        commands["nextDiff"] = ("下一处差异", () => MoveDiff(1));
        commands["parentCommit"] = ("转到父提交", () => Navigate(false));
        commands["childCommit"] = ("转到子提交", () => Navigate(true));
        commands["theme"] = ("切换主题", ChangeTheme);
        UpdateMenus();
        vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName is nameof(vm.Locked) or nameof(vm.Repository) or nameof(vm.Loading)) UpdateMenus();
        };
    }

    private readonly Dictionary<string, string> shellShortcuts = [];
    private static readonly Dictionary<string, string> localLabels = new()
    {
        ["selectChanges"] = "全选当前组变更",
        ["terminalSuggestions"] = "显示命令候选",
        ["terminalPrevious"] = "上一条命令或候选",
        ["terminalNext"] = "下一条命令或候选",
        ["terminalAccept"] = "接受命令补全",
        ["terminalAcceptPrediction"] = "接受行尾预测",
        ["terminalDismiss"] = "关闭命令候选",
        ["terminalExecute"] = "执行命令或发送回复",
        ["terminalInterrupt"] = "中止当前命令"
    };
    private readonly Dictionary<string, string> defaults = new()
    {
        ["openRepository"] = "Mod+O",
        ["quickOpen"] = "Mod+P",
        ["commandPalette"] = "Mod+Shift+P",
        ["refresh"] = "Mod+R",
        ["submit"] = "Mod+Enter",
        ["openTerminal"] = "Mod+Backquote",
        ["saveFile"] = "Mod+S",
        ["find"] = "Mod+F",
        ["previousDiff"] = "Shift+F8",
        ["nextDiff"] = "F8",
        ["selectChanges"] = "Mod+A",
        ["childCommit"] = "Alt+PageUp",
        ["parentCommit"] = "Alt+PageDown",
        ["terminalSuggestions"] = "Ctrl+Space",
        ["terminalPrevious"] = "ArrowUp",
        ["terminalNext"] = "ArrowDown",
        ["terminalAccept"] = "Tab",
        ["terminalAcceptPrediction"] = "ArrowRight",
        ["terminalDismiss"] = "Escape",
        ["terminalExecute"] = "Enter",
        ["terminalInterrupt"] = "Ctrl+C"
    };

    private static string NativeGesture(string binding) => binding.Replace("Mod+", OperatingSystem.IsMacOS() ? "Meta+" : "Ctrl+")
        .Replace("Backquote", "OemTilde").Replace("Arrow", "").Replace("Cmd+", "Meta+").Replace("Plus", "OemPlus");
    private string Gesture(string id) => NativeGesture(vm.Preferences.Shortcuts.GetValueOrDefault(id, defaults[id]));
    private void SetupShortcuts()
    {
        shortcuts.Clear();
        shellShortcuts.Clear();
        NormalizeShortcuts();
        foreach (var (id, fallback) in defaults)
        {
            KeyGesture key;
            try { key = KeyGesture.Parse(Gesture(id)); }
            catch { key = KeyGesture.Parse(NativeGesture(fallback)); }
            if (localLabels.ContainsKey(id)) shellShortcuts[key.ToString()] = id;
            else shortcuts[key.ToString()] = commands[id].Run;
        }
    }
    private async void HandleShortcut(object? sender, KeyEventArgs e)
    {
        if (e.Handled || e.Key == Key.None) return;
        if (e.Key == Key.Escape && lineDetails != null)
        {
            active?.HideHistory?.Invoke();
            e.Handled = true;
            return;
        }
        var code = new KeyGesture(e.Key, e.KeyModifiers).ToString();
        if (sessions.FirstOrDefault(s => s.Value.Input.IsKeyboardFocusWithin).Key is { } terminal)
        {
            if (shellShortcuts.GetValueOrDefault(code) != "selectChanges") await Guard(() => HandleTerminal(terminal, e));
            return;
        }
        if (vm.Locked) return;
        if (shellShortcuts.GetValueOrDefault(code) == "selectChanges")
        {
            foreach (var group in ChangeGroups.Children.OfType<Grid>())
                if (group.Children.OfType<ListBox>().FirstOrDefault(l => l.IsKeyboardFocusWithin) is { } list)
                {
                    e.Handled = true;
                    if (list.Tag is Action select) select();
                }
            return;
        }
        if (shortcuts.TryGetValue(code, out var action))
        {
            e.Handled = true;
            await Guard(action);
        }
    }
    private Task ResetLayout()
    {
        if (!vm.Open) { vm.Preferences.ShowOutput = true; return SavePreferences(); }
        var p = vm.Layout;
        p.LeftWidth = 232; p.RightWidth = 360; p.OutputHeight = 240;
        p.HideLeft = p.HideRight = p.HideBottom = false;
        vm.Preferences.ShowOutput = true;
        ApplyLayout();
        ActivateTerminal(null);
        return SavePreferences();
    }
    private Task ToggleOutput()
    {
        vm.Preferences.ShowOutput = !vm.Preferences.ShowOutput;
        if (!vm.Open) return SavePreferences();
        if (vm.Preferences.ShowOutput)
        {
            vm.Layout.HideBottom = false;
            ActivateTerminal(null);
        }
        else
        {
            ActivateTerminal(ActiveTerminal);
        }
        ApplyLayout();
        return SavePreferences();
    }
    private Task Palette() => QuickPicker(false);
    private async Task Settings()
    {
        var old = vm.Store.Settings;
        var root = vm.Root;
        var error = Paragraph("");
        error.IsVisible = false;
        var git = Field(old.GitPath);
        var user = Field(old.UserName);
        var email = Field(old.UserEmail);
        var editor = Field(old.EditorPath);
        var project = Field(old.ProjectEditors.GetValueOrDefault(vm.Root, ""));
        var font = new ComboBox { ItemsSource = Enumerable.Range(11, 6).Select(i => $"{i} px").ToArray(),
            SelectedIndex = vm.Preferences.FontSize - 11, HorizontalAlignment = HorizontalAlignment.Stretch };
        AutomationProperties.SetName(font, "界面和命令行字号");
        Control Browse(TextBox field, string label)
        {
            AutomationProperties.SetName(field, label);
            field.Width = 412;
            var browse = ActionButton("", async () => field.Text = await ChooseFile(label) ?? field.Text, "folder-open", "选择" + label);
            AutomationProperties.SetName(browse, "选择" + label);
            return Row(field, browse);
        }
        AutomationProperties.SetName(user, "默认提交者姓名");
        AutomationProperties.SetName(email, "默认提交者邮箱");
        git.PlaceholderText = "使用系统 PATH";
        user.PlaceholderText = email.PlaceholderText = "使用 Git 配置";
        editor.PlaceholderText = "选择编辑器可执行文件";
        project.PlaceholderText = "跟随全局设置";
        var panel = Column(Label("Git 可执行文件"), Browse(git, "Git 可执行文件"), Label("默认提交者姓名"), user,
            Label("默认提交者邮箱"), email, Label("外部编辑器"), Browse(editor, "外部编辑器"));
        if (vm.Open) panel.Children.Add(Column(Label("当前仓库编辑器"), Browse(project, "当前仓库编辑器")));
        panel.Children.Add(Column(Label("界面和命令行字号"), font));
        var save = Primary(new Button { Content = "确定保存", IsDefault = true });
        var cancel = new Button { Content = "取消" };
        var buttons = Row(cancel, save);
        buttons.HorizontalAlignment = HorizontalAlignment.Right;
        panel.Children.AddRange([error, buttons]);
        var popup = ManagementDialog("设置", Column(Label("设置", 17), panel), 535);
        bool saving = false;
        popup.Closing += (_, e) => e.Cancel |= saving;
        cancel.Click += (_, _) => popup.Close();
        Bind(save, async () =>
        {
            if (saving || vm.Locked || root != vm.Root) return;
            var draft = new GitSettings
            {
                GitPath = git.Text ?? "",
                UserName = user.Text ?? "",
                UserEmail = email.Text ?? "",
                EditorPath = editor.Text ?? "",
                ProjectEditors = new(old.ProjectEditors)
            };
            if (root != "") draft.ProjectEditors[root] = project.Text ?? "";
            var size = font.SelectedIndex + 11;
            saving = true;
            panel.IsEnabled = false;
            save.Content = "正在保存…";
            error.IsVisible = false;
            try
            {
                await Task.Run(() => vm.Store.Save(draft));
                vm.Preferences.FontSize = size;
                await SavePreferences();
                ApplyTheme();
                foreach (var terminal in sessions.Keys) terminal.FontSize = size;
            }
            catch (Exception ex)
            {
                error.Text = GitClient.Redact(ex.Message);
                error.IsVisible = true;
                return;
            }
            finally
            {
                saving = false;
                panel.IsEnabled = true;
                save.Content = "确定保存";
            }
            popup.Close();
            if (old.GitPath != draft.GitPath)
                vm.GitVersion = await vm.Client(Environment.CurrentDirectory).Run("--version");
        });
        await popup.ShowDialog(this);
    }
}
