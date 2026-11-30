import { useContext, useDeferredValue, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { diffLines } from 'diff';
import { highlightFile } from '../lib/diff-presentation';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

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

export function FileEditor({ file, original, label, busy, hidden, autoFocus, onDirty, onSave, onSaved, onChange, saveRef }: {
  file: string; original: string; label: string; busy: boolean; hidden: boolean; autoFocus: boolean;
  onDirty: (dirty: boolean) => void; onSave: SaveFile; onSaved: (content: string) => void; onChange?: (value: string) => void;
  saveRef: Ref<() => void>;
}) {
  const baseline = useMemo(() => normalizeLines(original), [original]);
  const shortcuts = useContext(ShortcutContext);
  const [value, setValue] = useState(baseline);
  const deferred = useDeferredValue(value);
  const highlighted = useMemo(() => highlightFile(file, deferred), [file, deferred]);
  const backdrop = useRef<HTMLPreElement>(null);
  const dirty = value !== baseline;
  const save = () => {
    if (busy || !dirty) return;
    const content = restoreLineEndings(original, value);
    onSave(file, original, content, () => { onDirty(false); onSaved(content); });
  };
  useImperativeHandle(saveRef, () => save);
  return <section className="file-editor" aria-label={label} hidden={hidden}>
    <div className="file-editor-input">
      <pre className="code-syntax" ref={backdrop} aria-hidden="true">{(value === deferred
        ? highlighted.map((line, number) => <span key={number}>{number > 0 && '\n'}{line.map((span, index) => <span key={index} className={span.className || undefined}>{span.text}</span>)}</span>)
        : value)}{'\n'}</pre>
      <textarea aria-label={label} autoFocus={autoFocus} value={value} wrap="off" spellCheck={false} readOnly={busy}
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
