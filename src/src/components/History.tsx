import { useContext, useEffect, useMemo, useRef } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { ArrowUp, GitCommitHorizontal, GitFork, Search } from 'lucide-react';
import type { Commit, HistoryPage, Repository } from '../types';
import { buildGraph, formatDate, graphColors } from '../lib/display';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

interface Props {
  repository: Repository; history: HistoryPage; selected: Commit | null;
  onSelect: (commit: Commit, hashes: string[]) => void;
  onLoadMore: () => void; loadingMore: boolean;
  selectedHashes: string[]; onContext: (event: MouseEvent, commit: Commit) => void;
  scopeLabel: string; loading: boolean; showGraph: boolean; notice?: string;
  query: string; onSearch: (value: string) => void;
  onNavigate: (commit: Commit, direction: 'parents' | 'children') => void;
  outgoingHashes: ReadonlySet<string>;
}

export function History({ repository, history, selected, onSelect, onLoadMore, loadingMore, selectedHashes, onContext, scopeLabel, loading, query, onSearch, onNavigate, showGraph, notice, outgoingHashes }: Props) {
  const shortcuts = useContext(ShortcutContext);
  const root = useRef<HTMLElement>(null);
  const anchor = useRef<string | null>(null);
  useEffect(() => { root.current?.querySelector<HTMLButtonElement>(`[data-hash="${selected?.hash ?? ''}"]`)?.scrollIntoView?.({ block: 'nearest' }); }, [selected?.hash]);
  useEffect(() => { anchor.current = null; }, [repository.path, scopeLabel, query]);
  const all = history.commits;
  const searching = Boolean(query.trim());
  const graph = useMemo(() => searching || !showGraph ? [] : buildGraph(all), [all, searching, showGraph]);
  const graphWidth = graph.reduce((width, row) => Math.max(width, row.width * 16 + 18), 46) + 20;
  return <section ref={root} className="history-view" aria-label="提交历史" onKeyDown={(event) => {
    if (!selected) return;
    const direction = matchesShortcut(event.nativeEvent, shortcuts.childCommit) ? 'children'
      : matchesShortcut(event.nativeEvent, shortcuts.parentCommit) ? 'parents' : null;
    if (direction) { event.preventDefault(); onNavigate(selected, direction); }
  }}>
    <div className="document-toolbar"><GitFork size={15} /><strong className="ellipsis" title={scopeLabel}>{scopeLabel}</strong><span className="muted">{loading ? '正在加载…' : `${all.length} 条已加载`}</span><span className="spacer" />{selectedHashes.length > 1 && <span className="selection-hint">已选 {selectedHashes.length} 项</span>}<div className="search-field"><Search size={13} /><input aria-label="搜索提交历史" placeholder="搜索提交、作者或编号…" value={query} onChange={(event) => onSearch(event.target.value)} /></div></div>
    <div className={`history-table${showGraph ? '' : ' without-graph'}`} style={{ '--graph-width': `${graphWidth}px` } as CSSProperties}>
      <div className="history-columns">{showGraph && <span>关系图</span>}<span>提交信息</span><span>作者</span><span>时间</span><span>提交</span></div>
      <div className="history-list">
        {all.map((commit, index) => <button className={`history-row ${selectedHashes.includes(commit.hash) ? 'selected' : ''}`} key={commit.hash} data-hash={commit.hash} aria-pressed={selectedHashes.includes(commit.hash)} onContextMenu={(event) => onContext(event, commit)} onClick={(event) => {
          let hashes = [commit.hash];
          if (event.shiftKey && anchor.current) { const start = all.findIndex((item) => item.hash === anchor.current); if (start >= 0) hashes = all.slice(Math.min(start, index), Math.max(start, index) + 1).map((item) => item.hash); }
          else if (event.ctrlKey || event.metaKey) hashes = selectedHashes.includes(commit.hash) ? selectedHashes.filter((hash) => hash !== commit.hash) : [...selectedHashes, commit.hash];
          if (!event.shiftKey) anchor.current = commit.hash;
          onSelect(commit, hashes);
        }} title={commit.subject}>
          {showGraph && <span className="commit-graph-cell"><svg className="commit-graph" width={graphWidth - 20} height="34" aria-hidden="true">
            {graph[index]?.segments.map((segment, index) => <path key={index} d={segment.half === 'top' ? `M ${14 + segment.from * 16} 0 L ${14 + segment.to * 16} 17` : `M ${14 + segment.from * 16} 17 C ${14 + segment.from * 16} 26 ${14 + segment.to * 16} 26 ${14 + segment.to * 16} 34`} fill="none" stroke={graphColors[segment.color % graphColors.length]} strokeWidth="1.6" />)}
            <circle cx={14 + (graph[index]?.lane ?? 0) * 16} cy="17" r="4" fill="var(--editor-bg)" stroke={graphColors[(graph[index]?.lane ?? 0) % graphColors.length]} strokeWidth="2" />
          </svg>{outgoingHashes.has(commit.hash) && <span className="commit-outgoing" title="待推送" aria-label="待推送"><ArrowUp size={14} /></span>}</span>}
          <span className="commit-subject"><span className="ellipsis">{commit.subject}</span></span>
          <span className="muted ellipsis">{commit.author}</span><span className="muted commit-date">{formatDate(commit.date)}</span><span className="hash">{commit.hash.slice(0, 7)}</span>
        </button>)}
        {!loading && !all.length && (searching ? <div className="empty-state"><Search size={28} /><p>此范围没有匹配的提交。</p></div>
          : <div className="empty-state"><GitCommitHorizontal size={34} /><h3>{repository.hasHead ? '此范围没有提交' : '历史从第一次提交开始'}</h3><p>{repository.hasHead ? '可在左侧选择其他分支。' : '在右侧填写提交信息，直接提交更改或先暂存文件。'}</p></div>)}
        {history.hasMore && <button className="load-more" onClick={onLoadMore} disabled={loadingMore || loading}>{loadingMore ? '正在加载…' : '加载更多提交'}</button>}
      </div>
    </div>
    {notice && <div className="inline-notice" role="status">{notice}</div>}
  </section>;
}
