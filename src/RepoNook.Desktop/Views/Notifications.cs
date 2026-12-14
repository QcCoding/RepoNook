using Avalonia.Automation;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private int successId;
    private void ShowSuccess(string text)
    {
        var id = ++successId;
        SuccessLabel.Text = text;
        TaskSuccess.IsVisible = !vm.Locked;
        DispatcherTimer.RunOnce(() =>
        {
            if (id == successId) TaskSuccess.IsVisible = false;
        }, TimeSpan.FromMilliseconds(2700));
    }

    private static string Suggestion(string text)
    {
        bool Has(params string[] parts) => parts.Any(s => text.Contains(s, StringComparison.OrdinalIgnoreCase));
        if (Has("cannot lock ref", "reference already exists", "index.lock")) return "检查是否有其他 Git 进程在操作仓库，稍后刷新。";
        if (Has("authentication failed", "permission denied", "凭据无效")) return "检查远程地址、凭据或 SSH 密钥。";
        if (Has("non-fast-forward", "stale info", "fetch first", "无法快进")) return "获取远程更新并检查分支差异后再操作。";
        if (Has("time out", "timed out", "could not resolve", "failed to connect")) return "检查网络连接、代理和远程地址。";
        return "";
    }

    private Task ShowOutput()
    {
        vm.Preferences.ShowOutput = true;
        if (vm.Open)
        {
            vm.Layout.HideBottom = false;
            ActivateTerminal(null);
            ApplyLayout();
        }
        try { return SavePreferences(); }
        catch (Exception e) { vm.Log(e.Message); return Task.CompletedTask; }
    }

    private void ReportError(Exception error, Func<Task>? retry = null)
    {
        if (Smoke && startup.Length > 1) smokeError ??= error;
        var text = GitClient.Redact(error.Message);
        if (text.Length == 0) text = "操作失败";
        TaskSuccess.IsVisible = false;
        if (error.Data["RepoNook.Operation"] is string label) vm.Log("失败 · " + label, text);
        else vm.Log(text);
        if (!IsVisible) return;
        _ = ShowOutput();
        var details = new SelectableTextBlock { Text = text, TextWrapping = TextWrapping.Wrap };
        var body = Column(new ScrollViewer { Content = details, MaxHeight = Math.Max(135, Bounds.Height * .35) });
        var output = ActionButton("查看输出", ShowOutput);
        output.Classes.Add("link");
        body.Children.Add(output);
        var suggestion = Suggestion(text);
        if (suggestion.Length > 0) body.Children.Add(new TextBlock { Text = suggestion, TextWrapping = TextWrapping.Wrap });
        var toast = new Border { MaxWidth = 420, CornerRadius = new CornerRadius(5), BorderThickness = new Thickness(3, 1, 1, 1),
            HorizontalAlignment = HorizontalAlignment.Left, Padding = new Thickness(12) };
        toast.Classes.Add("notification");
        var close = ActionButton("", () => { Errors.Children.Remove(toast); return Task.CompletedTask; }, "x", "关闭错误");
        close.Classes.Add("icon");
        close.VerticalAlignment = VerticalAlignment.Top;
        AutomationProperties.SetName(close, "关闭错误");
        Grid.SetColumn(close, 1);
        if (retry != null)
            body.Children.Add(ActionButton("重新获取", async () => { Errors.Children.Remove(toast); await retry(); }));
        toast.Child = new Grid { ColumnDefinitions = new("*,Auto"), ColumnSpacing = 8, Children = { body, close } };
        Errors.Children.Add(toast);
        DispatcherTimer.RunOnce(() => Errors.Children.Remove(toast), TimeSpan.FromMilliseconds(5180));
    }
}
