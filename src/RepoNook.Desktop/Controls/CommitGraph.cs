using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Styling;
using RepoNook.Core.Models;

namespace RepoNook.Desktop.Controls;

public sealed class CommitGraph : Control
{
    public static readonly StyledProperty<GraphRow?> RowProperty =
        AvaloniaProperty.Register<CommitGraph, GraphRow?>(nameof(Row));
    public GraphRow? Row { get => GetValue(RowProperty); set => SetValue(RowProperty, value); }
    static CommitGraph() => AffectsRender<CommitGraph>(RowProperty);
    public CommitGraph() => ActualThemeVariantChanged += (_, _) => InvalidateVisual();

    private static readonly IBrush[] Dark =
        new[] { "#b58aff", "#58b8d1", "#d8b66d", "#86c995", "#ed9696", "#8597ed" }.Select(Brush.Parse).ToArray();
    private static readonly IBrush[] Light =
        new[] { "#7950ac", "#2c6b85", "#835e12", "#226d39", "#b42c3b", "#5656a5" }.Select(Brush.Parse).ToArray();

    public override void Render(DrawingContext context)
    {
        if (Row is not { } row || Bounds.Width <= 0) return;
        var palette = ActualThemeVariant == ThemeVariant.Light ? Light : Dark;
        double middle = Bounds.Height / 2;
        static double X(int lane) => 14 + lane * 16;
        foreach (var edge in row.Edges)
        {
            var pen = new Pen(palette[edge.Color % palette.Length], 1.6);
            var from = X(edge.From);
            var to = X(edge.To);
            if (edge.Top) context.DrawLine(pen, new(from, 0), new(to, middle));
            else if (from == to) context.DrawLine(pen, new(from, middle), new(to, Bounds.Height));
            else
            {
                var curve = new StreamGeometry();
                using (var path = curve.Open())
                {
                    path.BeginFigure(new(from, middle), false);
                    path.CubicBezierTo(new(from, middle + 9), new(to, middle + 9), new(to, Bounds.Height));
                    path.EndFigure(false);
                }
                context.DrawGeometry(null, pen, curve);
            }
        }
        context.DrawEllipse(this.FindResource("Editor") as IBrush, new Pen(palette[row.Color % palette.Length], 2),
            new(X(row.Lane), middle), 4, 4);
    }
}
