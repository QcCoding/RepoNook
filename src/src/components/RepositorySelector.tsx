import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderGit2, FolderOpen, X } from 'lucide-react';
import type { RecentRepository, Repository } from '../types';

export function RepositorySelector({ repository, recent, disabled, onOpen, onRemove }: {
  repository: Repository | null; recent: RecentRepository[]; disabled: boolean;
  onOpen: (path?: string) => void; onRemove: (item: RecentRepository) => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    container.current?.querySelector<HTMLElement>('.repository-dropdown button')?.focus();
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div className="repository-menu" ref={container}>
    <button ref={trigger} className="repository-selector" aria-label="选择仓库" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} title={repository?.path ?? '选择仓库'} onClick={() => setOpen(!open)}>
      <FolderGit2 size={16} /><span className="ellipsis">{repository?.name ?? '选择仓库'}</span><ChevronDown size={12} />
    </button>
    {open && <div className="repository-dropdown" role="dialog" aria-label="切换仓库">
      <div className="dropdown-heading">最近仓库<span>{recent.length}</span></div>
      <div className="repository-list">{recent.map((item) => <div key={item.path} className={`repository-row ${repository?.path === item.path ? 'selected' : ''}`}>
        <button className="repository-item" aria-label={`打开仓库 ${item.name}`} title={item.path} disabled={disabled} onClick={() => { setOpen(false); onOpen(item.path); }}>
          <FolderGit2 size={15} /><span className="repository-description"><strong>{item.name}</strong><small>{item.path}</small></span>{repository?.path === item.path && <Check size={13} />}
        </button>
        <button className="icon-button recent-remove" aria-label={`从最近打开移除 ${item.name}`} title="从最近打开移除" disabled={disabled} onClick={() => { setOpen(false); onRemove(item); }}><X size={13} /></button>
      </div>)}{!recent.length && <p className="panel-hint">打开的仓库会显示在这里。</p>}</div>
      <button className="open-other-repository" disabled={disabled} onClick={() => { setOpen(false); onOpen(); }}><FolderOpen size={15} />打开其他仓库</button>
    </div>}
  </div>;
}
