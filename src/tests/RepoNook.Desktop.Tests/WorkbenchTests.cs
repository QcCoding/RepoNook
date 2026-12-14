using Avalonia;
using Avalonia.Controls;
using Avalonia.Headless;
using Avalonia.Interactivity;
using Avalonia.VisualTree;
using RepoNook.Core.Models;
using RepoNook.Desktop.Views;
using RepoNook.Desktop.ViewModels;
using RepoNook.Git;
using RepoNook.Platform.Storage;

namespace RepoNook.Desktop.Tests;

public sealed class TestApp
{
    public static AppBuilder BuildAvaloniaApp() => AppBuilder.Configure<App>()
        .UseSkia().UseHeadless(new AvaloniaHeadlessPlatformOptions { UseHeadlessDrawing = false });
}

public sealed partial class WorkbenchTests
{
    [Fact]
    public async Task RendersWelcomeAndRepositoryAndRestoresLayout()
    {
        var folder = Directory.CreateTempSubdirectory("RepoNook-View-");
        try
        {
            var git = new GitClient(folder.FullName);
            await git.Run("init", "-b", "main");
            await File.WriteAllTextAsync(Path.Combine(folder.FullName, "hello.txt"), "你好\n");
            await using var test = HeadlessUnitTestSession.StartNew(typeof(TestApp));
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
            await test.Dispatch(async () =>
            {
                var window = new MainWindow(["--smoke-test"]);
                window.Show();
                var vm = Assert.IsType<WorkbenchViewModel>(window.DataContext);
                async Task Wait(Func<bool> ready)
                {
                    for (int count = 0; count < 150 && !ready(); count++) await Task.Delay(20);
                    Assert.True(ready());
                }
                await Wait(() => vm.GitVersion != "");
                Assert.False(window.FindControl<Grid>("Workspace")!.IsVisible);
                Assert.True(window.FindControl<Button>("OpenRepo")!.IsVisible);
                await vm.Load(folder.FullName);
                Assert.Equal("main", vm.Branch);
                Assert.True(window.FindControl<Grid>("Workspace")!.IsVisible);
                Assert.True(Assert.Single(vm.State.Files).Untracked);
                void Click(string id) => window.FindControl<Button>(id)!.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Click("LeftButton");
                Assert.False(window.FindControl<Grid>("LeftPanel")!.IsVisible);
                Click("LeftButton");
                Assert.True(window.FindControl<Grid>("LeftPanel")!.IsVisible);
                Click("DirectoryTab");
                var files = window.FindControl<ListBox>("FileList")!;
                await Wait(() => files.ItemCount == 1);
                Assert.Equal("hello.txt", Assert.IsType<PathRow>(files.Items[0]).Path);
                Click("ChangesTab");
                var changes = window.FindControl<Grid>("ChangeGroups")!.GetVisualDescendants().OfType<ListBox>()
                    .Single(list => list.ItemCount > 0);
                window.UpdateLayout();
                var change = changes.Items.OfType<PathRow>().Single(item => item.Path == "hello.txt" && !item.Folder);
                var fileButton = changes.ContainerFromItem(change)!.GetVisualDescendants().OfType<Button>()
                    .Single(b => Equals(ToolTip.GetTip(b), "hello.txt"));
                fileButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                await Wait(() => window.FindControl<Grid>("Documents")!.GetVisualDescendants().OfType<AvaloniaEdit.TextEditor>().Any(x => !x.IsReadOnly));
                Assert.False(window.FindControl<Grid>("HistoryPage")!.IsVisible);
                var documents = window.FindControl<Grid>("Documents")!;
                var editor = documents.GetVisualDescendants().OfType<AvaloniaEdit.TextEditor>().Single(x => !x.IsReadOnly);
                Assert.Equal("你好\n", editor.Text);
                editor.Text = "未保存的草稿\r\n";
                Click("HistoryTab");
                Assert.True(window.FindControl<Grid>("HistoryPage")!.IsVisible);
                await vm.Load(folder.FullName);
                Assert.Equal("未保存的草稿\r\n", editor.Text);
                Assert.Equal("你好\n", await File.ReadAllTextAsync(Path.Combine(folder.FullName, "hello.txt")));
                var top = window.FindControl<StackPanel>("TabHeaders")!;
                var doc = top.GetVisualDescendants().OfType<Button>().First(b => b.Content is string s && s.Contains("hello.txt"));
                doc.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                var save = window.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().SelectMany(item => item.Items.OfType<MenuItem>())
                    .Single(item => Equals(item.Header, "保存当前文件"));
                save.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
                await Wait(() => File.ReadAllText(Path.Combine(folder.FullName, "hello.txt")) == "未保存的草稿\n" && !vm.Busy);
                await Task.Delay(200);
                Click("ThemeSwitch");
                Assert.Equal("light", vm.Preferences.Theme);
                window.Close();
                return true;
            }, timeout.Token);
        }
        finally
        {
            foreach (var f in folder.EnumerateFiles("*", SearchOption.AllDirectories)) if (f.IsReadOnly) f.IsReadOnly = false;
            folder.Delete(true);
        }
    }

    [Fact]
    public void GraphSplitsAndJoinsMerge()
    {
        Revision R(string hash, params string[] parents) => new(hash, parents, "", "", "", "", "");
        var graph = GraphRow.Build([R("M", "A", "B"), R("A", "C"), R("B", "C"), R("C")]);
        Assert.Equal(2, graph[0].Edges.Count(e => !e.Top));
        Assert.NotEqual(graph[1].Lane, graph[2].Lane);
        Assert.DoesNotContain(graph[^1].Edges, e => !e.Top);
    }
}
