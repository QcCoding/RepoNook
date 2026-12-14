using Avalonia;
using Avalonia.Controls.Primitives;
using Avalonia.Media;

namespace RepoNook.Desktop.Controls;

// Lucide geometry from the original workbench. See Lucide.LICENSE.txt.
public sealed class Icon : TemplatedControl
{
    public static readonly StyledProperty<string> GlyphProperty =
        AvaloniaProperty.Register<Icon, string>(nameof(Glyph), "file");
    public string Glyph { get => GetValue(GlyphProperty); set => SetValue(GlyphProperty, value); }
    static Icon() => AffectsRender<Icon>(GlyphProperty, ForegroundProperty);
    public Icon() { Width = 16; Height = 16; IsHitTestVisible = false; }

    private static readonly Dictionary<string, Geometry> Cache = [];
    public override void Render(DrawingContext context)
    {
        if (!Cache.TryGetValue(Glyph, out var geometry))
            Cache[Glyph] = geometry = Geometry.Parse(Path(Glyph));
        using (context.PushTransform(Matrix.CreateScale(Bounds.Width / 24, Bounds.Height / 24)))
            context.DrawGeometry(null, new Pen(Foreground, 1.85, lineCap: PenLineCap.Round, lineJoin: PenLineJoin.Round), geometry);
    }
    private static string Path(string glyph) => glyph switch
    {
        "info" => "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z M12 11v5 M12 7v1",
        "git-branch" => "M15 6a9 9 0 0 0-9 9V3 M15 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
        "git-commit-horizontal" => "M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M3 12L9 12 M15 12L21 12",
        "git-merge" => "M15 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M6 21V9a9 9 0 0 0 9 9",
        "folder-open" => "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
        "folder-git-2" => "M18 19a5 5 0 0 1-5-5v8 M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5 M11 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z M18 19a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z",
        "folder" => "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
        "download" => "M12 15V3 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5",
        "arrow-down-to-line" => "M12 17V3 M6 11l6 6 6-6 M19 21H5",
        "arrow-up-from-line" => "m18 9-6-6-6 6 M12 3v14 M5 21h14",
        "settings-2" => "M14 17H5 M19 7h-9 M14 17a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M4 7a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
        "panel-left" => "M3 3h18v18h-18Z M9 3v18",
        "panel-bottom" => "M3 3h18v18h-18Z M3 15h18",
        "panel-right" => "M3 3h18v18h-18Z M15 3v18",
        "sun" => "M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z M12 2v2 M12 20v2 M4.93 4.93l1.41 1.41 M17.66 17.66l1.41 1.41 M2 12h2 M20 12h2 M6.34 17.66l-1.41 1.41 M19.07 4.93l-1.41 1.41",
        "moon" => "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401",
        "minus" => "M5 12h14",
        "square" => "M3 3h18v18h-18Z",
        "x" => "M18 6 6 18 M6 6l12 12",
        "plus" => "M5 12h14 M12 5v14",
        "chevron-down" => "m6 9 6 6 6-6",
        "history" => "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5 M12 7v5l4 2",
        "trash-2" => "M3 6H21 M9 6V4Q9 2 11 2H13Q15 2 15 4V6 M5 6V20Q5 22 7 22H17Q19 22 19 20V6 M10 10V18 M14 10V18",
        "corner-down-left" => "M20 4V12Q20 15 17 15H4 M10 9L4 15L10 21",
        "command" => "M9 6A3 3 0 1 0 6 9H18A3 3 0 1 0 15 6V18A3 3 0 1 0 18 15H6A3 3 0 1 0 9 18V6",
        "clipboard-list" => "M9 5H6Q4 5 4 7V20Q4 22 6 22H18Q20 22 20 20V7Q20 5 18 5H15 M9 3H15V7H9Z M8 12H8.1 M11 12H16 M8 16H8.1 M11 16H16",
        "files" => "M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8 M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706z M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1",
        "refresh-cw" => "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16 M8 16H3v5",
        "search" => "m21 21-4.34-4.34 M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z",
        "sliders-horizontal" => "M10 5H3 M12 19H3 M14 3v4 M16 17v4 M21 12h-9 M21 19h-5 M21 5h-7 M8 10v4 M8 12H3",
        "git-compare" => "M8 6a3 3 0 1 1-6 0a3 3 0 1 1 6 0 M22 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0 M5 9v7a2 2 0 0 0 2 2h3 M14 6h3a2 2 0 0 1 2 2v7",
        "file-code-2" => "M4 12.15V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-3.35 M14 2v5a1 1 0 0 0 1 1h5 M5 16l-3 3 3 3 M9 22l3-3-3-3",
        "file" => "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z M14 2v5a1 1 0 0 0 1 1h5",
        "tag" => "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z M7 7.5a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0Z",
        "archive" => "M2 3h20v5h-20Z M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8 M10 12h4",
        "cloud" => "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z",
        "terminal" => "M12 19h8 M4 17l6-6-6-6",
        "list" => "M3 5h.01 M3 12h.01 M3 19h.01 M8 5h13 M8 12h13 M8 19h13",
        "check" => "M20 6 9 17l-5-5",
        "ellipsis" => "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
        "chevron-right" => "m9 18 6-6-6-6",
        "pin" => "M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
        "columns-2" => "M3 3h18v18h-18Z M12 3v18",
        "save" => "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7 M7 3v4a1 1 0 0 0 1 1h7",
        "arrow-up" => "m5 12 7-7 7 7 M12 19V5",
        "arrow-down" => "M12 5v14 M19 12l-7 7-7-7",
        "undo-2" => "M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11",
        "clock" => "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z M12 6v6l4 2",
        "play" => "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z",
        "copy" => "M8 8h14v14h-14Z M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
        "circle-dot" => "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
        "list-tree" => "M8 5h13 M13 12h8 M13 19h8 M3 10a2 2 0 0 0 2 2h3 M3 5v12a2 2 0 0 0 2 2h3",
        "git-pull-request" => "M15 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z M13 6h3a2 2 0 0 1 2 2v7 M6 9L6 21",
        "filter" => "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z",
        "code" => "m16 18 6-6-6-6 M8 6l-6 6 6 6",
        "circle-help" => "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3 M12 17h.01",
        "settings" => "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915 M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
        "book-open" => "M12 7v14 M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
        "arrow-left" => "m12 19-7-7 7-7 M19 12H5",
        "arrow-right" => "M5 12h14 M12 5l7 7-7 7",
        "square-terminal" => "m7 11 2-2-2-2 M11 13h4 M3 3h18v18h-18Z",
        "star" => "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z",
        "chevrons-down" => "m7 6 5 5 5-5 M7 13l5 5 5-5",
        "folder-tree" => "M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z M3 5a2 2 0 0 0 2 2h3 M3 3v13a2 2 0 0 0 2 2h3",
        _ => throw new ArgumentException(glyph)
    };
}
