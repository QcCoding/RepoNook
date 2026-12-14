using AvaloniaEdit.Document;
using AvaloniaEdit.Rendering;

namespace RepoNook.Desktop.Controls;

internal sealed class DiffColors(bool dark) : DocumentColorizingTransformer
{
    private readonly IBrush added = Brush.Parse(dark ? "#213d2d" : "#def1dc");
    private readonly IBrush removed = Brush.Parse(dark ? "#4e2a2d" : "#fce4e2");
    private readonly IBrush header = Brush.Parse(dark ? "#292f43" : "#e4eaf8");
    protected override void ColorizeLine(DocumentLine line)
    {
        if (line.Length == 0) return;
        var color = CurrentContext.Document.GetCharAt(line.Offset) switch { '+' => added, '-' => removed, '@' => header, _ => null };
        if (color != null) ChangeLinePart(line.Offset, line.EndOffset, e => e.TextRunProperties.SetBackgroundBrush(color));
    }
}

internal sealed class AddedLines(Patch.Block[] blocks, bool dark) : DocumentColorizingTransformer
{
    private readonly IBrush added = Brush.Parse(dark ? "#213d2d" : "#def1dc");
    protected override void ColorizeLine(DocumentLine line)
    {
        if (line.Length > 0 && blocks.Any(b => line.LineNumber >= b.After && line.LineNumber < b.After + b.Added))
            ChangeLinePart(line.Offset, line.EndOffset, e => e.TextRunProperties.SetBackgroundBrush(added));
    }
}

// Default language definitions use blue and maroon on a white editor. Adjust
// those dark tokens at render time without mutating shared syntax definitions.
internal sealed class SyntaxContrast : DocumentColorizingTransformer
{
    protected override void ColorizeLine(DocumentLine line)
    {
        if (line.Length == 0 || CurrentContext.TextView.ActualThemeVariant != Avalonia.Styling.ThemeVariant.Dark) return;
        ChangeLinePart(line.Offset, line.EndOffset, element =>
        {
            if (element.TextRunProperties.ForegroundBrush is not ISolidColorBrush brush) return;
            var c = brush.Color;
            if (c.R * 3 + c.G * 6 + c.B >= 1280) return;
            var adjusted = c.B > c.R && c.B > c.G ? "#82bafa" :
                c.R > c.G && c.R >= c.B ? "#e6ad94" : c.G > c.R ? "#9bc889" : "#d6d6dd";
            element.TextRunProperties.SetForegroundBrush(Brush.Parse(adjusted));
        });
    }
}
