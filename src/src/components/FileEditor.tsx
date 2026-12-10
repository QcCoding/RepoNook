import { useContext, useDeferredValue, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { diffLines } from 'diff';
import { highlightFile } from '../lib/diff-presentation';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';
import { highlightText, useTextSearch } from '../lib/use-text-search';
import { TextSearchBar } from './TextSearchBar';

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

export function FileEditor({ file, original, label, busy, hidden, autoFocus, onDirty, onSave, onSaved, onChange, saveRef, findRequest = 0 }: {
  file: string; original: string; label: string; busy: boolean; hidden: boolean; autoFocus: boolean;
  onDirty: (dirty: boolean) => void; onSave: SaveFile; onSaved: (content: string) => void; onChange?: (value: string) => void;
  saveRef: Ref<() => void>;
  findRequest?: number;
}) {
  const baseline = useMemo(() => normalizeLines(original), [original]);
  const shortcuts = useContext(ShortcutContext);
  const [value, setValue] = useState(baseline);
  const deferred = useDeferredValue(value);
  const highlighted = useMemo(() => highlightFile(file, deferred), [file, deferred]);
  const backdrop = useRef<HTMLPreElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const segments = useMemo(() => [{ id: 'file', text: value }], [value]);
  const search = useTextSearch(segments, file, !hidden);
  useLayoutEffect(() => { if (findRequest && !hidden) search.show(); }, [findRequest, hidden]);
  const searchSpans = useMemo(() => highlightText(value === deferred
    ? highlighted.flatMap((line, index) => [...(index ? [{ text: '\n', className: '' }] : []), ...line])
    : [{ text: value, className: '' }], search.open ? search.query : '', search.current),
  [highlighted, value, deferred, search.open, search.query, search.current]);
  useLayoutEffect(() => {
    const match = search.current;
    const area = input.current;
    const pre = backdrop.current;
    if (!match || !area || !pre || hidden || document.activeElement === area) return;
    area.setSelectionRange(match.start, match.end);
    const marker = pre.querySelector<HTMLElement>('.text-search-current');
    if (!marker) return;
    const bounds = marker.getBoundingClientRect();
    const frame = pre.getBoundingClientRect();
    area.scrollTop = Math.max(0, pre.scrollTop + bounds.top - frame.top - area.clientHeight / 2);
    area.scrollLeft = Math.max(0, pre.scrollLeft + bounds.left - frame.left - 30);
    pre.scrollTop = area.scrollTop; pre.scrollLeft = area.scrollLeft;
  }, [search.current, search.request, hidden]);
  const position = useRef<{ top: number; left: number; start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    if (input.current && input.current.value !== baseline) {
      const area = input.current;
      position.current = { top: area.scrollTop, left: area.scrollLeft, start: area.selectionStart, end: area.selectionEnd };
    }
    setValue(baseline);
  }, [baseline]);
  useLayoutEffect(() => {
    if (!position.current || !input.current) return;
    const { top, left, start, end } = position.current;
    input.current.setSelectionRange(start, end);
    input.current.scrollTop = top; input.current.scrollLeft = left;
    if (backdrop.current) { backdrop.current.scrollTop = top; backdrop.current.scrollLeft = left; }
    position.current = null;
  }, [value]);
  const dirty = value !== baseline;
  const save = () => {
    if (busy || !dirty) return;
    const content = restoreLineEndings(original, value);
    onSave(file, original, content, () => { onDirty(false); onSaved(content); });
  };
  useImperativeHandle(saveRef, () => save);
  return <section ref={search.host} className="file-editor" aria-label={label} hidden={hidden} tabIndex={-1}>
    <TextSearchBar search={search} />
    <div className="file-editor-input">
      <pre className="code-syntax" ref={backdrop} aria-hidden="true">{searchSpans.map((span, index) => <span key={index} className={span.className || undefined}>{span.text}</span>)}{'\n'}</pre>
      <textarea ref={input} aria-label={label} autoFocus={autoFocus} value={value} wrap="off" spellCheck={false} readOnly={busy}
        onChange={(event) => { setValue(event.target.value); onChange?.(event.target.value); onDirty(event.target.value !== baseline); }}
        onScroll={(event) => { if (backdrop.current) {
          backdrop.current.scrollTop = event.currentTarget.scrollTop;
          backdrop.current.scrollLeft = event.currentTarget.scrollLeft;
        } }}
        onKeyDown={(event) => {
          if (matchesShortcut(event.nativeEvent, shortcuts.saveFile)) { event.preventDefault(); save(); }
        }} />
    </div>
    <div className="file-editor-actions"><span className="muted">{dirty ? '未保存' : ''}</span><span className="spacer" />
      <button type="button" className="primary" disabled={busy || !dirty} onClick={save}>保存</button>
    </div>
  </section>;
}
