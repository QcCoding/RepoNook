using Avalonia.Controls;
using RepoNook.Core.Models;

namespace RepoNook.Desktop.Tests;

public sealed partial class WorkbenchTests
{
    [Fact]
    public Task OpeningAlwaysReplacesHistoryAndRefreshFollowsCheckout() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        var switching = vm.Load(b.Root);
        vm.InvalidateHistory();
        await switching;
        var history = w.FindControl<ListBox>("History")!;
        Assert.Equal("second", Assert.Single(vm.Rows).Commit.Subject);
        Assert.Equal(0, history.SelectedIndex);

        await vm.Browse(new(Revision: "refs/heads/second"));
        await b.Run("switch", "-c", "topic");
        await b.Run("commit", "--allow-empty", "-m", "topic commit");
        await vm.Load(b.Root, opening: false);
        Assert.Equal("topic", vm.Scope);
        Assert.Equal("topic commit", vm.Rows[0].Commit.Subject);

        await vm.Browse(new(Revision: "refs/heads/second"));
        await b.Run("switch", "-c", "third");
        await vm.Load(b.Root, opening: false);
        Assert.Equal("second", vm.Scope);
        Assert.Equal("second", Assert.Single(vm.Rows).Commit.Subject);
        await b.Run("branch", "-d", "second");
        await vm.Load(b.Root, opening: false);
        Assert.Equal("third", vm.Scope);
    });

    [Fact]
    public Task SearchSurvivesConcurrentRefreshAndRunningGitTask() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        var search = w.FindControl<TextBox>("Search")!;
        await vm.Execute("test", async () =>
        {
            search.Text = "absent";
            await Task.Delay(320);
            await vm.Load(a.Root, opening: false);
        });
        await WaitFor(() => vm.EmptyHistory && vm.Filter.Query == search.Text, "search during operation");
        var request = vm.Browse(new(Query: "first"));
        await vm.Load(a.Root, opening: false);
        await request;
        Assert.Equal("first", Assert.Single(vm.Rows).Commit.Subject);
        Assert.Equal("first", vm.Filter.Query);
        await vm.Load(b.Root);
        Assert.Equal("", search.Text);
        Assert.Equal("second", Assert.Single(vm.Rows).Commit.Subject);
    });

    [Fact]
    public Task RefreshKeepsLoadedPagesAndSelectionAndReportsStaleHistory() => InWindow(async (w, vm, a, _) =>
    {
        var start = new System.Diagnostics.ProcessStartInfo("git")
        {
            WorkingDirectory = a.Root, UseShellExecute = false, RedirectStandardInput = true,
            StandardInputEncoding = new System.Text.UTF8Encoding(false),
            ArgumentList = { "fast-import", "--quiet" }
        };
        using var import = System.Diagnostics.Process.Start(start)!;
        for (int i = 0; i < 205; i++)
        {
            var label = $"page {i}";
            await import.StandardInput.WriteAsync("commit refs/heads/many\n" +
                $"committer Test <test@example.invalid> {1704067200 + i} -0800\n" +
                $"data {label.Length}\n{label}\n\n");
        }
        import.StandardInput.Close();
        await import.WaitForExitAsync();
        Assert.Equal(0, import.ExitCode);

        await a.Run("tag", "saved", "many");
        await vm.Load(a.Root);
        Assert.True(await vm.Browse(new(Revision: "refs/tags/saved")));
        Assert.True(await vm.Browse(vm.Filter, more: true));
        var history = w.FindControl<ListBox>("History")!;
        Assert.Equal(200, history.ItemCount);
        history.SelectedIndex = 146;
        var selected = Assert.IsType<GraphRow>(history.SelectedItem).Commit.Hash;
        await vm.Load(a.Root, opening: false);
        Assert.True(vm.HasMore);
        Assert.Equal(200, history.ItemCount);
        Assert.Equal(selected, Assert.IsType<GraphRow>(history.SelectedItem).Commit.Hash);
        await a.Run("tag", "-d", "saved");
        await vm.Load(a.Root, opening: false);
        Assert.Equal(200, history.ItemCount);
        Assert.EndsWith("，当前保留上次读取的历史。", w.FindControl<TextBlock>("HistoryNotice")!.Text);
        Assert.True(await vm.Browse(new()));
        Assert.False(w.FindControl<TextBlock>("HistoryNotice")!.IsVisible);
    });
}
