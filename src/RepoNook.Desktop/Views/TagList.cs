using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private async Task LocalTags()
    {
        var filter = new TextBox { PlaceholderText = "筛选标签…" };
        AutomationProperties.SetName(filter, "筛选标签");
        var list = new ListBox { MaxHeight = 240 };
        var empty = Label("正在读取标签…");
        var detail = Column();
        var name = Field("");
        var note = Field("", true);
        GitTag[]? tags = null;
        var create = new Button { Content = "在当前 HEAD 新建标签", IsEnabled = vm.State.Head.Length > 0 };
        var popup = ManagementDialog("本地标签", Column(filter, list, empty, create, detail));
        create.Click += (_, _) => NewTag();
        var remotes = new ComboBox { ItemsSource = vm.State.Remotes.Where(r => r.PushUrls.Length == 1).ToArray() };
        remotes.IsEnabled = remotes.ItemCount != 0;
        if (remotes.IsEnabled) remotes.SelectedIndex = 0;

        void Filter()
        {
            if (tags == null) return;
            var matches = tags.Where(t => t.Name.Contains(filter.Text ?? "", StringComparison.OrdinalIgnoreCase)).ToArray();
            list.ItemsSource = matches;
            empty.IsVisible = matches.Length == 0;
            empty.Text = tags.Length == 0 ? "此仓库没有本地标签。" : "没有匹配的标签。";
        }
        async Task Load()
        {
            try { tags = await vm.Client().Tags(); }
            catch { empty.IsVisible = false; throw; }
            if (popup.IsVisible) Filter();
        }
        async Task Execute(string title, Func<GitClient, Task<string>> operation)
        {
            await vm.Modify(title, operation);
            detail.Children.Clear();
            name.Clear();
            note.Clear();
            await Load();
        }
        void NewTag()
        {
            var head = vm.State.Head;
            detail.Children.Clear();
            detail.Children.AddRange([Label("标签名称"), name, Label("附注（轻量标签留空）"), note,
                Primary(ActionButton("确定新建", () => string.IsNullOrWhiteSpace(name.Text) ? Task.CompletedTask :
                    Execute("新建标签", g => g.CreateTag(name.Text.Trim(), note.Text, head))))]);
        }
        void Manage(GitTag tag)
        {
            detail.Children.Clear();
            var confirmation = Row(Label($"删除本地 {tag.Name}？"));
            confirmation.IsVisible = false;
            confirmation.Children.AddRange([SimpleButton("取消", () => confirmation.IsVisible = false),
                ActionButton("确定删除", () => Execute("删除本地标签", g => g.DeleteTag(tag)))]);
            var publish = Primary(ActionButton("发布选中标签", () => remotes.SelectedItem is Remote remote
                ? Execute("发布标签", g => g.PublishTag(tag, remote)) : Task.CompletedTask));
            publish.IsEnabled = remotes.IsEnabled;
            detail.Children.AddRange([Label(tag.Name), new SelectableTextBlock { Text = tag.Annotation ?? "轻量标签", TextWrapping = TextWrapping.Wrap },
                Label("发布到远程"), remotes, Row(publish, SimpleButton("删除本地标签", () => confirmation.IsVisible = true)), confirmation]);
        }
        list.ItemTemplate = RowTemplate<GitTag>(tag =>
        {
            var open = ActionButton("", async () =>
            {
                popup.Close();
                await Browse(new(Revision: "refs/tags/" + tag.Name));
            }, tip: "浏览提交历史");
            open.Content = Row(new Icon { Glyph = "tag" }, Label(tag.Name), Label(tag.Hash, 12));
            open.HorizontalAlignment = HorizontalAlignment.Stretch;
            open.IsEnabled = tag.Commit;
            return WithAction(open, SimpleButton("管理", () => Manage(tag)));
        });
        filter.TextChanging += (_, _) => Filter();
        popup.Opened += async (_, _) => await Guard(Load);
        await popup.ShowDialog(this);
    }
}
