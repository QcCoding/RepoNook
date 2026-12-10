import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, FileCode2, GitCommitHorizontal, Search, UserRound, X } from 'lucide-react';
import { FileTree } from './FileTree';
import { api, asError } from '../lib/api';
import { fileName, formatDate, parseDiff } from '../lib/display';
import { searchRanges } from '../lib/diff-search';
import { buildFileTree } from '../lib/file-tree';
import type { Commit, CommitFile, FileSelection } from '../types';

export function CommitChanges({ repositoryPath, commit, compact, collapsed, onToggle, onOpen, onError, query, onQueryChange }: {
  repositoryPath: string; commit: Commit; compact: boolean; collapsed: Record<string, boolean>;
  query: string; onQueryChange: (query: string) => void;
  onToggle: (path: string) => void; onOpen: (file: FileSelection) => void; onError: (reason: unknown) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [files, setFiles] = useState<CommitFile[] | null>(null);
  const [error, setError] = useState('');
  const cache = useMemo(() => new Map<string, Promise<{ lines: string[]; truncated: boolean }>>(), [repositoryPath, commit.hash]);
  const [result, setResult] = useState<{ query: string; files: CommitFile[]; incomplete: boolean; failed: number }>();
  const [searchCollapsed, setSearchCollapsed] = useState<Record<string, boolean>>({});
  const searching = Boolean(query && result?.query !== query);
  const visibleFiles = query ? result?.query === query ? result.files : [] : files;
  const treeCollapsed = query ? searchCollapsed : collapsed;
  useEffect(() => {
    let active = true;
    void api.commitFiles(repositoryPath, commit.hash).then((value) => { if (active) setFiles(value); }).catch((reason: unknown) => {
      if (!active) return;
      setError(asError(reason).message);
      onError(reason);
    });
    return () => { active = false; };
  }, [repositoryPath, commit.hash, onError]);

  useEffect(() => {
    setSearchCollapsed({});
    if (!query || !files) { setResult(undefined); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      const matched = new Set<string>();
      let next = 0; let incomplete = false; let failed = 0;
      const scan = async () => {
        while (active && next < files.length) {
          const file = files[next++];
          let pending = cache.get(file.path);
          if (!pending) {
            pending = api.diff(repositoryPath, { path: file.path, staged: false, commit: commit.hash, originalPath: file.originalPath ?? undefined })
              .then((diff) => ({ lines: diff.binary ? [] : parseDiff(diff.content).filter((line) => line.kind === 'add' || line.kind === 'remove').map((line) => line.text.slice(1)), truncated: diff.truncated }));
            cache.set(file.path, pending);
          }
          try {
            const data = await pending;
            incomplete ||= data.truncated;
            if (data.lines.some((line) => searchRanges(line, query).length)) matched.add(file.path);
          } catch {
            cache.delete(file.path);
            failed++;
          }
        }
      };
      void Promise.all(Array.from({ length: Math.min(4, files.length) }, scan)).then(() => {
        if (active) setResult({ query, files: files.filter((file) => matched.has(file.path)), incomplete, failed });
      });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query, files, repositoryPath, commit.hash, cache]);

  return <>
    <div className="commit-search"><label className="search-field"><Search size={14} /><input aria-label="搜索当前提交变更内容" placeholder="搜索变更内容…" title="搜索新增、删除的文本，不区分大小写" value={query} onChange={(event) => onQueryChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') onQueryChange(''); }} />
      {query && <button className="icon-button" aria-label="清空提交变更搜索" onClick={() => onQueryChange('')}><X size={13} /></button>}
    </label></div>
    <div className="inspector-header"><GitCommitHorizontal size={17} /><strong className="ellipsis" title={commit.subject}>{commit.subject}</strong>
      <button className="icon-button" aria-label="复制提交编号" title="复制提交编号" onClick={() => { void navigator.clipboard.writeText(commit.hash).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
    </div>
    <div className="commit-metadata"><span title={commit.author}><UserRound size={12} /><span className="ellipsis">{commit.author}</span></span><span title={commit.date}>{formatDate(commit.date)}</span><code title={commit.hash}>{commit.hash.slice(0, 12)}</code></div>
    <div className="commit-files">
      {query && result?.query === query && (result.incomplete || result.failed > 0) && <p className="panel-hint" role="status">{result.failed > 0 ? `${result.failed} 个文件读取失败。` : ''}{result.incomplete ? '部分差异过大，搜索仅覆盖已加载内容。' : ''}搜索结果可能不完整。</p>}
      {error ? <p className="panel-hint">{error}</p> : !files ? <p className="panel-hint">正在读取提交文件…</p> : searching ? <p className="panel-hint" role="status">正在搜索变更内容…</p> : visibleFiles?.length ?
        <FileTree nodes={buildFileTree(visibleFiles, compact, treeCollapsed)} label="提交文件目录树" rootLabel={repositoryPath} collapsed={treeCollapsed} onToggle={query ? (path) => setSearchCollapsed((previous) => ({ ...previous, [path]: !previous[path] })) : onToggle} renderFile={(file, depth) =>
          <button className="commit-file" style={{ paddingLeft: 25 + depth * 16 }} onClick={() => onOpen({ path: file.path, staged: false, commit: commit.hash, originalPath: file.originalPath ?? undefined })} title={file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}>
            <FileCode2 size={15} /><span className="ellipsis">{fileName(file.path)}</span><span className={`file-status status-${file.status}`}>{file.status}</span>
          </button>} /> : <p className="panel-hint" role="status">{query ? '没有匹配的变更内容。' : '此提交没有可显示的变更文件。'}</p>}
    </div>
  </>;
}
