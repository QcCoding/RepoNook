import { useContext, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, asError } from '../lib/api';
import { LocalUpdateContext } from '../lib/local-updates';

type HexPage = Awaited<ReturnType<typeof api.readHexPage>>;
const hex = (value: number, digits = 8) => value.toString(16).toUpperCase().padStart(digits, '0');

function rows({ offset, size, bytes }: HexPage) {
  const width = hex(size).length;
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.slice(i, i + 16);
    const text = row.map(byte => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('');
    lines.push(<div key={i}>
      <span className="muted">{hex(offset + i, width)}</span>
      <span>{row.map(byte => hex(byte, 2)).join(' ').padEnd(47)}</span>
      <span className="brand-text">{text}</span>
    </div>);
  }
  return lines;
}

export function HexViewer({ repository, file }: { repository: string; file: string }) {
  const revision = useContext(LocalUpdateContext);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<HexPage>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.readHexPage(repository, file, offset).then(value => {
      if (active) { setPage(value); setError(''); }
    }).catch(reason => { if (active) setError(asError(reason).message); });
    return () => { active = false; };
  }, [repository, file, offset, revision]);

  if (error) return <p className="inline-notice" role="alert">{error}</p>;
  if (!page) return <p className="panel-hint" role="status">正在读取文件…</p>;
  if (!page.size) return <p className="panel-hint">文件为空。</p>;
  const end = page.offset + page.bytes.length;
  return <>
    <div className="hex-controls">
      <span>共 {page.size.toLocaleString()} 字节</span>
      <span className="spacer" />
      <button title="上一页" aria-label="上一页" disabled={!page.offset} onClick={() => setOffset(page.offset - 1)}><ChevronLeft size={15} /></button>
      <code>{hex(page.offset)} – {hex(end - 1)}</code>
      <button title="下一页" aria-label="下一页" disabled={end >= page.size} onClick={() => setOffset(end)}><ChevronRight size={15} /></button>
    </div>
    <div className="document-content hex-content" key={page.offset} tabIndex={0} aria-label="十六进制内容">
      <div className="hex-lines"><div className="muted"><span>偏移</span>
        <span>00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F</span><span>ASCII</span></div>{rows(page)}</div>
    </div>
  </>;
}
