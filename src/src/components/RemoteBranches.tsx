import { startTransition, useContext, useEffect, useRef, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { remoteBranchCache, remoteCacheKey } from '../lib/secondary-cache';
import type { MouseEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { BranchTree, type BranchTreeEntry } from './BranchTree';
import { CollapsibleSection } from './CollapsibleSection';
import { api, asError } from '../lib/api';
import type { RemoteBranch, Repository } from '../types';

type Result = { loading: boolean; branches: RemoteBranch[]; error?: string };

export function RemoteBranches({ repository, query, collapsed, onToggle, folders, onFolderToggle, selected, onBrowse, onContext, onCheckout, revision, locked }: {
  repository: Repository | null; query: string; collapsed: boolean; onToggle: () => void;
  folders: Record<string, boolean>; onFolderToggle: (path: string) => void; selected: string | null;
  onBrowse: (branch: BranchTreeEntry) => void; onContext: (event: MouseEvent, branch: BranchTreeEntry) => void;
  onCheckout: (branch: BranchTreeEntry) => void; revision: number; locked: boolean;
}) {
  const [results, setResults] = useState<Record<string, Result>>({});
  const localRevision = useContext(LocalUpdateContext);
  const lastRequest = useRef<{ path: string | undefined; expanded: boolean; revision: number; retry: number; localRevision: number; locked: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const expanded = Boolean(query) || !collapsed;
  const identity = JSON.stringify(repository?.remotes.map(({ name, fetchUrls }) => [name, fetchUrls]) ?? []);
  const path = repository?.path;
  useEffect(() => {
    const previous = lastRequest.current;
    lastRequest.current = { path, expanded, revision, retry, localRevision, locked };
    if (previous && previous.localRevision !== localRevision && previous.path === path &&
        previous.expanded === expanded && previous.revision === revision && previous.retry === retry && previous.locked === locked) {
      return;
    }
    if (!expanded || !path || !repository?.remotes.length || locked) return;
    let active = true;
    const remotes = repository.remotes.map(remote => ({ name: remote.name, key: remoteCacheKey(path, remote.name, remote.fetchUrls) }));
    setResults(previous => Object.fromEntries(remotes.map(({ key }) => [key, {
      loading: true, branches: remoteBranchCache.peek(key) ?? previous[key]?.branches ?? [],
    }])));
    const timer = window.setTimeout(() => { void (async () => {
      for (const { name, key } of remotes) {
        if (!active) return;
        try {
          const branches = await remoteBranchCache.read(key, `${revision}:${retry}`, () => api.remoteBranches(path, name));
          if (active) startTransition(() => setResults(previous => ({ ...previous, [key]: { loading: false, branches: retainEqual(previous[key]?.branches ?? [], branches) } })));
        } catch (reason) {
          if (active) setResults(previous => ({ ...previous, [key]: { loading: false, branches: previous[key]?.branches ?? [], error: asError(reason).message } }));
        }
      }
    })(); }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [expanded, path, identity, retry, revision, locked]);

  const branches = new Map<string, BranchTreeEntry>();
  for (const branch of repository?.branches ?? []) {
    if (branch.remote) branches.set(branch.name, branch);
  }
  for (const { name, fetchUrls } of repository?.remotes ?? []) {
    const key = remoteCacheKey(path!, name, fetchUrls);
    for (const branch of results[key]?.branches ?? remoteBranchCache.peek(key) ?? []) {
      const fullName = `${branch.remote}/${branch.name}`;
      if (!branches.has(fullName)) branches.set(fullName, { name: fullName, hash: branch.hash, current: false, remote: true, upstream: '', unfetched: branch });
    }
  }
  const loading = repository?.remotes.some(({ name, fetchUrls }) => results[remoteCacheKey(path!, name, fetchUrls)]?.loading ?? false);
  return <CollapsibleSection title="远程分支" count={branches.size} collapsed={!expanded} onToggle={onToggle} toggleDisabled={Boolean(query)} actions={expanded && Boolean(repository?.remotes.length) &&
    <button className="icon-button" aria-label="重新查询远程分支" title="重新查询远程分支" aria-busy={loading} disabled={loading} onClick={() => setRetry((value) => value + 1)}>
      <RefreshCw size={13} className={loading ? 'spin' : undefined} />
    </button>}>
    {repository?.remotes.map(({ name, fetchUrls }) => {
      const result = results[remoteCacheKey(path!, name, fetchUrls)];
      if (result?.error) return <p key={name} className="panel-hint remote-branch-error" role="alert">{name}：{result.error}。当前保留已加载的分支。</p>;
      return null;
    })}
    <BranchTree remote branches={[...branches.values()]} query={query} selected={selected} collapsed={folders} onToggle={onFolderToggle}
      onSelect={onBrowse} onCheckout={onCheckout} onContext={onContext} />
    {repository && !branches.size && !loading && <p className="panel-hint">{repository.remotes.length ? '没有可显示的远程分支。' : '尚未配置远程仓库。'}</p>}
  </CollapsibleSection>;
}
