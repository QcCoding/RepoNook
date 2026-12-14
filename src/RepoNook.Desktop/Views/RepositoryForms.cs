using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private Task InitializeRepository() => SetupRepository(false);
    private Task Clone() => SetupRepository(true);

    private async Task<bool> RepositoryForm(string title, string submit, string operation, Control form, TextBox focus,
        Func<Window, Task<bool>> execute, bool canCancel = false)
    {
        var ok = Primary(new Button { Content = submit, IsDefault = true });
        var back = new Button { Content = "取消" };
        var buttons = Row(back, ok);
        buttons.HorizontalAlignment = HorizontalAlignment.Right;
        var failure = Paragraph("");
        failure.IsVisible = false;
        var running = Label("");
        var cancel = new Button { Content = "取消 Git 任务" };
        var progress = WithAction(running, cancel);
        progress.IsVisible = false;
        var popup = new Window
        {
            Title = title, Width = 525, Icon = Icon, WindowStartupLocation = WindowStartupLocation.CenterOwner,
            SizeToContent = SizeToContent.Height, ShowInTaskbar = false,
            Content = new Border { Padding = new Thickness(20), Child = Column(Label(title, 17), progress, form, failure, buttons) }
        };
        bool submitting = false;
        void StateChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs e)
        {
            if (e.PropertyName == nameof(vm.Status)) running.Text = vm.Status;
            progress.IsVisible = canCancel && submitting && vm.Busy;
        }
        cancel.Click += (_, _) =>
        {
            cancel.Content = "正在取消…";
            cancel.IsEnabled = false;
            vm.Cancel();
        };
        popup.Opened += (_, _) => focus.Focus();
        popup.Closing += (_, e) => e.Cancel = submitting;
        popup.KeyDown += (_, e) => { if (!submitting && e.Key == Key.Escape) popup.Close(false); };
        back.Click += (_, _) => popup.Close(false);
        Bind(ok, async () =>
        {
            if (submitting || vm.Locked) return;
            submitting = true;
            failure.IsVisible = false;
            ok.IsEnabled = back.IsEnabled = form.IsEnabled = false;
            ok.Content = operation;
            bool completed = false;
            try { completed = await execute(popup); }
            catch (Exception ex)
            {
                var error = ex is OperationCanceledException ? "操作已取消" : GitClient.Redact(ex.Message);
                failure.Text = error;
                failure.IsVisible = true;
                vm.Log("失败 · " + operation, error);
                await ShowOutput();
            }
            finally
            {
                submitting = false;
                ok.Content = submit;
                cancel.Content = "取消 Git 任务";
                cancel.IsEnabled = ok.IsEnabled = back.IsEnabled = form.IsEnabled = true;
            }
            if (completed) popup.Close(true);
        });
        vm.PropertyChanged += StateChanged;
        try { return await popup.ShowDialog<bool>(this); }
        finally { vm.PropertyChanged -= StateChanged; }
    }

    private async Task SetupRepository(bool clone)
    {
        if (vm.Locked) return;
        var label = clone ? "克隆仓库" : "初始化仓库";
        var url = new TextBox { PlaceholderText = "https://github.com/owner/repository.git" };
        var target = new TextBox { PlaceholderText = "输入本地目录的完整路径", Width = 390 };
        AutomationProperties.SetName(url, "远程地址");
        AutomationProperties.SetName(target, "仓库目录");
        var browse = ActionButton("", async () =>
        {
            if (TopLevel.GetTopLevel(target) is not Window popup) return;
            var selection = await ChooseDirectory(popup, clone ? "选择空目录作为克隆目标" : "选择仓库目录");
            if (selection != null) target.Text = selection;
        }, "folder-open", "浏览目录");
        AutomationProperties.SetName(browse, "浏览目录");
        var fields = Column();
        if (clone) fields.Children.AddRange([Label("远程地址"), url]);
        fields.Children.AddRange([Label(clone ? "目标目录（新目录或空目录）" : "仓库目录"), Row(target, browse)]);
        if (!clone) fields.Children.Add(Paragraph("在目标目录执行 git init，保留目录内现有文件。"));
        string path = "";
        bool open = await RepositoryForm(clone ? "克隆远程仓库" : label, clone ? "确定克隆" : "确定初始化", label,
            fields, clone ? url : target, async owner =>
            {
                var input = target.Text?.Trim() ?? "";
                if (input == "" || clone && string.IsNullOrWhiteSpace(url.Text))
                    throw new IOException(clone ? "请输入有效的远程地址和目标目录" : "请选择初始化目录");
                path = Path.GetFullPath(input);
                if (!await ConfirmDiscard(tabs, owner)) return false;
                await vm.Execute(label, async () =>
                {
                    vm.Log("开始 · " + label);
                    if (!clone) Directory.CreateDirectory(path);
                    var output = clone ? await vm.Client(Environment.CurrentDirectory).Clone(url.Text!.Trim(), path) :
                        await vm.Client(path).Run("init");
                    vm.Log("成功 · " + label, output);
                });
                return true;
            }, canCancel: clone);
        if (open)
        {
            await vm.Load(path);
            ShowSuccess(label);
        }
    }

    private async Task NewAndSwitch()
    {
        if (!vm.CanManage || vm.State.Head.Length == 0) return;
        var name = new TextBox { PlaceholderText = "feature/my-change" };
        AutomationProperties.SetName(name, "分支名称");
        const string label = "创建并切换分支";
        await RepositoryForm("新建并切换分支", "确定新建", label, Column(Label("分支名称"), name), name, async _ =>
        {
            var branch = name.Text?.Trim() ?? "";
            if (branch == "") return false;
            await vm.Modify(label, async g =>
            {
                await g.Run("check-ref-format", "--branch", branch);
                return await g.Run("switch", "-c", branch);
            });
            return true;
        });
    }
}
