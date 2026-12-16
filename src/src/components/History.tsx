import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ListFilter } from 'lucide-react';
import type { HistoryFilters } from '../types';
import { HistoryOptions, defaultColumns } from './HistoryOptions';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowDown, ArrowUp, GitCommitHorizontal, GitFork, Search } from 'lucide-react';
import type { Commit, CommitSync, HistoryPage, Repository } from '../types';
import { buildGraph, formatDate, graphColors } from '../lib/display';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

interface Props {
  onOpen: Props['onSelect']; filters?: HistoryFilters; fileScope: boolean; onFilters: (filters?: HistoryFilters) => void;
  repository: Repository; history: HistoryPage; selected: Commit | null;
  onSelect: (commit: Commit, hashes: string[]) => void;
  onLoadMore: () => void; loadingMore: boolean;
  selectedHashes: string[]; onContext: (event: MouseEvent, commit: Commit) => void;
  scopeLabel: string; loading: boolean; showGraph: boolean; notice?: string;
  query: string; onSearch: (value: string) => void;
  onNavigate: (commit: Commit, direction: 'parents' | 'children') => void;
  directions?: ReadonlyMap<string, keyof CommitSync>;
}

function SyncArrow({ direction }: { direction: keyof CommitSync }) {
  const incoming = direction === 'incoming';
  const label = incoming ? '待拉取' : '待推送';
  const Arrow = incoming ? ArrowDown : ArrowUp;
  return <span className="commit-sync" title={label} aria-label={label}><Arrow size={14} /></span>;
}

export function History({ repository, history, selected, onSelect, onLoadMore, loadingMore, selectedHashes, onContext, scopeLabel, loading, query, onSearch, onNavigate, showGraph, notice, directions, onOpen, filters, fileScope, onFilters }: Props) {
  const shortcuts = useContext(ShortcutContext);
  const root = useRef<HTMLElement>(null);
  const anchor = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [options, setOptions] = useState(false);
  const [columns, setColumns] = useState(defaultColumns);
  useEffect(() => {
    const node = list.current;
    if (!node || !selected) return;
    const row = history.commits.findIndex(c => c.hash === selected.hash);
    if (row < 0) return;
    if (row * 34 < node.scrollTop || (row + 1) * 34 > node.scrollTop + node.clientHeight) {
      node.scrollTop = Math.max(0, row * 34 - node.clientHeight / 2);
      setOffset(node.scrollTop);
    }
  }, [selected?.hash]);
  useEffect(() => { anchor.current = null; }, [repository.path, scopeLabel, query]);
  const all = history.commits;
  const virtual = all.length > 200;
  const start = virtual ? Math.max(0, Math.min(all.length - 1, Math.floor(offset / 34)) - 20) : 0;
  const end = virtual ? Math.min(all.length, start + Math.ceil(window.innerHeight / 34) + 45) : all.length;
  const searching = Boolean(query.trim());
  const graph = useMemo(() => searching || !showGraph ? [] : buildGraph(all), [all, searching, showGraph]);
  const graphWidth = graph.reduce((width, row) => Math.max(width, row.width * 16 + 18), 46) + 20;
  return <section ref={root} className="history-view" aria-label="提交历史" onKeyDown={(event) => {
    if (!selected) return;
    const direction = matchesShortcut(event.nativeEvent, shortcuts.childCommit) ? 'children'
      : matchesShortcut(event.nativeEvent, shortcuts.parentCommit) ? 'parents' : null;
    if (direction) { event.preventDefault(); onNavigate(selected, direction); }
  }}>
    <div className="document-toolbar"><GitFork size={15} /><strong className="ellipsis" title={scopeLabel}>{scopeLabel}</strong><span className="muted">{loading ? '正在加载…' : `${all.length} 条已加载`}</span><span className="spacer" />{selectedHashes.length > 1 && <span className="selection-hint">已选 {selectedHashes.length} 项</span>}<div className="search-field"><Search size={13} /><input aria-label="搜索提交历史" placeholder="搜索提交、作者或编号…" value={query} onChange={(event) => onSearch(event.target.value)} /></div><button className="icon-button" title="筛选与显示" aria-pressed={!!filters} onClick={() => setOptions(true)}><ListFilter size={15}/></button></div>
    {options && <HistoryOptions filters={filters} scope={scopeLabel} fileScope={fileScope} columns={columns} onColumns={setColumns} onFilters={onFilters} onClose={() => setOptions(false)}/>}
    <div className={`history-table${showGraph ? '' : ' without-graph'}`} style={{
      '--cols': [showGraph ? graphWidth + 'px' : '', 'minmax(150px,1fr)', columns.author + 'px', columns.date + 'px', columns.hash + 'px'].join(' '),
      '--row-min': (showGraph ? graphWidth : 0) + 150 + columns.author + columns.date + columns.hash + 'px'
    } as CSSProperties}>
      <div className="history-columns">{showGraph && <span>关系图</span>}<span>提交信息</span><span>作者</span><span>时间</span><span>提交</span></div>
      <div className="history-list" ref={list} onScroll={event => { if (virtual) setOffset(event.currentTarget.scrollTop); }}>
        {virtual && <div style={{ height: start * 34 }}/>}
        {all.slice(start, end).map((commit, visibleIndex) => {
          const index = start + visibleIndex;
          const direction = directions?.get(commit.hash);
          return <button onDoubleClick={() => onOpen(commit, [commit.hash])} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); onOpen(commit, [commit.hash]); }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const next = all[index + (e.key === 'ArrowUp' ? -1 : 1)];
              if (next) { onSelect(next, [next.hash]); root.current?.querySelector<HTMLButtonElement>('[data-hash="' + next.hash + '"]')?.focus(); }
            }
          }} className={`history-row ${selectedHashes.includes(commit.hash) ? 'selected' : ''}`} key={commit.hash} data-hash={commit.hash} aria-pressed={selectedHashes.includes(commit.hash)} onContextMenu={(event) => onContext(event, commit)} onClick={(event) => {
          let hashes = [commit.hash];
          if (event.shiftKey && anchor.current) { const start = all.findIndex((item) => item.hash === anchor.current); if (start >= 0) hashes = all.slice(Math.min(start, index), Math.max(start, index) + 1).map((item) => item.hash); }
          else if (event.ctrlKey || event.metaKey) hashes = selectedHashes.includes(commit.hash) ? selectedHashes.filter((hash) => hash !== commit.hash) : [...selectedHashes, commit.hash];
          if (!event.shiftKey) anchor.current = commit.hash;
          onSelect(commit, hashes);
        }} title={commit.subject}>
          {showGraph && <span className="commit-graph-cell"><svg className="commit-graph" width={graphWidth - 20} height="34" aria-hidden="true">
            {graph[index]?.segments.map((segment, index) => <path key={index} d={segment.half === 'top' ? `M ${14 + segment.from * 16} 0 L ${14 + segment.to * 16} 17` : `M ${14 + segment.from * 16} 17 C ${14 + segment.from * 16} 26 ${14 + segment.to * 16} 26 ${14 + segment.to * 16} 34`} fill="none" stroke={graphColors[segment.color % graphColors.length]} strokeWidth="1.6" />)}
            <circle cx={14 + (graph[index]?.lane ?? 0) * 16} cy="17" r="4" fill="var(--editor-bg)" stroke={graphColors[(graph[index]?.lane ?? 0) % graphColors.length]} strokeWidth="2" />
          </svg>{direction && <SyncArrow direction={direction} />}</span>}
          <span className="commit-subject">{commit.refs.length > 0 && <span aria-hidden="true" className="ref-badge" title={commit.refs.join(', ')}>{commit.refs[0].replace(/^HEAD -> /, '')}{commit.refs.length > 1 ? ' +' + (commit.refs.length - 1) : ''}</span>}<span className="ellipsis">{commit.subject}</span></span>
          <span className="muted ellipsis">{commit.author}</span><span className="muted commit-date">{formatDate(commit.date)}</span><span className="hash">{commit.hash.slice(0, 7)}</span>
        </button>; })}
        {virtual && <div style={{ height: (all.length - end) * 34 }}/>}
        {!loading && !all.length && (searching ? <div className="empty-state"><Search size={28} /><p>此范围没有匹配的提交。</p></div>
          : <div className="empty-state"><GitCommitHorizontal size={34} /><h3>{repository.hasHead ? '此范围没有提交' : '历史从第一次提交开始'}</h3><p>{repository.hasHead ? '可在左侧选择其他分支。' : '在右侧填写提交信息，直接提交更改或先暂存文件。'}</p></div>)}
        {history.hasMore && <button className="load-more" onClick={onLoadMore} disabled={loadingMore || loading}>{loadingMore ? '正在加载…' : '加载更多提交'}</button>}
      </div>
    </div>
    {notice && <div className="inline-notice" role="status">{notice}</div>}
  </section>;
}
