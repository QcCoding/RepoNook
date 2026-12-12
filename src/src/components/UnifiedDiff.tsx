import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Columns2, WrapText, Pilcrow, ArrowDown, ArrowUp } from 'lucide-react';
import { parseDiff, type DiffLine } from '../lib/display';
import { highlightText, useTextSearch } from '../lib/use-text-search';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';
import { TextSearchBar } from './TextSearchBar';

export function omitWhitespace(lines: DiffLine[]) {
  const result: DiffLine[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.kind !== 'remove' && line.kind !== 'add') { result.push(line); i++; continue; }
    const before: DiffLine[] = [], after: DiffLine[] = [];
    while (lines[i]?.kind === 'remove') before.push(lines[i++]);
    while (lines[i]?.kind === 'add') after.push(lines[i++]);
    const normalize = (rows: DiffLine[]) => rows.map(row => row.text.slice(1).replace(/\s+/g, '')).filter(Boolean).join('\n');
    if (normalize(before) !== normalize(after)) {
      for (const item of before) result.push(item);
      for (const item of after) result.push(item);
    } else {
      after.forEach((row, j) => result.push({ ...row, kind: 'context', text: ' ' + row.text.slice(1), oldNumber: before[j]?.oldNumber ?? null }));
    }
  }
  return result;
}

export function UnifiedDiff({ text, path, hidden, notice, close }: { text: string; path: string; hidden?: boolean; notice?: string; close: () => void }) {
  const [wrap, setWrap] = useState(true);
  const [ignore, setIgnore] = useState(false);
  const shortcuts = useContext(ShortcutContext);
  const scroll = useRef<HTMLDivElement>(null);
  const active = useRef(-1);
  const lines = useMemo(() => { const parsed = parseDiff(text); return ignore ? omitWhitespace(parsed) : parsed; }, [text, ignore]);
  const changes = useMemo(() => lines.flatMap((line, i) => ['add','remove'].includes(line.kind) && !['add','remove'].includes(lines[i-1]?.kind) ? [i] : []), [lines]);
  const segments = useMemo(() => lines.map((line, i) => ({ id: String(i), text: line.text })), [lines]);
  const search = useTextSearch(segments, path, !hidden);
  useLayoutEffect(() => { active.current = -1; }, [lines]);
  useLayoutEffect(() => { scroll.current?.querySelector('.text-search-current')?.scrollIntoView({ block: 'center' }); }, [search.current, search.request]);
  const move = (step: number) => {
    if (!changes.length) return;
    active.current = active.current < 0 && step < 0 ? changes.length - 1 : (active.current + step + changes.length) % changes.length;
    scroll.current?.children[changes[active.current]]?.scrollIntoView({ block: 'center' });
  };
  return <section className="diff-view" hidden={hidden} aria-label="统一差异" ref={search.host} tabIndex={0} onKeyDown={e => {
    const step = matchesShortcut(e.nativeEvent, shortcuts.nextDiff) ? 1 : matchesShortcut(e.nativeEvent, shortcuts.previousDiff) ? -1 : 0;
    if (step) { e.preventDefault(); move(step); }
  }}>
    <TextSearchBar search={search} />
    <div className="document-toolbar"><strong className="ellipsis" title={path}>{path}</strong><span className="tag">统一 · 只读</span><span className="spacer" />
      <span className="muted">{changes.length} 处差异</span>
      <button className="icon-button" aria-pressed={ignore} title="忽略空白差异" onClick={() => setIgnore(!ignore)}><Pilcrow size={15}/></button>
      <button className="icon-button" aria-pressed={wrap} title="自动换行" onClick={() => setWrap(!wrap)}><WrapText size={15}/></button>
      <button className="icon-button" title="上一处差异" disabled={!changes.length} onClick={() => move(-1)}><ArrowUp size={15}/></button>
      <button className="icon-button" title="下一处差异" disabled={!changes.length} onClick={() => move(1)}><ArrowDown size={15}/></button>
      <button className="icon-button" title="并排差异" onClick={close}><Columns2 size={15}/></button>
    </div>
    <div className={'unified-lines' + (wrap ? ' wrap' : '')} ref={scroll}>
      {lines.map((line, i) => <div key={i} className={line.kind}>
        <span>{line.oldNumber}</span><span>{line.newNumber}</span>
        <code>{search.open ? highlightText([{ text: line.text, className: '' }], search.query, search.current?.segment === String(i) ? search.current : undefined).map((token, n) => <span key={n} className={token.className}>{token.text}</span>) : line.text}</code>
      </div>)}
    </div>
    {notice && <div role="status" className="inline-notice">{notice}</div>}
  </section>;
}
