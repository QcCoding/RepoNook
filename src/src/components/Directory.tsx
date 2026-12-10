import { startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { directoryChildrenCache, directoryCacheKey } from '../lib/secondary-cache';
import type { MouseEvent, ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderGit2, Search, Settings2, X } from 'lucide-react';
import { api, asError } from '../lib/api';
import type { DirectoryEntry, DirectorySearchResult, Repository } from '../types';
import { fileCode } from '../lib/display';
import { ContextMenu } from './ContextMenu';
import type { ContextState } from './ContextMenu';

interface Props {
  repository: Repository; revision: number; visible: boolean; locked: boolean; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; onOpen: (entry: DirectoryEntry) => void;
  onHistory: (entry: DirectoryEntry) => void; onCompare: (entry: DirectoryEntry) => void;
  onIgnore: (entry: DirectoryEntry) => void; onBlame: (entry: DirectoryEntry) => void;
}

export function Directory({ repository, revision, visible, locked, collapsed, onToggle, onOpen, onHistory, onCompare, onIgnore, onBlame }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const [context, setContext] = useState<ContextState | null>(null);
  const [selected, setSelected] = useState('');
  const [children, setChildren] = useState<Map<string, DirectoryEntry[]> | null>(() => {
    const root = directoryChildrenCache.peek(directoryCacheKey(repository.path, ''));
    return root ? new Map([['', root]]) : null;
  });
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState({ includeIgnored: false, searchContent: false, regex: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settings = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [searchCollapsed, setSearchCollapsed] = useState<Record<string, boolean>>({});
  const [searchResult, setSearchResult] = useState<{ key: string; result?: DirectorySearchResult; error?: string }>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [retry, setRetry] = useState(0);
  const close = useCallback(() => setContext(null), []);
  const statuses = useMemo(() => new Map(repository.files.map((file) => [file.path, fileCode(file, file.staged && !file.unstaged)])), [repository.files]);
  useEffect(() => { setContext(null); }, [revision, locked, visible]);
  useEffect(() => { if (!visible || locked) setSettingsOpen(false); }, [visible, locked]);
  useEffect(() => {
    if (!settingsOpen) return;
    const dismiss = (event: PointerEvent) => { if (!settings.current?.contains(event.target as Node)) setSettingsOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setSettingsOpen(false); settingsButton.current?.focus(); }
    };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    settings.current?.querySelector<HTMLInputElement>('input')?.focus();
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [settingsOpen]);
  const wanted = useMemo(() => {
    const result: string[] = [];
    const visit = (directory: string) => {
      result.push(directory);
      for (const entry of children?.get(directory) ?? []) {
        if (entry.expandable && (options.includeIgnored || !entry.ignored) && collapsed[entry.path] === false) visit(entry.path);
      }
    };
    if (collapsed[''] !== true) visit('');
    return JSON.stringify(result);
  }, [children, collapsed, options.includeIgnored]);
  useEffect(() => {
    if (!visible || locked || query) return;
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
  }, [repository.path, revision, retry, localRevision, visible, locked, wanted, query]);
  const searchKey = JSON.stringify([repository.path, revision, localRevision, retry, query, options]);
  useEffect(() => {
    setSearchCollapsed({});
    if (!query || !visible || locked) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api.searchDirectory(repository.path, { query, ...options }).then(result => {
        if (active) setSearchResult({ key: searchKey, result });
      }).catch(reason => { if (active) setSearchResult({ key: searchKey, error: asError(reason).message }); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repository.path, query, options, searchKey, visible, locked]);
  const currentResult = searchResult?.key === searchKey ? searchResult : undefined;
  const displayedChildren = useMemo(() => {
    if (!query) return children;
    const result = new Map<string, DirectoryEntry[]>();
    for (const entry of currentResult?.result?.entries ?? []) {
      const parent = entry.path.substring(0, entry.path.lastIndexOf('/'));
      const siblings = result.get(parent);
      if (siblings) siblings.push(entry); else result.set(parent, [entry]);
    }
    return result;
  }, [query, children, currentResult]);
  const toggle = (path: string) => query ? setSearchCollapsed(previous => ({ ...previous, [path]: !previous[path] })) : onToggle(path);
  const readError = (message: string) => <p className="panel-hint" role="alert">{message} <button className="text-button" onClick={() => setRetry((value) => value + 1)}>重试</button></p>;
  const renderChildren = (directory: string, depth: number): ReactNode => {
    if (!displayedChildren) return null;
    const entries = displayedChildren.get(directory)?.filter(entry => options.includeIgnored || !entry.ignored);
    if (!entries) return null;
    if (!entries.length) return <p className="panel-hint">此目录为空。</p>;
    return entries.map((item) => {
      const status = statuses.get(item.path) ?? '';
      const entry = { ...item, status, canCompare: !item.directory && item.canIgnore && (status === 'A' || status === 'M' || status === '?') };
      const expanded = entry.expandable && (query ? !searchCollapsed[entry.path] : collapsed[entry.path] === false);
      return <div role="treeitem" key={entry.path} aria-expanded={entry.expandable ? expanded : undefined} aria-selected={selected === entry.path}>
        <button className={`directory-entry ${entry.ignored ? 'ignored' : ''} ${selected === entry.path ? 'selected' : ''}`} style={{ paddingLeft: 7 + depth * 16 }} title={`${entry.path}${entry.ignored ? '\n已忽略' : ''}${entry.directory && !entry.expandable ? '\n链接或独立仓库，不能展开' : ''}`}
          disabled={locked} onContextMenu={(event) => menu(event, entry)} onClick={() => { if (entry.expandable) toggle(entry.path); else if (!entry.directory) { setSelected(entry.path); onOpen(entry); } }}
          onKeyDown={(event) => { if (entry.expandable && (event.key === 'ArrowLeft' && expanded || event.key === 'ArrowRight' && !expanded)) { event.preventDefault(); toggle(entry.path); } }}>
          {entry.expandable ? expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span className="tree-arrow-spacer" />}
          {entry.directory ? <Folder size={15} /> : <FileCode2 size={15} />}<span className={`ellipsis ${status ? `directory-status status-${status}` : ''}`}>{entry.name}</span>{entry.ignored && !status ? <span className="directory-ignored-label">已忽略</span> : <span className={`file-status status-${status}`}>{status}</span>}
        </button>
        {expanded && <div role="group">{(entry.readError || !query && errors[entry.path]) && readError(entry.readError || errors[entry.path])}{renderChildren(entry.path, depth + 1)}</div>}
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
  const expanded = query ? !searchCollapsed[''] : collapsed[''] !== true;
  return <><div className="directory-view" hidden={!visible}>
    <div className="directory-search"><label className="search-field"><Search size={14} /><input aria-label="搜索目录文件" placeholder={options.searchContent ? '搜索文件名或内容…' : '搜索文件名…'} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }} />
      {query && <button className="icon-button" aria-label="清空目录搜索" onClick={() => setQuery('')}><X size={13} /></button>}</label>
      <div className="directory-settings" ref={settings}><button ref={settingsButton} className="icon-button" aria-label="目录搜索设置" title="目录搜索设置" aria-haspopup="dialog" aria-expanded={settingsOpen} disabled={locked} onClick={() => setSettingsOpen(!settingsOpen)}><Settings2 size={15} /></button>
        {settingsOpen && <div className="directory-settings-popover" role="dialog" aria-label="目录搜索设置">{([['includeIgnored', '包含忽略'], ['searchContent', '搜索内容'], ['regex', '正则匹配']] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={options[key]} onChange={event => setOptions(previous => ({ ...previous, [key]: event.target.checked }))} />{label}</label>)}</div>}
      </div>
    </div>
    {query && !currentResult ? <p className="panel-hint" role="status">正在搜索文件…</p> : query && currentResult?.error ? readError(currentResult.error) : query && !currentResult?.result?.entries.length ? <p className="panel-hint" role="status">没有匹配的文件。</p> :
    <div className="file-tree" role="tree" aria-label="仓库目录树"><div role="treeitem" aria-expanded={expanded}>
      <button className="file-tree-folder" title={repository.path} aria-label={`文件夹 ${repository.path}`} aria-expanded={expanded} onClick={() => toggle('')}><span>{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span><FolderGit2 size={15} /><span className="ellipsis">{repository.path}</span></button>
      {!query && errors[''] && readError(errors[''])}
      {expanded && <div role="group">{renderChildren('', 1)}</div>}
    </div></div>}
    {query && currentResult?.result?.incomplete && <p className="panel-hint" role="status">部分目录或文件无法完整读取，搜索结果可能不完整。</p>}
    {visible && context && <ContextMenu state={context} onClose={close} />}
  </div></>;
}
