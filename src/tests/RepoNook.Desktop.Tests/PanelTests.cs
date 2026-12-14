using Avalonia;
using Avalonia.Controls;
using Avalonia.Headless;
using Avalonia.Input;
using Avalonia.Interactivity;
using AvaloniaEdit;

namespace RepoNook.Desktop.Tests;

public sealed partial class WorkbenchTests
{
    [Fact]
    public Task RepositoryFormsKeepInputsOnFailureAndOpenNewRoots() => InWindow(async (w, vm, a, b) =>
    {
        var parent = Directory.GetParent(a.Root)!;
        var clonePath = Path.Combine(parent.FullName, "clone with spaces");
        var initPath = parent.CreateSubdirectory("新仓库").FullName;
        File.WriteAllText(Path.Combine(initPath, "keep.txt"), "still here");
        Click(w, "CloneRepo");
        await WaitFor(() => w.OwnedWindows.Any(), "clone dialog");
        var dialog = w.OwnedWindows.Single();
        Assert.Equal("克隆远程仓库", dialog.Title);
        TextBox Field(string label) => Elements<TextBox>(dialog).Single(t => Avalonia.Automation.AutomationProperties.GetName(t) == label);
        Field("远程地址").Text = a.Root;
        Field("仓库目录").Text = b.Root;
        Invoke(ActionIn(dialog, "确定克隆"));
        await WaitFor(() => !vm.Locked && Elements<TextBlock>(dialog).Any(t => t.Text?.Contains("not an empty directory") == true), "failed clone");
        Assert.False(vm.Open);
        Assert.Equal(a.Root, Field("远程地址").Text);
        Assert.Equal(b.Root, Field("仓库目录").Text);
        Field("仓库目录").Text = clonePath;
        Invoke(ActionIn(dialog, "确定克隆"));
        await WaitFor(() => !vm.Locked && vm.Root == clonePath && !w.OwnedWindows.Any(), "clone opened");
        Assert.Equal("first", Assert.Single(vm.Rows).Commit.Subject);

        dialog = await OpenManagement(w, "新建并切换分支");
        Field("分支名称").Text = "first";
        Invoke(ActionIn(dialog, "确定新建"));
        await WaitFor(() => !vm.Locked && Elements<TextBlock>(dialog).Any(t => t.Text?.Contains("already exists") == true), "branch conflict");
        Assert.Equal("first", Field("分支名称").Text);
        Field("分支名称").Text = "feature/local";
        Invoke(ActionIn(dialog, "确定新建"));
        await WaitFor(() => !vm.Locked && vm.Branch == "feature/local" && !w.OwnedWindows.Any(), "new branch");
        Assert.Equal("feature/local", vm.Scope);

        var menu = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "文件"));
        menu.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "初始化仓库")).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await WaitFor(() => w.OwnedWindows.Any(), "init dialog");
        dialog = w.OwnedWindows.Single();
        Field("仓库目录").Text = initPath;
        Invoke(ActionIn(dialog, "确定初始化"));
        await WaitFor(() => !vm.Locked && vm.Root == initPath && !w.OwnedWindows.Any(), "initialized");
        Assert.Empty(vm.Rows);
        Assert.Equal("keep.txt", Assert.Single(vm.State.Files).Path);
        Assert.Equal("still here", File.ReadAllText(Path.Combine(initPath, "keep.txt")));
    });

    [Fact]
    public Task InvalidSettingsKeepDraftUntilCorrectedAndSaved() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var menu = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "文件"));
        menu.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "设置")).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await WaitFor(() => w.OwnedWindows.Any(), "settings");
        var dialog = w.OwnedWindows.Single();
        TextBox Field(string label) => Elements<TextBox>(dialog).Single(t => Avalonia.Automation.AutomationProperties.GetName(t) == label);
        Field("默认提交者姓名").Text = "  user name  ";
        Elements<ComboBox>(dialog).Single().SelectedIndex = 4;
        foreach (var (name, error) in new[] { ("Git 可执行文件", "请选择有效的Git 路径"), ("外部编辑器", "请选择有效的外部编辑器路径"),
            ("当前仓库编辑器", "请选择有效的仓库编辑器路径") })
        {
            Field(name).Text = "missing.exe";
            Invoke(ActionIn(dialog, "确定保存"));
            await WaitFor(() => Elements<TextBlock>(dialog).Any(t => t.IsVisible && t.Text == error), "invalid " + name);
            Assert.True(dialog.IsVisible);
            Assert.Equal("  user name  ", Field("默认提交者姓名").Text);
            Assert.Equal("", vm.Store.Settings.UserName);
            Field(name).Text = "";
        }
        Invoke(ActionIn(dialog, "确定保存"));
        await WaitFor(() => !w.OwnedWindows.Any(), "saved");
        Assert.Equal("user name", vm.Store.Settings.UserName);
        Assert.False(vm.Store.Settings.ProjectEditors.ContainsKey(a.Root));
        Assert.Equal(15, vm.Preferences.FontSize);
        Assert.Equal(15, w.FontSize);
    });

    [Fact]
    public Task OutputClearsOnlyAfterExplicitConfirmation() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var output = w.FindControl<TextBox>("Output")!;
        vm.Log("test log");
        var before = output.Text;
        Assert.Contains("test log", before);
        foreach (var action in new[] { "取消", "确定清空" })
        {
            Click(w, "ClearOutput");
            await WaitFor(() => w.OwnedWindows.Any(), "clear dialog");
            var dialog = w.OwnedWindows.Single();
            Assert.Equal("清空输出", dialog.Title);
            Assert.Contains(Elements<TextBlock>(dialog), t => t.Text == "清空当前会话的全部 Git 输出记录？清空后无法恢复。");
            Invoke(ActionIn(dialog, action));
            await WaitFor(() => !w.OwnedWindows.Any(), "close dialog");
            if (action == "取消") Assert.Equal(before, output.Text);
            else await WaitFor(() => string.IsNullOrEmpty(output.Text), "output cleared");
        }
        vm.Log("after");
        Assert.DoesNotContain("test log", output.Text);
        Assert.Contains("after", output.Text);
    });

    [Fact]
    public Task PanelKeysResetAndWindowFitKeepProjectSizesSeparate() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        w.UpdateLayout();
        var left = w.FindControl<GridSplitter>("LeftSplit")!;
        var right = w.FindControl<GridSplitter>("RightSplit")!;
        var bottom = w.FindControl<GridSplitter>("BottomSplit")!;
        Press(left, Key.Right);
        Press(right, Key.Left);
        Press(bottom, Key.Down);
        Assert.Equal(242, vm.Layout.LeftWidth);
        Assert.Equal(370, vm.Layout.RightWidth);
        Assert.Equal(200, vm.Layout.OutputHeight);
        w.UpdateLayout();
        var point = left.TranslatePoint(new Point(1, 50), w)!.Value;
        for (int i = 0; i < 2; i++)
        {
            w.MouseDown(point, MouseButton.Left);
            w.MouseUp(point, MouseButton.Left);
        }
        await WaitFor(() => vm.Layout.LeftWidth == 232, "restore default width");
        vm.Layout.LeftWidth = 360;
        vm.Layout.RightWidth = 560;
        vm.Layout.OutputHeight = 500;
        w.Width = 1050;
        w.Height = 680;
        await WaitFor(() => w.Bounds.Width == 1050 && w.Bounds.Height == 680, "window size");
        w.UpdateLayout();
        Assert.True(w.FindControl<Grid>("Center")!.Bounds.Width >= 540);
        Assert.True(w.FindControl<Grid>("BottomPanel")!.Bounds.Height <= 170);
        await vm.Load(b.Root);
        Assert.Equal(232, vm.Layout.LeftWidth);
        await vm.Load(a.Root);
        Assert.Equal(360, vm.Layout.LeftWidth);
        Assert.Equal(560, vm.Layout.RightWidth);
        Assert.Equal(500, vm.Layout.OutputHeight);
    });

    [Fact]
    public Task PaletteFiltersWrapsAndOpensQuickPickerWithoutIgnoredFiles() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var menu = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "视图"));
        menu.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "命令面板")).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await WaitFor(() => w.OwnedWindows.Any(), "command palette");
        var dialog = w.OwnedWindows.Single();
        var filter = Elements<TextBox>(dialog).Single();
        string? Selected() => ToolTip.GetTip(Elements<Button>(dialog).Single(b => b.Classes.Contains("selected"))) as string;
        Assert.Equal("打开仓库", Selected());
        Press(filter, Key.Up);
        Assert.Equal("本地标签", Selected());
        Press(filter, Key.Down);
        Assert.Equal("打开仓库", Selected());
        filter.Text = "快件";
        Assert.Equal("快速打开文件", Selected());
        Press(filter, Key.Enter);
        await WaitFor(() => w.OwnedWindows.Any(d => d.Title == "快速打开文件"), "file picker");
        dialog = w.OwnedWindows.Single();
        filter = Elements<TextBox>(dialog).Single();
        await WaitFor(() => Elements<Button>(dialog).Count(b => b.Classes.Contains("section")) == 100, "file limit");
        filter.Text = "cache.txt";
        Assert.Contains(Elements<TextBlock>(dialog), t => t.Text == "没有匹配结果" && t.IsVisible);
        filter.Text = "子目录\\NESTED";
        Assert.Equal("子目录/nested.txt", Selected());
        Press(filter, Key.Enter);
        await WaitFor(() => InDocument<TextEditor>(w).Any(t => t.Text == "first"), "selected document");
    });
}
