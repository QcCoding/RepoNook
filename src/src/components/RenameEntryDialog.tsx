import { useEffect, useRef, useState } from 'react';
import type { DirectoryEntry } from '../types';
import { Dialog } from './Dialog';

export function RenameEntryDialog({ entry, busy, onRename, onClose }: {
  entry: DirectoryEntry; busy: boolean; onRename: (name: string) => void; onClose: () => void;
}) {
  const [name, setName] = useState(entry.name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const dot = entry.name.lastIndexOf('.');
    input.current?.setSelectionRange(0, !entry.directory && dot > 0 ? dot : entry.name.length);
  }, [entry]);
  const invalid = !name.trim() || ['.', '..', '.git'].includes(name.toLowerCase()) || /[/\\]/.test(name);
  const enabled = !busy && !invalid && name !== entry.name;
  return <Dialog title="重命名" busy={busy} onClose={onClose}>
    <form className="dialog-form" onSubmit={event => { event.preventDefault(); if (enabled) onRename(name); }}>
      <p className="muted">{entry.path}</p>
      <label>新名称<input ref={input} value={name} disabled={busy} aria-invalid={invalid}
        onChange={event => setName(event.target.value)} /></label>
      {invalid && <p role="alert" className="danger-text">请输入有效的名称，不能包含路径分隔符。</p>}
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="primary" disabled={!enabled}>{busy ? '正在重命名…' : '确定重命名'}</button>
      </div>
    </form>
  </Dialog>;
}
