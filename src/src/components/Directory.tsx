import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { QuickOpen } from './QuickOpen';
import type { MouseEvent, ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderGit2 } from 'lucide-react';
import { api, asError } from '../lib/api';
import type { DirectoryEntry, Repository } from '../types';
import { fileCode } from '../lib/display';
import { ContextMenu } from './ContextMenu';
import type { ContextState } from './ContextMenu';

interface Props {
  quickOpen: boolean; onCloseQuick: () => void;
  repository: Repository; revision: number; visible: boolean; locked: boolean; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; onOpen: (entry: DirectoryEntry) => void;
  onHistory: (entry: DirectoryEntry) => void; onCompare: (entry: DirectoryEntry) => void;
  onIgnore: (entry: DirectoryEntry) => void; onBlame: (entry: DirectoryEntry) => void;
}

export function Directory({ quickOpen, onCloseQuick, repository, revision, visible, locked, collapsed, onToggle, onOpen, onHistory, onCompare, onIgnore, onBlame }: Props) {
  const [context, setContext] = useState<ContextState | null>(null);
  const [selected, setSelected] = useState('');
  const [children, setChildren] = useState<Map<string, DirectoryEntry[]> | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const close = useCallback(() => setContext(null), []);
  const statuses = useMemo(() => new Map(repository.files.map((file) => [file.path, fileCode(file, file.staged && !file.unstaged)])), [repository.files]);
  useEffect(() => { setContext(null); }, [revision, locked, visible]);
  useEffect(() => {
    let active = true;
    setError('');
    void api.directory(repository.path).then((entries) => {
      if (!active) return;
      const byParent = new Map<string, DirectoryEntry[]>();
      for (const entry of entries) {
        const parent = entry.path.substring(0, entry.path.lastIndexOf('/'));
        const siblings = byParent.get(parent);
        if (siblings) siblings.push(entry);
        else byParent.set(parent, [entry]);
      }
      setChildren(byParent);
    }).catch((reason: unknown) => { if (active) setError(asError(reason).message); });
    return () => { active = false; };
  }, [repository.path, revision, retry]);
  const readError = (message: string) => <p className="panel-hint" role="alert">{message} <button className="text-button" onClick={() => setRetry((value) => value + 1)}>重试</button></p>;
  const renderChildren = (directory: string, depth: number): ReactNode => {
    if (!children) return null;
    const entries = children.get(directory);
    if (!entries) return <p className="panel-hint">此目录为空。</p>;
    return entries.map((item) => {
      const status = statuses.get(item.path) ?? '';
      const entry = { ...item, status, canCompare: !item.directory && item.canIgnore && (status === 'A' || status === 'M' || status === '?') };
      const expanded = entry.expandable && collapsed[entry.path] === false;
      return <div role="treeitem" key={entry.path} aria-expanded={entry.expandable ? expanded : undefined} aria-selected={selected === entry.path}>
        <button className={`directory-entry ${entry.ignored ? 'ignored' : ''} ${selected === entry.path ? 'selected' : ''}`} style={{ paddingLeft: 7 + depth * 16 }} title={`${entry.path}${entry.ignored ? '\n已忽略' : ''}${entry.directory && !entry.expandable ? '\n链接或独立仓库，不能展开' : ''}`}
          disabled={locked} onContextMenu={(event) => menu(event, entry)} onClick={() => { if (entry.expandable) onToggle(entry.path); else if (!entry.directory) { setSelected(entry.path); onOpen(entry); } }}
          onKeyDown={(event) => { if (entry.expandable && (event.key === 'ArrowLeft' && expanded || event.key === 'ArrowRight' && !expanded)) { event.preventDefault(); onToggle(entry.path); } }}>
          {entry.expandable ? expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span className="tree-arrow-spacer" />}
          {entry.directory ? <Folder size={15} /> : <FileCode2 size={15} />}<span className={`ellipsis ${status ? `directory-status status-${status}` : ''}`}>{entry.name}</span>{entry.ignored && !status ? <span className="directory-ignored-label">已忽略</span> : <span className={`file-status status-${status}`}>{status}</span>}
        </button>
        {expanded && <div role="group">{entry.readError ? readError(entry.readError) : renderChildren(entry.path, depth + 1)}</div>}
      </div>;
    });
  };
  const menu = (event: MouseEvent, entry: DirectoryEntry) => {
    event.preventDefault(); event.stopPropagation();
    if (locked) return;
    setSelected(entry.path);
    setContext({ x: event.clientX, y: event.clientY, items: [
      { label: '查看历史记录', disabled: !entry.committed && !entry.tracked, action: () => onHistory(entry) },
      { label: '与未修改版本比较', disabled: !entry.canCompare, hint: entry.canCompare ? '与 HEAD 比较，包含暂存和未暂存更改' : '仅新增或修改的普通文件可用', action: () => onCompare(entry) },
      { label: '-' },
      { label: '忽略和取消跟踪项目', disabled: !entry.canIgnore || Boolean(repository.operation), action: () => onIgnore(entry) },
      { label: '批注（Git Blame）', disabled: entry.directory || !entry.committed, action: () => onBlame(entry) },
    ] });
  };
  const expanded = collapsed[''] !== true;
  return <><div className="directory-view" hidden={!visible}>
    <div className="directory-hint">当前工作目录 · 包含已忽略文件</div>
    <div className="file-tree" role="tree" aria-label="仓库目录树"><div role="treeitem" aria-expanded={expanded}>
      <button className="file-tree-folder" title={repository.path} aria-label={`文件夹 ${repository.path}`} aria-expanded={expanded} onClick={() => onToggle('')}><span>{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span><FolderGit2 size={15} /><span className="ellipsis">{repository.path}</span></button>
      {error && readError(error)}
      {expanded && <div role="group">{renderChildren('', 1)}</div>}
    </div></div>{visible && context && <ContextMenu state={context} onClose={close} />}
  </div>{quickOpen && createPortal(<QuickOpen childrenByPath={children} error={error} onClose={onCloseQuick} onOpen={(entry) => { onCloseQuick(); onOpen(entry); }} />, document.body)}</>;
}
