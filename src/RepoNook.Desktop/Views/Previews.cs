using Avalonia.Automation;
using Avalonia.Controls.Primitives;
using Avalonia.Media.Imaging;
using Avalonia.Platform;
using RepoNook.Platform.Windows;

namespace RepoNook.Desktop.Views;

public sealed partial class MainWindow
{
    private static async Task<byte[]> ReadPreview(string file, CancellationToken cancellation)
    {
        const int limit = 20 * 1024 * 1024;
        await using var input = File.OpenRead(file);
        if (input.Length > limit) throw new IOException("预览支持 20 MiB 以内的图片和 PDF");
        var bytes = new byte[input.Length];
        await input.ReadExactlyAsync(bytes, cancellation);
        return bytes;
    }

    private static async Task<Bitmap> DecodeImage(byte[] bytes, string extension, CancellationToken cancellation)
    {
        try
        {
            if (extension == ".avif") bytes = await AvifDecoder.ToPng(bytes, cancellation);
            cancellation.ThrowIfCancellationRequested();
            using var stream = new MemoryStream(bytes, writable: false);
            return new Bitmap(stream);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            throw new IOException("无法解码图片", e);
        }
    }

    private async Task PreviewBinary(string path, string ext)
    {
        var file = vm.Client().LocalPath(path);
        var workspace = vm.WorkspaceId;
        bool isPdf = ext == ".pdf";
        var image = new Image
        {
            Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = isPdf ? VerticalAlignment.Top : VerticalAlignment.Center
        };
        var viewport = new ScrollViewer
        {
            Content = image, Padding = new Thickness(20, 14),
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            VerticalScrollBarVisibility = isPdf ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled
        };
        var label = Label("");
        var prev = new Button { Content = "上一页" };
        var next = new Button { Content = "下一页" };
        var pages = Row(prev, label, next);
        pages.IsVisible = false;
        var notice = Paragraph(isPdf ? "正在读取 PDF…" : "正在读取图片…");
        notice.HorizontalAlignment = HorizontalAlignment.Center;
        var pane = new Grid { RowDefinitions = new("Auto,*"), Children = { notice, viewport } };
        Grid.SetRow(viewport, 1);
        var panel = WithToolbar(pane, new Icon { Glyph = "file-code-2" }, PathTitle(path), Label("工作目录"), ExternalButton(path), pages);
        var doc = new Document("文件 · " + path, Path.GetFileName(path), panel) { Path = path };
        int page = 0, request = 0;
        var lifetime = new CancellationTokenSource();
        byte[]? current = null;
        PdfDocument? pdf = null;
        Bitmap? bitmap = null;
        PreviewAnimation? animation = null;
        void SetError(Exception error)
        {
            var message = GitClient.Redact(error.Message);
            notice.Text = isPdf ? message : bitmap == null ? $"{path} · {message}" : message + "，当前保留上次读取的图片。";
            notice.IsVisible = true;
        }
        void Display(Bitmap value, int index)
        {
            var previous = bitmap;
            image.Source = bitmap = value;
            previous?.Dispose();
            page = index;
            viewport.Offset = default;
            pages.IsVisible = isPdf;
            prev.IsEnabled = page > 0;
            next.IsEnabled = pdf != null && page + 1 < pdf.Count;
            if (pdf != null) label.Text = $"{page + 1} / {pdf.Count}";
            AutomationProperties.SetName(image, isPdf ? $"PDF 第 {page + 1} 页" : path);
            notice.IsVisible = false;
        }
        static Bitmap Render(PdfDocument document, int index) =>
            document.Render(index, 2, (ptr, w, h, stride) =>
                new Bitmap(PixelFormat.Bgra8888, AlphaFormat.Opaque, ptr, new(w, h), new(96, 96), stride));
        void Move(int delta)
        {
            if (pdf == null) return;
            int index = Math.Clamp(page + delta, 0, pdf.Count - 1);
            try { Display(Render(pdf, index), index); }
            catch (Exception e) { SetError(e); }
        }
        prev.Click += (_, _) => Move(-1);
        next.Click += (_, _) => Move(1);
        async Task ReloadPreview()
        {
            int id = ++request;
            bool Current() => id == request && workspace == vm.WorkspaceId && tabs.Contains(doc);
            try
            {
                var bytes = await ReadPreview(file, lifetime.Token);
                if (!Current()) return;
                if (current != null && bytes.AsSpan().SequenceEqual(current)) { notice.IsVisible = false; return; }
                if (isPdf)
                {
                    var document = new PdfDocument(bytes);
                    int index = Math.Min(page, document.Count - 1);
                    Bitmap rendered;
                    try { rendered = Render(document, index); }
                    catch { document.Dispose(); throw; }
                    pdf?.Dispose();
                    pdf = document;
                    Display(rendered, index);
                }
                else
                {
                    var decoded = await DecodeImage(bytes, ext, lifetime.Token);
                    if (!Current()) { decoded.Dispose(); return; }
                    animation?.Dispose();
                    animation = null;
                    Display(decoded, 0);
                    animation = PreviewAnimation.Start(image, ext, bytes);
                }
                current = bytes;
            }
            catch (Exception e)
            {
                if (Current()) SetError(e);
            }
        }
        doc.Dispose = () =>
        {
            ++request;
            lifetime.Cancel();
            lifetime.Dispose();
            image.Source = null;
            animation?.Dispose();
            bitmap?.Dispose();
            pdf?.Dispose();
        };
        doc.Reload = ReloadPreview;
        AddDocument(doc);
        await ReloadPreview();
    }
}
