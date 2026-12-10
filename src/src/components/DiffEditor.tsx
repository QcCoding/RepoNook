import { useCallback, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Compartment, EditorState, RangeSet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, drawSelection, gutter, gutterLineClass, keymap, lineNumbers, lineNumberMarkers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import type { DecorationSet } from '@codemirror/view';
import type { Text } from '@codemirror/state';
import type { DiffFold, SplitDiffRow } from '../lib/display';
import type { PresentedSection } from '../lib/diff-presentation';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';
import { normalizeLines, restoreLineEndings, type SaveFile } from './FileEditor';
import { searchRanges } from '../lib/diff-search';
import type { TextMatch } from '../lib/use-text-search';
import { LineHistoryAnnotation, type LineHistoryProps } from './LineHistory';

const additionMarker = new class extends GutterMarker {
  toDOM() { return document.createTextNode('+'); }
}();
const addedGutterBackground = new class extends GutterMarker {
  elementClass = 'diff-editor-added';
}();

class Spacer extends WidgetType {
  constructor(readonly count: number) { super(); }
  eq(other: Spacer) { return this.count === other.count; }
  get estimatedHeight() { return this.count * 23; }
  toDOM() {
    const element = document.createElement('div');
    element.className = 'diff-editor-spacer';
    element.style.height = `${this.estimatedHeight}px`;
    return element;
  }
}

const foldId = (fold: DiffFold) => `${fold.from}:${fold.to}`;

class FoldSpacer extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: FoldSpacer) { return this.id === other.id; }
  get estimatedHeight() { return 23; }
  toDOM() {
    const element = document.createElement('div');
    element.className = 'diff-fold-row';
    element.setAttribute('aria-hidden', 'true');
    return element;
  }
}

const updateFolds = StateEffect.define<{ ranges: DecorationSet } | { retain: ReadonlySet<string> }>();
const foldedLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (ranges, transaction) => {
    let next = ranges.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(updateFolds)) continue;
      const value = effect.value;
      next = 'ranges' in value ? value.ranges : next.update({
        filter: (_from, _to, decoration) => value.retain.has((decoration.spec.widget as FoldSpacer).id),
      });
    }
    return next;
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

const protectFoldedLines = EditorState.changeFilter.of((transaction) => {
  if (!transaction.isUserEvent('delete') || transaction.startState.selection.ranges.some((range) => !range.empty)) return true;
  let deletesHiddenText = false;
  transaction.changes.iterChangedRanges((from, to) => {
    transaction.startState.field(foldedLines).between(from, to, (start, end) => {
      if (from < end && to > start) deletesHiddenText = true;
    });
  });
  return !deletesHiddenText;
});

function buildDecorations(doc: Text, rows: SplitDiffRow[], presentation: PresentedSection | undefined, active: number) {
  const ranges = [];
  const signs = [];
  const backgrounds = [];
  let gap = 0;
  let previous = 0;
  for (const [index, row] of rows.entries()) {
    if (!row.right) { gap++; continue; }
    const number = row.right.newNumber!;
    const line = doc.line(number);
    if (gap) ranges.push(Decoration.widget({ widget: new Spacer(gap), block: true, side: -1 }).range(line.from));
    gap = 0; previous = number;
    if (row.right.kind === 'add') {
      signs.push(additionMarker.range(line.from));
      backgrounds.push(addedGutterBackground.range(line.from));
    }
    const classes = [row.right.kind === 'add' && 'diff-editor-added', active >= 0 && row.hunk === active && 'diff-editor-active'];
    if (classes.some(Boolean)) {
      ranges.push(Decoration.line({ class: classes.filter(Boolean).join(' ') }).range(line.from));
    }
    let position = line.from;
    for (const { text, className } of presentation?.rows[index]?.right ?? []) {
      const end = Math.min(line.to, position + text.length);
      if (className && end > position) ranges.push(Decoration.mark({ class: className }).range(position, end));
      position = end;
    }
  }
  if (gap) {
    const after = previous === doc.lines;
    const position = after ? doc.length : doc.line(previous + 1).from;
    ranges.push(Decoration.widget({ widget: new Spacer(gap), block: true, side: after ? 1 : -1 }).range(position));
  }
  return { marks: Decoration.set(ranges, true), signs: RangeSet.of(signs), backgrounds: RangeSet.of(backgrounds) };
}

interface Props {
  lineHistory?: LineHistoryProps; historyFile?: string; historyActive?: boolean; onHistoryFocus?: () => void;
  findQuery?: string; findCurrent?: TextMatch; findRequest?: number; onChange?: (value: string) => void;
  file: string; original: string; rows: SplitDiffRow[]; folds: DiffFold[]; presentation?: PresentedSection; active: number;
  busy: boolean; hidden: boolean; dirty: boolean; onSave: SaveFile; onDirty: (dirty: boolean) => void; saveRef?: Ref<() => void>;
}

export function DiffEditor(props: Props) {
  const shortcuts = useContext(ShortcutContext);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const latest = useRef({ ...props, saveShortcut: shortcuts.saveFile });
  const readOnly = useRef(new Compartment()).current;
  const decorations = useRef(new Compartment()).current;
  const searchDecorations = useRef(new Compartment()).current;
  const historyGutter = useRef(new Compartment()).current;
  const [historyHost] = useState(() => document.createElement('span'));
  const [historyCursor, setHistoryCursor] = useState({ line: 1, value: normalizeLines(props.original) });
  useLayoutEffect(() => { latest.current = { ...props, saveShortcut: shortcuts.saveFile }; });
  const save = useCallback(() => {
    const { file, original, busy, onSave, onDirty } = latest.current;
    const value = editor.current?.state.doc.toString();
    if (!busy && value !== undefined && value !== normalizeLines(original)) {
      onSave(file, original, restoreLineEndings(original, value), () => onDirty(false));
    }
  }, []);
  useImperativeHandle(props.saveRef, () => save, [save]);
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: normalizeLines(latest.current.original),
      extensions: [
        history(), lineNumbers(), drawSelection(), EditorState.tabSize.of(4),
        EditorView.contentAttributes.of({ 'aria-label': '编辑当前内容', spellcheck: 'false' }),
        readOnly.of([]), decorations.of([]), searchDecorations.of([]), historyGutter.of([]), foldedLines, protectFoldedLines,
        EditorView.domEventHandlers({ focus: () => { latest.current.onHistoryFocus?.(); } }),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) {
            const line = update.state.doc.lineAt(update.state.selection.main.head).number;
            setHistoryCursor(previous => ({ line, value: update.docChanged ? update.state.doc.toString() : previous.value }));
          }
          if (update.docChanged) latest.current.onChange?.(update.state.doc.toString());
          if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(Transaction.addToHistory) === false)) {
            latest.current.onDirty(update.state.doc.toString() !== normalizeLines(latest.current.original));
          }
        }),
      ],
    });
    editor.current = view;
    const onKeyDown = (event: KeyboardEvent) => {
      if (latest.current.hidden || !matchesShortcut(event, latest.current.saveShortcut) ||
        event.target instanceof Element && event.target.closest('[role="dialog"], .terminal-pane')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) save();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => { window.removeEventListener('keydown', onKeyDown, true); view.destroy(); editor.current = null; };
  }, [decorations, readOnly, searchDecorations, historyGutter, save]);
  useLayoutEffect(() => {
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
    editor.current?.dom.querySelector('.cm-gutters')?.setAttribute('aria-hidden', props.lineHistory && props.historyActive ? 'false' : 'true');
    editor.current?.dispatch({ effects: historyGutter.reconfigure(props.lineHistory && props.historyActive ? [
      lineNumberMarkers.compute(['selection', 'doc'], state => RangeSet.of(marker.range(state.doc.lineAt(state.selection.main.head).from))),
    ] : []) });
  }, [Boolean(props.lineHistory), props.historyActive, historyGutter, historyHost]);
  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: readOnly.reconfigure([
      EditorState.readOnly.of(props.busy),
    ]) });
  }, [props.busy, readOnly]);
  const { original, rows, folds, presentation, active, dirty } = props;
  const previousOriginal = useRef(original);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    const text = normalizeLines(original);
    const current = view.state.doc.toString();
    if (previousOriginal.current !== original && current !== text) {
      const { anchor, head } = view.state.selection.main;
      const top = view.scrollDOM.scrollTop; const left = view.scrollDOM.scrollLeft;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: Math.min(anchor, text.length), head: Math.min(head, text.length) },
        annotations: Transaction.addToHistory.of(false),
      });
      view.scrollDOM.scrollTop = top; view.scrollDOM.scrollLeft = left;
    }
    previousOriginal.current = original;
    if (view.state.doc.toString() !== text) return;
    const layout = buildDecorations(view.state.doc, rows, presentation, active);
    const field = StateField.define<typeof layout>({
      create: () => layout,
      update: (value, transaction) => transaction.docChanged
        ? { marks: value.marks.map(transaction.changes), signs: value.signs.map(transaction.changes), backgrounds: value.backgrounds.map(transaction.changes) } : value,
      provide: field => [
        EditorView.decorations.from(field, layout => layout.marks),
        gutterLineClass.from(field, layout => layout.backgrounds),
      ],
    });
    view.dispatch({ effects: decorations.reconfigure([field, gutter({
      class: 'diff-editor-signs', markers: (current) => current.state.field(field).signs,
    })]) });
  }, [original, rows, presentation, active, dirty, decorations]);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    const doc = view.state.doc;
    if (doc.toString() !== normalizeLines(original)) {
      view.dispatch({ effects: updateFolds.of({ retain: new Set(folds.map(foldId)) }) });
      return;
    }
    const ranges = folds.map((fold) => Decoration.replace({ block: true, widget: new FoldSpacer(foldId(fold)) }).range(
      doc.line(rows[fold.from].right!.newNumber!).from,
      doc.line(rows[fold.to - 1].right!.newNumber!).to,
    ));
    view.dispatch({ effects: updateFolds.of({ ranges: Decoration.set(ranges) }) });
  }, [original, rows, folds, dirty]);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    const query = props.findQuery ?? '';
    const current = props.findCurrent;
    const marks = (text: string) => Decoration.set(searchRanges(text, query).map(range =>
      Decoration.mark({ class: `text-search-match${current?.start === range.start && current.end === range.end ? ' text-search-current' : ''}` }).range(range.start, range.end)));
    const field = StateField.define<DecorationSet>({
      create: () => marks(view.state.doc.toString()),
      update: (value, transaction) => transaction.docChanged ? marks(transaction.state.doc.toString()) : value,
      provide: field => EditorView.decorations.from(field),
    });
    view.dispatch({ effects: searchDecorations.reconfigure(query ? [field] : []) });
    if (current && current.end <= view.state.doc.length && !view.hasFocus) {
      view.dispatch({ effects: EditorView.scrollIntoView(current.start, { y: 'center', x: 'center' }) });
    }
  }, [props.findQuery, props.findCurrent, props.findRequest, searchDecorations]);
  return <><div ref={host} className="diff-editor code-syntax" />
    {props.lineHistory && <LineHistoryAnnotation {...props.lineHistory} file={props.historyFile ?? props.file} original={normalizeLines(props.original)} value={historyCursor.value}
      active={Boolean(props.historyActive && !props.hidden)} currentLine={historyCursor.line} anchorHost={historyHost} onFocusEditor={() => editor.current?.focus()} />}
  </>;
}
