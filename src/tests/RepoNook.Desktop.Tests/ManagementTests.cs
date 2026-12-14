using Avalonia.Controls;
using Avalonia.Interactivity;
using Avalonia.VisualTree;
using RepoNook.Core.Models;
using RepoNook.Desktop.Views;

namespace RepoNook.Desktop.Tests;

public sealed partial class WorkbenchTests
{
    private static async Task<Window> OpenManagement(MainWindow w, string menuName)
    {
        var menu = w.FindControl<Menu>("MainMenu")!.Items.OfType<MenuItem>().Single(m => Equals(m.Header, "仓库"));
        menu.Items.OfType<MenuItem>().Single(m => Equals(m.Header, menuName)).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await WaitFor(() => w.OwnedWindows.Any(), menuName);
        var dialog = w.OwnedWindows.Single();
        dialog.UpdateLayout();
        return dialog;
    }

    private static IEnumerable<T> Elements<T>(Window dialog) where T : Control
    {
        dialog.UpdateLayout();
        return dialog.GetVisualDescendants().OfType<T>();
    }
    private static Button ActionIn(Window dialog, string text) =>
        Elements<Button>(dialog).Single(b => Equals(b.Content, text));

    [Fact]
    public Task ReflogShowsFilesAndCreatesBranchWithoutSwitching() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var dialog = await OpenManagement(w, "Reflog 恢复");
        var list = Elements<ListBox>(dialog).Single();
        await WaitFor(() => list.ItemCount > 0, "HEAD");
        Assert.False(ActionIn(dialog, "下一页").IsEnabled);
        Assert.False(ActionIn(dialog, "上一页").IsEnabled);
        Elements<ComboBox>(dialog).Single().SelectedIndex = 1;
        await WaitFor(() => list.ItemCount > 0, "first");
        list.SelectedIndex = 0;
        await WaitFor(() => Elements<ListBox>(dialog).Any(b => b.ItemCount == 242), "file preview");
        Assert.False(ActionIn(dialog, "创建恢复分支").IsEnabled);
        Elements<TextBox>(dialog).Single(t => Avalonia.Automation.AutomationProperties.GetName(t) == "恢复分支名称").Text = "recovered";
        Assert.True(ActionIn(dialog, "创建恢复分支").IsEnabled);
        Invoke(ActionIn(dialog, "创建恢复分支"));
        await WaitFor(() => !dialog.IsVisible && !vm.Locked, "recovered");
        Assert.Equal("first", await a.Current());
        Assert.Equal(await a.Head(), await a.Resolve("refs/heads/recovered"));
    });

    [Fact]
    public Task LocalTagsFilterInspectConfirmAndOpenHistory() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var dialog = await OpenManagement(w, "本地标签");
        var list = Elements<ListBox>(dialog).Single();
        await WaitFor(() => Elements<TextBlock>(dialog).Any(t => t.Text == "此仓库没有本地标签。"), "empty");
        Invoke(ActionIn(dialog, "在当前 HEAD 新建标签"));
        var fields = Elements<TextBox>(dialog).ToArray();
        fields[1].Text = "release";
        fields[2].Text = "第一版";
        Invoke(ActionIn(dialog, "确定新建"));
        await WaitFor(() => list.ItemCount == 1, "tag created");
        fields[0].Text = "none";
        Assert.Equal(0, list.ItemCount);
        fields[0].Text = "EAS";
        Assert.Equal(1, list.ItemCount);
        Invoke(ActionIn(dialog, "管理"));
        Assert.Contains(Elements<TextBlock>(dialog), t => t.Text == "第一版");
        Assert.False(ActionIn(dialog, "发布选中标签").IsEnabled);
        Invoke(ActionIn(dialog, "删除本地标签"));
        Invoke(ActionIn(dialog, "取消"));
        Assert.Single(await a.Tags());
        Invoke(Elements<Button>(dialog).Single(b => Equals(ToolTip.GetTip(b), "浏览提交历史")));
        await WaitFor(() => vm.Scope == "标签 · release", "tag scope");
        Assert.Equal("refs/tags/release", vm.Filter.Revision);
        dialog = await OpenManagement(w, "本地标签");
        await WaitFor(() => Elements<ListBox>(dialog).Single().ItemCount == 1, "reload tag");
        Invoke(ActionIn(dialog, "管理"));
        Invoke(ActionIn(dialog, "删除本地标签"));
        Invoke(ActionIn(dialog, "确定删除"));
        await WaitFor(() => Elements<ListBox>(dialog).Single().ItemCount == 0 && !vm.Locked, "deleted");
        Assert.Empty(await a.Tags());
        // App.tsx only resets missing branch scopes. A deleted tag keeps the last successful page.
        Assert.Equal("refs/tags/release", vm.Filter.Revision);
        Assert.Equal(vm.State.Head, Assert.Single(vm.Rows).Commit.Hash);
        Assert.EndsWith("，当前保留上次读取的历史。", w.FindControl<TextBlock>("HistoryNotice")!.Text);
        dialog.Close();
    });

    [Fact]
    public Task WorktreeManagementCreatesRemovesAndRetainsBranch() => InWindow(async (w, vm, a, _) =>
    {
        await vm.Load(a.Root);
        var dialog = await OpenManagement(w, "工作树管理");
        bool Count(int n) => Elements<Button>(dialog).Count(b => Equals(b.Content, "移除")) == n;
        await WaitFor(() => Count(1), "main worktree");
        Assert.False(ActionIn(dialog, "移除").IsEnabled);
        Assert.False(ActionIn(dialog, "打开").IsEnabled);
        Assert.False(ActionIn(dialog, "清理失效记录").IsEnabled);
        Invoke(ActionIn(dialog, "从当前 HEAD 新建"));
        string folder = Path.Combine(Path.GetDirectoryName(a.Root)!, "new working tree");
        var fields = Elements<TextBox>(dialog).ToArray();
        fields[0].Text = "feature";
        fields[1].Text = folder;
        Invoke(ActionIn(dialog, "确定新建"));
        await WaitFor(() => Count(2), "linked worktree");
        Assert.True(Directory.Exists(folder));
        Invoke(Elements<Button>(dialog).Single(b => Equals(b.Content, "移除") && b.IsEnabled));
        Invoke(ActionIn(dialog, "确定移除"));
        await WaitFor(() => Count(1), "removed");
        Assert.False(Directory.Exists(folder));
        Assert.Equal(await a.Head(), await a.Resolve("feature"));
        dialog.Close();
    });

    [Fact]
    public Task RemoteManagerEditsMultipleAddressesAndHandlesSharedCredentials() => InWindow(async (w, vm, a, b) =>
    {
        await vm.Load(a.Root);
        var dialog = await OpenManagement(w, "远程库与凭据");
        Assert.Equal("远程库", dialog.Title);
        Assert.False(ActionIn(dialog, "编辑").IsEnabled);
        Invoke(ActionIn(dialog, "添加"));
        var inputs = Elements<TextBox>(dialog).ToArray();
        inputs[0].Text = "backup";
        inputs[1].Text = b.Root;
        Invoke(ActionIn(dialog, "确定保存"));
        await WaitFor(() => dialog.Title == "远程库" && !vm.Locked, "saved");
        Assert.Equal(b.Root, vm.State.Remotes.Single().Fetch);
        Invoke(ActionIn(dialog, "凭据"));
        Assert.Contains(Elements<TextBlock>(dialog), t => t.Text == "SSH 地址使用系统密钥和 SSH Agent；本地仓库路径无需凭据。");
        Invoke(ActionIn(dialog, "取消"));
        dialog.Close();
        await a.Run("config", "--add", "remote.backup.url", "https://example.invalid/extra");
        await vm.Load(a.Root, false);
        Assert.Equal(2, vm.State.Remotes.Single().FetchUrls.Length);
        dialog = await OpenManagement(w, "远程库与凭据");
        Invoke(ActionIn(dialog, "编辑"));
        Assert.Contains(Elements<TextBlock>(dialog), t => t.Text?.StartsWith("此远程原有多个地址") == true && t.IsVisible);
        inputs = Elements<TextBox>(dialog).ToArray();
        inputs[0].Text = "origin";
        inputs[1].Text = "https://example.invalid/test";
        Invoke(ActionIn(dialog, "确定保存"));
        await WaitFor(() => dialog.Title == "远程库" && !vm.Locked, "renamed");
        var remote = Assert.Single(vm.State.Remotes);
        Assert.Equal("origin", remote.Name);
        Assert.Single(remote.FetchUrls);
        Assert.Equal(remote.Fetch, remote.Push);
        if (OperatingSystem.IsWindows())
        {
            var id = Platform.Credentials.WindowsVault.Id(await a.CredentialScope(), remote.Fetch);
            try
            {
                Invoke(ActionIn(dialog, "凭据"));
                await WaitFor(() => Elements<TextBox>(dialog).Any(t => t.PasswordChar != '\0'), "credential input");
                var fields = Elements<TextBox>(dialog).Where(t => t.IsEffectivelyVisible).ToArray();
                fields[0].Text = "sample";
                fields[1].Text = "temporary";
                Invoke(ActionIn(dialog, "确定保存"));
                await WaitFor(() => Elements<TextBlock>(dialog).Any(t => t.Text == "已保存 · sample"), "saved");
                Assert.Equal("sample", Platform.Credentials.WindowsVault.Read(id)?.Username);
                Elements<ComboBox>(dialog).Single().SelectedIndex = 1;
                await WaitFor(() => Elements<TextBlock>(dialog).Any(t => t.Text == "已保存 · sample"), "shared");
                Assert.True(string.IsNullOrEmpty(Elements<TextBox>(dialog).Single(t => t.PasswordChar != '\0').Text));
                Invoke(ActionIn(dialog, "移除凭据"));
                Invoke(ActionIn(dialog, "确定移除"));
                await WaitFor(() => Elements<TextBlock>(dialog).Any(t => t.Text?.StartsWith("未保存 RepoNook") == true), "deleted");
                Assert.Null(Platform.Credentials.WindowsVault.Read(id));
                Invoke(ActionIn(dialog, "取消"));
            }
            finally { Platform.Credentials.WindowsVault.Delete(id); }
        }
        Invoke(ActionIn(dialog, "移除"));
        Invoke(ActionIn(dialog, "确定移除"));
        await WaitFor(() => vm.State.Remotes.Length == 0 && !vm.Locked, "removed");
        Assert.Equal("second", await b.Current());
        dialog.Close();
    });

    [Fact]
    public Task BranchToolsProtectsFavoritesChecksPlansAndRequiresConfirmation() => InWindow(async (w, vm, a, _) =>
    {
        await a.Run("branch", "merged");
        await a.Run("branch", "saved");
        await a.Run("commit", "--allow-empty", "-m", "skip");
        await a.Run("commit", "--allow-empty", "-m", "last");
        await vm.Load(a.Root);
        vm.Layout.FavoriteBranches.Add("saved");
        var d = await OpenManagement(w, "分支与历史管理");
        CheckBox Mark(string name) => Elements<CheckBox>(d).Single(c =>
            Avalonia.Automation.AutomationProperties.GetName(c) == "清理 " + name);
        await WaitFor(() => Elements<CheckBox>(d).Count(c => Avalonia.Automation.AutomationProperties.GetName(c)?.StartsWith("清理 ") == true) == 3, "branch controls");
        Assert.False(Mark("first").IsEnabled);
        Assert.False(Mark("saved").IsEnabled);
        Assert.True(Mark("merged").IsEnabled);
        Mark("merged").IsChecked = true;
        Invoke(ActionIn(d, "清理已合并分支 (1)"));
        Invoke(ActionIn(d, "返回"));
        Invoke(ActionIn(d, "变基"));
        Elements<ComboBox>(d).Single().SelectedIndex = 1;
        Assert.False(ActionIn(d, "变基当前分支").IsEnabled);
        Invoke(ActionIn(d, "整理提交"));
        await WaitFor(() => Elements<ComboBox>(d).Count() == 3, "plan");
        Assert.False(ActionIn(d, "重写提交历史").IsEnabled);
        Invoke(ActionIn(d, "受保护推送"));
        Assert.Contains(Elements<TextBlock>(d), t => t.Text == "仅支持收发地址相同且唯一的远程库。");
        Invoke(ActionIn(d, "本地分支"));
        await WaitFor(() => ActionIn(d, "清理已合并分支 (1)").IsEnabled, "back");
        Invoke(ActionIn(d, "清理已合并分支 (1)"));
        Invoke(ActionIn(d, "确定清理已合并分支 (1)"));
        await WaitFor(() => !d.IsVisible && !vm.Locked, "confirmed");
        Assert.DoesNotContain(vm.State.Branches, b => b.Name == "merged");
        Assert.Contains(vm.State.Branches, b => b.Name == "saved");
        Assert.Equal("first", await a.Current());
    });
}
