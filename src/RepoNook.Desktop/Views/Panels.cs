using Avalonia.Controls.Primitives;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private void SetupPanels()
    {
        SizeChanged += (_, _) => { if (vm.Open) ApplyLayout(); };
        foreach (var (button, panel) in new[] { (LeftButton, 0), (RightButton, 1), (BottomButton, 2) })
            Bind(button, () => TogglePanel(panel));
        foreach (var splitter in new[] { LeftSplit, RightSplit, BottomSplit })
        {
            var label = splitter == LeftSplit ? "调整仓库面板宽度" : splitter == RightSplit ? "调整更改面板宽度" : "调整输出面板高度";
            Avalonia.Automation.AutomationProperties.SetName(splitter, label);
            ToolTip.SetTip(splitter, label + " · 双击恢复默认尺寸");
            splitter.Focusable = true;
            splitter.AddHandler(KeyDownEvent, async (_, e) =>
            {
                var step = e.Key is Key.Right or Key.Down ? 10 : e.Key is Key.Left or Key.Up ? -10 : 0;
                if (!vm.Open || step == 0) return;
                e.Handled = true;
                ResizePanel(splitter, step);
                ApplyLayout();
                await Guard(SavePreferences);
            }, Avalonia.Interactivity.RoutingStrategies.Tunnel);
            splitter.DragCompleted += async (_, _) => await Guard(async () =>
            {
                ResizePanel(splitter, null);
                ApplyLayout();
                await SavePreferences();
            });
            splitter.DoubleTapped += async (_, _) => await Guard(async () =>
            {
                if (splitter == LeftSplit) vm.Layout.LeftWidth = 232;
                if (splitter == RightSplit) vm.Layout.RightWidth = 360;
                if (splitter == BottomSplit) vm.Layout.OutputHeight = 240;
                ApplyLayout();
                await SavePreferences();
            });
        }
        Bind(ChangesTab, () => { Right(ChangesPage); return Task.CompletedTask; });
        Bind(DirectoryTab, async () => { Right(DirectoryPage); await ShowDirectory(); });
        Bind(DetailsTab, () => { Right(DetailsPage); return Task.CompletedTask; });
    }
    private void Right(Control page)
    {
        Compact.IsVisible = page != DirectoryPage && vm.Open;
        if (page != DirectoryPage) CancelDirectory();
        foreach (var (p, tab) in new[] { (ChangesPage, ChangesTab), (DirectoryPage, DirectoryTab), (DetailsPage, DetailsTab) })
        {
            p.IsVisible = p == page;
            tab.Classes.Set("selected", p == page);
        }
    }
    private (double Left, double Right, double MaxLeft, double MaxRight, double MaxHeight) FitLayout()
    {
        var p = vm.Layout;
        double left = p.HideLeft ? 0 : Math.Clamp(p.LeftWidth, 180, 360);
        double right = p.HideRight ? 0 : Math.Clamp(p.RightWidth, 260, 560);
        double minLeft = p.HideLeft ? 0 : 180;
        double minRight = p.HideRight ? 0 : 260;
        // Match workspace-layout.ts. Fitting a smaller window must not overwrite the saved sizes.
        var space = Math.Max(minLeft + minRight, Bounds.Width - 548);
        var scale = Math.Min(1, (space - minLeft - minRight) / Math.Max(1, left + right - minLeft - minRight));
        left = Math.Floor(minLeft + (left - minLeft) * scale);
        right = Math.Floor(minRight + (right - minRight) * scale);
        return (left, right, Math.Min(360, space - right), Math.Min(560, space - left), Math.Clamp(Bounds.Height - 510, 150, 500));
    }
    private void ResizePanel(GridSplitter splitter, int? step)
    {
        var p = vm.Layout;
        var fit = FitLayout();
        if (splitter == LeftSplit)
            p.LeftWidth = Math.Clamp(step.HasValue ? fit.Left + step.Value : LeftPanel.Bounds.Width, 180, fit.MaxLeft);
        else if (splitter == RightSplit)
            p.RightWidth = Math.Clamp(step.HasValue ? fit.Right - step.Value : RightPanel.Bounds.Width, 260, fit.MaxRight);
        else
        {
            double current = Math.Min(p.OutputHeight, fit.MaxHeight);
            p.OutputHeight = Math.Clamp(step.HasValue ? current - step.Value : BottomPanel.Bounds.Height, HasTerminal ? 150 : 90, fit.MaxHeight);
        }
    }
    private Task TogglePanel(int panel)
    {
        if (!vm.Open) return Task.CompletedTask;
        var p = vm.Layout;
        if (panel == 0) p.HideLeft = !p.HideLeft;
        if (panel == 1) p.HideRight = !p.HideRight;
        if (panel == 2)
        {
            p.HideBottom = !p.HideBottom;
            if (!p.HideBottom && !vm.Preferences.ShowOutput) { vm.Preferences.ShowOutput = true; ActivateTerminal(null); }
        }
        ApplyLayout();
        return SavePreferences();
    }
    private void ApplyLayout()
    {
        var p = vm.Layout;
        OutputTab.IsVisible = vm.Preferences.ShowOutput;
        if (!vm.Preferences.ShowOutput) Output.IsVisible = false;
        else if (!HasTerminal) Output.IsVisible = true;
        ClearOutput.IsVisible = Output.IsVisible;
        bool hideBottom = p.HideBottom || !vm.Preferences.ShowOutput && !HasTerminal;
        var fit = FitLayout();
        Workspace.ColumnDefinitions[0].Width = new(fit.Left);
        Workspace.ColumnDefinitions[1].Width = new(p.HideLeft ? 0 : 3);
        Workspace.ColumnDefinitions[3].Width = new(p.HideRight ? 0 : 3);
        Workspace.ColumnDefinitions[4].Width = new(fit.Right);
        Center.RowDefinitions[1].Height = new(hideBottom ? 0 : 3);
        Center.RowDefinitions[2].Height = new(hideBottom ? 0 : Math.Clamp(p.OutputHeight, HasTerminal ? 150 : 90, fit.MaxHeight));
        LeftPanel.IsVisible = LeftSplit.IsVisible = !p.HideLeft;
        RightPanel.IsVisible = RightSplit.IsVisible = !p.HideRight;
        BottomPanel.IsVisible = BottomSplit.IsVisible = !hideBottom;
        LeftButton.Classes.Set("selected", !p.HideLeft);
        RightButton.Classes.Set("selected", !p.HideRight);
        BottomButton.Classes.Set("selected", !p.HideBottom);
    }
}
