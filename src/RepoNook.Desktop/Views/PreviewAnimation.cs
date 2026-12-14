using Avalonia.Media.Imaging;
using Avalonia.Platform;
using Avalonia.VisualTree;
using SkiaSharp;

namespace RepoNook.Desktop.Views;

// The first frame belongs to the document. Keep just one decoded animation frame
// and let the codec composite partial frames using the file's disposal rules.
internal sealed class PreviewAnimation : IDisposable
{
    private readonly Image image;
    private readonly SKCodec codec;
    private readonly SKCodecFrameInfo[] frames;
    private readonly SKBitmap pixels;
    private readonly DispatcherTimer timer = new();
    private Bitmap? current;
    private int frame, repeats;

    private PreviewAnimation(Image image, SKCodec codec, SKCodecFrameInfo[] frames)
    {
        this.image = image;
        this.codec = codec;
        this.frames = frames;
        pixels = new SKBitmap(codec.Info.Width, codec.Info.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
        timer.Interval = Delay(frames[0]);
        timer.Tick += Advance;
        timer.Start();
    }

    public static PreviewAnimation? Start(Image image, string extension, byte[] bytes)
    {
        if (extension is not (".gif" or ".webp")) return null;
        using var source = SKData.CreateCopy(bytes);
        var codec = SKCodec.Create(source);
        if (codec == null) return null;
        try
        {
            if (codec.FrameCount > 1 && codec.FrameInfo is { Length: > 1 } frames)
                return new PreviewAnimation(image, codec, frames);
        }
        catch
        {
            codec.Dispose();
            throw;
        }
        codec.Dispose();
        return null;
    }

    private static TimeSpan Delay(SKCodecFrameInfo info) =>
        TimeSpan.FromMilliseconds(info.Duration <= 10 ? 100 : info.Duration);

    private void Advance(object? sender, EventArgs args)
    {
        if (!image.IsEffectivelyVisible || !image.IsAttachedToVisualTree()) return;
        if (++frame == frames.Length)
        {
            if (codec.RepetitionCount >= 0 && repeats++ >= codec.RepetitionCount) { timer.Stop(); return; }
            frame = 0;
        }
        if (codec.GetPixels(pixels.Info, pixels.GetPixels(), new SKCodecOptions(frame)) != SKCodecResult.Success)
        {
            timer.Stop();
            return;
        }
        var previous = current;
        image.Source = current = new Bitmap(PixelFormat.Bgra8888, AlphaFormat.Premul, pixels.GetPixels(),
            new(pixels.Width, pixels.Height), new(96, 96), pixels.RowBytes);
        previous?.Dispose();
        timer.Interval = Delay(frames[frame]);
    }

    public void Dispose()
    {
        timer.Stop();
        timer.Tick -= Advance;
        current?.Dispose();
        pixels.Dispose();
        codec.Dispose();
    }
}
