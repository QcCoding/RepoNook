using Avalonia.Automation;
using RepoNook.Platform.Credentials;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private async Task ManageRemotes()
    {
        var body = Column();
        var popup = ManagementDialog("远程库", body, 780);
        string? selected = null;
        int view = 0;
        void Show(string title, params Control[] items)
        {
            ++view;
            popup.Title = title;
            body.Children.Clear();
            body.Children.AddRange(items);
        }

        void ListRemotes()
        {
            var remotes = vm.State.Remotes;
            var list = new ListBox { ItemsSource = remotes, MaxHeight = 320, MinHeight = 140 };
            AutomationProperties.SetName(list, "远程库列表");
            Grid Columns(Control id, Control fetch, Control push)
            {
                Grid.SetColumn(fetch, 1);
                Grid.SetColumn(push, 2);
                return new Grid { ColumnDefinitions = new("143,*,*"), ColumnSpacing = 9, Children = { id, fetch, push } };
            }
            static TextBlock Urls(string[] urls)
            {
                var label = Label(string.Join('\n', urls.Select(GitClient.Redact)));
                ToolTip.SetTip(label, label.Text);
                return label;
            }
            list.ItemTemplate = RowTemplate<Remote>(r => Columns(
                r == remotes[0] ? Row(Label(r.Name), Label("默认", 11)) : Label(r.Name), Urls(r.FetchUrls), Urls(r.PushUrls)));
            list.SelectedItem = remotes.FirstOrDefault(r => r.Name == selected) ?? remotes.FirstOrDefault();
            list.SelectionChanged += (_, _) => selected = (list.SelectedItem as Remote)?.Name;
            void WithSelected(Action<Remote> action)
            {
                if (!vm.Locked && list.SelectedItem is Remote r)
                {
                    selected = r.Name;
                    action(r);
                }
            }
            list.DoubleTapped += (_, _) => WithSelected(Edit);
            bool any = remotes.Length > 0;
            var buttons = Row(SimpleButton("添加", () => Edit(null)),
                SimpleButton("编辑", () => WithSelected(Edit), any),
                SimpleButton("移除", () => WithSelected(Remove), any),
                SimpleButton("凭据", () => WithSelected(r => Credentials(r, false)), any));
            Show("远程库", Label("第一项为默认推送目标。"), Columns(Label("名称"), Label("提取"), Label("推送")),
                any ? list : Column(Label("尚未配置远程库"), Label("添加网络地址或本地 Git 仓库路径。")),
                WithAction(buttons, SimpleButton("关闭", popup.Close)));
        }

        async Task ChangeRemote(Remote? old, Remote? updated)
        {
            var oldUrls = old == null ? [] : old.FetchUrls.Union(old.PushUrls).ToArray();
            await vm.Modify(updated == null ? "移除远程库" : "保存远程库", async git =>
            {
                var result = updated == null ? await git.RemoveRemote(old!) : await git.SaveRemote(old, updated);
                if (old == null || !OperatingSystem.IsWindows()) return result;
                var current = (await git.Remotes()).SelectMany(r => r.FetchUrls.Concat(r.PushUrls));
                var scope = await git.CredentialScope();
                foreach (var url in oldUrls.Except(current).Where(WindowsVault.Http))
                {
                    try { WindowsVault.Delete(WindowsVault.Id(scope, url)); }
                    catch (Exception e) { vm.Log("远程配置已保存，但旧凭据清理失败：" + e.Message); }
                }
                return result;
            });
            selected = updated?.Name;
            ListRemotes();
        }

        void Edit(Remote? old)
        {
            var name = Field(old?.Name ?? "");
            name.PlaceholderText = "origin";
            var fetch = Field(old?.Fetch ?? "");
            fetch.PlaceholderText = "HTTPS / SSH 地址或本地 Git 仓库路径";
            var push = Field(old?.Push == old?.Fetch ? "" : old?.Push ?? "");
            push.PlaceholderText = "留空则使用提取地址";
            Control PathField(TextBox field, string label)
            {
                var browse = ActionButton("", async () =>
                {
                    if (await ChooseDirectory(popup, "选择本地远程仓库") is { } path) field.Text = path;
                }, "folder", label);
                AutomationProperties.SetName(browse, label);
                return WithAction(field, browse);
            }
            var warning = Paragraph("此远程原有多个地址，保存将统一为表单中的提取地址和推送地址。可将其他目标添加为独立远程库。");
            warning.IsVisible = old != null && (old.FetchUrls.Length > 1 || old.PushUrls.Length > 1);
            var save = new Button { Content = "确定保存", IsDefault = true };
            Bind(save, async () =>
            {
                if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrWhiteSpace(fetch.Text)) return;
                save.Content = "保存中…";
                try { await ChangeRemote(old, new(name.Text.Trim(), fetch.Text.Trim(), push.Text?.Trim() ?? "")); }
                finally { save.Content = "确定保存"; }
            });
            Show(old == null ? "添加远程库" : "编辑远程库", Label("远程名称"), name,
                Label("提取地址"), PathField(fetch, "选择本地提取仓库"), Label("推送地址"), PathField(push, "选择本地推送仓库"),
                Paragraph("保存后可通过“凭据”设置 HTTP(S) 用户名和访问令牌。SSH 使用系统密钥和 SSH Agent。"), warning,
                Row(SimpleButton("取消", ListRemotes), Primary(save)));
            name.Focus();
        }

        void Remove(Remote r) => Show("移除远程库", Paragraph($"移除当前仓库的远程配置 {r.Name} 及其本地远程跟踪引用。"),
            Paragraph("磁盘仓库与远程服务器内容保留。此仓库中不再使用的对应 RepoNook 凭据将一并移除。"),
            Row(SimpleButton("取消", ListRemotes), ActionButton("确定移除", () => ChangeRemote(r, null))));

        void Credentials(Remote remote, bool push)
        {
            var url = push ? remote.Push : remote.Fetch;
            var direction = new ComboBox { ItemsSource = new[] { "提取 / 拉取", "推送" }, SelectedIndex = push ? 1 : 0 };
            var detail = Column(Label("正在读取凭据状态…"));
            var shared = Label("提取与推送地址相同，共用此凭据。");
            shared.IsVisible = remote.Fetch == remote.Push;
            var cancel = SimpleButton("取消", ListRemotes);
            Show("远程凭据", Row(Label(remote.Name), Label("凭据按当前仓库和完整地址保存")), Label("用于"), direction,
                Paragraph(GitClient.Redact(url)), shared, detail, cancel);
            var revision = view;
            direction.SelectionChanged += (_, _) =>
            {
                if (view == revision && direction.SelectedIndex >= 0) Credentials(remote, direction.SelectedIndex == 1);
            };
            _ = Guard(async () =>
            {
                if ((push ? remote.PushUrls : remote.FetchUrls).Length != 1)
                {
                    detail.Children.Clear();
                    throw new IOException("此远程包含多个地址\n请编辑为单个提取地址和推送地址，其他目标可添加为独立远程库");
                }
                if (!WindowsVault.Http(url) || !OperatingSystem.IsWindows())
                {
                    detail.Children.Clear();
                    detail.Children.Add(Paragraph("SSH 地址使用系统密钥和 SSH Agent；本地仓库路径无需凭据。"));
                    return;
                }
                var git = vm.Client();
                var id = WindowsVault.Id(await git.CredentialScope(), url);
                if (!popup.IsVisible || revision != view) return;
                detail.Children.Clear();
                var saved = WindowsVault.Read(id);
                var user = Field(saved?.Username ?? "");
                var password = Field("");
                password.PasswordChar = '●';
                password.PlaceholderText = saved == null ? "输入密码或个人访问令牌" : "输入新值以替换已保存凭据";
                password.DetachedFromVisualTree += (_, _) => password.Clear();
                async Task Store(bool remove)
                {
                    await vm.Execute(remove ? "移除远程凭据" : "保存远程凭据", async () =>
                    {
                        if (!(await git.Remotes()).Contains(remote)) throw new IOException("远程库已更改，请刷新。");
                        if (remove) WindowsVault.Delete(id);
                        else WindowsVault.Save(id, new(user.Text?.Trim() ?? "", password.Text ?? ""));
                        vm.Log(remove ? "已移除 RepoNook 保存的此地址凭据" : "凭据已保存到系统凭据库");
                    });
                    password.Clear();
                    Credentials(remote, push);
                }
                void RemoveCredential() => Show("移除远程凭据", Label($"移除远程 {remote.Name} 的凭据？"),
                    Paragraph(GitClient.Redact(url)), Paragraph("相同地址共用的提取和推送凭据会一并移除。之后使用现有 Git 凭据助手，或重新输入凭据保存。"),
                    Row(SimpleButton("取消", () => Credentials(remote, push)), ActionButton("确定移除", () => Store(true))));
                var save = new Button { Content = "确定保存", IsDefault = true, IsEnabled = false };
                void Validate() => save.IsEnabled = !string.IsNullOrWhiteSpace(user.Text) && !string.IsNullOrEmpty(password.Text);
                user.TextChanging += (_, _) => Validate();
                password.TextChanging += (_, _) => Validate();
                Bind(save, async () =>
                {
                    save.Content = "保存中…";
                    try { await Store(false); }
                    finally { save.Content = "确定保存"; }
                });
                var remove = SimpleButton("移除凭据", RemoveCredential);
                remove.IsVisible = saved != null;
                body.Children.Remove(cancel);
                detail.Children.AddRange([Paragraph(saved == null ? "未保存 RepoNook 凭据，将使用现有 Git 凭据助手。" : $"已保存 · {saved.Username}"),
                    Label("用户名"), user, Label("密码 / 访问令牌"), password,
                    Paragraph("敏感信息保存到系统凭据库。已有凭据仅显示保存状态和用户名。"), Row(remove, cancel, Primary(save))]);
            });
        }

        ListRemotes();
        await popup.ShowDialog(this);
    }
}
