import { lazy, memo, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { ExternalLink, Eye, FileCode2, FileWarning, LoaderCircle, Pencil } from 'lucide-react';
import { api, asError } from '../lib/api';
import { formatDate } from '../lib/display';
import type { BlameResult, FileDiff, LineHistoryEntry } from '../types';
import { highlightFile } from '../lib/diff-presentation';
import { defaultFileView, previewType, type FileView } from '../lib/file-preview';
import { HexViewer } from './HexViewer';
import { FileEditor, normalizeLines, type FileSession, type SaveFile } from './FileEditor';
import { ImagePreview } from './ImagePreview';
import { highlightText, useTextSearch } from '../lib/use-text-search';
import { TextSearchBar } from './TextSearchBar';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

const MarkdownPreview = lazy(() => import('./MarkdownPreview'));
const PdfPreview = lazy(() => import('./PdfPreview'));

const MAX_VISIBLE_LINES = 10000;
export interface DocumentSelection { path: string; mode: 'file' | 'blame'; view?: FileView }

interface Props {
  repositoryPath: string; selection: DocumentSelection | null; hidden: boolean;
  onHistory: (revision: string, label: string) => void; onEdit?: () => void;
  onOpenWith?: () => void;
  onLineHistory?: (entry: LineHistoryEntry) => void;
  busy: boolean; onDirty: (dirty: boolean) => void; onSave: SaveFile; saveRef: Ref<() => void>;
  session?: RefObject<FileSession | null>;
}

export const DocumentViewer = memo(function DocumentViewer({ repositoryPath, selection, hidden, onHistory, onEdit, onOpenWith, onLineHistory, busy, onDirty, onSave, saveRef, session }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const shortcuts = useContext(ShortcutContext);
  const [findRequest, setFindRequest] = useState<{ replace: boolean }>();
  const [diagnosticsHost, setDiagnosticsHost] = useState<HTMLDivElement | null>(null);
  const [content, setContent] = useState<FileDiff | null>(null);
  const [blame, setBlame] = useState<BlameResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const view = selection?.mode === 'file' ? selection.view ?? defaultFileView(selection.path) : 'editor';
  const [preview, setPreview] = useState(view === 'preview');
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const dirty = useRef(false);
  const savedRevision = useRef(0);
  const latestContent = useRef(content);
  latestContent.current = content;
  const loaded = useRef<{ repositoryPath: string; selection: DocumentSelection | null } | null>(null);
  const type = selection?.mode === 'file' ? previewType(selection.path) : '';
  const markdown = type === 'text/markdown';
  const sourceAvailable = view === 'editor' || view === 'preview' && markdown;
  useEffect(() => { setPreview(view === 'preview'); }, [view, selection]);
  useEffect(() => {
    let active = true;
    const revision = savedRevision.current;
    const sameFile = loaded.current?.repositoryPath === repositoryPath &&
      loaded.current.selection?.path === selection?.path && loaded.current.selection?.mode === selection?.mode;
    loaded.current = { repositoryPath, selection };
    if (!sameFile) {
      setDraft(null); dirty.current = false;
      setLoading(Boolean(selection && sourceAvailable)); setError(''); setNotice(''); setContent(null); setBlame(null);
    }
    if (!selection || !sourceAvailable) return;
    void (selection.mode === 'blame' ? api.blame(repositoryPath, selection.path).then((value) => { if (active) { setBlame(previous => retainEqual(previous, value)); setError(''); } })
      : api.readFile(repositoryPath, selection.path).then((value) => {
        // A refresh started before a successful save may return the old bytes.
        if (!active || revision !== savedRevision.current) return;
        setError(''); setNotice('');
        if (sameFile && dirty.current) {
          if (retainEqual(latestContent.current, value) !== latestContent.current) setNotice('文件已在外部变化，已保留未保存的编辑。重新打开文件可读取最新内容。');
          return;
        }
        setDraft(null); setContent(previous => retainEqual(previous, value));
      }))
      .catch((value: unknown) => { if (active && revision === savedRevision.current) setError(asError(value).message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [repositoryPath, selection, sourceAvailable, localRevision]);
  const sourceLines = useMemo(() => {
    if (!selection || !content?.truncated || content.binary) return [];
    const text = normalizeLines(content.content).replace(/\n$/, '');
    return text ? highlightFile(selection.path, text) : [];
  }, [selection, content]);
  const editable = content && !content.binary && !content.truncated;
  const showPreview = markdown ? preview && editable : view === 'preview';
  const segments = useMemo(() => blame ? blame.lines.slice(0, MAX_VISIBLE_LINES).map((line, index) => ({ id: String(index), text: line.content }))
    : sourceLines.slice(0, MAX_VISIBLE_LINES).map((line, index) => ({ id: String(index), text: line.map(span => span.text).join('') })), [blame, sourceLines]);
  const search = useTextSearch(segments, `${repositoryPath}:${selection?.path}:${selection?.mode}`, !hidden && !editable && !showPreview && segments.length > 0);
  useLayoutEffect(() => {
    search.host.current?.querySelector('.text-search-current')?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }, [search.current, search.request]);
  useEffect(() => {
    if (!showPreview || !markdown || hidden || !editable) return;
    const keydown = (event: KeyboardEvent) => {
      const replace = matchesShortcut(event, shortcuts.replace);
      if (document.querySelector('[role="dialog"]') || event.target instanceof Element && event.target.closest('.terminal-pane') ||
        !replace && !matchesShortcut(event, shortcuts.find)) return;
      event.preventDefault(); event.stopPropagation();
      setPreview(false); setFindRequest({ replace });
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, [showPreview, markdown, hidden, editable, shortcuts]);
  const renderText = (spans: { text: string; className: string }[], index: number) => highlightText(spans,
    search.open ? search.query : '', search.current?.segment === String(index) ? search.current : undefined)
    .map((span, token) => <span key={token} className={span.className || undefined}>{span.text}</span>);
  if (!selection) return null;
  const { path: file, mode } = selection;
  const limited = sourceLines.length > MAX_VISIBLE_LINES || (blame?.lines.length ?? 0) > MAX_VISIBLE_LINES;
  return <section ref={search.host} className="document-view" hidden={hidden} aria-label={mode === 'blame' ? '文件批注' : '文件内容'} tabIndex={-1}>
    <TextSearchBar search={search} />
    <div className="document-toolbar"><FileCode2 size={15} /><strong className="ellipsis" title={file}>{file}</strong><span className="tag">{mode === 'blame' ? 'Git Blame · 当前内容' : view === 'hex' ? 'HEX · 只读' : '工作目录'}</span><span className="spacer" />
      {editable && <div ref={setDiagnosticsHost} className="document-diagnostics" />}
      {mode === 'file' && onOpenWith && <button disabled={busy} onClick={onOpenWith}>打开方式</button>}
      {onEdit && <button className="external-editor" aria-label="在外部编辑器中打开" title="在外部编辑器中打开" onClick={onEdit}><ExternalLink size={14} /><span>在外部编辑器中打开</span></button>}
      {markdown && editable && <button onClick={() => setPreview(!preview)}>{preview ? <Pencil size={14} /> : <Eye size={14} />}{preview ? '源码' : '预览'}</button>}
    </div>
    {editable && <FileEditor file={file} original={content.content} label="编辑文件内容" busy={busy} hidden={hidden || Boolean(showPreview)} autoFocus={!hidden} onDirty={value => { dirty.current = value; onDirty(value); }} onSave={onSave} saveRef={saveRef} session={session} findRequest={findRequest}
      diagnosticsHost={diagnosticsHost} lineHistory={mode === 'file' && onLineHistory ? { repository: repositoryPath, onOpen: onLineHistory } : undefined}
      onChange={markdown ? setDraft : undefined} onSaved={(value) => {
        savedRevision.current++;
        setNotice(''); setError(''); setContent({ ...content, content: value });
      }} />}
    {showPreview && !markdown && dirty.current && <div className="inline-notice">正在预览磁盘上的文件。未保存的内容仍保留在编辑器中。</div>}
    {view === 'hex' ? <HexViewer repository={repositoryPath} file={file} key={file} />
      : showPreview ? <Suspense fallback={<p className="panel-hint" role="status">正在加载预览…</p>}>
        {markdown && content ? <MarkdownPreview repository={repositoryPath} file={file} content={draft ?? content.content} />
          : type === 'application/pdf' ? <PdfPreview repository={repositoryPath} file={file} key={file} />
            : <div className="document-preview image-preview"><ImagePreview repository={repositoryPath} file={file} alt={file} /></div>}
      </Suspense>
      : editable ? null : loading ? <div className="empty-state"><LoaderCircle className="spin" size={28} /><p>正在读取文件{mode === 'blame' ? '批注' : '内容'}…</p></div>
      : (error && !content && !blame) || content?.binary ? <div className="empty-state"><FileWarning size={30} /><p>{error || '二进制或非 UTF-8 文件，无法显示为文本。'}</p></div>
      : <div className="document-content code-syntax">{blame ? blame.lines.slice(0, MAX_VISIBLE_LINES).map((line, index) => <div className="source-line blame-line" key={line.line}>
        <button className="blame-origin" disabled={/^0+$/.test(line.hash)} title={`${line.author}\n${line.summary}\n${line.hash}`} onClick={() => onHistory(line.hash, `批注提交 ${line.hash.slice(0, 8)}`)}><code>{/^0+$/.test(line.hash) ? '未提交' : line.hash.slice(0, 8)}</code><span className="ellipsis">{line.author}</span><time>{/^0+$/.test(line.hash) ? '' : formatDate(new Date(line.time * 1000).toISOString())}</time></button><span className="line-number">{line.line}</span><code>{renderText([{ text: line.content || ' ', className: '' }], index)}</code>
      </div>) : sourceLines.slice(0, MAX_VISIBLE_LINES).map((line, index) => <div className="source-line" key={index}><span className="line-number">{index + 1}</span><code>{line.length ? renderText(line, index) : ' '}</code></div>)}{!sourceLines.length && !blame?.lines.length && <p className="panel-hint">文件为空。</p>}</div>}
    {!editable && !showPreview && (content?.truncated || limited) && <div className="inline-notice">文件较大，此处最多显示 1 MiB / {MAX_VISIBLE_LINES} 行。</div>}
    {error && (content || blame) && <div className="inline-notice" role="status">{error}，当前保留上次读取的内容。</div>}
    {notice && <div className="inline-notice" role="status">{notice}</div>}
  </section>;
});
