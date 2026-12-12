import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { defaultKeymap, history, historyKeymap, invertedEffects } from '@codemirror/commands';
import { Compartment, EditorState, StateEffect, StateField, type Range, type Text } from '@codemirror/state';
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { Check, ChevronDown, ChevronUp, Settings2 } from 'lucide-react';
import { chooseConflictSide, conflictBlocks, conflictRanges, mergeDraft, setConflictRanges } from '../lib/conflict-blocks';
import type { ConflictRange, ConflictSide } from '../lib/conflict-blocks';
import { api, asError } from '../lib/api';
import { Dialog } from './Dialog';
import type { ConflictFile, ConflictLayout, PerformAction } from '../types';

interface Props {
  repository: string; file: string; locked: boolean; active: boolean;
  layout: ConflictLayout; onLayout: (layout: ConflictLayout) => void;
  onDirty: (dirty: boolean) => void; onResolved: () => void;
  onDiscardDraft: (action: () => void) => void;
  onEdit?: () => void;
  perform: PerformAction;
}

const sides = ['theirs', 'ours'] as const;
const sideLabels = { theirs: '传入', ours: '当前' } as const;
const lineCount = (text: string) => text.split('\n').length - Number(text.endsWith('\n'));

const greenLine = Decoration.line({ class: 'merge-highlight-line' });
const baseLine = Decoration.line({ class: 'merge-conflict-line' });
function highlightLines(doc: Text, from: number, to: number, lines: Range<Decoration>[], decoration = greenLine) {
  const last = Math.max(from, to - 1);
  for (let pos = doc.lineAt(from).from; pos <= last; pos = doc.lineAt(pos).to + 1) {
    lines.push(decoration.range(pos));
  }
}

const restoreEditedLines = StateEffect.define<DecorationSet>();
const editedLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(previous, tr) {
    for (const effect of tr.effects) if (effect.is(restoreEditedLines)) return effect.value;
    if (!tr.docChanged) return previous;
    const mapped = previous.map(tr.changes);
    if (tr.effects.some(effect => effect.is(setConflictRanges))) return mapped;
    const add: Range<Decoration>[] = [];
    tr.changes.iterChangedRanges((_from, _to, from, to) => highlightLines(tr.newDoc, from, to, add));
    const touched = new Set(add.map(line => line.from));
    return mapped.update({ filter: from => !touched.has(from), add, sort: true });
  },
  provide: field => EditorView.decorations.from(field),
});

const conflictLines = EditorView.decorations.compute([conflictRanges], state => {
  const lines: Range<Decoration>[] = [];
  for (const range of state.field(conflictRanges)) {
    if (range.from === range.to) continue;
    const decoration = range.choice === 'base' || range.choice === 'manual' ? baseLine : greenLine;
    highlightLines(state.doc, range.from, range.to, lines, decoration);
  }
  return Decoration.set(lines, true);
});

export function ConflictEditor(props: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const { repository, file, active, locked, onDirty, onEdit, onDiscardDraft } = props;
  const [conflict, setConflict] = useState<ConflictFile | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const dirty = useRef(false);
  const latestConflict = useRef(conflict);
  latestConflict.current = conflict;
  const reload = () => onDiscardDraft(() => {
    onDirty(false);
    dirty.current = false;
    setConflict(null);
    setError('');
    setRevision(value => value + 1);
  });

  useEffect(() => {
    let current = true;
    void api.conflict(repository, file).then(value => {
      if (!current) return;
      setError(''); setNotice('');
      if (dirty.current) {
        if (retainEqual(latestConflict.current, value) !== latestConflict.current) setNotice('冲突文件已在外部变化，已保留未保存的合并结果。可通过“重新读取”获取最新内容。');
        return;
      }
      setConflict(previous => retainEqual(previous, value));
    }).catch((reason: unknown) => { if (current) setError(asError(reason).message); });
    return () => { current = false; };
  }, [repository, file, revision, localRevision]);

  return <section className="conflict-editor" hidden={!active} aria-label="合并编辑器">
    {conflict ? <MergeEditor {...props} stale={Boolean(error || notice)} onDirty={value => { dirty.current = value; onDirty(value); }} conflict={conflict} onReload={reload} />
      : <div className="empty-state">{error ? <>
        <h3>无法打开冲突</h3><p role="alert">{error}</p>
        <div className="merge-controls">
          <button disabled={locked} onClick={reload}>重新读取</button>
          {onEdit && <button disabled={locked} onClick={onEdit}>外部编辑器</button>}
        </div>
      </> : <p>正在读取冲突版本…</p>}</div>}
    {conflict && (notice || error) && <div className="inline-notice" role="status">{notice || `${error}，当前保留上次读取的内容。`}</div>}
  </section>;
}

function MergeEditor({ repository, file, locked, layout, onLayout, onDirty, onResolved, onEdit, perform, conflict, onReload, stale }:
  Props & { conflict: ConflictFile; onReload: () => void; stale: boolean }) {
  const initial = useMemo(() => mergeDraft(conflict), [conflict]);
  const { blocks, context, text: original, ranges: initialRanges } = initial;
  const [draft, setDraft] = useState({ text: original, ranges: initialRanges as readonly ConflictRange[] });
  const [saved, setSaved] = useState(conflict);
  const [deleted, setDeleted] = useState(conflict.result === null);
  const [position, setPosition] = useState(0);
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const [confirmBase, setConfirmBase] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const readOnly = useMemo(() => new Compartment(), []);
  const sources = useRef<Partial<Record<ConflictSide, HTMLDivElement | null>>>({});
  const scrollPositions = useRef(new WeakMap<HTMLElement, number>());
  const result = deleted ? null : draft.text;
  const usingBase = draft.ranges.filter(range => range.choice === 'base').length;
  const dirty = saved !== conflict ? result !== saved.result :
    deleted !== (conflict.result === null) || draft.text !== original || usingBase !== blocks.length;
  const remaining = useMemo(() => deleted ? 0 : conflictBlocks(draft.text, conflict.markerSize).length,
    [deleted, draft.text, conflict.markerSize]);

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useLayoutEffect(() => {
    const view = editor.current;
    const selection = view?.state.selection.main;
    const state = EditorState.create({
      doc: original,
      selection: selection && { anchor: Math.min(selection.anchor, original.length), head: Math.min(selection.head, original.length) },
      extensions: [
        EditorState.lineSeparator.of('\n'), EditorState.tabSize.of(4),
        EditorView.contentAttributes.of({ 'aria-label': '合并结果', spellcheck: 'false' }),
        history(), lineNumbers(), drawSelection(), keymap.of([...defaultKeymap, ...historyKeymap]),
        conflictRanges.init(() => initialRanges), conflictLines, editedLines,
        invertedEffects.of(tr => tr.docChanged || tr.effects.some(effect => effect.is(setConflictRanges))
          ? [setConflictRanges.of(tr.startState.field(conflictRanges)), restoreEditedLines.of(tr.startState.field(editedLines))] : []),
        readOnly.of([EditorState.readOnly.of(locked || conflict.result === null), EditorView.editable.of(!locked && conflict.result !== null)]),
        EditorView.updateListener.of(({ state, docChanged, transactions }) => {
          if (docChanged || transactions.some(transaction => transaction.effects.some(effect => effect.is(setConflictRanges)))) {
            setDraft({ text: state.doc.toString(), ranges: state.field(conflictRanges) });
          }
        }),
      ],
    });
    if (view) {
      const { scrollTop, scrollLeft } = view.scrollDOM;
      view.setState(state);
      view.scrollDOM.scrollTop = scrollTop; view.scrollDOM.scrollLeft = scrollLeft;
    } else editor.current = new EditorView({ parent: host.current!, state });
    setDraft({ text: original, ranges: initialRanges }); setSaved(conflict); setDeleted(conflict.result === null);
    setPosition(previous => Math.min(previous, Math.max(0, blocks.length - 1)));
  }, [conflict, original, initialRanges, blocks.length]);
  useLayoutEffect(() => () => { editor.current?.destroy(); editor.current = null; }, []);
  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: readOnly.reconfigure([
      EditorState.readOnly.of(locked || deleted), EditorView.editable.of(!locked && !deleted),
    ]) });
  }, [locked, deleted, readOnly]);

  const syncScroll = (source: EventTarget) => {
    const panes = [sources.current.theirs, sources.current.ours, editor.current?.scrollDOM];
    if (!(source instanceof HTMLElement) || !panes.includes(source)) return;
    const top = source.scrollTop;
    const limit = source.scrollHeight - source.clientHeight;
    const positions = scrollPositions.current;
    if (limit <= 0 || top === (positions.get(source) ?? 0)) return;
    positions.set(source, top);
    const progress = Math.max(0, Math.min(1, top / limit));
    for (const pane of panes) {
      if (!pane || pane === source || !pane.clientHeight) continue;
      pane.scrollTop = progress * (pane.scrollHeight - pane.clientHeight);
      // Browsers round offsets. Remember the actual value so the resulting
      // scroll event doesn't drive the other panes back in the opposite direction.
      positions.set(pane, pane.scrollTop);
    }
  };
  const navigate = (index: number) => {
    setPosition(index);
    // Navigation targets the same conflict even when filtering or edits put
    // it at different scroll percentages in the three panes.
    for (const pane of Object.values(sources.current)) {
      const row = pane?.querySelector<HTMLElement>(`[data-conflict-index="${index}"]`);
      if (pane && row) {
        pane.scrollTop = row.offsetTop;
        scrollPositions.current.set(pane, pane.scrollTop);
      }
    }
    const view = editor.current;
    const from = draft.ranges[index]?.from;
    if (view && from !== undefined) {
      const line = view.lineBlockAt(from);
      view.scrollDOM.scrollTop = view.documentPadding.top + line.top - (view.scrollDOM.clientHeight - line.height) / 2;
      scrollPositions.current.set(view.scrollDOM, view.scrollDOM.scrollTop);
    }
  };
  const take = (side: ConflictSide, index?: number) => {
    const view = editor.current;
    if (!view) return;
    if (blocks.length) {
      const update = chooseConflictSide(blocks, view.state.field(conflictRanges), side, index);
      view.dispatch({ changes: update.changes, effects: setConflictRanges.of(update.ranges) });
      if (index !== undefined) setPosition(index);
    } else {
      const version = conflict[side];
      setDeleted(version === null);
      if (version !== null && version !== view.state.doc.toString()) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: version } });
      }
    }
  };
  const accept = () => {
    if (locked || remaining || stale) return;
    if (usingBase && !confirmBase) { setConfirmBase(true); return; }
    setConfirmBase(false);
    void perform('接受合并', async () => {
      const value = result !== saved.result ? await api.saveConflict(repository, file, saved.fingerprint, result) : saved;
      setSaved({ ...value, result });
      return api.stageConflict(repository, file, value.fingerprint);
    }, { after: onResolved });
  };

  return <>
    {confirmBase && <Dialog title="确认保留旧版本" onClose={() => setConfirmBase(false)}>
      <div className="dialog-form">
        <p>有 {usingBase} 处未选择任一方。将使用共同祖先的内容（可能为空），不保留双方在这些位置的修改，并暂存合并结果。</p>
        <div className="dialog-actions"><button onClick={() => { setConfirmBase(false); navigate(draft.ranges.findIndex(r => r.choice === 'base')); }}>返回检查</button>
          <button className="danger-button" disabled={locked || stale || !!remaining} onClick={accept}>保留旧版本并暂存</button></div>
      </div>
    </Dialog>}
    <div className="merge-toolbar">
      <div className="merge-controls">
        <strong className="ellipsis" title={file}>{file}</strong><span className="spacer" />
        {onEdit && <button disabled={locked || dirty} onClick={onEdit}>外部编辑器</button>}
        <button disabled={locked} onClick={onReload}>重新读取</button>
        <button className="primary" disabled={locked || remaining > 0 || stale} onClick={accept}><Check size={14} />接受合并</button>
      </div>
      <div className="merge-controls">
        <button className="icon-button" aria-label="上一处" title="上一处" disabled={blocks.length < 2}
          onClick={() => navigate((position + blocks.length - 1) % blocks.length)}><ChevronUp size={16} /></button>
        <button className="icon-button" aria-label="下一处" title="下一处" disabled={blocks.length < 2}
          onClick={() => navigate((position + 1) % blocks.length)}><ChevronDown size={16} /></button>
        <label className="checkbox-field"><input type="checkbox" checked={onlyConflicts} disabled={!blocks.length}
          onChange={event => setOnlyConflicts(event.target.checked)} />仅显示冲突</label>
        {sides.map(side => <button key={side} disabled={locked || (blocks.length > 0 && (deleted ||
          draft.ranges.every(range => range.choice === side || range.choice === 'manual')))}
          onClick={() => take(side)}>{blocks.length ? `全部采用${sideLabels[side]}` : `采用${sideLabels[side]}文件`}</button>)}
        <label className="merge-layout"><Settings2 size={15} aria-hidden="true" /><select aria-label="合并编辑器布局" value={layout}
          onChange={event => onLayout(event.target.value as ConflictLayout)}>
          <option value="mixed">混合视图</option>
          <option value="columns">三列视图</option>
          <option value="stacked">堆叠视图</option>
        </select></label>
      </div>
    </div>
    <div className="merge-status" role="status">
      {blocks.length > 0 && <span>第 {position + 1} 处 / 共 {blocks.length} 处</span>}
      <span className={usingBase ? 'merge-pending' : ''}>{blocks.length && !remaining ? `${usingBase} 处使用旧版本` : `剩余 ${remaining} 处冲突`}</span>
      {usingBase > 0 && <button className="text-button" onClick={() => {
        const next = draft.ranges.findIndex((r, i) => i > position && r.choice === 'base');
        navigate(next < 0 ? draft.ranges.findIndex(r => r.choice === 'base') : next);
      }}>下一处未确认</button>}
      {draft.ranges.some(r => r.choice === 'manual') && <span>手动修改 {draft.ranges.filter(r => r.choice === 'manual').length} 处</span>}
    </div>
    <div className={`merge-panes merge-${layout}`} onScrollCapture={event => syncScroll(event.target)}>
      {sides.map(side => <section key={side} className={`merge-pane merge-${side}`} aria-label={sideLabels[side]}>
        <h3>{sideLabels[side]}</h3>
        <div className="merge-source" ref={node => { sources.current[side] = node; }}>
          {blocks.length ? blocks.map((block, index) => {
            const { choice } = draft.ranges[index];
            const chosen = choice === side || choice === 'both';
            return <div key={block.start}>
              {!onlyConflicts && context[index] && <pre className="merge-context">{context[index]}</pre>}
              <div data-conflict-index={index} className={`merge-choice${position === index ? ' active' : ''}${chosen ? ' chosen' : ''}`}>
                <input type="checkbox" aria-label={`第 ${index + 1} 处采用${sideLabels[side]}`}
                  title={choice === 'manual' ? '此处已手动编辑' : `采用${sideLabels[side]}`}
                  disabled={locked || deleted || choice === 'manual'} checked={chosen} onChange={() => take(side, index)} />
                <pre style={{ minHeight: `calc(${Math.max(1, lineCount(block.ours), lineCount(block.theirs))} * var(--merge-line-height))` }}>
                  {block[side] || <span className="muted">删除此段</span>}
                </pre>
              </div>
            </div>;
          }) : conflict[side] === null ? <p className="merge-empty">此版本没有文件</p> : <pre className="merge-context">{conflict[side]}</pre>}
          {blocks.length > 0 && !onlyConflicts && context.at(-1) && <pre className="merge-context">{context.at(-1)}</pre>}
        </div>
      </section>)}
      <section className="merge-pane merge-result" aria-label="结果">
        <header><h3>合并结果</h3></header>
        <div className="merge-result-code" ref={host} hidden={deleted} />
        {deleted && <p className="merge-empty">接受合并后将删除此文件。</p>}
      </section>
    </div>
  </>;
}
