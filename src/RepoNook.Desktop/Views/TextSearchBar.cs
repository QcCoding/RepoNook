using Avalonia.Automation;
using AvaloniaEdit;
using AvaloniaEdit.Document;
using AvaloniaEdit.Rendering;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private sealed class MatchColors : DocumentColorizingTransformer
    {
        public int[] Starts = [];
        public int Width, Current = -1;
        private static readonly IBrush Selected = Brush.Parse("#ff9e49"), Other = Brush.Parse("#ffe486");
        protected override void ColorizeLine(DocumentLine line)
        {
            int index = Array.BinarySearch(Starts, line.Offset);
            for (int i = index < 0 ? ~index : index; i < Starts.Length && Starts[i] < line.EndOffset; i++)
            {
                var start = Starts[i];
                var color = start == Current ? Selected : Other;
                ChangeLinePart(start, Math.Min(start + Width, line.EndOffset), element =>
                {
                    element.TextRunProperties.SetBackgroundBrush(color);
                    element.TextRunProperties.SetForegroundBrush(Brushes.Black);
                });
            }
        }
    }

    private sealed record SearchSource(TextEditor Editor, int Prefix = 0);
    private sealed class TextSearchBar
    {
        private readonly Document document;
        private readonly TextBox query = new() { PlaceholderText = "查找文本", MinWidth = 110 };
        private readonly TextBlock count = Label("输入关键词");
        private readonly Button previous, next;
        private readonly List<(SearchSource Source, MatchColors Colors)> sources = [];
        private readonly List<(int Source, int Offset)> matches = [];
        private int index;
        public Border Host { get; }
        public TextSearchBar(MainWindow window, Document doc)
        {
            document = doc;
            previous = window.ActionButton("", () => Move(-1), "arrow-up", "上一个匹配 (Shift+Enter)");
            next = window.ActionButton("", () => Move(1), "arrow-down", "下一个匹配 (Enter)");
            var close = window.ActionButton("", Close, "x", "关闭查找 (Esc)");
            AutomationProperties.SetName(query, "查找文本");
            AutomationProperties.SetName(previous, "上一个匹配");
            AutomationProperties.SetName(next, "下一个匹配");
            AutomationProperties.SetName(close, "关闭查找");
            Host = new Border { Classes = { "bar" }, Padding = new Thickness(6, 2),
                Child = WithAction(query, Row(count, previous, next, close)), IsVisible = false };
            AutomationProperties.SetName(Host, "文本查找");
            query.TextChanging += (_, _) => { index = 0; Scan(); };
            query.KeyDown += (_, e) =>
            {
                if (e.Key == Key.Enter) { _ = Move(e.KeyModifiers.HasFlag(KeyModifiers.Shift) ? -1 : 1); e.Handled = true; }
            };
            doc.View.KeyDown += (_, e) =>
            {
                if (e.Key == Key.Escape && Host.IsVisible) { _ = Close(); e.Handled = true; }
            };
        }
        private void Changed(object? sender, EventArgs args) => Scan();
        private void Detach()
        {
            foreach (var (source, colors) in sources)
            {
                source.Editor.TextChanged -= Changed;
                source.Editor.TextArea.TextView.LineTransformers.Remove(colors);
                source.Editor.TextArea.TextView.Redraw();
            }
            sources.Clear();
            matches.Clear();
        }
        public void Refresh()
        {
            Detach();
            if (!Host.IsVisible) return;
            foreach (var source in document.SearchSources ?? (document.Editor == null ? [] : new[] { new SearchSource(document.Editor) }))
            {
                var colors = new MatchColors();
                sources.Add((source, colors));
                source.Editor.TextChanged += Changed;
                source.Editor.TextArea.TextView.LineTransformers.Add(colors);
            }
            Scan();
        }
        public void Show()
        {
            document.BeforeSearch?.Invoke();
            Host.IsVisible = true;
            Refresh();
            query.Focus();
            query.SelectAll();
        }
        public Task Close()
        {
            Detach();
            Host.IsVisible = false;
            document.Finding?.Invoke(false);
            document.Editor?.Focus();
            return Task.CompletedTask;
        }
        private void Scan()
        {
            matches.Clear();
            var text = query.Text ?? "";
            document.Finding?.Invoke(text.Length > 0);
            for (int i = 0; i < sources.Count; ++i)
            {
                var (source, colors) = sources[i];
                var content = source.Editor.Text;
                var start = matches.Count;
                if (text.Length != 0)
                {
                    for (int offset = 0; offset < content.Length;)
                    {
                        var found = content.IndexOf(text, offset, StringComparison.OrdinalIgnoreCase);
                        if (found < 0) break;
                        offset = found + text.Length;
                        if (source.Prefix > 0 && source.Editor.Document.GetLocation(found).Column <= source.Prefix) continue;
                        matches.Add((i, found));
                    }
                }
                colors.Width = text.Length;
                colors.Starts = matches.Skip(start).Select(m => m.Offset).ToArray();
            }
            if (document.BlameList?.ItemsSource is Attribution[] lines && text.Length != 0)
            {
                for (int i = 0; i < lines.Length; i++)
                    for (var offset = 0; (offset = lines[i].Content.IndexOf(text, offset, StringComparison.OrdinalIgnoreCase)) >= 0; offset += text.Length)
                        matches.Add((-1, i));
            }
            index = Math.Clamp(index, 0, Math.Max(0, matches.Count - 1));
            _ = Move(0);
        }

        private Task Move(int step)
        {
            previous.IsEnabled = next.IsEnabled = matches.Count > 0;
            if (matches.Count > 0) index = (index + step + matches.Count) % matches.Count;
            count.Text = string.IsNullOrEmpty(query.Text) ? "输入关键词" :
                matches.Count == 0 ? "无匹配" : $"{index + 1} / {matches.Count}";
            for (int i = 0; i < sources.Count; i++)
            {
                var (source, colors) = sources[i];
                colors.Current = matches.Count > 0 && matches[index].Source == i ? matches[index].Offset : -1;
                source.Editor.TextArea.TextView.Redraw();
                if (colors.Current < 0) continue;
                var location = source.Editor.Document.GetLocation(colors.Current);
                source.Editor.ScrollTo(location.Line, location.Column);
            }
            if (document.BlameList is { } list && matches.Count > 0)
            {
                list.SelectedIndex = matches[index].Offset;
                list.ScrollIntoView(list.SelectedIndex);
            }
            return Task.CompletedTask;
        }
    }

    private Task FindText()
    {
        if (active is { } doc && (doc.Editor != null || doc.BlameList != null))
        {
            if (doc.Search == null)
            {
                doc.Search = new TextSearchBar(this, doc);
                doc.View.Children.Add(doc.Search.Host);
            }
            doc.Search.Show();
        }
        return Task.CompletedTask;
    }
}
