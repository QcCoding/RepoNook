using Avalonia;
using Avalonia.Controls;
using Avalonia.Headless;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.VisualTree;
using RepoNook.Core.Models;
using RepoNook.Desktop.ViewModels;
using RepoNook.Desktop.Views;
using RepoNook.Git;
using RepoNook.Platform.Storage;

namespace RepoNook.Desktop.Tests;

public sealed partial class WorkbenchTests
{
    private static async Task WaitFor(Func<bool> ready, string description)
    {
        for (var i = 0; i < 400 && !ready(); i++) await Task.Delay(25);
        Assert.True(ready(), description);
    }

    private static async Task<GitClient> Fixture(DirectoryInfo parent, string name)
    {
        var root = parent.CreateSubdirectory(name);
        var git = new GitClient(root.FullName);
        await git.Run("init", "-b", name);
        await git.Run("config", "user.name", "Navigation test");
        await git.Run("config", "user.email", "test@example.invalid");
        await git.Run("config", "commit.gpgSign", "false");
        await git.Run("config", "core.hooksPath", Path.Combine(parent.FullName, "no-hooks"));
        await git.Run("config", "core.autocrlf", "false");
        File.WriteAllText(git.LocalPath(".gitignore"), "generated/\n");
        root.CreateSubdirectory("generated");
        File.WriteAllText(git.LocalPath("generated/cache.txt"), "ignored");
        root.CreateSubdirectory("子目录");
        File.WriteAllText(git.LocalPath("子目录/nested.txt"), name);
        for (int i = 0; i < 240; i++) File.WriteAllText(git.LocalPath($"{name}-{i:000}.txt"), name + "\n");
        await git.Run("add", "--all");
        await git.Run("commit", "-m", name);
        for (int i = 0; i < 90; i++) File.AppendAllText(git.LocalPath($"{name}-{i:000}.txt"), "edit\n");
        return git;
    }

    private static async Task InWindow(Func<MainWindow, WorkbenchViewModel, GitClient, GitClient, Task> exercise)
    {
        var folder = Directory.CreateTempSubdirectory("RepoNook-Navigation-");
        try
        {
            var a = await Fixture(folder, "first");
            var b = await Fixture(folder, "second");
            await using var session = HeadlessUnitTestSession.StartNew(typeof(TestApp));
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
            await session.Dispatch(async () =>
            {
                var window = new MainWindow(["--smoke-test"]) { Width = 1200, Height = 720 };
                window.Show();
                var vm = Assert.IsType<WorkbenchViewModel>(window.DataContext);
                await WaitFor(() => vm.GitVersion != "", "Git startup");
                try { await exercise(window, vm, a, b); }
                finally { window.Close(); }
                return true;
            }, timeout.Token);
        }
        finally
        {
            foreach (var f in folder.EnumerateFiles("*", SearchOption.AllDirectories))
                if (f.IsReadOnly) f.IsReadOnly = false;
            folder.Delete(true);
        }
    }

    private static void Click(MainWindow window, string name) =>
        window.FindControl<Button>(name)!.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));

    private static async Task ScrollBothWays(MainWindow window, ListBox list)
    {
        Assert.True(list.ItemCount > 30);
        foreach (var index in new[] { 0, list.ItemCount - 1, list.ItemCount / 2, 0 })
        {
            list.ScrollIntoView(index);
            window.UpdateLayout();
            await WaitFor(() => list.ContainerFromIndex(index) is ListBoxItem, $"Realize row {index}");
            Assert.True(list.GetRealizedContainers().Count() < list.ItemCount);
        }
    }

    [Fact]
    public Task RecyclingRowsAndReopeningDirectoryKeepsVisibleFiles() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var list = w.FindControl<ListBox>("FileList")!;
        for (int i = 0; i < 3; i++)
        {
            Click(w, "DirectoryTab");
            await WaitFor(() => list.ItemCount >= 240, "directory rows");
            await ScrollBothWays(w,list);
            Click(w, "ChangesTab");
            w.UpdateLayout();
        }
        var changes = w.FindControl<Grid>("ChangeGroups")!.GetVisualDescendants().OfType<ListBox>().Single(l => l.ItemCount > 30);
        await ScrollBothWays(w, changes);
        var history = w.FindControl<ListBox>("History")!;
        history.SelectedIndex = 0;
        Assert.False(w.FindControl<Button>("DetailsTab")!.IsVisible);
        Press(history, Key.Enter);
        var details = w.FindControl<ListBox>("CommitFiles")!;
        await WaitFor(() => details.ItemCount > 200, "commit files");
        await ScrollBothWays(w, details);
    });

    [Fact]
    public Task SwitchingInOneWindowReplacesHistoryFilesAndBranch() => InWindow(async (w, vm, a, b) =>
    {
        foreach (var git in new[]{a,b,a,b})
        {
            await vm.Load(git.Root);
            w.UpdateLayout();
            Assert.Equal(git.Root, vm.Root);
            Assert.Equal(Path.GetFileName(git.Root), vm.Branch);
            Assert.Equal(vm.Branch, Assert.Single(vm.Rows).Commit.Subject);
            Assert.Equal(vm.State.Head, Assert.IsType<GraphRow>(w.FindControl<ListBox>("History")!.Items[0]).Commit.Hash);
            Assert.NotEmpty(w.FindControl<ListBox>("Explorer")!.Items);
            Click(w, "DirectoryTab");
            var list = w.FindControl<ListBox>("FileList")!;
            await WaitFor(() => list.Items.OfType<PathRow>().Any(r => r.Path == $"{vm.Branch}-000.txt"), "expected files for " + vm.Branch);
            w.UpdateLayout();
            Click(w, "ChangesTab");
            w.UpdateLayout();
        }
    });
    private static void Press(Control source, Key key) =>
        source.RaiseEvent(new KeyEventArgs { RoutedEvent = InputElement.KeyDownEvent, Key = key, Source = source });

    private static void Invoke(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));

    [Fact]
    public Task SelectorFiltersPinsOpensAndRemovesOnlyTheRecentEntry() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        await vm.Load(b.Root);
        var popup = w.FindControl<Popup>("RepositoryPopup")!;
        var filter = w.FindControl<TextBox>("RepositoryFilter")!;
        var items = w.FindControl<StackPanel>("RepositoryItems")!;
        Button ButtonAt(int row, int column) => (Button)((Grid)items.Children[row]).Children[column];
        Click(w, "DirectoryTab");
        await vm.Browse(new(Query: "missing"));
        Assert.Empty(vm.Rows);
        Click(w, "RepoSelect");
        await WaitFor(() => popup.IsOpen && filter.IsFocused, "focus selector filter");
        Assert.Equal(2, items.Children.Count);
        Press(filter, Key.Up);
        Assert.True(ButtonAt(1, 0).IsFocused);
        Press(ButtonAt(1, 0), Key.Down);
        Assert.True(ButtonAt(0, 0).IsFocused);
        Press(ButtonAt(0, 0), Key.Escape);
        Assert.False(popup.IsOpen);
        Click(w, "RepoSelect");
        await WaitFor(() => filter.IsFocused, "selector reopened");
        filter.Text = "missing";
        await WaitFor(() => items.Children.Count == 0 && w.FindControl<TextBlock>("NoMatches")!.IsVisible, "no matches");
        filter.Text = " FIRST ";
        await WaitFor(() => items.Children.Count == 1, "filter by name");
        Invoke(ButtonAt(0, 1));
        Assert.True(popup.IsOpen);
        Assert.Contains(a.Root, vm.Preferences.Pinned);
        var refresh = vm.Load(b.Root, opening: false);
        Press(filter, Key.Enter);
        await refresh;
        await WaitFor(() => vm.Root == a.Root && !vm.Loading, "switch during refresh");
        Assert.False(popup.IsOpen);
        Assert.Equal("first", Assert.Single(vm.Rows).Commit.Subject);
        Assert.True(w.FindControl<Grid>("DirectoryPage")!.IsVisible);
        var files = w.FindControl<ListBox>("FileList")!;
        await WaitFor(() => files.Items.OfType<PathRow>().Any(r => r.Path == "first-001.txt"), "directory follows selector");
        foreach (var confirm in new[] { false, true })
        {
            Click(w, "RepoSelect");
            Assert.Equal("", filter.Text);
            Assert.Equal(2, items.Children.Count);
            Assert.Equal(a.Root, ToolTip.GetTip(ButtonAt(0, 0)));
            Invoke(ButtonAt(0, 2));
            await WaitFor(() => w.OwnedWindows.Any(), "remove confirmation");
            var dialog = w.OwnedWindows.Single();
            Assert.Equal("移除最近仓库", dialog.Title);
            dialog.UpdateLayout();
            Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(t => t.Content as string == (confirm ? "确定移除" : "取消")));
            await WaitFor(() => !w.OwnedWindows.Any() && vm.Preferences.Recent.Count == (confirm ? 1 : 2), "remove result");
        }
        Assert.Equal(a.Root, vm.Preferences.LastRepositoryPath);
        Assert.Contains(a.Root, vm.Preferences.Pinned);
        Assert.Equal(a.Root, vm.Root);
        await vm.Load(a.Root, opening: false);
        Assert.Equal(b.Root, Assert.Single(vm.Preferences.Recent).Path);
    });

    [Fact]
    public async Task NormalStartupRestoresRepositoriesAndSwitchesAcrossWindowRestarts()
    {
        var folder = Directory.CreateTempSubdirectory("RepoNook-Restart-");
        try
        {
            var first = await Fixture(folder, "first");
            var second = await Fixture(folder, "second");
            var settings = folder.CreateSubdirectory("settings").FullName;
            var store = new SettingsStore(settings);
            store.Preferences.Opened(await second.Inspect());
            store.Preferences.Opened(await first.Inspect());
            store.Preferences.For(first.Root).Template = "first message";
            store.Preferences.For(second.Root).Template = "second message";
            store.Save(store.Preferences);
            File.WriteAllText(Path.Combine(settings, "settings.json"), "{");
            await using var session = HeadlessUnitTestSession.StartNew(typeof(TestApp));
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
            await session.Dispatch(async () =>
            {
                foreach (var (source, target) in new[] { (first, second), (second, first) })
                {
                    // Use the normal startup and activation path, including persistent settings.
                    var window = new MainWindow([], new SettingsStore(settings)) { Width = 1200, Height = 720 };
                    window.Show();
                    try
                    {
                        var vm = Assert.IsType<WorkbenchViewModel>(window.DataContext);
                        await WaitFor(() => vm.Open && !vm.Locked, "restore repository from disk");
                        Assert.Equal(source.Root, vm.Root);
                        Assert.Equal(2, vm.Preferences.Recent.Count);
                        Click(window, "DirectoryTab");
                        var list = window.FindControl<ListBox>("FileList")!;
                        await WaitFor(() => list.ItemCount > 200, "restore directory");
                        await ScrollBothWays(window, list);
                        Click(window, "RepoSelect");
                        var items = window.FindControl<StackPanel>("RepositoryItems")!;
                        var open = items.Children.OfType<Grid>().Select(g => (Button)g.Children[0])
                            .Single(b => Equals(ToolTip.GetTip(b), target.Root));
                        Invoke(open);
                        await WaitFor(() => !vm.Locked && vm.Root == target.Root, "switch from persisted recent list");
                        var name = Path.GetFileName(target.Root);
                        Assert.Equal(name, vm.State.Branch);
                        Assert.Equal(name, Assert.Single(vm.Rows).Commit.Subject);
                        Assert.Equal(name + " message", vm.Layout.Template);
                        Assert.Equal(90, vm.State.Files.Length);
                        await WaitFor(() => list.Items.OfType<PathRow>().Any(r => r.Path == name + "-000.txt"), "restore switched directory");
                        await ScrollBothWays(window, list);
                        Assert.Empty(window.FindControl<StackPanel>("Errors")!.Children);
                        Assert.Equal(target.Root, SettingsStore.Import(Path.Combine(settings, "preferences.json")).LastRepositoryPath);
                    }
                    finally { window.Close(); }
                }
                return true;
            }, timeout.Token);
        }
        finally
        {
            foreach (var f in folder.EnumerateFiles("*", SearchOption.AllDirectories))
                if (f.IsReadOnly) f.IsReadOnly = false;
            folder.Delete(true);
        }
    }

    [Fact]
    public Task LatestOpenWinsAndFailureKeepsPreviousData() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        var oldSearch = vm.Browse(new(Query: "never matches"));
        var oldOpen = vm.Load(b.Root);
        var latest = vm.Load(a.Root);
        await Task.WhenAll(oldOpen, oldSearch, latest);
        Assert.False(await oldSearch);
        Assert.Equal(a.Root, vm.Root);
        Assert.Equal("first", Assert.Single(vm.Rows).Commit.Subject);
        var previous = vm.State;
        await Assert.ThrowsAnyAsync<Exception>(() => vm.Load(Path.Combine(a.Root, "missing")));
        Assert.Same(previous, vm.State);
        Assert.False(vm.Loading);
        Assert.Equal(previous.Head, Assert.Single(vm.Rows).Commit.Hash);
        Assert.True(w.FindControl<Grid>("Workspace")!.IsVisible);
        await vm.Execute("test", async () =>
        {
            Assert.False(w.FindControl<Button>("RepoSelect")!.IsEnabled);
            await vm.Load(b.Root);
            Assert.Equal(a.Root, vm.Root);
        });
    });
    [Fact]
    public Task DirectorySupportsOneClickKeyboardSearchAndContextActions() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        Click(w, "DirectoryTab");
        var list = w.FindControl<ListBox>("FileList")!;
        var search = w.FindControl<TextBox>("FileSearch")!;
        bool Has(string file) => list.Items.OfType<PathRow>().Any(x => x.Path == file);
        Button ButtonFor(string file)
        {
            var item = list.Items.OfType<PathRow>().Single(x => x.Path == file);
            list.ScrollIntoView(item);
            w.UpdateLayout();
            return list.ContainerFromItem(item)!.GetVisualDescendants().OfType<Button>().Single(x => x.ContextMenu != null);
        }
        await WaitFor(() => Has("子目录"), "root");
        Assert.False(Has("generated"));
        Assert.False(Has("子目录/nested.txt"));
        var menu = ButtonFor("子目录").ContextMenu!.Items.OfType<MenuItem>().ToArray();
        Assert.Equal(["查看历史记录", "与未修改版本比较", "忽略和取消跟踪项目", "批注（Git Blame）"], menu.Select(m => m.Header));
        Assert.Equal([true, false, true, false], menu.Select(m => m.IsEnabled));
        Assert.True(ButtonFor("first-001.txt").ContextMenu!.Items.OfType<MenuItem>().ElementAt(1).IsEnabled);
        Assert.False(ButtonFor("first-099.txt").ContextMenu!.Items.OfType<MenuItem>().ElementAt(1).IsEnabled);
        Invoke(ButtonFor("子目录"));
        await WaitFor(() => Has("子目录/nested.txt"), "single click expansion");
        Press(list, Key.Left);
        await WaitFor(() => !Has("子目录/nested.txt"), "collapse");
        Press(list, Key.Right);
        await WaitFor(() => Has("子目录/nested.txt"), "expand");
        Assert.False(vm.Preferences.CollapsedFiles[a.Root + ":directory:子目录"]);
        Click(w, "DirectoryRoot");
        Assert.Empty(list.Items);
        Click(w, "DirectoryRoot");
        await WaitFor(() => Has("子目录/nested.txt"), "reopen root");
        Click(w, "DirectorySettings");
        var ignored = w.FindControl<CheckBox>("IncludeIgnored")!;
        ignored.IsChecked = true;
        await WaitFor(() => Has("generated"), "ignored visible");
        Press(ignored, Key.Escape);
        Assert.False(w.FindControl<Popup>("DirectoryPopup")!.IsOpen);
        search.Text = "cache.txt";
        await WaitFor(() => Has("generated/cache.txt"), "search ignored with parents");
        Assert.Equal(2, list.ItemCount);
        ignored.IsChecked = false;
        var status = w.FindControl<TextBlock>("DirectoryStatus")!;
        await WaitFor(() => status.Text == "没有匹配的文件。", "filter ignored from search");
        w.FindControl<CheckBox>("RegexSearch")!.IsChecked = true;
        search.Text = "[";
        await WaitFor(() => status.Text == "正则表达式无效", "invalid regex");
        search.Text = "NESTED";
        await WaitFor(() => Has("子目录/nested.txt"), "case insensitive");
        Invoke(ButtonFor("子目录/nested.txt"));
        await WaitFor(() => w.FindControl<Grid>("Documents")!.Children.Count > 1, "open file on single click");
        search.Text = "missing";
        Press(search, Key.Escape);
        await WaitFor(() => Has("first-099.txt"), "escape restores directory");
        await Task.Delay(350);
        Assert.True(Has("first-099.txt"));
        search.Text = "first";
        await vm.Load(b.Root);
        await WaitFor(() => Has("second-099.txt"), "second root");
        Assert.False(Has("子目录/nested.txt"));
        await vm.Load(a.Root);
        await WaitFor(() => Has("子目录/nested.txt"), "expanded after switch");
    });
    [Fact]
    public Task CommitFormSeparatesDraftsTemplatesAndCommitsOnlyTheSelectedScope() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        var message = w.FindControl<TextBox>("Message")!;
        var subject = w.FindControl<TextBox>("Subject")!;
        var amend = w.FindControl<CheckBox>("Amend")!;
        var button = w.FindControl<Button>("CommitButton")!;
        var count = w.FindControl<TextBlock>("SubjectLength")!;
        var label = w.FindControl<TextBlock>("SubmitLabel")!;
        Assert.False(button.IsEnabled);
        Assert.Equal("提交全部更改", label.Text);
        Assert.Equal("将提交全部更改，包含未跟踪文件。", w.FindControl<TextBlock>("CommitScope")!.Text);
        message.Text = "中文🚀\n\n正文";
        Assert.Equal("3 / 72", count.Text);
        Click(w, "SeparateMessage");
        Assert.Equal("中文🚀", subject.Text);
        Assert.Equal("正文", message.Text);
        subject.Text = "标题";
        Click(w, "SeparateMessage");
        Assert.Equal("标题\n\n正文", message.Text?.ReplaceLineEndings("\n"));
        await vm.Load(b.Root);
        Assert.Equal("", message.Text);
        Assert.False(subject.IsVisible);
        message.Text = "second draft";
        await vm.Load(a.Root);
        Assert.Equal("标题\n\n正文", message.Text?.ReplaceLineEndings("\n"));
        amend.IsChecked = true;
        await WaitFor(() => message.Text == "first", "load HEAD message");
        Assert.Equal("修改最近提交", label.Text);
        amend.IsChecked = false;
        Assert.Equal("标题\n\n正文", message.Text?.ReplaceLineEndings("\n"));
        vm.Layout.StagedOnly = true;
        vm.Layout.Template = "模板";
        await vm.Load(a.Root, opening: false);
        Assert.False(button.IsEnabled);
        Assert.Equal("仅提交暂存区，请先暂存文件。", w.FindControl<TextBlock>("CommitScope")!.Text);
        Click(w, "InsertTemplate");
        Assert.Equal("标题\n\n正文\n\n模板", message.Text?.ReplaceLineEndings("\n"));
        await a.Run("add", "--", "first-001.txt");
        await vm.Load(a.Root, opening: false);
        Assert.True(button.IsEnabled);
        Assert.Equal("提交暂存更改", label.Text);
        Click(w, "CommitButton");
        await WaitFor(() => !vm.Busy && vm.State.Files.Length == 89, "stage-only commit");
        Assert.Equal("first-001.txt", await a.Run("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"));
        Assert.Equal("", message.Text);
        var recent = w.FindControl<ComboBox>("RecentMessages")!;
        Assert.True(recent.IsVisible);
        recent.SelectedIndex = 0;
        Assert.Equal("标题\n\n正文\n\n模板", message.Text?.ReplaceLineEndings("\n"));
        Assert.False(recent.IsEnabled);
        await vm.Load(b.Root);
        Assert.Equal("second draft", message.Text);
        Assert.False(recent.IsVisible);
        var previous = vm.State.Head;
        Click(w, "CommitButton");
        await WaitFor(() => !vm.Busy && vm.State.Head != previous, "commit all");
        Assert.Empty(vm.State.Files);
        Assert.Equal("second draft", await b.Run("log", "-1", "--format=%B"));
        Assert.False(button.IsEnabled);
    });
    [Fact]
    public Task AmendUsesTheDisplayedHeadAndKeepsTheOrdinaryDraft() => InWindow(async (w, vm, a, _) =>
    {
        await a.Run("commit", "-m", "second", "-m", "original body", "--", "first-001.txt");
        await vm.Load(a.Root);
        vm.Layout.StagedOnly = true;
        var oldHead = vm.State.Head;
        var parent = await a.Run("rev-parse", "HEAD^");
        var tree = await a.Run("rev-parse", "HEAD^{tree}");
        var message = w.FindControl<TextBox>("Message")!;
        var amend = w.FindControl<CheckBox>("Amend")!;
        var submit = w.FindControl<Button>("CommitButton")!;
        message.Text = "ordinary draft";
        amend.IsChecked = true;
        Assert.Equal("second\n\noriginal body", message.Text?.ReplaceLineEndings("\n"));
        Assert.True(w.FindControl<TextBlock>("AmendHint")!.IsVisible);
        message.Text = "amended\n\nrevised body";
        amend.IsChecked = false;
        Assert.Equal("ordinary draft", message.Text);
        amend.IsChecked = true;
        Assert.Equal("amended\n\nrevised body", message.Text?.ReplaceLineEndings("\n"));
        Assert.True(submit.IsEnabled);
        Invoke(submit);
        await WaitFor(() => !vm.Locked && vm.State.Head != oldHead, "amended commit");
        Assert.False(amend.IsChecked);
        Assert.Equal("ordinary draft", message.Text);
        Assert.False(submit.IsEnabled);
        Assert.Equal("amended\n\nrevised body", await a.Run("log", "-1", "--format=%B"));
        Assert.Equal(parent, await a.Run("rev-parse", "HEAD^"));
        Assert.Equal(tree, await a.Run("rev-parse", "HEAD^{tree}"));
        Assert.Equal(89, vm.State.Files.Length);
    });

    [Fact]
    public Task ChangesRootSelectionStageUnstageAndUndoSnapshot() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var groups = w.FindControl<Grid>("ChangeGroups")!;
        ListBox Files(string name) => groups.GetVisualDescendants().OfType<ListBox>().Single(l =>
            Avalonia.Automation.AutomationProperties.GetName(l) == name);
        Button ByTip(string name) => groups.GetVisualDescendants().OfType<Button>().First(b => Equals(ToolTip.GetTip(b), name));
        async Task Ready(Func<bool> condition)
        {
            await WaitFor(() => !vm.Locked && condition(), "changes ready");
            w.UpdateLayout();
        }
        w.UpdateLayout();
        var list = Files("更改目录树");
        Assert.Equal(91, list.ItemCount);
        Assert.Equal(a.Root, Assert.IsType<PathRow>(list.Items[0]).Name);
        Invoke(ByTip(a.Root));
        Assert.Equal(1, list.ItemCount);
        w.UpdateLayout();
        Invoke(ByTip(a.Root));
        Assert.Equal(91, list.ItemCount);
        w.UpdateLayout();
        Invoke(ByTip("暂存 first-000.txt"));
        await Ready(() => vm.State.Files.Any(f => f.Staged));
        Assert.Equal(2, Files("暂存目录树").ItemCount);
        Invoke(ByTip("取消全部暂存"));
        await Ready(() => !vm.State.Files.Any(f => f.Staged));
        Assert.Equal(0, Files("暂存目录树").ItemCount);
        list = Files("更改目录树");
        ByTip("first-000.txt").Focus();
        list.RaiseEvent(new KeyEventArgs { RoutedEvent = InputElement.KeyDownEvent, Key = Key.A, KeyModifiers = KeyModifiers.Control, Source = list });
        Assert.Equal(90, list.SelectedItems!.Count);
        w.UpdateLayout();
        Assert.Contains(groups.GetVisualDescendants().OfType<TextBlock>(), t => t.Text == "已选 90 个文件");
        Invoke(groups.GetVisualDescendants().OfType<Button>().Single(t => t.Content as string == "撤销"));
        await WaitFor(() => w.OwnedWindows.Any(), "discard dialog");
        var dialog = w.OwnedWindows.Single();
        Assert.Equal("撤销所选更改", dialog.Title);
        dialog.UpdateLayout();
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(t => t.Content as string == "保留快照并撤销（替换上次快照）"));
        await Ready(() => vm.State.Files.Length == 0);
        Assert.NotNull(vm.Snapshot);
        Assert.Contains(groups.GetVisualDescendants().OfType<TextBlock>(), t => t.Text == "没有待提交的更改");
        await a.Recover(vm.Snapshot!);
        Assert.Equal(90, (await a.Changes()).Length);
    });
    [Fact]
    public Task HistoryFiltersAndInspectsOnlyAddedOrRemovedText() => InWindow(async (w, vm, a, b) =>
    {
        var path = a.LocalPath("first-001.txt");
        File.WriteAllText(path, "first\noldText\n");
        await a.Run("commit", "-m", "older subject", "--", "first-001.txt");
        File.WriteAllText(path, "first\nnewText\n");
        await a.Run("commit", "-m", "latest subject", "--", "first-001.txt");
        await vm.Load(a.Root);
        var list = w.FindControl<ListBox>("History")!;
        var search = w.FindControl<TextBox>("Search")!;
        var files = w.FindControl<ListBox>("CommitFiles")!;
        var filter = w.FindControl<TextBox>("CommitSearch")!;
        var notice = w.FindControl<TextBlock>("CommitNotice")!;
        search.Text = "not found";
        await WaitFor(() => vm.EmptyHistory && vm.Filter.Query == "not found", "search automatically");
        Assert.Equal("此范围没有匹配的提交。", w.FindControl<TextBlock>("NoHistoryHint")!.Text);
        search.Text = "latest";
        await WaitFor(() => list.ItemCount == 1, "query matched");
        Click(w, "DirectoryTab");
        list.SelectedIndex = 0;
        Assert.True(w.FindControl<Grid>("DirectoryPage")!.IsVisible);
        Press(list, Key.Enter);
        await WaitFor(() => files.ItemCount == 2, "commit root and file");
        foreach (var query in new[] { "first-001", "first", "OLDTEXT", "newText" })
        {
            filter.Text = query;
            await WaitFor(() => notice.Text != "正在搜索变更内容…", "finish content search");
            Assert.Equal(query.StartsWith("first") ? 0 : 2, files.ItemCount);
        }
        Press(filter, Key.Escape);
        Assert.Equal(2, files.ItemCount);
        Click(w, "DirectoryTab");
        Click(w, "CloseDetails");
        Assert.True(w.FindControl<Grid>("DirectoryPage")!.IsVisible);
        search.Text = "older";
        await vm.Load(b.Root);
        await Task.Delay(330);
        Assert.Equal("second", Assert.Single(vm.Rows).Commit.Subject);
        Assert.Equal("", search.Text);
    });
    [Fact]
    public Task MenusAndBranchExplorerFollowRepositoryContext() => InWindow(async (w, vm, a, b) =>
    {
        var menu = w.FindControl<Menu>("MainMenu")!;
        MenuItem[] Entries(string title) => menu.Items.OfType<MenuItem>().Single(i => Equals(i.Header, title)).Items.OfType<MenuItem>().ToArray();
        Assert.Equal(["打开仓库", "克隆仓库", "初始化仓库", "保存当前文件", "设置"], Entries("文件").Select(i => i.Header));
        Assert.Equal(["刷新仓库", "恢复上次撤销快照", "复制仓库路径", "在文件管理器中显示", "新建并切换分支", "Reflog 恢复", "分支与历史管理", "工作树管理", "本地标签", "远程库与凭据"], Entries("仓库").Select(i => i.Header));
        Assert.Equal(["命令面板", "快速打开文件", "查看当前分支历史", "打开命令行", "关闭输出标签", "恢复默认布局"], Entries("视图").Select(i => i.Header));
        Assert.Equal(["自定义快捷键", "关于 RepoNook"], Entries("帮助").Select(i => i.Header));
        Assert.All(Entries("仓库"), item => Assert.False(item.IsEnabled));
        await a.Run("remote", "add", "origin", b.Root);
        await a.Run("branch", "topic/dev");
        var remote = Directory.CreateDirectory(Path.Combine(a.Root, ".git", "refs", "remotes", "origin", "group"));
        var head = await a.Head();
        for (var i = 0; i < 1350; i++) File.WriteAllText(Path.Combine(remote.FullName, "ref" + i.ToString("D4")), head + "\n");
        await vm.Load(a.Root);
        w.UpdateLayout();
        Assert.True(Entries("仓库")[0].IsEnabled);
        var explorer = w.FindControl<ListBox>("Explorer")!;
        var search = w.FindControl<TextBox>("BranchSearch")!;
        Button? FindButton(string label) => explorer.GetVisualDescendants().OfType<Button>().FirstOrDefault(button =>
            Avalonia.Automation.AutomationProperties.GetName(button) == label);
        Assert.NotNull(FindButton("本地分支 topic/dev"));
        Invoke(FindButton("远程分支 1350")!);
        await WaitFor(() => explorer.ItemCount > 1350, "virtualized remote tree");
        await WaitFor(() => FindButton("远程分支 1351") != null, "local ls-remote");
        await ScrollBothWays(w, explorer);
        search.Text = "origin/second";
        await WaitFor(() => FindButton("远程分支 origin/second") != null, "unfetched branch visible");
        Assert.NotNull(FindButton("分支组 origin"));
        Assert.False(FindButton("分支组 origin")!.IsEnabled);
        Assert.Contains(explorer.GetVisualDescendants().OfType<TextBlock>(), block => block.Text == "尚未获取");
        Assert.Empty(await a.Run("for-each-ref", "--format=%(refname)", "refs/remotes/origin/second"));
        await vm.Load(b.Root);
        w.UpdateLayout();
        Assert.Equal("", search.Text);
        Assert.NotNull(FindButton("本地分支 second"));
        Assert.Null(FindButton("远程分支 origin/second"));
        Assert.Contains(explorer.GetVisualDescendants().OfType<TextBlock>(), block => block.Text == "尚未配置远程仓库。");
    });
    [Fact]
    public Task MissingRecentAndUnsavedDocumentsKeepActiveWorkUntilConfirmed() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(b.Root);
        await vm.Load(a.Root);
        var recent = w.FindControl<StackPanel>("RepositoryItems")!;
        var path = Path.Combine(b.Root, "missing");
        vm.Preferences.Recent.Insert(0, new(path, "missing", DateTimeOffset.Now));
        void Choose(string repo)
        {
            Click(w, "RepoSelect");
            var item = recent.Children.OfType<Grid>().Select(g => (Button)g.Children[0]).First(btn => Equals(ToolTip.GetTip(btn), repo));
            Invoke(item);
        }
        Choose(path);
        var errors = w.FindControl<StackPanel>("Errors")!;
        await WaitFor(() => !vm.Loading && errors.Children.Count == 1, "error notification");
        w.UpdateLayout();
        Assert.Empty(w.OwnedWindows);
        Assert.Equal(a.Root, vm.Root);
        Assert.Equal(vm.State.Head, Assert.Single(vm.Rows).Commit.Hash);
        Invoke(errors.GetVisualDescendants().OfType<Button>().Single(btn => Equals(ToolTip.GetTip(btn), "关闭错误")));
        Assert.Empty(errors.Children);
        Click(w, "DirectoryTab");
        var list = w.FindControl<ListBox>("FileList")!;
        await WaitFor(() => list.ItemCount > 200, "directory");
        w.UpdateLayout();
        Invoke(list.GetVisualDescendants().OfType<Button>().Single(btn => Equals(ToolTip.GetTip(btn), "first-001.txt")));
        var docs = w.FindControl<Grid>("Documents")!;
        await WaitFor(() => docs.Children.Count == 2 && InDocument<AvaloniaEdit.TextEditor>(w).Any(t => !t.IsReadOnly), "file opened");
        var editor = docs.GetVisualDescendants().OfType<AvaloniaEdit.TextEditor>().Single();
        editor.Text = "saved on exit";
        Choose(b.Root);
        await WaitFor(() => w.OwnedWindows.Any(), "switch guard");
        var dialog = w.OwnedWindows.Single();
        Assert.Equal("放弃未保存的编辑", dialog.Title);
        dialog.UpdateLayout();
        Assert.Contains(dialog.GetVisualDescendants().OfType<TextBlock>(), x => x.Text == "文件 · first-001.txt");
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(t => t.Content as string == "取消"));
        await WaitFor(() => !w.OwnedWindows.Any(), "cancel switch");
        Assert.Equal(a.Root, vm.Root);
        Assert.Equal("saved on exit", editor.Text);
        w.Close();
        await WaitFor(() => w.OwnedWindows.Any(), "exit guard");
        dialog = w.OwnedWindows.Single();
        Assert.Equal("关闭 RepoNook", dialog.Title);
        dialog.UpdateLayout();
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(t => t.Content as string == "保存并关闭"));
        await WaitFor(() => !w.IsVisible, "saved and closed");
        Assert.Equal("saved on exit", File.ReadAllText(a.LocalPath("first-001.txt")));
    });
    [Fact]
    public Task ShortcutDialogCapturesConflictsSavesAndConfirmsDiscard() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var help = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "帮助"));
        async Task<Window> Show()
        {
            help.Items.OfType<MenuItem>().First().RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            await WaitFor(() => w.OwnedWindows.Any(), "shortcuts");
            var dialog = w.OwnedWindows.Single();
            dialog.UpdateLayout();
            Assert.Equal("快捷键", dialog.Title);
            return dialog;
        }
        Button OpenKey(Window d) => d.GetVisualDescendants().OfType<Button>().Single(b =>
            Avalonia.Automation.AutomationProperties.GetName(b) == "修改打开仓库快捷键");
        var dialog = await Show();
        var open = OpenKey(dialog);
        Assert.Equal("Ctrl / Cmd + O", open.Content);
        Invoke(open);
        Assert.Equal("按下新组合", open.Content);
        void Send(Key key, KeyModifiers mods) => open.RaiseEvent(new KeyEventArgs
            { Key = key, KeyModifiers = mods, Source = open, RoutedEvent = InputElement.KeyDownEvent });
        Send(Key.P, KeyModifiers.Control);
        Assert.Contains(dialog.GetVisualDescendants().OfType<TextBlock>(), x => x.Text == "此组合已用于「快速打开文件」。");
        Send(Key.O, KeyModifiers.Alt);
        Assert.Equal("Alt + O", open.Content);
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(b => Equals(b.Content, "确定")));
        await WaitFor(() => !w.OwnedWindows.Any() && vm.Preferences.Shortcuts.GetValueOrDefault("openRepository") == "Alt+O", "saved key");
        dialog = await Show();
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(b => Equals(b.Content, "重置")));
        dialog.Close();
        await WaitFor(() => w.OwnedWindows.Any(d => d.Title == "放弃快捷键更改？"), "discard changes");
        dialog = w.OwnedWindows.Single();
        dialog.UpdateLayout();
        Invoke(dialog.GetVisualDescendants().OfType<Button>().Single(b => Equals(b.Content, "确定放弃")));
        await WaitFor(() => !w.OwnedWindows.Any(), "discarded");
        Assert.Equal("Alt+O", vm.Preferences.Shortcuts["openRepository"]);
    });
}
