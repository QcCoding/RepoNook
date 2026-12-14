using Avalonia.Automation;
using Avalonia.Interactivity;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private string ShortcutTitle(string id) => localLabels.TryGetValue(id, out var label) ? label : commands[id].Title;

    private static string FormatShortcut(string binding) => string.Join(" + ", binding.Split('+').Select(key => key switch
    {
        "Mod" => "Ctrl / Cmd", "Cmd" or "Meta" => "Cmd", "Backquote" or "OemTilde" => "`",
        "Plus" or "OemPlus" => "+", "Space" => "空格", "Escape" => "Esc",
        "ArrowUp" or "Up" => "↑", "ArrowDown" or "Down" => "↓", "ArrowLeft" or "Left" => "←", "ArrowRight" or "Right" => "→",
        _ => key
    }));

    private static string? CaptureShortcut(string id, Key key, KeyModifiers modifiers)
    {
        if (key is Key.None or Key.LeftAlt or Key.RightAlt or Key.LeftCtrl or Key.RightCtrl or Key.LeftShift
            or Key.RightShift or Key.LWin or Key.RWin or Key.System or Key.Tab or Key.Escape) return null;
        bool terminal = id.StartsWith("terminal", StringComparison.Ordinal) && modifiers == KeyModifiers.None &&
            key is Key.Up or Key.Down or Key.Left or Key.Right or Key.Enter or Key.Home or Key.End or Key.PageDown or Key.PageUp;
        if (!terminal && key is not (>= Key.F1 and <= Key.F24) && (modifiers & ~KeyModifiers.Shift) == 0) return null;
        var parts = new List<string>();
        if (modifiers.HasFlag(KeyModifiers.Control)) parts.Add("Ctrl");
        if (modifiers.HasFlag(KeyModifiers.Meta)) parts.Add("Cmd");
        if (modifiers.HasFlag(KeyModifiers.Alt)) parts.Add("Alt");
        if (modifiers.HasFlag(KeyModifiers.Shift)) parts.Add("Shift");
        parts.Add(key switch
        {
            Key.OemTilde => "Backquote", Key.OemPlus => "Plus",
            Key.Up or Key.Down or Key.Left or Key.Right => "Arrow" + key,
            _ => key.ToString()
        });
        return string.Join("+", parts);
    }

    private static string? ShortcutConflict(Dictionary<string, string> bindings, string id)
    {
        static IEnumerable<KeyGesture> Concrete(string binding)
        {
            if (binding.StartsWith("Mod+", StringComparison.Ordinal))
            {
                yield return KeyGesture.Parse(NativeGesture(binding.Replace("Mod+", "Ctrl+")));
                yield return KeyGesture.Parse(NativeGesture(binding.Replace("Mod+", "Cmd+")));
            }
            else yield return KeyGesture.Parse(NativeGesture(binding));
        }
        var keys = Concrete(bindings[id]).ToHashSet();
        return bindings.Keys.FirstOrDefault(other => other != id && Concrete(bindings[other]).Any(keys.Contains));
    }

    private void NormalizeShortcuts()
    {
        var saved = vm.Preferences.Shortcuts;
        if (saved.Count == 0) return;
        Dictionary<string, string> bindings = new(defaults);
        foreach (var (id, value) in saved)
        {
            if (!defaults.ContainsKey(id) || defaults[id] == value) continue;
            try
            {
                var gesture = KeyGesture.Parse(NativeGesture(value));
                if (CaptureShortcut(id, gesture.Key, gesture.KeyModifiers) is { } normalized) bindings[id] = normalized;
            }
            catch (Exception e) when (e is ArgumentException or FormatException) { }
        }
        if (!saved.ContainsKey("find") && ShortcutConflict(bindings, "find") != null)
        {
            foreach (string candidate in new[] { "Ctrl+Shift+F", "Ctrl+Alt+F" }.Concat(Enumerable.Range(1, 24).Select(n => "F" + n)))
            {
                bindings["find"] = candidate;
                if (ShortcutConflict(bindings, "find") == null) break;
            }
        }
        vm.Preferences.Shortcuts = bindings.Keys.Any(id => ShortcutConflict(bindings, id) != null) ? new(defaults) : bindings;
    }

    private async Task EditShortcuts()
    {
        var original = defaults.Keys.ToDictionary(id => id, id => vm.Preferences.Shortcuts.GetValueOrDefault(id, defaults[id]));
        var draft = new Dictionary<string, string>(original);
        while (true)
        {
            string? capturing = null;
            var buttons = new Dictionary<string, Button>();
            var conflict = new TextBlock { IsVisible = false, TextWrapping = TextWrapping.Wrap };
            var panel = Column(new TextBlock { Text = "点击组合后按下新快捷键。支持带 Ctrl、Cmd 或 Alt 的组合及功能键。命令输入还支持方向键等单键。",
                TextWrapping = TextWrapping.Wrap }, conflict);
            void Refresh()
            {
                foreach (var (id, button) in buttons)
                {
                    button.Content = capturing == id ? "按下新组合" : FormatShortcut(draft[id]);
                    button.Classes.Set("selected", capturing == id);
                }
            }
            foreach (var id in defaults.Keys)
            {
                var label = Label(ShortcutTitle(id));
                var button = new Button { Width = 204 };
                AutomationProperties.SetName(button, "修改" + label.Text + "快捷键");
                buttons.Add(id, button);
                button.Click += (_, _) => { capturing = id; button.Focus(); Refresh(); };
                button.LostFocus += (_, _) => { if (capturing == id) { capturing = null; Refresh(); } };
                button.AddHandler(KeyDownEvent, (_, e) =>
                {
                    if (capturing != id || e.Key == Key.Tab) return;
                    e.Handled = true;
                    if (e.Key == Key.Escape) { capturing = null; Refresh(); return; }
                    if (CaptureShortcut(id, e.Key, e.KeyModifiers) is not { } binding) return;
                    var before = draft[id];
                    draft[id] = binding;
                    if (ShortcutConflict(draft, id) is { } other)
                    {
                        draft[id] = before;
                        conflict.Text = $"此组合已用于「{ShortcutTitle(other)}」。";
                        conflict.IsVisible = true;
                        return;
                    }
                    conflict.IsVisible = false;
                    capturing = null;
                    Refresh();
                }, RoutingStrategies.Tunnel);
                Grid.SetColumn(button, 1);
                panel.Children.Add(new Grid { ColumnDefinitions = new("*,Auto"), Children = { label, button } });
            }
            panel.Children.Add(ActionButton("重置", () =>
            {
                draft = new(defaults);
                conflict.IsVisible = false;
                capturing = null;
                Refresh();
                return Task.CompletedTask;
            }));
            Refresh();
            if (await Dialog("快捷键", panel, "确定", false, 560))
            {
                vm.Preferences.Shortcuts = draft;
                SetupShortcuts();
                UpdateMenus();
                await SavePreferences();
                return;
            }
            if (!original.Any(pair => pair.Value != draft[pair.Key]) ||
                await Confirm("放弃快捷键更改？", "当前更改尚未保存。", "确定放弃")) return;
        }
    }
}
