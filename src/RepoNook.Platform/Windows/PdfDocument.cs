using System.Runtime.InteropServices;

namespace RepoNook.Platform.Windows;

// PDFium owns page and bitmap handles. Keep their lifetimes inside one call.
public sealed partial class PdfDocument : IDisposable
{
    [LibraryImport("pdfium")] private static partial void FPDF_InitLibrary();
    [LibraryImport("pdfium")] private static partial nint FPDF_LoadMemDocument64(nint data, nuint size, nint password);
    [LibraryImport("pdfium")] private static partial void FPDF_CloseDocument(nint doc);
    [LibraryImport("pdfium")] private static partial int FPDF_GetPageCount(nint doc);
    [LibraryImport("pdfium")] private static partial nint FPDF_LoadPage(nint doc, int index);
    [LibraryImport("pdfium")] private static partial float FPDF_GetPageWidthF(nint page);
    [LibraryImport("pdfium")] private static partial float FPDF_GetPageHeightF(nint page);
    [LibraryImport("pdfium")] private static partial void FPDF_ClosePage(nint page);
    [LibraryImport("pdfium")] private static partial nint FPDFBitmap_Create(int width, int height, int alpha);
    [LibraryImport("pdfium")] private static partial nint FPDFBitmap_GetBuffer(nint image);
    [LibraryImport("pdfium")] private static partial int FPDFBitmap_GetStride(nint image);
    [LibraryImport("pdfium")] private static partial int FPDFBitmap_FillRect(nint image, int x, int y, int width, int height, uint color);
    [LibraryImport("pdfium")] private static partial void FPDFBitmap_Destroy(nint image);
    [LibraryImport("pdfium")] private static partial void FPDF_RenderPageBitmap(nint image, nint page, int x, int y, int width, int height, int rotation, int flags);

    private nint handle;
    private GCHandle source;
    public int Count { get; }
    static PdfDocument() => FPDF_InitLibrary();
    public PdfDocument(byte[] bytes)
    {
        // PDFium reads lazily, so the source must stay pinned until FPDF_CloseDocument.
        source = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try
        {
            handle = FPDF_LoadMemDocument64(source.AddrOfPinnedObject(), (nuint)bytes.Length, 0);
            if (handle == 0) throw new IOException("无法打开 PDF，文件损坏或需要密码。");
            Count = FPDF_GetPageCount(handle);
            if (Count == 0) throw new IOException("无法加载 PDF 页面。");
        }
        catch { Dispose(); throw; }
    }
    public T Render<T>(int index, double zoom, Func<nint, int, int, int, T> copy)
    {
        ObjectDisposedException.ThrowIf(handle == 0, this);
        var page = FPDF_LoadPage(handle, index);
        if (page == 0) throw new IOException("无法加载 PDF 页面。");
        try
        {
            var width = FPDF_GetPageWidthF(page);
            var height = FPDF_GetPageHeightF(page);
            zoom = Math.Min(zoom, 2000d / Math.Max(width, height));
            int w = Math.Clamp((int)Math.Ceiling(width * zoom), 1, 2000);
            int h = Math.Clamp((int)Math.Ceiling(height * zoom), 1, 2000);
            var image = FPDFBitmap_Create(w, h, 1);
            if (image == 0) throw new IOException("无法分配 PDF 画面。");
            try
            {
                FPDFBitmap_FillRect(image, 0, 0, w, h, 0xffffffff);
                FPDF_RenderPageBitmap(image, page, 0, 0, w, h, 0, 1);
                return copy(FPDFBitmap_GetBuffer(image), w, h, FPDFBitmap_GetStride(image));
            }
            finally { FPDFBitmap_Destroy(image); }
        }
        finally { FPDF_ClosePage(page); }
    }
    public void Dispose()
    {
        if (handle != 0) FPDF_CloseDocument(handle);
        handle = 0;
        if (source.IsAllocated) source.Free();
    }
}
