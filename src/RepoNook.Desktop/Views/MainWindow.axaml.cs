using Avalonia.Controls.Primitives;
using Avalonia.Interactivity;
using Avalonia.Media.Imaging;
using Avalonia.Platform;
using Avalonia.VisualTree;
using RepoNook.Platform.Storage;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow : Window
{
    private readonly WorkbenchViewModel vm;
    private readonly Dictionary<string, (string Title, Func<Task> Run)> commands = [];
    private readonly Dictionary<string, Func<Task>> shortcuts = [];
    private readonly string[] startup;
    private readonly Queue<string> outputRecords = new();
    private bool closing;
    private bool refreshing;
    private Remote Target => RemoteBox.SelectedItem as Remote ?? throw new InvalidOperationException("请选择远程库。");
    private Exception? smokeError;
    private bool Smoke => startup.FirstOrDefault() == "--smoke-test";
    public MainWindow() : this([]) { }
    public MainWindow(string[] args, SettingsStore? settings = null)
    {
        startup = args;
        vm = new(settings ?? new SettingsStore(persistent: !Smoke));
        InitializeComponent();
        DataContext = vm;
        vm.Logged += text =>
        {
            if (outputRecords.Count == 200) outputRecords.Dequeue();
            outputRecords.Enqueue(text);
            Output.Text = string.Concat(outputRecords);
            Output.CaretIndex = Output.Text.Length;
        };
        vm.Updated += RefreshView;
        vm.Completed += ShowSuccess;
        TitleArea.PointerPressed += (_, e) =>
        {
            if (e.GetCurrentPoint(this).Properties.IsLeftButtonPressed)
            {
                if (e.ClickCount == 2) ToggleWindow();
                else BeginMoveDrag(e);
            }
        };
        Minimize.Click += (_, _) => WindowState = WindowState.Minimized;
        Maximize.Click += (_, _) => ToggleWindow();
        PropertyChanged += (_, e) =>
        {
            if (e.Property == WindowStateProperty) ToolTip.SetTip(Maximize, WindowState == WindowState.Maximized ? "还原窗口" : "最大化");
        };
        Exit.Click += (_, _) => Close();
        Stop.Click += (_, _) =>
        {
            refreshPending = true;
            Stop.IsEnabled = false;
            Stop.Content = "正在取消…";
            vm.Cancel();
        };
        vm.Idle += () => { Stop.IsEnabled = true; Stop.Content = "取消 Git 任务"; };
        Bind(ThemeSwitch, ChangeTheme);
        Bind(OpenRepo, () => OpenPath());
        Bind(CloneRepo, Clone);
        Bind(InitRepo, InitializeRepository);
        SetupRepositorySelector();
        Bind(StatusOutput, ToggleOutput);
        Bind(StatusTerminal, OpenTerminal);
        Bind(RemoteSettings, ManageRemotes);
        SetupExplorer();
        Bind(Fetch, FetchUpdates);
        Bind(Pull, () => Sync("pull"));
        Bind(Push, () => Sync("push"));
        RemoteBox.SelectionChanged += async (_, _) =>
        {
            if (!refreshing && vm.Open && RemoteBox.SelectedItem is Remote remote)
            {
                vm.Layout.Remote = remote.Name;
                UpdateRemoteTarget();
                await Guard(SavePreferences);
            }
        };
        SetupPanels();
        SetupMenus();
        SetupHistory();
        SetupChanges();
        SetupEditors();
        SetupTerminals();
        Opened += async (_, _) => await Start();
        Closing += OnClosing;
        Closed += (_, _) => { remoteQuery?.Cancel(); CancelDirectory(); vm.Cancel(); CloseTerminals(); CloseDocuments(); };
        AddHandler(KeyDownEvent, HandleShortcut, RoutingStrategies.Tunnel);
        AddHandler(PointerPressedEvent, ResizeBorder, RoutingStrategies.Tunnel);
        AddHandler(PointerPressedEvent, DismissLineHistory, RoutingStrategies.Tunnel);
        Activated += (_, _) => RequestRefresh();
        vm.Idle += () => { if (refreshPending) RequestRefresh(); };
    }
    private bool refreshPending, checking;
    private void RequestRefresh()
    {
        if (Smoke || closing || !vm.Open || !IsVisible || OwnedWindows.Any()) return;
        refreshPending = true;
        if (checking || vm.Locked || vm.Refreshing) return;
        checking = true;
        _ = CheckForUpdates();
    }
    private async Task CheckForUpdates()
    {
        try
        {
            while (refreshPending && !closing && !vm.Locked && !vm.Refreshing)
            {
                refreshPending = false;
                var repo = vm.State;
                var next = await vm.Client().Inspect();
                if (vm.State != repo) continue;
                if (vm.Locked || vm.Refreshing) { refreshPending = true; break; }
                if (next.Head != repo.Head || next.Branch != repo.Branch || next.Operation != repo.Operation ||
                    !next.Files.SequenceEqual(repo.Files) || !next.Branches.SequenceEqual(repo.Branches) ||
                    !next.Stashes.SequenceEqual(repo.Stashes) || !next.Remotes.SequenceEqual(repo.Remotes) ||
                    !next.Tags.SequenceEqual(repo.Tags)) await Reload(quiet: true);
                else
                {
                    if (DirectoryPage.IsVisible && !vm.Layout.HideRight) await ShowDirectory();
                    await RefreshDocument();
                }
            }
        }
        catch (Exception ex) { vm.Log("自动刷新失败  " + ex.Message); }
        finally { checking = false; }
    }

    private async Task Start()
    {
        try
        {
            vm.Store.Load();
            ApplyTheme();
            ShowRecent();
            SetupShortcuts();
            vm.GitVersion = await vm.Client(Environment.CurrentDirectory).Run("--version");
            vm.Log(vm.GitVersion);
            var path = Smoke ? startup.ElementAtOrDefault(1) : startup.FirstOrDefault() ?? vm.Preferences.LastRepositoryPath;
            if (!string.IsNullOrWhiteSpace(path)) await OpenPath(path, !Smoke && startup.Length == 0);
            if (Smoke)
            {
                if (startup.ElementAtOrDefault(3) is string page) await ExercisePage(page);
                await Dispatcher.UIThread.InvokeAsync(() => { }, DispatcherPriority.Background);
                if (smokeError != null) throw new InvalidOperationException("窗口操作失败", smokeError);
                if (startup.ElementAtOrDefault(2) is string output)
                {
                    using var bitmap = new RenderTargetBitmap(PixelSize.FromSize(Bounds.Size, 1));
                    bitmap.Render(this);
                    bitmap.Save(output, new PngBitmapEncoderOptions());
                }
                if (Application.Current!.ApplicationLifetime is Avalonia.Controls.ApplicationLifetimes.IClassicDesktopStyleApplicationLifetime life)
                    life.Shutdown(0);
            }
        }
        catch (Exception e)
        {
            if (Smoke && Application.Current?.ApplicationLifetime is Avalonia.Controls.ApplicationLifetimes.IClassicDesktopStyleApplicationLifetime life)
            {
                Console.Error.WriteLine(e);
                life.Shutdown(2);
                return;
            }
            ReportError(e);
        }
    }
    private async Task ExerciseNavigation(string second)
    {
        var first = vm.Root;
        async Task DirectoryReady()
        {
            for (int i = 0; readingDirectory != null && i < 600; i++) await Task.Delay(25);
            if (!DirectoryPage.IsEffectivelyVisible || readingDirectory != null || directoryErrors.ContainsKey(""))
                throw new IOException("Directory did not finish loading.");
            UpdateLayout();
        }
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        foreach (var path in new[] { first, second, first, second, first })
        {
            if (vm.Root != path)
            {
                if (!vm.Preferences.Recent.Any(i => i.Path == path)) await OpenPath(path);
                else
                {
                    RepoSelect.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    var item = repositoryButtons.Single(i => Equals(ToolTip.GetTip(i), path));
                    item.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    for (int i = 0; vm.Loading && i < 600; i++) await Task.Delay(25);
                }
            }
            await Dispatcher.UIThread.InvokeAsync(() => { }, DispatcherPriority.Background);
            var expected = await new GitClient(path).Inspect();
            if (vm.Loading || vm.Root != expected.Path || vm.Branch != expected.Title ||
                vm.State.Head != expected.Head || !vm.State.Files.SequenceEqual(expected.Files) ||
                expected.Head.Length > 0 && (History.Items.Count == 0 || (History.Items[0] as GraphRow)?.Commit.Hash != expected.Head) ||
                Explorer.ItemCount == 0 || !HistoryPage.IsEffectivelyVisible)
                throw new IOException("Repository, branch, changes or history did not follow the selector.");
            if (path != first && !DirectoryPage.IsVisible) throw new IOException("Directory tab lost on switch.");
            foreach (var _ in Enumerable.Range(0, 2))
            {
                Click(ChangesTab);
                UpdateLayout();
                Click(DirectoryTab);
                await DirectoryReady();
                // Exercise the actual recycled row buttons after changing both tab and repository.
                var folder = FileList.Items.OfType<PathRow>().FirstOrDefault(row => row.Entry?.Expandable == true);
                if (folder != null)
                {
                    foreach (var expanded in new[] { true, false })
                    {
                        var index = FileList.Items.OfType<PathRow>().TakeWhile(row => row.Path != folder.Path).Count();
                        FileList.ScrollIntoView(index);
                        UpdateLayout();
                        var row = FileList.ContainerFromIndex(index) ?? throw new IOException("Directory row not visible.");
                        var toggle = row.GetVisualDescendants().OfType<Button>().Single(b => Equals(ToolTip.GetTip(b), folder.Path));
                        Click(toggle);
                        await DirectoryReady();
                        if (!FileList.Items.OfType<PathRow>().Any(r => r.Path == folder.Path && r.Expanded == expanded))
                            throw new IOException("Directory row expansion did not follow the click.");
                    }
                }
                if (FileList.ItemCount == 0 || FileList.Items.OfType<PathRow>().Any(r => !Path.Exists(Path.Combine(path, r.Path))))
                    throw new IOException("Directory did not follow the selector.");
                foreach (var list in new[] { FileList, History })
                    foreach (var i in new[] { list.ItemCount - 1, list.ItemCount / 2, 0 })
                    {
                        if (list.ItemCount == 0) continue;
                        list.ScrollIntoView(i);
                        UpdateLayout();
                        await Dispatcher.UIThread.InvokeAsync(() => { }, DispatcherPriority.Background);
                        if (list.ContainerFromIndex(i) == null) throw new IOException($"Row {i} was not rendered in {list.Name}.");
                    }
            }
        }
    }

    private async Task ExercisePage(string page)
    {
        if (page == "navigation") await ExerciseNavigation(Path.GetFullPath(startup[4]));
        else if (page == "terminal")
        {
            await StartTerminal();
            var terminal = sessions.Keys.Single();
            var session = sessions[terminal];
            for (int i = 0; i < 80 && !session.Ready; i++) await Task.Delay(100);
            if (!session.Ready)
                throw new IOException("PowerShell prompt unavailable");
            if (File.Exists(Path.Combine(vm.Root, "tools", "package.json")) && OperatingSystem.IsWindows())
            {
                session.Input.Text = "git st";
                session.Input.CaretIndex = session.Input.Text.Length;
                await Suggest(session, true);
                if (!session.Popup.IsOpen || session.Suggestions.ItemCount < 2 || !session.Heading.Text!.StartsWith("补全建议"))
                    throw new IOException("Missing Git completions");
                var previous = new KeyEventArgs { Key = Key.Up, RoutedEvent = KeyDownEvent, Source = session.Input };
                await HandleTerminal(terminal, previous);
                if (session.Suggestions.SelectedIndex != session.Suggestions.ItemCount - 1) throw new IOException("Completion navigation did not wrap");
                session.Suggestions.SelectedIndex = 0;
                AcceptCompletion(session);
                if (!session.Input.Text.StartsWith("git st") || session.Input.Text.Length <= 6 || session.Running)
                    throw new IOException("Accepting a completion must not execute it");
                session.Input.Text = "Set-Location -LiteralPath .\\tools";
                SubmitCommand(terminal);
                if (!ShellBusy) throw new IOException("Terminal command not registered.");
                for (int i = 0; i < 40 && session.Directory == vm.Root; i++) await Task.Delay(100);
                if (ShellBusy || !Platform.Terminal.Shell.Scripts(session.Directory).Contains("npm run verify"))
                    throw new IOException("Terminal directory did not update.");
                await StartTerminal();
                var second = sessions.Keys.Last();
                for (int i = 0; i < 80 && !sessions[second].Ready; i++) await Task.Delay(100);
                if (sessions[second].Directory != vm.Root || !sessions[second].Ready)
                    throw new IOException("Second terminal is not isolated.");
                ActivateTerminal(terminal);
                await OpenTerminal();
                if (!session.Panel.IsVisible || sessions.Count != 2) throw new IOException("Did not restore last command line.");
                await ToggleOutput();
                if (!session.Panel.IsVisible || OutputTab.IsVisible) throw new IOException("Hiding output hid a terminal.");
                await ToggleOutput();
                if (!Output.IsVisible || !ClearOutput.IsVisible) throw new IOException("Output was not activated.");
                await OpenTerminal();
                CloseTerminal(second);
                if (!session.Panel.IsVisible || sessions.Count != 1) throw new IOException("Closing an inactive terminal changed the selection.");
            }
        }
        else if (page == "diff")
        {
            var change = vm.State.Files.First(f => f.Unstaged);
            await OpenDiff(change, false);
            if (active?.Editor == null) throw new IOException("Diff unavailable");
        }
        else if (page == "commit")
        {
            await ShowCommit(vm.Rows.First().Commit);
            CommitSearch.Text = vm.Rows.First().Commit.Subject;
            for (var i = 0; CommitNotice.Text == "正在搜索变更内容…" && i < 120; i++) await Task.Delay(50);
            if (CommitFiles.ItemCount == 0) throw new IOException("Missing commit inspection");
        }
        else if (page == "line-history")
        {
            await OpenFile("README.md");
            if (active?.OpenHistory == null) throw new IOException("Missing line history");
            await active.OpenHistory(true);
            UpdateLayout();
            if (lineDetails == null || !lineDetails.IsVisible || !lineDetails.GetVisualDescendants().OfType<Button>().Any(b => Equals(b.Content, "查看此次变更")))
                throw new IOException("Missing line history entries");
        }
        else if (page == "stash")
        {
            await InspectStash(vm.State.Stashes.Single());
            if (active?.Editor == null || active.Editor.Text == "") throw new IOException("Missing stash diff");
        }
        else if (page == "conflict")
        {
            await Conflict(vm.State.Files.First(f => f.Conflict));
            if (active?.Editor == null) throw new IOException("Missing conflict");
        }
        else if (page == "markdown")
        {
            await OpenFile("README.md");
            if (active?.Preview == null) throw new IOException("Missing Markdown viewer");
            active.Preview();
            if (active.Editor?.Text.Contains("![RepoNook](logo.avif)", StringComparison.Ordinal) == true)
            {
                bool HasImage() => active.View.GetVisualDescendants().OfType<Image>().Any(i => i.Source != null);
                for (var i = 0; i < 100 && !HasImage(); ++i) await Task.Delay(50);
                if (!HasImage()) throw new IOException("Missing embedded Markdown image");
                if (!active.View.GetVisualDescendants().OfType<Grid>().Any(g =>
                    g.ColumnDefinitions.Count == 2 && g.RowDefinitions.Count == 4 && g.Children.OfType<Border>().Count() == 8))
                    throw new IOException("Missing Markdown table");
            }
        }
        else if (page == "light") await ChangeTheme();
        else if (page == "directory") { Right(DirectoryPage); await ShowDirectory(); }
        else
        {
            await OpenFile(page);
            UpdateLayout();
            var image = active?.View.GetVisualDescendants().OfType<Image>().FirstOrDefault(img => img.Source != null);
            if (active?.Editor == null && (image?.Source == null || image.Bounds.Width <= 0 || image.Bounds.Height <= 0))
                throw new IOException("Missing document preview " + page);
            if (page.StartsWith("logo.", StringComparison.Ordinal) && image?.Source != null &&
                (image.Bounds.Width > image.Source.Size.Width + 1 || image.Bounds.Height > image.Source.Size.Height + 1))
                throw new IOException("Preview expanded a small image beyond its intrinsic size.");
            if (page is "motion.gif" or "motion.webp")
            {
                var original = image?.Source;
                for (int i = 0; i < 50 && image?.Source == original; i++) await Task.Delay(30);
                if (image?.Source == null || image.Source == original) throw new IOException("Animation did not advance " + page);
                SelectDocument(null);
                var paused = image.Source;
                await Task.Delay(350);
                if (paused != image.Source) throw new IOException("Hidden animation continued decoding " + page);
                SelectDocument(tabs.Last());
            }
        }
        await Task.Delay(160);
    }
    private bool exitPrompt;
    private async void OnClosing(object? sender, WindowClosingEventArgs e)
    {
        if (closing || Smoke && startup.Length > 1) return;
        if (exitPrompt) { e.Cancel = true; return; }
        var dirty = tabs.Where(t => t.Dirty).ToArray();
        e.Cancel = vm.Locked || dirty.Length != 0;
        if (vm.Open) await Guard(SavePreferences);
        if (!e.Cancel) return;
        exitPrompt = true;
        try
        {
            var content = Column();
            var busy = new TextBlock { Text = "任务正在执行，请等待任务结束或返回工作台取消任务。", TextWrapping = TextWrapping.Wrap, IsVisible = vm.Locked };
            content.Children.Add(busy);
            if (dirty.Length > 0) content.Children.Add(Label("以下内容尚未保存："));
            var saves = new List<Button>();
            foreach (var doc in dirty)
            {
                Task Review()
                {
                    SelectDocument(doc);
                    (TopLevel.GetTopLevel(content) as Window)?.Close(false);
                    return Task.CompletedTask;
                }
                var label = ActionButton(doc.Id, Review, tip: doc.Id);
                label.MaxWidth = 310;
                if (doc.Conflict || doc.Save == null)
                {
                    content.Children.Add(Row(label, ActionButton("返回处理", Review)));
                    continue;
                }
                var save = ActionButton(dirty.Length == 1 ? "保存并关闭" : "保存", async () =>
                {
                    if (vm.Locked) return;
                    await doc.Save();
                    if (doc.Dirty) return;
                    var remaining = tabs.Count(t => t.Dirty);
                    if (remaining == 0) (TopLevel.GetTopLevel(content) as Window)?.Close(true);
                    else
                    {
                        if (label.Parent is Control line) line.IsVisible = false;
                        if (remaining == 1) foreach (var button in saves) button.Content = "保存并关闭";
                    }
                });
                saves.Add(save);
                content.Children.Add(Row(label, save));
            }
            void UpdateBusy(object? _, System.ComponentModel.PropertyChangedEventArgs args)
            {
                busy.IsVisible = vm.Locked;
                foreach (var button in saves) button.IsEnabled = !vm.Locked;
            }
            vm.PropertyChanged += UpdateBusy;
            try
            {
                if (await Dialog("关闭 RepoNook", content, dirty.Length > 0 ? "放弃并关闭" : "关闭", requireIdle: true) && !vm.Locked)
                {
                    closing = true;
                    Dispatcher.UIThread.Post(Close);
                }
            }
            finally { vm.PropertyChanged -= UpdateBusy; }
        }
        finally { exitPrompt = false; }
    }

    private Task<bool> CanLeave() => ConfirmDiscard(tabs);
    private async Task<bool> ConfirmDiscard(IEnumerable<Document> items, Window? owner = null)
    {
        var dirty = items.Where(t => t.Dirty && !t.Conflict).ToArray();
        if (dirty.Length != 0 && !await Confirm("放弃未保存的编辑", string.Join("\n", dirty.Select(t => t.Id)), "确定放弃", owner: owner)) return false;
        foreach (var conflict in items.Where(t => t.Dirty && t.Conflict))
            if (!await Confirm("放弃未保存的冲突结果", $"{conflict.Path} 的编辑还未保存。", "确定放弃", owner: owner)) return false;
        return true;
    }
    private void ToggleWindow() => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
    private void ResizeBorder(object? sender, PointerPressedEventArgs e)
    {
        if (WindowState != WindowState.Normal || !e.GetCurrentPoint(this).Properties.IsLeftButtonPressed) return;
        var p = e.GetPosition(this);
        WindowEdge? edge = p.X < 4 ? p.Y < 6 ? WindowEdge.NorthWest : p.Y > Bounds.Height - 6 ? WindowEdge.SouthWest : WindowEdge.West :
            p.X > Bounds.Width - 4 ? p.Y < 6 ? WindowEdge.NorthEast : p.Y > Bounds.Height - 6 ? WindowEdge.SouthEast : WindowEdge.East :
            p.Y < 4 ? WindowEdge.North : p.Y > Bounds.Height - 4 ? WindowEdge.South : null;
        if (edge != null) { e.Handled = true; BeginResizeDrag(edge.Value, e); }
    }

    private async Task RefreshDocument()
    {
        if (active is { Dirty: false, Reload: { } reload }) await reload();
        else if (active is { Dirty: true, CheckDraft: { } check }) await check();
    }
    private Task Reload() => Reload(quiet: false);
    private async Task Reload(bool quiet)
    {
        if (!vm.Open || vm.Loading || vm.Busy) return;
        if (ShellBusy) { refreshPending = true; return; }
        var workspace = vm.WorkspaceId;
        CancelRemoteRead();
        await vm.Load(vm.Root, opening: false, quiet: quiet);
        if (workspace == vm.WorkspaceId && !vm.Locked) await RefreshDocument();
    }
    private async Task OpenPath(string? path = null, bool restore = false)
    {
        if (vm.Locked) return;
        path ??= await Folder("打开 Git 仓库");
        if (path == null || vm.Locked || (vm.Open && path != vm.Root && !await CanLeave())) return;
        await vm.Load(path, restore: restore);
    }

    private void RefreshView(bool changed)
    {
        refreshing = true;
        try
        {
            if (changed)
            {
                CancelRemoteRead();
                discovered.Clear();
                remoteErrors.Clear();
                viewed = null;
                SetColumns(false);
                ResetDirectory();
                inspectedFiles = [];
                comparisonTitle = null;
                collapsedCommits.Clear();
                ResetCommitSearch();
                CommitFiles.ItemsSource = null;
                ++historySearchId;
                browsing = false;
                More.Content = "加载更多提交";
                contextRow = null;
                CommitInfo.Text = CommitSearch.Text = "";
                if (vm.Rows.Length > 0) History.ScrollIntoView(0);
                CloseDocuments();
                ActivateTerminal(ActiveTerminal);
                SelectDocument(null);
                if (!DirectoryPage.IsVisible) Right(ChangesPage);
                DetailsTab.IsVisible = false;
                Search.Text = BranchSearch.Text = FileSearch.Text = "";
                ContentSearch.IsChecked = RegexSearch.IsChecked = IncludeIgnored.IsChecked = false;
                RestoreDraft(resetLayout: true);
                ApplyLayout();
            }
            var repo = vm.State;
            RemoteBox.ItemsSource = repo.Remotes;
            RemoteBox.SelectedItem = repo.Remotes.FirstOrDefault(r => r.Name == vm.Layout.Remote) ??
                repo.Remotes.FirstOrDefault(r => repo.Upstream.StartsWith(r.Name + "/")) ?? repo.Remotes.FirstOrDefault();
            UpdateRemoteTarget();
            var tracking = vm.Tracking.Split(' ');
            BehindCount.Text = tracking.FirstOrDefault(t => t.StartsWith('↓'))?[1..];
            AheadCount.Text = tracking.FirstOrDefault(t => t.StartsWith('↑'))?[1..];
            BehindCount.IsVisible = BehindCount.Text?.Length > 0;
            AheadCount.IsVisible = AheadCount.Text?.Length > 0;
            BuildExplorer();
            BuildChanges();
            ShowHistoryState();
            UpdateCompactButton();
            if (DirectoryPage.IsVisible) _ = Guard(ShowDirectory);
            ShowRecent();
        }
        finally { refreshing = false; }
    }
    private void UpdateRemoteTarget()
    {
        var current = RemoteBox.SelectedItem as Remote;
        ToolTip.SetTip(RemoteBox, current?.Push ?? "选择推送目标");
        RemoteBox.ItemTemplate = RowTemplate<Remote>(r => Label(r.Name + (r == current ? "（默认）" : "")));
    }

    private async Task FetchUpdates()
    {
        var workspace = vm.WorkspaceId;
        try { await Sync("fetch"); }
        catch (OperationCanceledException) { throw; }
        catch (Exception e) { ReportError(e, () => workspace == vm.WorkspaceId && vm.Online ? FetchUpdates() : Task.CompletedTask); }
    }

    private Task Sync(string action)
    {
        if (action == "pull") RequireSaved();
        var label = action == "fetch" ? "获取远程更新" : action == "pull" ? "拉取（仅快进）" : "推送提交";
        return vm.Modify(label, g => g.Sync(vm.State, Target, action));
    }
}
