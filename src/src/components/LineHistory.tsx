import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RangeSet, type Compartment } from '@codemirror/state';
import { GutterMarker, lineNumberMarkers, type EditorView } from '@codemirror/view';
import { createPortal } from 'react-dom';
import { GitCommitHorizontal, Info, X } from 'lucide-react';
import { api, asError } from '../lib/api';
import { LocalUpdateContext } from '../lib/local-updates';
import { lineOrigins } from '../lib/line-history';
import { formatDate } from '../lib/display';
import type { LineAttribution, LineHistoryEntry, LineHistoryPage } from '../types';

export interface LineHistoryProps { repository: string; revision?: string; onOpen: (entry: LineHistoryEntry) => void }

export function configureHistoryGutter(view: EditorView, compartment: Compartment, historyHost: HTMLElement, active: boolean) {
  const marker = new class extends GutterMarker {
    toDOM() {
      // CodeMirror can render the new row before removing the old marker.
      // Give each row its own node and move only the React portal inside it.
      const slot = document.createElement('span');
      slot.className = 'line-history-slot';
      slot.append(historyHost);
      return slot;
    }
  }();
  view.dom.querySelector('.cm-gutters')?.setAttribute('aria-hidden', String(!active));
  view.dispatch({ effects: compartment.reconfigure(active ? [
    lineNumberMarkers.compute(['selection', 'doc'], state => RangeSet.of(marker.range(state.doc.lineAt(state.selection.main.head).from))),
  ] : []) });
}

export function LineHistoryAnnotation({ repository, revision: sourceRevision, file, original, value, active, onOpen, currentLine: line = 1, anchorHost, onFocusEditor }: LineHistoryProps & {
  file: string; original: string; value: string; active: boolean;
  currentLine?: number; anchorHost?: HTMLElement | null; onFocusEditor?: () => void;
}) {
  const revision = useContext(LocalUpdateContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mode, setMode] = useState<'closed' | 'preview' | 'history'>('closed');
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [attempt, setAttempt] = useState(0);
  const source = useMemo(() => ({ pending: null as Promise<LineAttribution[]> | null, pages: new Map<string, Promise<LineHistoryPage>>() }), [repository, file, original, revision, sourceRevision]);
  const [annotations, setAnnotations] = useState<{ source: typeof source; lines: LineAttribution[]; error: string }>();
  const mapping = useMemo(() => lineOrigins(original, value), [original, value]);
  const originalLine = sourceRevision ? line : mapping[line - 1]?.line;
  const attributions = useMemo(() => new Map(annotations?.source === source ? annotations.lines.map(item => [item.line, item] as const) : []), [annotations, source]);
  const attribution = originalLine ? attributions.get(originalLine) : undefined;
  const pending = annotations?.source !== source;
  const annotationError = annotations?.source === source ? annotations.error : '';
  const uncommitted = !attribution || mapping[line - 1]?.modified || /^0+$/.test(attribution.hash);
  const committed = attribution && originalLine ? !/^0+$/.test(attribution.hash) ? attribution
    : attribution.previous ? { ...attribution, hash: attribution.previous.hash, originalLine: attribution.previous.line, originalPath: attribution.previous.path } : undefined : undefined;
  const originKey = committed ? `${committed.hash}\0${committed.originalPath}\0${committed.originalLine}` : '';
  const [skip, setSkip] = useState(0);
  const [history, setHistory] = useState<{ key: string; page: LineHistoryPage }>();
  const [historyError, setHistoryError] = useState('');
  const [loading, setLoading] = useState(false);
  const currentHistory = history?.key === originKey ? history.page : undefined;

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const request = source.pending ??= sourceRevision ? api.lineAnnotations(repository, file, original, sourceRevision) : api.lineAnnotations(repository, file, original);
    void request.then(lines => { if (alive) setAnnotations({ source, lines, error: '' }); }).catch(reason => {
      source.pending = null;
      if (alive) setAnnotations({ source, lines: [], error: asError(reason).message });
    });
    return () => { alive = false; };
  }, [source, active, attempt, repository, file, original, sourceRevision]);
  useEffect(() => { clearTimeout(timer.current); setMode('closed'); setSkip(0); setHistoryError(''); }, [line, originKey, source, active]);
  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (mode === 'closed' || !committed || !active) return;
    let alive = true;
    setLoading(true); setHistoryError('');
    const key = `${originKey}\0${skip}`;
    let request = source.pages.get(key);
    if (!request) {
      request = api.lineHistory(repository, committed.originalPath, committed.hash, committed.originalLine, skip);
      if (source.pages.size >= 100) source.pages.delete(source.pages.keys().next().value!);
      source.pages.set(key, request);
    }
    void request.then(page => {
      if (alive) setHistory(previous => ({ key: originKey, page: { ...page, entries: skip && previous?.key === originKey
        ? [...previous.page.entries.slice(0, skip), ...page.entries] : page.entries } }));
    }).catch(reason => { source.pages.delete(key); if (alive) setHistoryError(asError(reason).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [mode === 'closed', originKey, skip, source, active, attempt, repository]);

  const close = () => {
    clearTimeout(timer.current); setMode('closed');
    if (popup.current?.contains(document.activeElement)) onFocusEditor?.();
  };
  useEffect(() => {
    if (mode === 'closed') return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !popup.current?.contains(event.target) && !anchor.current?.contains(event.target)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); close(); } };
    // Gutters move with their scroll container. Dismiss a detached preview,
    // while allowing the popup and its nested patch to scroll independently.
    const scroll = (event: Event) => { if (event.target instanceof Node && !popup.current?.contains(event.target)) close(); };
    document.addEventListener('pointerdown', outside); window.addEventListener('keydown', escape, true);
    window.addEventListener('scroll', scroll, true);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', escape, true); window.removeEventListener('scroll', scroll, true); };
  }, [mode]);
  useLayoutEffect(() => {
    if (mode === 'closed' || !anchor.current || !popup.current) return;
    const rect = anchor.current.getBoundingClientRect();
    const panel = popup.current.getBoundingClientRect();
    setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - panel.width - 12)),
      top: Math.max(12, Math.min(rect.bottom + 5, window.innerHeight - panel.height - 12)) });
  }, [mode, currentHistory, historyError]);
  const leave = () => { clearTimeout(timer.current); if (mode !== 'history') timer.current = setTimeout(() => setMode('closed'), 200); };
  const enter = () => { clearTimeout(timer.current); if (mode === 'closed') timer.current = setTimeout(() => { setSkip(0); setMode('preview'); }, 250); };
  const open = (entry: LineHistoryEntry) => { close(); onOpen(entry); };
  const summary = pending ? '正在读取行来源…' : annotationError ? '行历史读取失败' : uncommitted
    ? committed ? '未提交修改 · 查看修改前的历史' : '新增行 · 尚无对应历史' : committed
    ? `${formatDate(new Date(committed.time * 1000).toISOString())} · ${committed.author} · ${committed.summary}` : '未提交 · 当前行尚无提交归属';
  if (!active || !anchorHost) return null;
  const icon = <button ref={anchor} type="button" className="line-history-icon" style={{ top: 0 }}
      aria-label={`第 ${line} 行提交历史`} aria-expanded={mode !== 'closed'} title={summary}
      onMouseEnter={enter} onMouseLeave={leave} onClick={() => { clearTimeout(timer.current); setSkip(0); setMode(mode === 'history' ? 'closed' : 'history'); }}>
      <Info size={18} />
    </button>;
  return <>
    {createPortal(icon, anchorHost)}
    {mode !== 'closed' && createPortal(<div ref={popup} className="line-history-popover" style={position} role="dialog" aria-label={`第 ${line} 行提交历史详情`}
      onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={leave} onWheel={event => event.stopPropagation()}>
      <div className="line-history-heading"><GitCommitHorizontal size={16} /><strong>第 {line} 行 · {mode === 'history' ? '改动历史' : '最近提交'}</strong><span className="spacer" />
        <button className="icon-button" aria-label="关闭行历史" onClick={close}><X size={14} /></button></div>
      {pending ? <p role="status">正在读取行来源…</p> : annotationError ? <p role="alert">{annotationError}<button onClick={() => setAttempt(value => value + 1)}>重试</button></p>
        : !committed ? <p>当前行是新增内容，尚无对应的提交历史。</p>
        : <>
          {uncommitted && <p className="muted">当前行有未提交修改，以下展示修改前对应行的历史。</p>}
          {(mode === 'history' ? currentHistory?.entries : currentHistory?.entries.slice(0, 1))?.map(entry => <article className="line-history-entry" key={entry.commit.hash}>
            <div className="line-history-meta"><strong>{entry.commit.author}</strong><time>{formatDate(entry.commit.date)}</time>
              <button className="text-button" onClick={() => open(entry)} title="打开提交详情与该行差异">{entry.commit.hash.slice(0, 8)}</button></div>
            <div className="muted">{entry.commit.email}</div><p className="line-history-message">{entry.message}</p>
            {mode === 'history' && <pre className="line-history-patch">{entry.patch.split('\n').filter(line => /^[+-]/.test(line) && !/^---|^\+\+\+/.test(line)).slice(0, 8).map((line, index) => <span key={index} className={line.startsWith('+') ? 'addition' : 'deletion'}>{line}{'\n'}</span>)}</pre>}
            <button className="text-button" onClick={() => open(entry)}>查看此次变更</button>
          </article>)}
          {loading && <p role="status">正在追溯这一行的改动…</p>}
          {historyError && <p role="alert">{historyError}<button onClick={() => setAttempt(value => value + 1)}>重试</button></p>}
          {!loading && !historyError && currentHistory && !currentHistory.entries.length && <p>没有可读取的行历史。</p>}
          {mode === 'preview' && <button className="line-history-more" onClick={() => setMode('history')}>查看此行全部历史</button>}
          {mode === 'history' && currentHistory?.hasMore && <button className="line-history-more" disabled={loading} onClick={() => setSkip(currentHistory.entries.length)}>加载更早的改动</button>}
          {currentHistory?.incomplete && <p className="muted">历史内容较大，当前仅显示已读取的部分。</p>}
        </>}
    </div>, document.body)}
  </>;
}
