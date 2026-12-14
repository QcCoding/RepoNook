using Avalonia.Controls.Documents;
using Avalonia.Media.Imaging;
using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using Markdig.Extensions.Tables;
using Markdig.Extensions.EmphasisExtras;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .UsePipeTables(new PipeTableOptions { UseGfmRules = true })
        .UseEmphasisExtras(EmphasisExtraOptions.Strikethrough).UseTaskLists().UseAutoLinks().Build();

    private Control Markdown(string path, string source, out Action dispose)
    {
        var body = Column();
        body.Margin = new(20, 14);
        List<IDisposable> images = [];
        var lifetime = new CancellationTokenSource();
        var cancellation = lifetime.Token;
        var git = vm.Client();
        var linkColor = Brush.Parse(vm.Preferences.Theme == "dark" ? "#b58aff" : "#6a43a5");

        async Task ShowImage(ContentControl host, string file, string ext, string alt)
        {
            try
            {
                var bytes = await ReadPreview(file, cancellation);
                var bitmap = await DecodeImage(bytes, ext, cancellation);
                if (cancellation.IsCancellationRequested) { bitmap.Dispose(); return; }
                images.Add(bitmap);
                var image = new Image { Source = bitmap, Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly };
                Avalonia.Automation.AutomationProperties.SetName(image, alt);
                host.Content = image;
                if (PreviewAnimation.Start(image, ext, bytes) is { } animation) images.Add(animation);
            }
            catch (Exception e)
            {
                if (!cancellation.IsCancellationRequested) host.Content = Paragraph($"{alt} · {GitClient.Redact(e.Message)}");
            }
        }

        bool ImageSource(LinkInline link, InlineCollection output)
        {
            if (string.IsNullOrWhiteSpace(link.Url) || link.Url.Contains(':') || link.Url.StartsWith('/') ||
                link.Url.StartsWith('\\') || Uri.IsWellFormedUriString(link.Url, UriKind.Absolute)) return false;
            try
            {
                var relative = Uri.UnescapeDataString(link.Url.Split('?', '#')[0]);
                if (Path.IsPathRooted(relative)) return false;
                var absolute = Path.GetFullPath(relative, Path.GetDirectoryName(git.LocalPath(path))!);
                var file = git.LocalPath(Path.GetRelativePath(git.Root, absolute));
                var extension = Path.GetExtension(file).ToLowerInvariant();
                if (extension is not (".png" or ".bmp" or ".jpg" or ".jpeg" or ".gif" or ".webp" or ".ico" or ".avif"))
                    return false;
                var host = new ContentControl { Content = Paragraph("正在读取图片…") };
                output.Add(new InlineUIContainer { Child = host });
                var alt = string.Concat(link.OfType<LiteralInline>().Select(item => item.Content.ToString()));
                _ = ShowImage(host, file, extension, alt);
                return true;
            }
            catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { return false; }
        }

        void Inlines(ContainerInline input, InlineCollection output)
        {
            foreach (var node in input)
            {
                switch (node)
                {
                    case LiteralInline literal: output.Add(new Run(literal.Content.ToString())); break;
                    case CodeInline code: output.Add(new Run(code.Content) { FontFamily = "Consolas", Foreground = linkColor }); break;
                    case LineBreakInline line:
                        if (line.IsHard) output.Add(new LineBreak());
                        else output.Add(new Run(" "));
                        break;
                    case LinkInline link:
                        if (link.IsImage)
                        {
                            if (!ImageSource(link, output)) Inlines(link, output);
                            break;
                        }
                        var span = new Span { Foreground = linkColor, TextDecorations = TextDecorations.Underline };
                        Inlines(link, span.Inlines);
                        output.Add(span);
                        break;
                    case EmphasisInline emphasis:
                        var styled = new Span();
                        if (emphasis.DelimiterChar == '~') styled.TextDecorations = TextDecorations.Strikethrough;
                        else if (emphasis.DelimiterCount == 2) styled.FontWeight = FontWeight.Bold;
                        else styled.FontStyle = FontStyle.Italic;
                        Inlines(emphasis, styled.Inlines);
                        output.Add(styled);
                        break;
                    case Markdig.Extensions.TaskLists.TaskList task:
                        output.Add(new Run(task.Checked ? "☑ " : "☐ ")); break;
                    case ContainerInline container: Inlines(container, output); break;
                    case AutolinkInline auto: output.Add(new Run(auto.Url) { Foreground = linkColor, TextDecorations = TextDecorations.Underline }); break;
                    case HtmlEntityInline entity: output.Add(new Run(entity.Transcoded.ToString())); break;
                }
            }
        }
        Control Render(Block block)
        {
            switch (block)
            {
                case CodeBlock code:
                    return new Border
                    {
                        Classes = { "group" },
                        Padding = new(14),
                        Child = new SelectableTextBlock
                        { Text = code.Lines.ToString(), FontFamily = "Consolas", TextWrapping = TextWrapping.Wrap }
                    };
                case ThematicBreakBlock: return new Border { Classes = { "group" }, Height = 1 };
                case LeafBlock { Inline: { } inline }:
                    var text = new SelectableTextBlock { TextWrapping = TextWrapping.Wrap, Margin = new(0, 2) };
                    if (block is HeadingBlock heading)
                    {
                        text.FontSize = Math.Max(14, 29 - heading.Level * 2);
                        text.FontWeight = FontWeight.SemiBold;
                        text.Margin = new(0, 10, 0, 4);
                    }
                    Inlines(inline, text.Inlines!);
                    return text;
                case Table table:
                    var grid = new Grid();
                    foreach (var column in table.ColumnDefinitions) grid.ColumnDefinitions.Add(new ColumnDefinition());
                    foreach (var row in table.OfType<TableRow>())
                    {
                        int index = grid.RowDefinitions.Count;
                        grid.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
                        for (int column = 0; column < row.Count; column++)
                        {
                            var cell = new Border
                            {
                                BorderBrush = Brushes.Gray,
                                BorderThickness = new(1, 1, column == row.Count - 1 ? 1 : 0, index == table.Count - 1 ? 1 : 0),
                                Padding = new(8, 4), Child = Render(row[column])
                            };
                            if (row.IsHeader) cell.Classes.Add("group");
                            Grid.SetColumn(cell, column);
                            Grid.SetRow(cell, index);
                            grid.Children.Add(cell);
                        }
                    }
                    return grid;
                case ListBlock list:
                    var entries = Column();
                    int n = int.TryParse(list.OrderedStart, out var start) ? start - 1 : 0;
                    foreach (var child in list)
                    {
                        var entry = new Grid { ColumnDefinitions = new("29,*") };
                        var label = Label(list.IsOrdered ? $"{++n}." : "•");
                        label.VerticalAlignment = VerticalAlignment.Top;
                        var content = Render(child);
                        Grid.SetColumn(content, 1);
                        entry.Children.AddRange([label, content]);
                        entries.Children.Add(entry);
                    }
                    return entries;
                case ContainerBlock group:
                    var panel = Column();
                    foreach (var item in group) panel.Children.Add(Render(item));
                    if (group is QuoteBlock)
                        return new Border { BorderThickness = new(3, 0, 0, 0), BorderBrush = linkColor, Padding = new(12, 2), Child = panel };
                    return panel;
                default: return new TextBlock();
            }
        }
        foreach (var block in Markdig.Markdown.Parse(source, Pipeline)) body.Children.Add(Render(block));
        dispose = () =>
        {
            lifetime.Cancel();
            lifetime.Dispose();
            images.ForEach(img => img.Dispose());
        };
        return new ScrollViewer { Content = body };
    }
}
