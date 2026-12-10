import { startTransition, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { directoryCache, directoryChildrenCache, directoryCacheKey, readDirectory } from '../lib/secondary-cache';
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
  const localRevision = useContext(LocalUpdateContext);
  const [context, setContext] = useState<ContextState | null>(null);
  const [selected, setSelected] = useState('');
  const [children, setChildren] = useState<Map<string, DirectoryEntry[]> | null>(() => {
    const root = directoryChildrenCache.peek(directoryCacheKey(repository.path, ''));
    return root ? new Map([['', root]]) : null;
  });
  const [quickChildren, setQuickChildren] = useState(() => directoryCache.peek(repository.path)?.children ?? null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [quickError, setQuickError] = useState('');
  const [retry, setRetry] = useState(0);
  const close = useCallback(() => setContext(null), []);
  const statuses = useMemo(() => new Map(repository.files.map((file) => [file.path, fileCode(file, file.staged && !file.unstaged)])), [repository.files]);
  useEffect(() => { setContext(null); }, [revision, locked, visible]);
  const wanted = useMemo(() => {
    const result: string[] = [];
    const visit = (directory: string) => {
      result.push(directory);
      for (const entry of children?.get(directory) ?? []) {
        if (entry.expandable && collapsed[entry.path] === false) visit(entry.path);
      }
    };
    if (collapsed[''] !== true) visit('');
    return JSON.stringify(result);
  }, [children, collapsed]);
  useEffect(() => {
    if (!visible || locked) return;
    let active = true;
    const directories: string[] = JSON.parse(wanted);
    const update = (directory: string, entries: DirectoryEntry[]) => setChildren(previous => {
      const next = retainEqual(previous?.get(directory), entries);
      return previous?.get(directory) === next ? previous : new Map(previous).set(directory, next!);
    });
    for (const directory of directories) {
      const cached = directoryChildrenCache.peek(directoryCacheKey(repository.path, directory));
      if (cached) update(directory, cached);
    }
    const timer = window.setTimeout(() => { void (async () => {
      for (const directory of directories) {
        if (!active) return;
        try {
          const entries = await directoryChildrenCache.read(directoryCacheKey(repository.path, directory), `${revision}:${localRevision}:${retry}`,
            () => api.directoryChildren(repository.path, directory));
          if (active) startTransition(() => { update(directory, entries); setErrors(previous => previous[directory] ? { ...previous, [directory]: '' } : previous); });
        } catch (reason) { if (active) setErrors(previous => ({ ...previous, [directory]: asError(reason).message })); }
      }
    })(); }, localRevision ? 400 : 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repository.path, revision, retry, localRevision, visible, locked, wanted]);
  useEffect(() => {
    if (!quickOpen || locked) return;
    let active = true;
    const cached = directoryCache.peek(repository.path);
    if (cached) setQuickChildren(cached.children);
    const timer = window.setTimeout(() => {
      void directoryCache.read(repository.path, `${revision}:${localRevision}:${retry}`, () => readDirectory(repository.path)).then(snapshot => {
        if (active) startTransition(() => { setQuickChildren(snapshot.children); setQuickError(''); });
      }).catch(reason => { if (active) setQuickError(asError(reason).message); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repository.path, revision, retry, localRevision, quickOpen, locked]);
  const readError = (message: string) => <p className="panel-hint" role="alert">{message} <button className="text-button" onClick={() => setRetry((value) => value + 1)}>重试</button></p>;
  const renderChildren = (directory: string, depth: number): ReactNode => {
    if (!children) return null;
    const entries = children.get(directory);
    if (!entries) return null;
    if (!entries.length) return <p className="panel-hint">此目录为空。</p>;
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
        {expanded && <div role="group">{(entry.readError || errors[entry.path]) && readError(entry.readError || errors[entry.path])}{renderChildren(entry.path, depth + 1)}</div>}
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
      {errors[''] && readError(errors[''])}
      {expanded && <div role="group">{renderChildren('', 1)}</div>}
    </div></div>{visible && context && <ContextMenu state={context} onClose={close} />}
  </div>{quickOpen && createPortal(<QuickOpen childrenByPath={quickChildren} error={quickError} onClose={onCloseQuick} onOpen={(entry) => { onCloseQuick(); onOpen(entry); }} />, document.body)}</>;
}
