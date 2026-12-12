import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ArrowDown, ArrowUp, FileCode2, FileWarning, LoaderCircle, Plus, Undo2 } from 'lucide-react';
import type { FileDiff, FileSelection, LineHistoryEntry } from '../types';
import { diffFolds, displayDiffSections, parseDiffSections } from '../lib/display';
import { rightDiffContent } from '../lib/line-history';
import type { DiffFold, SplitDiffRow } from '../lib/display';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';
import { DiffHorizontalScrollbars } from './DiffHorizontalScrollbars';
import { UnifiedDiff } from './UnifiedDiff';
import { Rows2 } from 'lucide-react';
import { useDiffPresentation } from '../lib/use-diff-presentation';
import type { PresentedSection } from '../lib/diff-presentation';
import { highlightSearch, matchesChangedLine } from '../lib/diff-search';
import { normalizeLines, type SaveFile } from './FileEditor';
import { DiffEditor } from './DiffEditor';
import { highlightText, useTextSearch, type TextMatch } from '../lib/use-text-search';
import { TextSearchBar } from './TextSearchBar';
import { LineHistoryAnnotation, type LineHistoryProps } from './LineHistory';

const rowHeight = 23;
const noExpandedFolds = new Set<string>();
type VisibleRow = number | DiffFold;
const foldKey = (section: number, fold: DiffFold) => `${section}:${fold.from}:${fold.to}`;

interface SplitProps {
  lineHistory?: LineHistoryProps & { file: string }; historyContent: string; historyActive: boolean; onHistoryFocus: (right: boolean) => void;
  rows: SplitDiffRow[]; visibleRows: VisibleRow[]; folds: DiffFold[]; onExpand: (fold: DiffFold) => void;
  leftLabel: string; rightLabel: string;
  onStageHunk?: (row: number) => void; onDiscardHunk?: (row: number) => void;
  busy?: boolean; active: number; scrollTop: number; viewportHeight: number;
  presentation?: PresentedSection;
  searchQuery?: string;
  findQuery?: string; findCurrent?: TextMatch; sectionIndex: number;
  onEditorChange?: (value: string) => void; findRequest?: number;
  targetLine?: number; targetSide?: 'left' | 'right';
  editor?: { file: string; original: string; onSave: SaveFile; onDirty: (dirty: boolean) => void; busy: boolean; hidden: boolean; dirty: boolean; saveRef?: Ref<() => void> };
  draftRevision?: number;
}

function SplitSection({ rows, visibleRows, folds, onExpand, leftLabel, rightLabel, onStageHunk, onDiscardHunk, busy, active, scrollTop, viewportHeight, presentation, editor, draftRevision, searchQuery = '', findQuery = '', findCurrent, sectionIndex, onEditorChange, findRequest, targetLine, targetSide = 'right', lineHistory, historyContent, historyActive, onHistoryFocus }: SplitProps) {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const panes = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [hoveredHunk, setHoveredHunk] = useState<number | null>(null);
  const [historyRow, setHistoryRow] = useState<number | null>(null);
  const [historyHost, setHistoryHost] = useState<HTMLSpanElement | null>(null);
  const currentLine = historyRow === null ? undefined : rows[historyRow]?.right?.newNumber ?? undefined;
  const selectHistoryRow = (index: number) => { setHistoryRow(index); onHistoryFocus(true); };
  const navigateHistory = (event: React.KeyboardEvent) => {
    if (!lineHistory || editor || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || event.altKey || event.metaKey) return;
    const available = visibleRows.filter((row): row is number => typeof row === 'number' && Boolean(rows[row].right?.newNumber));
    if (!available.length) return;
    event.preventDefault();
    const current = historyRow === null ? -1 : available.indexOf(historyRow);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
      : Math.max(0, Math.min(available.length - 1, current + (event.key === 'ArrowUp' ? -1 : 1)));
    const index = available[next];
    selectHistoryRow(index);
    const scroller = panes.current?.closest<HTMLElement>('.diff-scroll');
    if (scroller) {
      const top = (panes.current?.offsetTop ?? 0) + visibleRows.indexOf(index) * rowHeight;
      if (top < scroller.scrollTop || top + rowHeight > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2);
    }
  };
  const blockStarts = useMemo(() => {
    const seen = new Set<number>();
    const starts = new Map<number, number>();
    rows.forEach((row, index) => {
      if (row.hunk !== null && !seen.has(row.hunk)) { seen.add(row.hunk); starts.set(index, row.hunk); }
    });
    return starts;
  }, [rows]);
  useLayoutEffect(() => { setOffset(panes.current?.offsetTop ?? 0); });
  // Window large files while retaining their full scroll range and block positions.
  const length = visibleRows.length;
  const virtual = length > 1000;
  const start = virtual ? Math.max(0, Math.min(length, Math.floor((scrollTop - offset) / rowHeight) - 30)) : 0;
  const end = virtual ? Math.min(length, Math.max(start, Math.ceil((scrollTop - offset + viewportHeight) / rowHeight) + 30)) : length;
  const windowRows = visibleRows.slice(start, end);
  return <>
    <div className="diff-side-headings"><span>{leftLabel}</span><span>{rightLabel}</span></div>
    <div className="diff-panes" ref={panes} onMouseMove={(event) => {
      const index = Math.floor((event.clientY - event.currentTarget.getBoundingClientRect().top) / rowHeight);
      const row = visibleRows[index];
      setHoveredHunk(typeof row === 'number' ? rows[row].hunk : null);
    }} onMouseLeave={() => setHoveredHunk(null)}>{(['left', 'right'] as const).map((side) => <div className="diff-pane" key={side} ref={side === 'left' ? left : right} aria-label={side === 'left' ? '旧版本' : '新版本'}
      tabIndex={side === 'right' && !editor && lineHistory ? 0 : undefined}
      onPointerDown={() => onHistoryFocus(side === 'right')}
      onKeyDown={side === 'right' ? navigateHistory : undefined}
      onScroll={(event) => {
      const other = side === 'left' ? right.current : left.current;
      const current = event.currentTarget;
      if (current.scrollWidth <= current.clientWidth) return;
      const fraction = current.scrollLeft / Math.max(1, current.scrollWidth - current.clientWidth);
      const position = other ? fraction * (other.scrollWidth - other.clientWidth) : 0;
      if (other && Math.abs(other.scrollLeft - position) > 1) other.scrollLeft = position;
    }}>{side === 'right' && editor ? <DiffEditor key={draftRevision} {...editor} rows={rows} folds={folds} presentation={presentation} active={active}
      findQuery={findQuery} findCurrent={findCurrent?.segment === 'editor' ? findCurrent : undefined} findRequest={findRequest} onChange={onEditorChange}
      lineHistory={lineHistory} historyFile={lineHistory?.file} historyActive={historyActive} onHistoryFocus={() => onHistoryFocus(true)} />
      : <div className="diff-pane-code code-syntax">
      {start > 0 && <div style={{ height: start * rowHeight }} aria-hidden="true" />}
      {windowRows.map((index) => {
        if (typeof index !== 'number') return <div className="diff-fold-row" key={`fold-${index.from}`}>
          {side === 'left' && <button type="button" className="diff-fold-button" onClick={(event) => {
            event.currentTarget.closest<HTMLElement>('.diff-view')?.focus({ preventScroll: true });
            onExpand(index);
          }}>隐藏 {index.to - index.from} 行</button>}
        </div>;
        const row = rows[index];
        const line = row[side];
        const syntax = presentation?.rows[index]?.[side];
        const spans = syntax?.length ? syntax : [{ text: line?.text.slice(1) || ' ', className: '' }];
        const historySpans = line?.kind === 'add' || line?.kind === 'remove' ? highlightSearch(spans, searchQuery) : spans;
        const highlighted = highlightText(historySpans, findQuery, findCurrent?.segment === `${sectionIndex}:${index}:${side}` ? findCurrent : undefined);
        return row.kind !== 'code' ? <div className="diff-side-row diff-meta" key={index}><span className="diff-meta-text">{row.text || ' '}</span></div>
          : <div className={`diff-side-row ${line?.kind ?? 'empty'} ${row.hunk !== null && row.hunk === active ? 'active-difference' : ''}${targetLine && side === targetSide && (side === 'left' ? line?.oldNumber : line?.newNumber) === targetLine ? ' line-history-target' : ''}`} key={index} data-hunk={row.hunk ?? undefined}
            onClick={side === 'right' && line?.newNumber && lineHistory ? () => { selectHistoryRow(index); right.current?.focus({ preventScroll: true }); } : undefined}>
            <span className="diff-gutter"><span className="line-number">{side === 'right' && lineHistory && historyActive && historyRow === index && line?.newNumber
              ? <span className="line-history-slot" ref={setHistoryHost} /> : line ? side === 'left' ? line.oldNumber : line.newNumber : ''}</span><span className="diff-sign">{line?.kind === 'remove' ? '−' : line?.kind === 'add' ? '+' : ' '}</span></span><code>{highlighted.map((span, token) => <span className={span.className || undefined} key={token}>{span.text}</span>)}</code>
          </div>;
      })}
      {end < length && <div style={{ height: (length - end) * rowHeight }} aria-hidden="true" />}
    </div>}</div>)}
      {(onStageHunk || onDiscardHunk) && windowRows.map((row, localIndex) => {
        const change = typeof row === 'number' ? blockStarts.get(row) : undefined;
        if (change === undefined) return null;
        const index = start + localIndex;
        return <span key={index} className={`diff-hunk-actions${hoveredHunk === change ? ' is-hovered' : ''}`} style={{ top: index * rowHeight }}><span className="diff-hunk-buttons">
          {onStageHunk && <button aria-label={`暂存第 ${change + 1} 个变更块`} title="暂存" disabled={busy} onClick={() => onStageHunk(change)}><Plus size={13} />暂存</button>}
          {onDiscardHunk && <button aria-label={`撤销第 ${change + 1} 个变更块`} title="撤销" disabled={busy} onClick={() => onDiscardHunk(change)}><Undo2 size={13} />撤销</button>}
        </span></span>;
      })}
    </div>
    {lineHistory && !editor && <LineHistoryAnnotation {...lineHistory} original={historyContent} value={historyContent}
      currentLine={currentLine} active={historyActive && currentLine !== undefined} anchorHost={historyHost} onFocusEditor={() => right.current?.focus({ preventScroll: true })} />}
  </>;
}

interface Props {
  diff: FileDiff | null; selection: FileSelection | null; loading: boolean; error: string; label?: string; notice?: string;
  onStageHunk?: (row: number) => void; onDiscardHunk?: (row: number) => void; busy?: boolean; dirty?: boolean;
  hidden?: boolean; repositoryPath?: string; onSave?: SaveFile; onDirty?: (dirty: boolean) => void; draftRevision?: number; saveRef?: Ref<() => void>;
  onEditWorktree?: () => void;
  searchQuery?: string;
  onLineHistory?: (entry: LineHistoryEntry) => void;
}

export function DiffViewer({ diff, selection, loading, error, label, notice, onStageHunk, onDiscardHunk, busy, dirty, hidden, repositoryPath, onSave, onDirty, draftRevision, saveRef, onEditWorktree, searchQuery = '', onLineHistory }: Props) {
  const shortcuts = useContext(ShortcutContext);
  const scroll = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  const [active, setActive] = useState(-1);
  const [unified, setUnified] = useState(false);
  const reviewing = !!(unified && !dirty && diff?.content && !diff.binary && !selection?.targetLine);
  const [historySection, setHistorySection] = useState<number | null>(null);
  const [editorDraft, setEditorDraft] = useState<{ key: string; original: string; value: string; revision?: number }>();
  const key = JSON.stringify([repositoryPath, selection, label]);
  const [expansion, setExpansion] = useState<{ key: string; folds: ReadonlySet<string> }>();
  const expanded = expansion?.key === key ? expansion.folds : noExpandedFolds;
  const worktree = selection && !selection.commit && !label && diff?.path === selection.path ? diff?.worktree : undefined;
  const worktreeLines = useMemo(() => worktree === undefined ? undefined : worktree ? normalizeLines(worktree).replace(/\n$/, '').split('\n') : [], [worktree]);
  const sections = useMemo(() => {
    if (diff?.content) return displayDiffSections(diff.content, diff.patch, diff.path);
    if (!diff || !worktreeLines) return [];
    return [{ path: diff.path, rows: worktreeLines.map((text, index) => {
      const line = { kind: 'context' as const, oldNumber: index + 1, newNumber: index + 1, text: ` ${text}` };
      return { kind: 'code' as const, left: line, right: line, text: '', hunk: null };
    }) }];
  }, [diff, worktreeLines]);
  const foldRanges = useMemo(() => sections.map((section) => diffFolds(section.rows)), [sections]);
  const historyContents = useMemo(() => new Map(diff?.content
    ? parseDiffSections(diff.content, diff.path).map(section => [section.path, rightDiffContent(section.lines)])
    : diff && worktree !== undefined ? [[diff.path, normalizeLines(worktree)]] : []), [diff, worktree]);
  const matchingSource = useMemo(() => {
    if (!worktreeLines || sections.length !== 1) return false;
    const right = sections[0].rows.flatMap((row) => row.right ? [row.right] : []);
    return worktreeLines.length === right.length && right.every((line, index) =>
      line.newNumber === index + 1 && line.text.slice(1).replace(/\r$/, '') === worktreeLines[index]);
  }, [worktreeLines, sections]);
  const editable = worktree !== undefined && Boolean(selection && onSave && onDirty && matchingSource);
  const editorText = editorDraft?.key === key && editorDraft.original === worktree && editorDraft.revision === draftRevision ? editorDraft.value : normalizeLines(worktree ?? '');
  const segments = useMemo(() => sections.flatMap((section, sectionIndex) => section.rows.flatMap((row, rowIndex) =>
    (['left', 'right'] as const).flatMap(side => row[side] && !(editable && side === 'right')
      ? [{ id: `${sectionIndex}:${rowIndex}:${side}`, text: row[side].text.slice(1) }] : [])))
    .concat(editable ? [{ id: 'editor', text: editorText }] : []), [sections, editable, editorText]);
  const find = useTextSearch(segments, key, !hidden && !reviewing && Boolean(selection && sections.length));
  const finding = find.open && Boolean(find.query);
  const targetLocation = useMemo(() => {
    if (!selection?.targetLine) return;
    const side = selection.targetSide ?? 'right';
    for (let section = 0; section < sections.length; section++) {
      if (sections.length > 1 && sections[section].path !== selection.path) continue;
      const row = sections[section].rows.findIndex(row => (side === 'left' ? row.left?.oldNumber : row.right?.newNumber) === selection.targetLine);
      if (row >= 0) return { section, row };
    }
  }, [sections, selection?.path, selection?.targetLine, selection?.targetSide]);
  const layouts = useMemo(() => sections.map((section, index) => {
    const folds = finding ? [] : foldRanges[index].filter((fold) => !expanded.has(foldKey(index, fold)) &&
      !(targetLocation?.section === index && targetLocation.row >= fold.from && targetLocation.row < fold.to));
    const collapsed = new Map(folds.map((fold) => [fold.from, fold]));
    const rows: VisibleRow[] = [];
    for (let row = 0; row < section.rows.length;) {
      const fold = collapsed.get(row);
      rows.push(fold ?? row);
      row = fold?.to ?? row + 1;
    }
    return { rows, folds };
  }), [sections, foldRanges, expanded, finding, targetLocation]);
  useLayoutEffect(() => {
    if (!find.current || find.current.segment === 'editor' || !scroll.current || hidden) return;
    const [section, row] = find.current.segment.split(':').map(Number);
    const position = layouts[section].rows.indexOf(row);
    const panes = scroll.current.querySelector<HTMLElement>(`[data-diff-section="${section}"] .diff-panes`);
    scroll.current.scrollTop = Math.max(0, (panes?.offsetTop ?? 0) + position * rowHeight - rowHeight * 3);
    setViewport(previous => ({ ...previous, top: scroll.current!.scrollTop }));
  }, [find.current, find.request, layouts, hidden]);
  useLayoutEffect(() => {
    const marker = scroll.current?.querySelector<HTMLElement>('.text-search-current');
    const pane = marker?.closest<HTMLElement>('.diff-pane');
    if (!marker || !pane) return;
    const rect = marker.getBoundingClientRect(); const frame = pane.getBoundingClientRect();
    if (rect.left < frame.left || rect.right > frame.right) pane.scrollLeft += rect.left - frame.left - 40;
  }, [find.current, find.request, viewport.top]);
  const presentations = useDiffPresentation(sections);
  const summary = useMemo(() => {
    let additions = 0; let removals = 0;
    const blocks: { hunk: number; section: number; row: number }[] = [];
    const seen = new Set<number>();
    sections.forEach((section, sectionIndex) => layouts[sectionIndex].rows.forEach((index, rowIndex) => {
      if (typeof index !== 'number') return;
      const row = section.rows[index];
      if (row.left?.kind === 'remove') removals++;
      if (row.right?.kind === 'add') additions++;
      if (row.hunk !== null && !seen.has(row.hunk)) { seen.add(row.hunk); blocks.push({ hunk: row.hunk, section: sectionIndex, row: rowIndex }); }
    }));
    return { additions, removals, blocks };
  }, [sections, layouts]);
  useEffect(() => { setActive(-1); setHistorySection(null); }, [sections]);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    setViewport((previous) => ({ ...previous, top: 0 }));
  }, [selection?.path, selection?.staged, selection?.commit, selection?.baseline, selection?.originalPath, label]);
  const searchTarget = useMemo(() => {
    if (!searchQuery || !selection?.commit) return;
    for (let section = 0; section < sections.length; section++) {
      const row = sections[section].rows.findIndex((row) => matchesChangedLine(row.left, searchQuery) || matchesChangedLine(row.right, searchQuery));
      if (row >= 0) return { section, row };
    }
  }, [sections, searchQuery, selection?.commit]);
  // Keep navigation separate from syntax highlighting and manual fold/scroll changes.
  const searchLayout = useRef(layouts);
  searchLayout.current = layouts;
  useLayoutEffect(() => {
    if (!searchTarget || !scroll.current || hidden || loading || diff?.path !== selection?.path) return;
    const row = searchLayout.current[searchTarget.section].rows.indexOf(searchTarget.row);
    if (row < 0) return;
    const panes = scroll.current.querySelector<HTMLElement>(`[data-diff-section="${searchTarget.section}"] .diff-panes`);
    scroll.current.scrollTop = Math.max(0, (panes?.offsetTop ?? 0) + row * rowHeight - rowHeight * 2);
    setViewport((previous) => ({ ...previous, top: scroll.current!.scrollTop }));
  }, [searchTarget, selection, hidden, loading, diff]);
  useLayoutEffect(() => {
    if (!targetLocation || !scroll.current || hidden || loading || diff?.path !== selection?.path) return;
    const row = searchLayout.current[targetLocation.section].rows.indexOf(targetLocation.row);
    const panes = scroll.current.querySelector<HTMLElement>(`[data-diff-section="${targetLocation.section}"] .diff-panes`);
    scroll.current.scrollTop = Math.max(0, (panes?.offsetTop ?? 0) + row * rowHeight - rowHeight * 3);
    setViewport(previous => ({ ...previous, top: scroll.current!.scrollTop }));
  }, [targetLocation, selection, hidden, loading, diff]);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const update = () => setViewport({ top: element.scrollTop, height: element.clientHeight || 600 });
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update); observer.observe(element);
    return () => observer.disconnect();
  }, [Boolean(sections.length), loading && !diff, error && !diff, selection?.path, hidden, reviewing]);
  const navigate = (direction: number) => {
    if (!summary.blocks.length || !scroll.current) return;
    const index = active < 0 ? direction > 0 ? 0 : summary.blocks.length - 1 : (active + direction + summary.blocks.length) % summary.blocks.length;
    const block = summary.blocks[index];
    const panes = scroll.current.querySelector<HTMLElement>(`[data-diff-section="${block.section}"] .diff-panes`);
    scroll.current.scrollTop = Math.max(0, (panes?.offsetTop ?? 0) + block.row * rowHeight - rowHeight * 2);
    setViewport((previous) => ({ ...previous, top: scroll.current!.scrollTop }));
    setActive(index);
  };
  const canAct = selection && !selection.staged && !selection.commit && !selection.baseline && !selection.originalPath && !label && !diff?.binary && !diff?.truncated && !error;
  const leftLabel = label ? '旧版本' : selection?.commit ? '父提交' : selection?.staged || selection?.baseline ? 'HEAD · 未修改版本' : '暂存区';
  const rightLabel = label ? '新版本' : selection?.commit ? selection.commit.slice(0, 8) : selection?.staged ? '暂存区' : '工作目录 · 当前内容';
  if (reviewing && selection && diff) return <UnifiedDiff key={key} text={diff.patch || diff.content} path={selection.path} hidden={hidden}
    notice={error || notice || (diff.truncated ? '仅展示部分内容' : '')} close={() => setUnified(false)} />;
  const editor = worktree !== undefined && selection && onSave && onDirty && matchingSource
    ? { file: selection.path, original: worktree, onSave, onDirty, saveRef, busy: Boolean(busy || loading || error), hidden: Boolean(hidden), dirty: Boolean(dirty) } : undefined;
  if (!selection) return <div className="empty-state" hidden={hidden}><FileCode2 size={38} strokeWidth={1.2} /><h3>选择文件，查看每一处变更</h3><p>从右侧 Git 变更或提交变更中打开文件。</p></div>;
  return <section ref={find.host} className="diff-view" hidden={hidden} aria-label="文件差异" tabIndex={0} onKeyDownCapture={(event) => {
    const direction = matchesShortcut(event.nativeEvent, shortcuts.previousDiff) ? -1
      : matchesShortcut(event.nativeEvent, shortcuts.nextDiff) ? 1 : 0;
    if (direction) { event.preventDefault(); event.stopPropagation(); navigate(direction); }
  }}>
    <TextSearchBar search={find} />
    <div className="document-toolbar"><FileCode2 size={15} /><span className="ellipsis diff-path" title={selection.path}>{selection.path}</span><span className="tag">{label ?? (selection.commit ? selection.commit.slice(0, 8) : selection.staged ? '暂存区' : selection.baseline ? 'HEAD 比较' : '工作区')}</span><span className="spacer" /><span className="addition">+{summary.additions}</span><span className="deletion">−{summary.removals}</span>
      <span className="diff-position muted" aria-live="polite">{active >= 0 ? `${active + 1} / ${summary.blocks.length}` : `${summary.blocks.length} 处差异`}</span>
      {dirty && <span className="muted" role="status">未保存</span>}
      {!selection.targetLine && <button className="icon-button" title={dirty ? '保存后切换视图' : '统一差异'} disabled={dirty || !diff?.content || diff.binary} onClick={() => setUnified(true)}><Rows2 size={15} /></button>}
      {selection.staged && worktree !== undefined && !editor && onEditWorktree && <button className="text-button" disabled={busy || loading} onClick={onEditWorktree}>编辑工作区文件</button>}
      <button className="icon-button" title="上一处差异" aria-label="上一处差异" disabled={!summary.blocks.length || loading} onClick={() => navigate(-1)}><ArrowUp size={15} /></button>
      <button className="icon-button" title="下一处差异" aria-label="下一处差异" disabled={!summary.blocks.length || loading} onClick={() => navigate(1)}><ArrowDown size={15} /></button>
    </div>
    {loading && !diff ? <div className="empty-state"><LoaderCircle className="spin" size={26} /><p>正在读取差异…</p></div>
      : error && !diff ? <div className="empty-state"><FileWarning size={32} /><h3>读取差异失败</h3><p>{error}</p></div>
      : diff?.binary && !label ? <div className="empty-state"><FileWarning size={32} /><h3>二进制文件</h3><p>该文件无法显示为文本差异。</p></div>
      : !sections.length ? <div className="empty-state"><FileCode2 size={32} /><h3>没有文本差异</h3><p>文件内容与比较基准相同。</p></div>
      : <><div className="diff-scroll" ref={scroll} onScroll={(event) => setViewport({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight || 600 })}>{sections.map((section, index) => <section key={index} className="diff-file" data-diff-section={index} aria-label={`文件差异 ${section.path}`}>
        {(sections.length > 1 || label) && <div className="diff-file-heading"><FileCode2 size={15} /><strong>{section.path}</strong></div>}
        <SplitSection key={key} rows={section.rows} visibleRows={layouts[index].rows} folds={layouts[index].folds}
          historyActive={!hidden && historySection === index} onHistoryFocus={right => setHistorySection(right ? index : null)}
          historyContent={historyContents.get(section.path) ?? ''}
          lineHistory={repositoryPath && onLineHistory && (selection.commit || diff?.historySource || !diff?.truncated && historyContents.get(section.path) !== undefined) ? {
            repository: repositoryPath, file: !selection.commit && !diff?.historySource && selection.originalPath ? selection.originalPath : section.path,
            revision: diff?.historySource?.files[section.path] ?? diff?.historySource?.revision ?? selection.commit, onOpen: onLineHistory,
          } : undefined}
          sectionIndex={index} findQuery={find.open ? find.query : ''} findCurrent={find.current} findRequest={find.request}
          targetLine={targetLocation?.section === index ? selection.targetLine : undefined} targetSide={selection.targetSide}
          onEditorChange={value => setEditorDraft({ key, original: worktree ?? '', value, revision: draftRevision })}
          searchQuery={selection.commit ? searchQuery : ''}
          onExpand={(fold) => setExpansion({ key, folds: new Set([...expanded, foldKey(index, fold)]) })}
          presentation={presentations[index]} leftLabel={leftLabel} rightLabel={rightLabel} onStageHunk={canAct ? onStageHunk : undefined} onDiscardHunk={canAct ? onDiscardHunk : undefined} busy={busy || loading || dirty} editor={editor} draftRevision={draftRevision} active={summary.blocks[active]?.hunk ?? -1} scrollTop={viewport.top} viewportHeight={viewport.height} />
      </section>)}</div><DiffHorizontalScrollbars container={scroll} sections={sections} /></>}
    {error && diff && <div className="inline-notice" role="alert">{error}，当前保留上次读取的内容。</div>}
    {notice && <div className="inline-notice" role="status">{notice}</div>}
    {selection.staged && editor && <div className="inline-notice">编辑保存到工作区，暂存内容保持不变。</div>}
    {worktree !== undefined && !matchingSource && <div className="inline-notice">{selection.staged && onEditWorktree ? '工作区与暂存区不同，可点击“编辑工作区文件”编辑。' : '磁盘文本与 Git 差异中的内容不同，可在目录中打开文件编辑。'}</div>}
    {diff?.truncated && <div className="inline-notice">差异过大，当前展示部分内容。按块操作不可用。</div>}
  </section>;
}
