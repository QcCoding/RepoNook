import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import type { DirectoryEntry } from '../types';

interface Props { childrenByPath: Map<string, DirectoryEntry[]> | null; error: string; onClose: () => void; onOpen: (entry: DirectoryEntry) => void }

export function QuickOpen({ childrenByPath, error, onClose, onOpen }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(100);
  const list = useRef<HTMLUListElement>(null);
  const paths = useMemo(() => {
    const needle = query.trim().replaceAll('\\', '/').toLowerCase();
    const found: DirectoryEntry[] = [];
    for (const siblings of childrenByPath?.values() ?? []) for (const entry of siblings) {
      if (!entry.directory && entry.path.toLowerCase().includes(needle)) found.push(entry);
    }
    return found;
  }, [childrenByPath, query]);
  const active = Math.min(index, paths.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);
  const shown = Math.max(limit, active + 1);
  return <Dialog title="快速打开文件" onClose={onClose}><div className="dialog-form">
    <input role="combobox" aria-label="文件名或相对路径" placeholder="文件名或相对路径" aria-expanded={true} aria-controls="quick-paths"
      aria-activedescendant={paths[active] ? 'quick-path-' + active : undefined} value={query} onChange={event => { setQuery(event.target.value); setIndex(0); setLimit(100); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' && paths[active]) { event.preventDefault(); onOpen(paths[active]); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, Math.min(paths.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)))); }
      }} />
    {error && <p role="alert">{error}</p>}
    {!paths.length && !error && <p>{childrenByPath ? '没有匹配的文件' : '正在读取目录…'}</p>}
    <ul className="quick-paths" id="quick-paths" role="listbox" aria-label="匹配文件" ref={list} onScroll={e => {
      const el = e.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 80 && shown < paths.length) setLimit(shown + 100);
    }}>{paths.slice(0, shown).map((entry, offset) =>
      <li key={entry.path} id={'quick-path-' + (offset)} role="option" aria-selected={offset === active}
        onClick={() => onOpen(entry)}>{entry.path}</li>)}</ul>
    {paths.length > 0 && <small className="muted">{active + 1} / {paths.length}</small>}
  </div></Dialog>;
}
