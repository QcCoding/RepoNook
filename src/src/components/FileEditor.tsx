import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, isolateHistory, redo, selectLine } from '@codemirror/commands';
import { bracketMatching, indentUnit } from '@codemirror/language';
import { search, selectNextOccurrence } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { diffLines } from 'diff';
import { configFormat } from '../lib/config-format';
import { diffLanguage, highlightFile } from '../lib/diff-presentation';
import { ShortcutContext } from '../lib/shortcuts';
import { FileSearch } from './FileSearch';
import { ConfigDiagnostics } from './ConfigDiagnostics';
import { configureHistoryGutter, LineHistoryAnnotation, type LineHistoryProps } from './LineHistory';

export type SaveFile = (file: string, expected: string, content: string, onSaved: () => void) => void;

export function normalizeLines(text: string) {
  return text.replace(/\r\n?/g, '\n');
}

export function restoreLineEndings(before: string, after: string) {
  const endings = before.match(/\r\n|\r|\n/g) ?? [];
  const preferred = endings[0] ?? '\n';
  if (endings.every((line) => line === preferred)) return after.replaceAll('\n', preferred);
  const changes = diffLines(normalizeLines(before), after, { timeout: 50 });
  if (!changes) return after.replaceAll('\n', preferred);
  let index = 0;
  return changes.map(({ value, added, removed }) => {
    if (removed) { index += value.match(/\n/g)?.length ?? 0; return ''; }
    return value.replaceAll('\n', () => added ? preferred : endings[index++] ?? preferred);
  }).join('');
}

export interface FileSession { state: EditorState; scroll: ReturnType<EditorView['scrollSnapshot']> }

interface Props {
  file: string; original: string; label: string; busy: boolean; hidden: boolean; autoFocus: boolean;
  onDirty: (dirty: boolean) => void; onSave: SaveFile; onSaved: (content: string) => void; onChange?: (value: string) => void;
  saveRef: Ref<() => void>; session?: RefObject<FileSession | null>;
  findRequest?: { replace: boolean };
  lineHistory?: LineHistoryProps;
  diagnosticsHost?: HTMLElement | null;
}

const setSyntax = StateEffect.define<DecorationSet>();
const syntax = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) if (effect.is(setSyntax)) return effect.value;
    return marks.map(transaction.changes);
  },
  provide: field => EditorView.decorations.from(field),
});

function syntaxMarks(file: string, text: string) {
  const ranges = [];
  let offset = 0;
  for (const line of highlightFile(file, text)) {
    for (const span of line) {
      const end = offset + span.text.length;
      if (span.className && end > offset) ranges.push(Decoration.mark({ class: span.className }).range(offset, end));
      offset = end;
    }
    offset++;
  }
  return Decoration.set(ranges);
}

function indentAtCursor(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.some(range => !range.empty)) return indentMore(view);
  view.dispatch({ ...state.replaceSelection(state.facet(indentUnit)), scrollIntoView: true, userEvent: 'input' });
  return true;
}

const historyStack = new Compartment();
const editing = [historyStack.of(history()), EditorState.allowMultipleSelections.of(true)];
const readOnly = new Compartment();
const historyGutter = new Compartment();

export function FileEditor(props: Props) {
  const { file, original, label, hidden, autoFocus, busy, saveRef, lineHistory, session } = props;
  const shortcuts = useContext(ShortcutContext);
  const format = configFormat(file);
  const baseline = useMemo(() => normalizeLines(original), [original]);
  const latest = useRef({ ...props, baseline });
  useLayoutEffect(() => { latest.current = { ...props, baseline }; });
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const [historyHost] = useState(() => document.createElement('span'));
  const [panel] = useState(() => document.createElement('div'));
  const [state, setState] = useState<EditorState>();
  const value = useMemo(() => state?.doc.toString() ?? baseline, [state?.doc, baseline]);
  const dirty = value !== baseline;
  const save = useCallback(() => {
    const view = editor.current;
    const { busy, file, original, baseline, onSave, onDirty, onSaved } = latest.current;
    if (!view || view.composing || busy) return;
    const text = view.state.doc.toString();
    if (text === baseline) return;
    // Typing immediately after Ctrl+S must undo to the saved version first.
    view.dispatch({ annotations: isolateHistory.of('full') });
    const content = restoreLineEndings(original, text);
    onSave(file, original, content, () => { onDirty(false); onSaved(content); });
  }, []);
  useImperativeHandle(saveRef, () => save, [save]);

  useLayoutEffect(() => {
    const text = latest.current.baseline;
    const indent = text.match(/^(\t| {2,4})(?=\S)/m)?.[1] ?? '    ';
    const extensions = [
      editing, lineNumbers(), drawSelection(), bracketMatching(), syntax,
      EditorState.tabSize.of(4), indentUnit.of(indent),
      EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocapitalize: 'off' }),
      readOnly.of(EditorState.readOnly.of(latest.current.busy)), historyGutter.of([]),
      search({ literal: true, createPanel: () => ({ dom: panel, top: true }) }),
      keymap.of([
        { key: 'Tab', run: indentAtCursor, shift: indentLess },
        { key: 'Mod-Shift-z', run: redo, preventDefault: true },
        { key: 'Mod-d', run: selectNextOccurrence }, { key: 'Mod-l', run: selectLine },
        ...historyKeymap, ...defaultKeymap,
      ]),
      EditorView.updateListener.of(update => {
        if (update.docChanged || update.selectionSet) setState(update.state);
        if (!update.docChanged || update.transactions.some(tr => tr.annotation(Transaction.addToHistory) === false)) return;
        const { baseline, onChange, onDirty } = latest.current;
        const next = update.state.doc.toString();
        onChange?.(next);
        onDirty(next !== baseline);
      }),
    ];
    const saved = session?.current;
    const resume = saved && saved.state.doc.toString() === text;
    const initial = resume ? saved.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state
      : EditorState.create({ doc: text, extensions });
    const view = new EditorView({ parent: host.current!, state: initial, scrollTo: resume ? saved.scroll : undefined });
    editor.current = view;
    setState(initial);
    // A view may be remounted before CodeMirror's first layout measurement.
    let pendingScroll = resume ? saved.scroll : undefined;
    if (pendingScroll) view.requestMeasure({ read: () => { pendingScroll = undefined; } });
    if (session) session.current = null;
    return () => {
      // Inactive clean tabs unmount. Retain only the document, selections and
      // undo stack, without retaining DOM nodes, listeners or React callbacks.
      if (session) session.current = {
        state: view.state.update({ effects: StateEffect.reconfigure.of(editing) }).state,
        scroll: pendingScroll ?? view.scrollSnapshot(),
      };
      view.destroy();
      editor.current = null;
    };
  }, [file, label, session, panel]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (view.state.doc.toString() === baseline) return;
    // The parent accepts an external reload only for a clean document.
    // Start a fresh undo stack so it cannot replay edits from a stale version.
    const { anchor, head } = view.state.selection.main;
    const { scrollTop, scrollLeft } = view.scrollDOM;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: baseline },
      selection: { anchor: Math.min(anchor, baseline.length), head: Math.min(head, baseline.length) },
      effects: [historyStack.reconfigure([]), setSyntax.of(Decoration.none)],
      annotations: Transaction.addToHistory.of(false),
    });
    view.dispatch({ effects: historyStack.reconfigure(history()) });
    view.scrollDOM.scrollTop = scrollTop;
    view.scrollDOM.scrollLeft = scrollLeft;
  }, [baseline]);
  useLayoutEffect(() => {
    editor.current!.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(busy)) });
  }, [busy, file]);
  useLayoutEffect(() => {
    configureHistoryGutter(editor.current!, historyGutter, historyHost, Boolean(lineHistory && !hidden));
  }, [Boolean(lineHistory), hidden, historyHost, file]);
  useLayoutEffect(() => {
    if (hidden) return;
    const view = editor.current!;
    view.requestMeasure();
    if (autoFocus && !document.querySelector('[role="dialog"]')) view.focus();
  }, [hidden, autoFocus, file]);

  useEffect(() => {
    const view = editor.current;
    if (!view || hidden || diffLanguage(file) === 'plaintext') return;
    const timer = window.setTimeout(() => {
      if (view.state.doc.toString() === value) view.dispatch({ effects: setSyntax.of(syntaxMarks(file, value)) });
    }, dirty ? 120 : 0);
    return () => window.clearTimeout(timer);
  }, [file, value, dirty, hidden]);

  const diagnostics = format && !hidden && state && editor.current
    ? <ConfigDiagnostics view={editor.current} doc={state.doc} format={format} /> : null;
  return <section className="file-editor" aria-label={label} hidden={hidden}>
    <div ref={host} className="file-editor-input code-syntax" />
    {state && editor.current && <FileSearch view={editor.current} state={state} panel={panel} hidden={hidden} busy={busy}
      shortcuts={shortcuts} request={props.findRequest} save={save} />}
    {lineHistory && state && <LineHistoryAnnotation {...lineHistory} file={file} original={baseline} value={value}
      currentLine={state.doc.lineAt(state.selection.main.head).number} anchorHost={historyHost} active={!hidden}
      onFocusEditor={() => editor.current?.focus()} />}
    {diagnostics && (props.diagnosticsHost ? createPortal(diagnostics, props.diagnosticsHost) : diagnostics)}
  </section>;
}
