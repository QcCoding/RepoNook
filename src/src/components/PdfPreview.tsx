import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, asError } from '../lib/api';

GlobalWorkerOptions.workerSrc = worker;

export default function PdfPreview({ repository, file }: { repository: string; file: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [rendering, setRendering] = useState(true);
  useEffect(() => {
    let active = true;
    let task: ReturnType<typeof getDocument> | undefined;
    void api.filePreview(repository, file).then((data) => {
      if (!active) return;
      const assets = new URL(`${import.meta.env.BASE_URL}pdf/`, window.location.href);
      task = getDocument({
        data, disableFontFace: true, maxImageSize: 16000000, canvasMaxAreaInBytes: 64000000,
        cMapUrl: new URL('cmaps/', assets).href, standardFontDataUrl: new URL('standard_fonts/', assets).href,
        wasmUrl: new URL('wasm/', assets).href, iccUrl: new URL('iccs/', assets).href,
      });
      return task.promise.then((document) => { if (active) setPdf(document); });
    }).catch((reason: unknown) => { if (active) { setError(asError(reason).message); setRendering(false); } });
    return () => { active = false; if (task) void task.destroy().catch(() => {}); };
  }, [repository, file]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    setRendering(true); setError('');
    void pdf.getPage(page).then((source) => {
      if (!active || !canvas.current) return;
      const size = source.getViewport({ scale: 1 });
      const viewport = source.getViewport({ scale: Math.min(2, 2000 / Math.max(size.width, size.height)) });
      canvas.current.width = Math.ceil(viewport.width);
      canvas.current.height = Math.ceil(viewport.height);
      task = source.render({ canvas: canvas.current, viewport });
      return task.promise;
    }).catch((reason: unknown) => { if (active) setError(asError(reason).message); })
      .finally(() => { if (active) setRendering(false); });
    return () => { active = false; task?.cancel(); };
  }, [pdf, page]);
  return <div className="pdf-preview">
    {pdf && <div className="pdf-pagination"><button disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
      <span>{page} / {pdf.numPages}</span><button disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>下一页</button></div>}
    <div className="document-preview pdf-page">
      {rendering && <p className="panel-hint" role="status">正在读取 PDF…</p>}
      {error && <p className="panel-hint" role="alert">{error}</p>}
      <canvas ref={canvas} hidden={rendering || Boolean(error)} aria-label={`PDF 第 ${page} 页`} />
    </div>
  </div>;
}
