import { startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LocalUpdateContext } from '../lib/local-updates';
import { directoryChildrenCache, directoryCacheKey } from '../lib/secondary-cache';
import type { MouseEvent } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderGit2, Search, Settings2, X } from 'lucide-react';
import { api, asError } from '../lib/api';
import type { DirectoryEntry, DirectorySearchResult, Repository } from '../types';
import { fileCode } from '../lib/display';
import { FileContextMenu, type FileContextState } from './FileContextMenu';

const rowHeight = 28;
const overscan = 12;
type DirectoryRow =
  | { item: DirectoryEntry; depth: number; expanded: boolean; position: number; count: number }
  | { parent: string; depth: number; error?: string };

interface Props {
  repository: Repository; revision: number; visible: boolean; locked: boolean; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; onOpen: (entry: DirectoryEntry) => void;
  onOpenWith: (entry: DirectoryEntry) => void;
  onEntryAction: (entry: DirectoryEntry, action: 'rename' | 'delete' | 'manager') => void;
  onHistory: (entry: DirectoryEntry) => void; onCompare: (entry: DirectoryEntry) => void;
  onIgnore: (entry: DirectoryEntry) => void; onBlame: (entry: DirectoryEntry) => void;
}

export function Directory({ repository, revision, visible, locked, collapsed, onToggle, onOpen, onOpenWith, onEntryAction, onHistory, onCompare, onIgnore, onBlame }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const [context, setContext] = useState<FileContextState | null>(null);
  const [selected, setSelected] = useState('');
  const [children, setChildren] = useState<Map<string, DirectoryEntry[]> | null>(() => {
    const root = directoryChildrenCache.peek(directoryCacheKey(repository.path, ''));
    return root ? new Map([['', root]]) : null;
  });
  const [query, setQuery] = useState('');
  const [showIgnored, setShowIgnored] = useState(true);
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
  const priority = useRef<string | null>(null);
  const toggle = (path: string) => {
    if (query) setSearchCollapsed(previous => ({ ...previous, [path]: !previous[path] }));
    else { priority.current = path; onToggle(path); }
  };
  const readError = (message: string) => <p className="panel-hint" role="alert"><span title={message}>{message}</span> <button className="text-button" onClick={() => setRetry((value) => value + 1)}>重试</button></p>;
  const expanded = query ? !searchCollapsed[''] : collapsed[''] !== true;
  // Listing one level is cheap. Recursive searches should only scan ignored trees on request.
  const includeIgnored = query ? options.includeIgnored : showIgnored;
  const { rows, wanted } = useMemo(() => {
    const rows: DirectoryRow[] = [];
    const directories: string[] = [];
    const visit = (directory: string, depth: number, error?: string) => {
      if (!query) directories.push(directory);
      if (error) rows.push({ parent: directory, depth, error });
      const children = displayedChildren?.get(directory);
      if (!children) return;
      const entries = includeIgnored ? children : children.filter(entry => !entry.ignored);
      if (!entries.length && !error) rows.push({ parent: directory, depth });
      entries.forEach((item, index) => {
        const open = item.expandable && (query ? !searchCollapsed[item.path] : collapsed[item.path] === false);
        rows.push({ item, depth, expanded: open, position: index + 1, count: entries.length });
        if (open) visit(item.path, depth + 1, item.readError || (!query && Object.hasOwn(errors, item.path) ? errors[item.path] : undefined));
      });
    };
    if (expanded) visit('', 1);
    return { rows, wanted: JSON.stringify(directories) };
  }, [expanded, displayedChildren, query, includeIgnored, searchCollapsed, collapsed, errors]);
  // The open tree can outgrow the shared LRU. A sibling expansion must not re-read evicted rows.
  const loaded = useRef(new Set<string>());
  useEffect(() => { loaded.current.clear(); }, [repository.path, revision, retry, localRevision, visible, locked, query]);
  useEffect(() => {
    if (!visible || locked || query) return;
    let active = true;
    const directories = new Set<string>(JSON.parse(wanted));
    for (const directory of loaded.current) {
      if (!directories.has(directory)) loaded.current.delete(directory);
    }
    const update = (directory: string, entries: DirectoryEntry[]) => setChildren(previous =>
      previous?.get(directory) === entries ? previous : new Map(previous).set(directory, entries));
    const missing: string[] = [];
    const refresh: string[] = [];
    for (const directory of directories) {
      if (loaded.current.has(directory)) continue;
      const cached = directoryChildrenCache.peek(directoryCacheKey(repository.path, directory));
      if (cached) update(directory, cached);
      if (directory === priority.current) missing.unshift(directory);
      else if (cached) refresh.push(directory);
      else missing.push(directory);
    }
    priority.current = null;
    // New folders take priority over revalidating rows already on screen.
    const queue = missing.concat(refresh);
    let next = 0;
    const load = async () => {
      while (active && next < queue.length) {
        const directory = queue[next++];
        try {
          const entries = await directoryChildrenCache.read(directoryCacheKey(repository.path, directory), `${revision}:${localRevision}:${retry}`,
            () => api.directoryChildren(repository.path, directory));
          if (!active) return;
          loaded.current.add(directory);
          startTransition(() => {
            update(directory, entries);
            setErrors(previous => previous[directory] ? { ...previous, [directory]: '' } : previous);
          });
        } catch (reason) { if (active) setErrors(previous => ({ ...previous, [directory]: asError(reason).message })); }
      }
    };
    void load();
    void load();
    return () => { active = false; };
  }, [repository.path, revision, retry, localRevision, visible, locked, wanted, query]);

  const scroll = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [height, setHeight] = useState(window.innerHeight);
  useEffect(() => {
    const element = scroll.current;
    if (!element || !visible || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);
  const page = Math.ceil(height / rowHeight);
  const virtual = rows.length > 200;
  const start = virtual ? Math.max(0, Math.min(first, rows.length - page) - overscan) : 0;
  const end = virtual ? Math.min(rows.length, start + page + overscan * 2) : rows.length;
  const renderRow = (row: DirectoryRow) => {
    if ('parent' in row) {
      return <div key={`hint:${row.parent}`} className="directory-hint" style={{ paddingLeft: 7 + row.depth * 16 }}>
        {row.error ? readError(row.error) : <p className="panel-hint">此目录为空。</p>}
      </div>;
    }
    const { item, depth, expanded, position, count } = row;
    const status = statuses.get(item.path) ?? '';
    const entry = { ...item, status, canCompare: !item.directory && item.canIgnore && (status === 'A' || status === 'M' || status === '?') };
    return <div role="treeitem" key={`item:${entry.path}`} aria-level={depth + 1} aria-posinset={position} aria-setsize={count} aria-expanded={entry.expandable ? expanded : undefined} aria-selected={selected === entry.path}>
      <button className={`directory-entry ${entry.ignored ? 'ignored' : ''} ${selected === entry.path ? 'selected' : ''}`} style={{ paddingLeft: 7 + depth * 16 }} title={`${entry.path}${entry.ignored ? '\n已忽略' : ''}${entry.directory && !entry.expandable ? '\n链接或独立仓库，不能展开' : ''}`}
        disabled={locked} onContextMenu={(event) => menu(event, entry)} onClick={() => { if (entry.expandable) toggle(entry.path); else if (!entry.directory) { setSelected(entry.path); onOpen(entry); } }}
        onKeyDown={(event) => { if (entry.expandable && (event.key === 'ArrowLeft' && expanded || event.key === 'ArrowRight' && !expanded)) { event.preventDefault(); toggle(entry.path); } }}>
        {entry.expandable ? expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : <span className="tree-arrow-spacer" />}
        {entry.directory ? <Folder size={15} /> : <FileCode2 size={15} />}<span className={`ellipsis ${status ? `directory-status status-${status}` : ''}`}>{entry.name}</span>
        {entry.ignored && <span className="directory-ignored-label">已忽略</span>}
        {!!status && <span className={`file-status status-${status}`}>{status}</span>}
      </button>
    </div>;
  };
  const menu = (event: MouseEvent, entry: DirectoryEntry) => {
    event.preventDefault(); event.stopPropagation();
    if (locked) return;
    setSelected(entry.path);
    const protectedFolder = entry.directory && !entry.expandable;
    setContext({ x: event.clientX, y: event.clientY, files: [entry.path], items: (_, copyItems) => [
      ...(!entry.directory ? [{ label: '打开', action: () => onOpen(entry) }] : []),
      { label: '文件操作', children: [
        { label: '打开方式', action: () => onOpenWith(entry) },
        ...copyItems,
        { label: '-' },
        { label: '在文件管理器打开', action: () => onEntryAction(entry, 'manager') },
        { label: '重命名', disabled: protectedFolder, action: () => onEntryAction(entry, 'rename') },
        { label: '删除', disabled: protectedFolder, danger: true, action: () => onEntryAction(entry, 'delete') },
      ] },
      { label: '-' },
      { label: '查看历史记录', disabled: !entry.committed && !entry.tracked, action: () => onHistory(entry) },
      { label: '与未修改版本比较', disabled: !entry.canCompare, hint: entry.canCompare ? '与 HEAD 比较，包含暂存和未暂存更改' : '仅新增或修改的普通文件可用', action: () => onCompare(entry) },
      { label: '-' },
      { label: '忽略和取消跟踪项目', disabled: !entry.canIgnore || Boolean(repository.operation), action: () => onIgnore(entry) },
      { label: '批注（Git Blame）', disabled: entry.directory || !entry.committed, action: () => onBlame(entry) },
    ] });
  };
  return <><div className="directory-view" hidden={!visible} ref={scroll}
    onScroll={event => setFirst(virtual ? Math.floor(event.currentTarget.scrollTop / rowHeight) : 0)}>
    <div className="directory-search"><label className="search-field"><Search size={14} /><input aria-label="搜索目录文件" placeholder={options.searchContent ? '搜索文件名或内容…' : '搜索文件名…'} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }} />
      {query && <button className="icon-button" aria-label="清空目录搜索" onClick={() => setQuery('')}><X size={13} /></button>}</label>
      <div className="directory-settings" ref={settings}><button ref={settingsButton} className="icon-button" aria-label="目录搜索设置" title="目录搜索设置" aria-haspopup="dialog" aria-expanded={settingsOpen} disabled={locked} onClick={() => setSettingsOpen(!settingsOpen)}><Settings2 size={15} /></button>
        {settingsOpen && <div className="directory-settings-popover" role="dialog" aria-label="目录搜索设置">
          <label><input type="checkbox" checked={showIgnored} onChange={event => setShowIgnored(event.target.checked)} />显示已忽略项</label>
          {([['includeIgnored', '搜索已忽略项'], ['searchContent', '搜索内容'], ['regex', '正则匹配']] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={options[key]} onChange={event => setOptions(previous => ({ ...previous, [key]: event.target.checked }))} />{label}</label>)}
        </div>}
      </div>
    </div>
    {query && !currentResult ? <p className="panel-hint" role="status">正在搜索文件…</p> : query && currentResult?.error ? readError(currentResult.error) : query && !currentResult?.result?.entries.length ? <p className="panel-hint" role="status">没有匹配的文件。</p> :
    <div className="file-tree" role="tree" aria-label="仓库目录树"><div role="treeitem" aria-expanded={expanded}>
      <button className="file-tree-folder" title={repository.path} aria-label={`文件夹 ${repository.path}`} aria-expanded={expanded} onClick={() => toggle('')}><span>{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span><FolderGit2 size={15} /><span className="ellipsis">{repository.path}</span></button>
      {!query && errors[''] && readError(errors[''])}
      {expanded && <div role="group">
        {start > 0 && <div style={{ height: start * rowHeight }} />}
        {rows.slice(start, end).map(renderRow)}
        {end < rows.length && <div style={{ height: (rows.length - end) * rowHeight }} />}
      </div>}
    </div></div>}
    {query && currentResult?.result?.incomplete && <p className="panel-hint" role="status">部分目录或文件无法完整读取，搜索结果可能不完整。</p>}
    {visible && context && <FileContextMenu root={repository.path} state={context} onClose={close} />}
  </div></>;
}
