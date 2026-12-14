using Avalonia;
using Avalonia.Automation;
using Avalonia.Headless;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.VisualTree;
using AvaloniaEdit;
using RepoNook.Desktop.Views;

namespace RepoNook.Desktop.Tests;

public sealed partial class WorkbenchTests
{
    private static IEnumerable<T> InDocument<T>(MainWindow w) where T : Control
    {
        w.UpdateLayout();
        return w.FindControl<Grid>("Documents")!.GetVisualDescendants().OfType<T>().Where(item => item.IsEffectivelyVisible);
    }
    private static Button DocumentButton(MainWindow w, string caption) =>
        InDocument<Button>(w).Single(b => Equals(b.Content, caption) || b.Content is StackPanel sp &&
            sp.Children.OfType<TextBlock>().Any(t => t.Text == caption));
    private static async Task OpenChange(MainWindow w, string file)
    {
        Button? Find()
        {
            w.UpdateLayout();
            return w.FindControl<Grid>("ChangeGroups")!.GetVisualDescendants().OfType<Button>()
                .FirstOrDefault(b => Equals(ToolTip.GetTip(b), file) && b.IsEffectivelyVisible);
        }
        await WaitFor(() => Find() != null, "change row " + file);
        Invoke(Find()!);
    }

    private static void RightClick(MainWindow window, Control control)
    {
        window.UpdateLayout();
        var location = control.TranslatePoint(new Point(control.Bounds.Width / 2, control.Bounds.Height / 2), window)!.Value;
        window.MouseMove(location);
        window.MouseDown(location, MouseButton.Right);
        window.MouseUp(location, MouseButton.Right);
    }

    [Fact]
    public Task ReopeningDirtyTabSelectsThenConfirmsAndPreservesPin() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        const string file = "first-000.txt";
        await OpenChange(w, file);
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), "diff");
        var editor = InDocument<TextEditor>(w).Single(t => !t.IsReadOnly);
        editor.Text = "draft\n";
        var header = Elements<Button>(w).Single(b => Equals(ToolTip.GetTip(b), "工作区 · " + file));
        RightClick(w, header);
        await WaitFor(() => header.ContextMenu!.IsOpen, "tab menu");
        header.ContextMenu!.Items.OfType<MenuItem>().Single(t => Equals(t.Header, "固定标签"))
            .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        header.ContextMenu.Close();
        Click(w, "HistoryTab");
        await OpenChange(w, file);
        Assert.Empty(w.OwnedWindows);
        Assert.Equal("draft\n", InDocument<TextEditor>(w).Single(t => !t.IsReadOnly).Text);
        foreach (var action in new[] { "取消", "确定放弃" })
        {
            await OpenChange(w, file);
            await WaitFor(() => w.OwnedWindows.Any(), "unsaved prompt");
            var popup = w.OwnedWindows.Single();
            Assert.Equal("放弃未保存的编辑", popup.Title);
            Invoke(ActionIn(popup, action));
            await WaitFor(() => !w.OwnedWindows.Any(), "prompt closed");
            if (action == "取消") Assert.Equal("draft\n", editor.Text);
        }
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly && t.Text == "first\nedit\n"), "restored from disk");
        Assert.Equal(2, w.FindControl<StackPanel>("TabHeaders")!.Children.Count);
        Assert.DoesNotContain(Elements<Button>(w), b => AutomationProperties.GetName(b) == "关闭差异标签" && b.IsEffectivelyVisible);
    });

    [Fact]
    public Task DragTabsAndCloseUnpinnedSelectsTheSameIndexAmongSurvivors() => InWindow(async (w, vm, a, _) =>
    {
        w.Width = 1800;
        await vm.Load(a.Root);
        var headers = w.FindControl<StackPanel>("TabHeaders")!;
        var tabs = new List<Button>();
        for (int i = 0; i < 4; ++i)
        {
            var name = $"first-{i:000}.txt";
            await OpenChange(w, name);
            await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), name);
            tabs.Add(Elements<Button>(w).Single(b => Equals(ToolTip.GetTip(b), "工作区 · " + name)));
        }
        int[] Order() => headers.Children.Skip(1).Select(h => tabs.FindIndex(b => h.IsVisualAncestorOf(b))).ToArray();
        void Drag(int source, int dest)
        {
            w.UpdateLayout();
            Point Center(Button b) => b.TranslatePoint(new Point(b.Bounds.Width / 2, b.Bounds.Height / 2), w)!.Value;
            var start = Center(tabs[source]);
            var end = Center(tabs[dest]);
            w.MouseMove(start);
            w.MouseDown(start, MouseButton.Left);
            w.MouseMove(end);
            w.MouseUp(end, MouseButton.Left);
            w.UpdateLayout();
        }
        async Task Menu(int index, string caption)
        {
            var tab = tabs[index];
            RightClick(w, tab);
            await WaitFor(() => tab.ContextMenu!.IsOpen, caption);
            tab.ContextMenu!.Items.OfType<MenuItem>().Single(t => Equals(t.Header, caption))
                .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
            tab.ContextMenu.Close();
        }
        Drag(0, 2);
        Assert.Equal([1, 2, 0, 3], Order());
        Drag(0, 1);
        Assert.Equal([0, 1, 2, 3], Order());
        await Menu(2, "固定标签");
        await Menu(3, "固定标签");
        Invoke(tabs[1]);
        await Menu(1, "关闭未固定标签");
        Assert.Equal([2, 3], Order());
        Assert.Contains("selected", tabs[3].Classes);
    });

    [Fact]
    public Task StashLineHistoryUsesEachFilesOwnCommitAndOpensTheUntrackedLine() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "新增 [1].txt";
        await a.Run("restore", "--worktree", "--", ".");
        File.WriteAllText(a.LocalPath("first-002.txt"), "tracked edit\n");
        File.WriteAllText(a.LocalPath(file), "new file\nuntracked edit\n");
        await a.Stash("multi-file");
        Assert.False(File.Exists(a.LocalPath(file)));
        var hash = await a.Run("rev-parse", "stash@{0}");
        var extra = await a.Run("rev-parse", "stash@{0}^3");
        await vm.Load(a.Root);
        var stash = Assert.Single(vm.State.Stashes);
        Invoke(Elements<Button>(w).Single(b => AutomationProperties.GetName(b) == stash.Description + " " + stash.Name));
        await WaitFor(() => InDocument<TextEditor>(w).Count() == 2, "stash review");
        var editor = InDocument<TextEditor>(w).Single(t => t.Text.Contains("untracked edit"));
        async Task Inspect(string text, string path, int line, string commit)
        {
            editor.CaretOffset = editor.Text.IndexOf(text, StringComparison.Ordinal);
            w.UpdateLayout();
            var button = InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == $"第 {line} 行提交历史");
            Invoke(button);
            await WaitFor(() => InDocument<Button>(w).Any(b => Equals(b.Content, "查看此次变更")), text);
            var origin = (await a.Annotations(path, revision: commit))[line - 1];
            Assert.Equal(commit, origin.Hash);
            Assert.Equal($"{origin.DisplayDate} · {origin.Author} · {origin.Summary}", ToolTip.GetTip(button));
            // Git may omit the patch for the merge itself. The original viewer skips records with no patch.
            var entries = await a.LineHistory(origin);
            Assert.NotEmpty(entries.Entries);
            Assert.Equal(path, entries.Entries[0].Path);
            Assert.Contains(InDocument<Button>(w), b => Equals(b.Content, entries.Entries[0].Commit.Short));
        }
        await Inspect("tracked edit", "first-002.txt", 1, hash);
        Invoke(InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == "关闭行历史"));
        await Inspect("untracked edit", file, 2, extra);
        Invoke(DocumentButton(w, "查看此次变更"));
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => t.SelectedText.Contains("untracked edit")), "open historical line");
        Assert.Equal(extra, ToolTip.GetTip(w.FindControl<TextBlock>("CommitMeta")!));
        Assert.False(File.Exists(a.LocalPath(file)));
        Assert.Equal(hash, await a.Run("rev-parse", "stash@{0}"));
    });

    [Fact]
    public Task CompareFileReviewOpensLineHistoryThenClosesBackToHistory() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "first-000.txt";
        await a.Run("commit", "-m", "second version", "--", file);
        await vm.Load(a.Root);
        await vm.Browse(new(Path: file, Follow: true));
        var history = w.FindControl<ListBox>("History")!;
        w.UpdateLayout();
        RightClick(w, history.ContainerFromIndex(0)!);
        await WaitFor(() => history.ContextMenu!.IsOpen, "commit menu");
        var menu = history.ContextMenu!.Items.OfType<MenuItem>().ToArray();
        Assert.Equal(["查看提交详情", "比较", "比较提交"], menu.Select(m => m.Header));
        menu[1].RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        history.ContextMenu.Close();
        await WaitFor(() => w.OwnedWindows.Any(), "compare dialog");
        var dialog = w.OwnedWindows.Single();
        Assert.Equal("比较文件版本", dialog.Title);
        Invoke(ActionIn(dialog, "确定比较"));
        var title = $"比较 {file} · {vm.Rows[1].Commit.Short} → {vm.Rows[0].Commit.Short}";
        await WaitFor(() => InDocument<TextEditor>(w).Count() == 2, "read-only comparison");
        Assert.All(InDocument<TextEditor>(w), editor => Assert.True(editor.IsReadOnly));
        Assert.Contains(InDocument<TextBlock>(w), t => t.Text == file);
        Assert.Contains(Elements<Button>(w), b => Equals(ToolTip.GetTip(b), title));
        Assert.Contains("已比较提交", w.FindControl<TextBox>("Output")!.Text);
        Invoke(InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == "第 1 行提交历史"));
        await WaitFor(() => InDocument<Button>(w).Any(b => Equals(b.Content, "查看此次变更")), "compare history");
        Invoke(InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == "关闭行历史"));
        await OpenChange(w, "first-001.txt");
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), "second editor");
        var headers = w.FindControl<StackPanel>("TabHeaders")!;
        Assert.Equal(3, headers.Children.Count);
        var review = headers.Children.Last().GetVisualDescendants().OfType<Button>().Single(b => Equals(ToolTip.GetTip(b), title));
        Invoke(review);
        Invoke(Elements<Button>(w).Single(b => AutomationProperties.GetName(b) == "关闭比较或储藏标签"));
        Assert.True(w.FindControl<Grid>("HistoryPage")!.IsVisible);
        Assert.Equal(2, headers.Children.Count);
    });

    [Fact]
    public Task DocumentRetainsLastReadOnFailureAndRecoversInTheSameTab() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        Click(w, "DirectoryTab");
        var list = w.FindControl<ListBox>("FileList")!;
        await WaitFor(() => list.ItemCount > 200, "directory");
        w.UpdateLayout();
        const string file = "first-001.txt";
        var button = list.GetVisualDescendants().OfType<Button>().Single(b => Equals(ToolTip.GetTip(b), file));
        var path = a.LocalPath(file);
        File.Delete(path);
        Invoke(button);
        await WaitFor(() => InDocument<TextBlock>(w).Any(t => t.Text?.Contains(path) == true), "error in tab");
        Assert.Empty(InDocument<TextEditor>(w));
        Assert.Empty(w.FindControl<StackPanel>("Errors")!.Children);
        void Refresh() => Invoke(Elements<Button>(w).Single(b => Equals(ToolTip.GetTip(b), "文件 · " + file)));
        File.WriteAllText(path, "recovered\n");
        Refresh();
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => t.Text == "recovered\n"), "file recovered");
        File.Delete(path);
        Refresh();
        await WaitFor(() => InDocument<TextBlock>(w).Any(t => t.Text?.EndsWith("，当前保留上次读取的内容。") == true), "last good read");
        Assert.Equal("recovered\n", InDocument<TextEditor>(w).Single().Text);
        File.WriteAllBytes(path, [1, 2, 0, 3]);
        Refresh();
        await WaitFor(() => InDocument<TextBlock>(w).Any(t => t.Text == "二进制或非 UTF-8 文件，无法显示为文本。"), "binary hint");
        Assert.Empty(InDocument<TextEditor>(w));
        Assert.Equal(2, w.FindControl<Grid>("Documents")!.Children.Count);
    });

    [Fact]
    public Task FailedDiffRefreshRetainsReadOnlyContentUntilTheNextSuccessfulRead() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "first-000.txt";
        await vm.Load(a.Root);
        await OpenChange(w, file);
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), "editable diff");
        var editor = InDocument<TextEditor>(w).Single(t => !t.IsReadOnly);
        var text = editor.Text;
        var view = editor.TextArea.TextView;
        var point = view.TranslatePoint(new Point(35, view.GetVisualTopByDocumentLine(2) + view.DefaultLineHeight * .5), w)!.Value;
        bool CanStage() => InDocument<Button>(w).Any(b => Equals(b.Content, "暂存") && b.IsEnabled);
        bool HasError() => InDocument<TextBlock>(w).Any(t => t.Text?.EndsWith("，当前保留上次读取的内容。") == true);
        void Refresh() => Invoke(Elements<Button>(w).Single(b => Equals(ToolTip.GetTip(b), "工作区 · " + file)));
        w.MouseMove(point);
        await WaitFor(CanStage, "hover enabled before error");
        using (File.Open(a.LocalPath(file), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            Refresh();
            await WaitFor(HasError, "last good patch after read failure");
            Assert.True(editor.IsReadOnly);
            Assert.Equal(text, editor.Text);
            w.MouseMove(point);
            Assert.False(CanStage());
        }
        Refresh();
        await WaitFor(() => !HasError() && !editor.IsReadOnly, "recovered same diff");
        w.MouseMove(point);
        await WaitFor(CanStage, "hover re-enabled");
        Assert.Equal("", await a.Run("diff", "--cached", "--", file));
    });

    [Fact]
    public Task DiffFoldsExpandForSearchAndHoverStagesOnlyTheSecondBlock() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "first-000.txt";
        var lines = Enumerable.Range(1, 41).Select(i => $"line {i}\n").ToArray();
        File.WriteAllText(a.LocalPath(file), string.Concat(lines));
        await a.Run("commit", "-m", "context", "--", file);
        lines[9] = "first change\n";
        lines[29] = "second change\n";
        File.WriteAllText(a.LocalPath(file), string.Concat(lines));
        await vm.Load(a.Root);
        await OpenChange(w, file);
        await WaitFor(() => InDocument<TextEditor>(w).Count() == 2, "split view");
        var editor = InDocument<TextEditor>(w).Single(t => t.IsReadOnly);
        var view = editor.TextArea.TextView;
        var rowHeight = view.DefaultLineHeight;
        double Top(int row) => view.GetVisualTopByDocumentLine(row);
        Point PointAt(int row) => view.TranslatePoint(new Point(35, Top(row) + rowHeight * .5 - editor.VerticalOffset), w)!.Value;
        Assert.True(Top(10) < rowHeight * 6, "first context collapsed");
        w.MouseDown(PointAt(1), MouseButton.Left);
        w.MouseUp(PointAt(1), MouseButton.Left);
        w.UpdateLayout();
        Assert.True(Top(10) > rowHeight * 8, "expanded first six rows");
        w.RaiseEvent(new KeyEventArgs { Key = Key.F, KeyModifiers = KeyModifiers.Control, Source = w, RoutedEvent = InputElement.KeyDownEvent });
        var find = InDocument<TextBox>(w).Single(b => AutomationProperties.GetName(b) == "查找文本");
        find.Text = "line 20";
        w.UpdateLayout();
        Assert.True(Top(30) > rowHeight * 28, "search opens all hidden lines");
        Assert.Contains(InDocument<TextBlock>(w), t => t.Text == "1 / 2");
        Press(find, Key.Escape);
        w.UpdateLayout();
        Assert.True(Top(30) < rowHeight * 20, "close search restores remaining folds");
        Assert.True(Top(10) > rowHeight * 8, "manually expanded section stays open");
        editor.ScrollToLine(30);
        w.UpdateLayout();
        w.MouseMove(PointAt(30));
        await WaitFor(() => InDocument<Button>(w).Any(b => AutomationProperties.GetName(b) == "暂存第 2 个变更块"), "hover second block");
        Invoke(InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == "暂存第 2 个变更块"));
        await WaitFor(() => !vm.Locked && vm.State.Files.Any(f => f.Path == file && f.Staged && f.Unstaged), "partial stage");
        var index = await a.Run("show", ":" + file);
        Assert.Contains("second change", index);
        Assert.DoesNotContain("first change", index);
        Assert.Contains("line 10", index);
        Assert.Contains("first change", File.ReadAllText(a.LocalPath(file)));
    });

    [Fact]
    public Task ConflictPreservesManualEditsAndRequiresBaseConfirmation() => InWindow(async (w, vm, a, _) =>
    {
        const string path = "first-000.txt";
        var root = a.LocalPath(path);
        string Content(string side) => $"top\n{side} 1\nline 3\nline 4\nline 5\nline 6\n{side} 2\nend\n";
        File.WriteAllText(root, Content("ancestor"));
        await a.Run("commit", "-am", "base");
        await a.Run("switch", "-c", "other");
        File.WriteAllText(root, Content("theirs"));
        await a.Run("commit", "-am", "other");
        await a.Run("switch", "first");
        File.WriteAllText(root, Content("ours"));
        await a.Run("commit", "-am", "ours");
        await Assert.ThrowsAsync<InvalidOperationException>(() => a.Run("merge", "other"));
        await vm.Load(a.Root);
        await OpenChange(w, path);
        await WaitFor(() => InDocument<CheckBox>(w).Any(b => Equals(b.Content, "仅显示冲突")), "merged editor");
        var editor = InDocument<TextEditor>(w).Single();
        Assert.Equal(Content("ancestor"), editor.Text);
        var labels = InDocument<ComboBox>(w).Single(b => AutomationProperties.GetName(b) == "合并编辑器布局");
        labels.SelectedIndex = 1;
        Assert.Equal("columns", vm.Preferences.ConflictLayout);
        Invoke(DocumentButton(w, "接受合并"));
        await WaitFor(() => w.OwnedWindows.Any(), "confirm ancestor");
        var dialog = w.OwnedWindows.Single();
        Assert.Equal("确认保留旧版本", dialog.Title);
        Invoke(ActionIn(dialog, "返回检查"));
        await WaitFor(() => !w.OwnedWindows.Any(), "back");
        CheckBox Choice(string name) => InDocument<CheckBox>(w).Single(c => AutomationProperties.GetName(c) == name);
        Choice("第 2 处采用当前").IsChecked = true;
        Choice("第 2 处采用传入").IsChecked = true;
        Assert.Contains("ours 2\ntheirs 2", editor.Text);
        editor.Document.Replace(editor.Text.IndexOf("ancestor 1", StringComparison.Ordinal), "ancestor 1".Length, "manual");
        Assert.False(Choice("第 1 处采用当前").IsEnabled);
        Invoke(DocumentButton(w, "全部采用传入"));
        var expected = Content("theirs").Replace("theirs 1", "manual");
        Assert.Equal(expected, editor.Text);
        Invoke(DocumentButton(w, "接受合并"));
        await WaitFor(() => !vm.Locked && !vm.State.Files.Any(f => f.Conflict), "staged resolution");
        Assert.Equal(expected, File.ReadAllText(root));
        Assert.Equal(expected.TrimEnd(), await a.Run("show", ":" + path));
        Assert.True(vm.State.Files.Single(f => f.Path == path).Staged);
    });

    [Fact]
    public Task StagedEditorSavesOnlyToDiskAndDifferentContentRemainsReadOnly() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "first-000.txt";
        await a.Stage([file]);
        var staged = await a.Run("show", ":" + file);
        await vm.Load(a.Root);
        await OpenChange(w, file);
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), "matching staged version");
        var right = InDocument<TextEditor>(w).Single(t => !t.IsReadOnly);
        Assert.DoesNotContain(InDocument<Button>(w), b => b.Content as string == "暂存");
        right.Text += "another edit\n";
        Assert.False(DocumentButton(w, "统一差异").IsEnabled);
        Assert.DoesNotContain(InDocument<Button>(w), b => Equals(b.Content, "保存"));
        var save = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().SelectMany(item => item.Items.OfType<MenuItem>())
            .Single(item => Equals(item.Header, "保存当前文件"));
        save.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await WaitFor(() => !vm.Locked && InDocument<Button>(w).Any(b => Equals(b.Content, "编辑工作区文件")), "disk differs");
        Assert.All(InDocument<TextEditor>(w), e => Assert.True(e.IsReadOnly));
        Assert.Equal(staged, await a.Run("show", ":" + file));
        Assert.EndsWith("another edit\n", File.ReadAllText(a.LocalPath(file)));
        Invoke(DocumentButton(w, "统一差异"));
        Assert.Contains(InDocument<TextBlock>(w), t => t.Text == "统一 · 只读");
        Assert.True(InDocument<CheckBox>(w).Single(c => Equals(c.Content, "自动换行")).IsChecked);
        Invoke(DocumentButton(w, "并排差异"));
        Invoke(DocumentButton(w, "编辑工作区文件"));
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => !t.IsReadOnly), "worktree open");
        Assert.EndsWith("another edit\n", InDocument<TextEditor>(w).Single().Text);
    });

    [Fact]
    public Task MarkdownSearchAndLineHistoryOperateOnSameDraft() => InWindow(async (w, vm, a, _) =>
    {
        const string file = "first-002.md";
        File.WriteAllText(a.LocalPath(file), "First heading\n\nfirst content\n");
        await a.Run("add", file);
        await a.Run("commit", "-m", "markdown");
        await vm.Load(a.Root);
        Click(w, "DirectoryTab");
        var list = w.FindControl<ListBox>("FileList")!;
        await WaitFor(() => list.ItemCount > 200, "files");
        w.UpdateLayout();
        Invoke(list.GetVisualDescendants().OfType<Button>().Single(btn => Equals(ToolTip.GetTip(btn), file)));
        await WaitFor(() => InDocument<TextEditor>(w).Any(), "markdown editor");
        var editor = InDocument<TextEditor>(w).Single();
        editor.Text += "draft\n";
        Invoke(DocumentButton(w, "预览"));
        Assert.Empty(InDocument<TextEditor>(w));
        Assert.Equal(2, w.FindControl<Grid>("Documents")!.Children.Count);
        w.RaiseEvent(new KeyEventArgs { Key = Key.F, KeyModifiers = KeyModifiers.Control, Source = w, RoutedEvent = InputElement.KeyDownEvent });
        var input = InDocument<TextBox>(w).Single(b => AutomationProperties.GetName(b) == "查找文本");
        input.Text = "FiRsT";
        bool Has(string text) => InDocument<TextBlock>(w).Any(t => t.Text == text);
        Assert.True(Has("1 / 2"));
        Press(input, Key.Enter);
        Assert.True(Has("2 / 2"));
        input.Text = "[missing]";
        Assert.True(Has("无匹配"));
        Press(input, Key.Escape);
        Assert.EndsWith("draft\n", editor.Text);
        editor.CaretOffset = 0;
        var info = InDocument<Button>(w).Single(b => AutomationProperties.GetName(b) == "第 1 行提交历史");
        Invoke(info);
        await WaitFor(() => InDocument<Button>(w).Any(b => Equals(b.Content, "查看此次变更")), "line history");
        var attribution = (await a.Annotations(file)).First();
        Assert.Matches(@"^\d\d/\d\d \d\d:\d\d$", attribution.DisplayDate);
        Assert.Equal($"{attribution.DisplayDate} · {attribution.Author} · markdown", ToolTip.GetTip(info));
        Assert.True(Has(attribution.DisplayDate));
        Invoke(DocumentButton(w, "查看此次变更"));
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => t.SelectedText.Contains("First heading")), "selected line");
        Assert.DoesNotContain(InDocument<Button>(w), b => Equals(b.Content, "统一差异"));
        Assert.DoesNotContain("draft", File.ReadAllText(a.LocalPath(file)));
        editor.Text = File.ReadAllText(a.LocalPath(file));
    });
}
