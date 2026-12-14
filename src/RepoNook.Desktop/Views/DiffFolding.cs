using Avalonia.Interactivity;
using AvaloniaEdit;
using AvaloniaEdit.Folding;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private static void FoldContext(Document doc, DiffLines lines, TextEditor left, TextEditor right, bool editable,
        LineEntry? target)
    {
        doc.Finding = null;
        if (lines.Folds.Length == 0) return;
        static FoldingManager Install(TextEditor editor)
        {
            var area = editor.TextArea;
            int margins = area.LeftMargins.Count;
            var manager = FoldingManager.Install(area);
            if (area.LeftMargins.Count > margins) area.LeftMargins.RemoveAt(margins);
            return manager;
        }
        var a = Install(left);
        var b = Install(right);
        var pairs = new List<(FoldingSection Left, FoldingSection? Right)>();
        static FoldingSection? Create(TextEditor editor, FoldingManager manager, int row, int count, string title)
        {
            if (row < 1 || row + count - 1 > editor.Document.LineCount) return null;
            int start = editor.Document.GetLineByNumber(row).Offset;
            int end = editor.Document.GetLineByNumber(row + count - 1).EndOffset;
            if (end <= start) return null;
            var fold = manager.CreateFolding(start, end);
            fold.Title = title;
            fold.IsFolded = true;
            return fold;
        }
        foreach (var range in lines.Folds)
        {
            int targetStart = target?.Left == true ? range.OldLine : range.NewLine;
            if (target != null && target.Line >= targetStart && target.Line < targetStart + range.Count) continue;
            if (Create(left, a, range.Row, range.Count, $"隐藏 {range.Count} 行") is not { } fold) continue;
            var other = Create(right, b, editable ? range.NewLine : range.Row, range.Count, " ");
            pairs.Add((fold, other));
        }
        bool finding = false;
        void Expand(int index)
        {
            var pair = pairs[index];
            pairs.RemoveAt(index);
            a.RemoveFolding(pair.Left);
            if (pair.Right != null) b.RemoveFolding(pair.Right);
        }
        void Hook(TextEditor editor)
        {
            var view = editor.TextArea.TextView;
            view.AddHandler(PointerPressedEvent, (_, e) =>
            {
                if (finding || !e.GetCurrentPoint(view).Properties.IsLeftButtonPressed) return;
                var row = view.GetDocumentLineByVisualTop(e.GetPosition(view).Y + editor.VerticalOffset);
                int index = pairs.FindIndex(pair => (editor == left ? pair.Left : pair.Right)?.StartOffset == row.Offset);
                if (index < 0) return;
                e.Handled = true;
                Expand(index);
            }, RoutingStrategies.Tunnel);
            // Moving a caret inside a fold expands it in AvaloniaEdit. Keep the other pane aligned.
            editor.TextArea.Caret.PositionChanged += (_, _) =>
            {
                if (finding) return;
                var offset = editor.CaretOffset;
                int index = pairs.FindIndex(pair => (editor == left ? pair.Left : pair.Right) is { } fold &&
                    fold.StartOffset < offset && offset < fold.EndOffset);
                if (index >= 0) Expand(index);
            };
        }
        Hook(left);
        Hook(right);
        doc.Finding = active =>
        {
            if (active == finding) return;
            finding = active;
            foreach (var pair in pairs)
            {
                pair.Left.IsFolded = !active;
                if (pair.Right != null) pair.Right.IsFolded = !active;
            }
        };
    }
}
