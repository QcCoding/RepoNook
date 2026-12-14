using System.Diagnostics;

namespace RepoNook.Platform.Windows;

public static class AvifDecoder
{
    public static async Task<byte[]> ToPng(byte[] bytes, CancellationToken cancellation)
    {
        var temp = Directory.CreateTempSubdirectory("RepoNook-preview-");
        var source = Path.Combine(temp.FullName, "source.avif");
        var output = Path.Combine(temp.FullName, "preview.png");
        try
        {
            // Both names are controlled by the viewer. The decoder never reads repository paths.
            await File.WriteAllBytesAsync(source, bytes, cancellation);
            using var decoder = new Process
            {
                StartInfo = new(Path.Combine(AppContext.BaseDirectory, "libavif", "avifdec.exe"))
                {
                    WorkingDirectory = temp.FullName,
                    ArgumentList = { "-j", "2", "--depth", "8", "--png-compress", "1", "--", "source.avif", "preview.png" },
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                }
            };
            decoder.Start();
            var stdout = decoder.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            var stderr = decoder.StandardError.BaseStream.CopyToAsync(Stream.Null);
            using var stop = cancellation.Register(() =>
            {
                try { if (!decoder.HasExited) decoder.Kill(); }
                catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            });
            await Task.WhenAll(decoder.WaitForExitAsync(), stdout, stderr);
            cancellation.ThrowIfCancellationRequested();
            if (decoder.ExitCode != 0) throw new IOException("无法解码图片");
            return await File.ReadAllBytesAsync(output, cancellation);
        }
        finally
        {
            File.Delete(output);
            File.Delete(source);
            temp.Delete();
        }
    }
}
