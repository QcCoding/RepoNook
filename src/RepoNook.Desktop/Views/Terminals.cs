using Avalonia.Controls.Primitives;
using Avalonia.Automation;
using Terminal.Avalonia;
using Terminal.Pty;
using RepoNook.Platform.Terminal;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private sealed class ShellSession(string root, Button tab, StackPanel header, int number)
    {
        public readonly string Root = root;
        public readonly Button Tab = tab;
        public readonly StackPanel Header = header;
        public readonly int Number = number;
        public string Directory = root;
        public bool Running, Exited, Ready;
        public readonly List<string> History = [];
        public readonly TextBox Input = Field("");
        public readonly ListBox Suggestions = new() { MaxHeight = 210, MinWidth = 370, MaxWidth = 660 };
        public readonly Popup Popup = new() { Placement = PlacementMode.Top };
        public readonly Grid Panel = new() { RowDefinitions = new("Auto,*,Auto") };
        public readonly TextBlock Heading = Label("");
        public readonly TextBlock Warning = Label("动态补全暂不可用");
        public readonly TextBlock Ghost = Label("");
        public readonly TextBlock Prefix = Label("");
        public int Request, Recall;
        public string Draft = "";
        public Action? Update;
    }
    private readonly Dictionary<TerminalControl, ShellSession> sessions = [];
    private readonly Dictionary<string, TerminalControl> lastTerminals = [];
    private readonly Dictionary<string, TerminalControl> selectedTerminals = [];
    private bool HasTerminal => sessions.Values.Any(s => s.Root == vm.Root);
    private TerminalControl? ActiveTerminal => selectedTerminals.GetValueOrDefault(vm.Root)
        ?? (vm.Preferences.ShowOutput ? null : lastTerminals.GetValueOrDefault(vm.Root));
    private bool ShellBusy => sessions.Values.Any(s => s.Root == vm.Root && s.Running);
    private void SetupTerminals()
    {
        vm.TerminalRunning = () => ShellBusy;
        OutputTab.Click += (_, _) => ActivateTerminal(null);
        Bind(NewTerminal, StartTerminal);
        Bind(CloseOutput, ToggleOutput);
        Bind(ClearOutput, async () =>
        {
            if (await Confirm("清空输出", "清空当前会话的全部 Git 输出记录？清空后无法恢复。", "确定清空"))
            {
                outputRecords.Clear();
                Output.Clear();
            }
        });
        ActivateTerminal(null);
    }
    private void ActivateTerminal(TerminalControl? terminal)
    {
        if (terminal != null) lastTerminals[vm.Root] = selectedTerminals[vm.Root] = terminal;
        else selectedTerminals.Remove(vm.Root);
        Output.IsVisible = terminal == null && vm.Preferences.ShowOutput;
        ClearOutput.IsVisible = Output.IsVisible;
        OutputTab.Classes.Set("selected", terminal == null);
        foreach (var (t, session) in sessions)
        {
            session.Header.IsVisible = session.Root == vm.Root;
            session.Panel.IsVisible = t == terminal;
            session.Tab.Classes.Set("selected", t == terminal);
            if (t != terminal) session.Popup.IsOpen = false;
        }
        if (terminal != null)
        {
            sessions[terminal].Input.Focus();
            sessions[terminal].Header.BringIntoView();
        }
    }
    private async Task OpenTerminal()
    {
        if (!vm.Open || vm.Loading) return;
        if (!lastTerminals.TryGetValue(vm.Root, out var existing))
        {
            await StartTerminal();
            return;
        }
        if (vm.Layout.HideBottom) await TogglePanel(2);
        ActivateTerminal(existing);
    }
    private async Task StartTerminal()
    {
        var repo = vm.State;
        if (vm.Layout.HideBottom) await TogglePanel(2);
        var terminal = new TerminalControl
        {
            FontSize = vm.Preferences.FontSize,
            FontFamily = "Cascadia Mono, Consolas, Microsoft YaHei UI",
            Focusable = false
        };
        int number = sessions.Values.Where(t => t.Root == repo.Path).Select(t => t.Number).DefaultIfEmpty().Max() + 1;
        var label = number == 1 ? "命令行" : $"命令行 {number}";
        var tab = ActionButton(label, () => { ActivateTerminal(terminal); return Task.CompletedTask; }, "square-terminal");
        var close = ActionButton("", () => { CloseTerminal(terminal); return Task.CompletedTask; }, "x", "关闭命令行并结束会话");
        Avalonia.Automation.AutomationProperties.SetName(close, $"关闭{label}标签");
        close.Classes.Add("icon");
        var header = Row(tab, close);
        header.Spacing = 0;
        var session = new ShellSession(repo.Path, tab, header, number);
        sessions.Add(terminal, session);
        var input = session.Input;
        input.FontFamily = terminal.FontFamily;
        var popup = session.Popup;
        popup.PlacementTarget = input;
        var cwd = Label(repo.Path, 12);
        cwd.Margin = new Thickness(7, 2);
        AutomationProperties.SetName(cwd, "当前目录");
        AutomationProperties.SetName(terminal, $"命令行输出 {repo.Name}");
        AutomationProperties.SetName(session.Suggestions, "命令预测与补全");
        var suggestions = new Border { Classes = { "bar" }, Padding = new(6), Child = Column(session.Heading, session.Suggestions) };
        AutomationProperties.SetName(suggestions, "命令补全提示");
        popup.Child = suggestions;
        session.Suggestions.ItemTemplate = RowTemplate<Completion>(c =>
        {
            var row = WithAction(Label(c.Label), Label(c.Description, 11));
            ToolTip.SetTip(row, c.Value + "\n" + c.Description);
            row.PointerEntered += (_, _) => session.Suggestions.SelectedItem = c;
            return row;
        });
        void Prediction()
        {
            var text = input.Text ?? "";
            session.Prefix.Text = text;
            session.Ghost.Text = popup.IsOpen && input.CaretIndex == text.Length &&
                session.Suggestions.SelectedItem is Completion c && c.Value.StartsWith(text, StringComparison.Ordinal)
                ? c.Value[text.Length..] : "";
        }
        popup.Opened += (_, _) => Prediction();
        popup.Closed += (_, _) => Prediction();
        session.Suggestions.SelectionChanged += (_, _) => Prediction();
        Avalonia.Automation.AutomationProperties.SetName(input, "命令输入");
        var send = ActionButton("", () => { SubmitCommand(terminal); return Task.CompletedTask; }, "corner-down-left");
        var interrupt = ActionButton("中止", () => { terminal.SendText("\u0003"); return Task.CompletedTask; });
        ToolTip.SetTip(interrupt, "中止当前命令");
        var restart = ActionButton("重新启动", async () => { CloseTerminal(terminal); await StartTerminal(); });
        var bar = new Grid { ColumnDefinitions = new("*,Auto,Auto,Auto,Auto"), Margin = new(3) };
        input.Padding = new Thickness(24, 4, 4, 4);
        var prompt = Label("❯");
        prompt.IsHitTestVisible = false;
        prompt.Margin = new Thickness(7, 0);
        Grid.SetColumn(send, 1);
        Grid.SetColumn(interrupt, 2);
        Grid.SetColumn(restart, 3);
        session.Warning.IsVisible = false;
        Grid.SetColumn(session.Warning, 4);
        var prediction = Row(session.Prefix, session.Ghost);
        prediction.Spacing = 0;
        prediction.Margin = new Thickness(25, 0, 6, 0);
        prediction.IsHitTestVisible = false;
        prediction.ClipToBounds = true;
        session.Prefix.FontFamily = session.Ghost.FontFamily = input.FontFamily;
        session.Prefix.Opacity = 0;
        session.Ghost.Opacity = .55;
        bar.Children.AddRange([input, prediction, prompt, popup, send, interrupt, restart, session.Warning]);
        Grid.SetRow(terminal, 1);
        Grid.SetRow(bar, 2);
        session.Panel.Children.AddRange([cwd, terminal, bar]);
        session.Update = () =>
        {
            input.IsEnabled = !session.Exited && (session.Ready || session.Running);
            send.IsEnabled = input.IsEnabled && (session.Running || !string.IsNullOrWhiteSpace(input.Text));
            input.PlaceholderText = session.Exited ? "会话已结束，可重新启动" : session.Running ?
                "命令运行中 · 在此输入交互回复" : session.Ready ? "输入命令…" : "正在启动命令行…";
            var tip = session.Running ? "发送交互回复" : "执行命令";
            ToolTip.SetTip(send, tip);
            Avalonia.Automation.AutomationProperties.SetName(send, tip);
            interrupt.IsEnabled = session.Running && !session.Exited;
            restart.IsVisible = session.Exited;
            cwd.Text = session.Directory;
            ToolTip.SetTip(cwd, session.Directory);
            ToolTip.SetTip(tab, session.Directory);
            if (session.Panel.IsVisible && input.IsEnabled) input.Focus();
        };
        session.Update();
        input.PropertyChanged += (_, e) =>
        {
            if (e.Property == TextBox.TextProperty)
            {
                session.Recall = session.History.Count;
                send.IsEnabled = input.IsEnabled && (session.Running || !string.IsNullOrWhiteSpace(input.Text));
            }
            if (e.Property == TextBox.TextProperty || e.Property == TextBox.CaretIndexProperty)
            {
                Prediction();
                _ = Guard(() => Suggest(session));
            }
        };
        input.LostFocus += (_, _) => Dispatcher.UIThread.Post(() =>
        {
            if (!session.Suggestions.IsKeyboardFocusWithin) popup.IsOpen = false;
        });
        session.Suggestions.Tapped += (_, _) => AcceptCompletion(session);
        terminal.TitleChanged += (_, title) => Dispatcher.UIThread.Post(() =>
        {
            if (!sessions.ContainsKey(terminal) || !title.StartsWith(Shell.Prefix, StringComparison.Ordinal)) return;
            var parts = title[Shell.Prefix.Length..].Split(" | ", 2);
            if (parts.Length != 2 || !int.TryParse(parts[0], out int _)) return;
            var path = parts[1];
            if (Path.IsPathFullyQualified(path) && !path.StartsWith(@"\\") && Directory.Exists(path)) session.Directory = path;
            var refresh = session.Running && session.Root == vm.Root;
            session.Ready = true;
            session.Running = false;
            vm.TerminalChanged();
            session.Update();
            if (refresh) RequestRefresh();
        });
        terminal.Exited += (_, _) => Dispatcher.UIThread.Post(() =>
        {
            if (!sessions.ContainsKey(terminal)) return;
            session.Running = false;
            vm.TerminalChanged();
            session.Exited = true;
            session.Update();
            if (session.Root == vm.Root) RequestRefresh();
        });
        TerminalTabs.Children.Add(header);
        BottomContent.Children.Add(session.Panel);
        ApplyLayout();
        ActivateTerminal(terminal);
        try
        {
            await Dispatcher.UIThread.InvokeAsync(() => { }, DispatcherPriority.Background);
            if (!sessions.ContainsKey(terminal)) return;
            var command = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
            terminal.Start(new PtyOptions
            {
                Command = command,
                WorkingDirectory = repo.Path,
                Columns = 90,
                Rows = 18,
                Arguments = ["-NoLogo", "-NoProfile", "-NoExit", "-Command", Shell.Initialize]
            });
        }
        catch { CloseTerminal(terminal); throw; }
    }

    private void SubmitCommand(TerminalControl terminal)
    {
        var session = sessions[terminal];
        if (!session.Ready || session.Exited) return;
        var command = session.Input.Text ?? "";
        if (command.Any(char.IsControl)) throw new IOException("请逐行输入命令。");
        if (!session.Running)
        {
            if (vm.Busy || vm.Loading) throw new IOException("请等待 Git 任务完成。");
            if (string.IsNullOrWhiteSpace(command)) return;
            session.History.Remove(command);
            session.History.Add(command);
            if (session.History.Count > 100) session.History.RemoveAt(0);
            session.Recall = session.History.Count;
            session.Running = true;
            vm.TerminalChanged();
        }
        session.Popup.IsOpen = false;
        session.Input.Clear();
        session.Update!();
        try { terminal.SendText(command + "\r"); }
        catch { CloseTerminal(terminal); throw; }
    }
    private async Task Suggest(ShellSession session, bool explicitRequest = false)
    {
        var id = ++session.Request;
        var input = session.Input;
        if (!session.Panel.IsVisible || session.Running || session.Exited || !session.Ready) return;
        var text = input.Text ?? "";
        var caret = Math.Clamp(input.CaretIndex, 0, text.Length);
        var cwd = session.Directory;
        var history = session.History.ToArray();
        var repo = vm.Repository;
        if (!explicitRequest) await Task.Delay(100);
        if (session.Request != id) return;
        string? warning = null;
        var options = await Task.Run(() => CommandCompletion.Suggest(text, caret, history, repo, cwd, explicitRequest, message => warning = message));
        if (session.Request != id || session.Running || !session.Panel.IsVisible || !input.IsFocused || cwd != session.Directory) return;
        session.Heading.Text = $"补全建议 · {options.Length} 项";
        session.Warning.IsVisible = warning != null;
        ToolTip.SetTip(session.Warning, warning == null ? null : "动态补全暂不可用：" + warning);
        session.Suggestions.ItemsSource = options;
        session.Suggestions.SelectedIndex = options.Length > 0 ? 0 : -1;
        session.Popup.IsOpen = options.Length > 0;
    }
    private void AcceptCompletion(ShellSession session)
    {
        if (!session.Popup.IsOpen || session.Suggestions.SelectedItem is not Completion item) return;
        session.Popup.IsOpen = false;
        session.Input.Text = item.Value;
        session.Input.CaretIndex = item.Caret;
        session.Input.Focus();
    }
    private async Task HandleTerminal(TerminalControl terminal, KeyEventArgs e)
    {
        var session = sessions[terminal];
        var input = session.Input;
        var gesture = new KeyGesture(e.Key, e.KeyModifiers).ToString();
        if (!shellShortcuts.TryGetValue(gesture, out var action)) return;
        var popup = session.Popup;
        if (action == "terminalInterrupt" && input.SelectionStart != input.SelectionEnd) return;
        if (action == "terminalAcceptPrediction" && (!popup.IsOpen || string.IsNullOrEmpty(session.Ghost.Text) ||
            input.SelectionStart != input.SelectionEnd || input.CaretIndex != input.Text?.Length)) return;
        if (action == "terminalAccept" && !popup.IsOpen) return;
        e.Handled = true;
        switch (action)
        {
            case "terminalExecute": SubmitCommand(terminal); break;
            case "terminalInterrupt": if (session.Running) terminal.SendText("\u0003"); break;
            case "terminalSuggestions": await Suggest(session, true); break;
            case "terminalDismiss": session.Request++; popup.IsOpen = false; break;
            case "terminalAcceptPrediction":
            case "terminalAccept":
                AcceptCompletion(session);
                break;
            case "terminalPrevious":
            case "terminalNext":
                int direction = action == "terminalNext" ? 1 : -1;
                if (popup.IsOpen && session.Suggestions.ItemCount > 0)
                {
                    var list = session.Suggestions;
                    list.SelectedIndex = (list.SelectedIndex + direction + list.ItemCount) % list.ItemCount;
                    list.ScrollIntoView(list.SelectedIndex);
                }
                else if (!session.Running && session.History.Count > 0)
                {
                    if (session.Recall == session.History.Count) session.Draft = input.Text ?? "";
                    int recall = Math.Clamp(session.Recall + direction, 0, session.History.Count);
                    input.Text = recall == session.History.Count ? session.Draft : session.History[recall];
                    session.Recall = recall;
                    input.CaretIndex = input.Text.Length;
                    session.Request++;
                }
                break;
        }
    }
    private void CloseTerminal(TerminalControl terminal)
    {
        if (!sessions.Remove(terminal, out var session)) return;
        session.Request++;
        session.Popup.IsOpen = false;
        terminal.Dispose();
        BottomContent.Children.Remove(session.Panel);
        TerminalTabs.Children.Remove(session.Header);
        var neighbor = sessions.Where(t => t.Value.Root == session.Root)
            .OrderBy(t => t.Value.Number < session.Number).ThenBy(t => Math.Abs(t.Value.Number - session.Number)).FirstOrDefault().Key;
        foreach (var map in new[] { selectedTerminals, lastTerminals })
            if (map.GetValueOrDefault(session.Root) == terminal)
            {
                if (neighbor == null) map.Remove(session.Root);
                else map[session.Root] = neighbor;
            }
        if (vm.Open && IsVisible) { ActivateTerminal(ActiveTerminal); ApplyLayout(); }
        vm.TerminalChanged();
        if (!closing && session.Running && session.Root == vm.Root) RequestRefresh();
    }
    private void CloseTerminals()
    {
        foreach (var terminal in sessions.Keys.ToArray()) CloseTerminal(terminal);
    }
}
