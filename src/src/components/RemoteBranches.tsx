import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { BranchTree, type BranchTreeEntry } from './BranchTree';
import { CollapsibleSection } from './CollapsibleSection';
import { api, asError } from '../lib/api';
import type { RemoteBranch, Repository } from '../types';

type Result = { loading: true } | { loading: false; branches: RemoteBranch[] } | { loading: false; error: string };

export function RemoteBranches({ repository, query, collapsed, onToggle, folders, onFolderToggle, selected, onBrowse, onContext, onCheckout, revision }: {
  repository: Repository | null; query: string; collapsed: boolean; onToggle: () => void;
  folders: Record<string, boolean>; onFolderToggle: (path: string) => void; selected: string | null;
  onBrowse: (branch: BranchTreeEntry) => void; onContext: (event: MouseEvent, branch: BranchTreeEntry) => void;
  onCheckout: (branch: BranchTreeEntry) => void; revision: number;
}) {
  const [results, setResults] = useState<Record<string, Result>>({});
  const [retry, setRetry] = useState(0);
  const expanded = Boolean(query) || !collapsed;
  const identity = JSON.stringify(repository?.remotes.map(({ name, fetchUrls }) => [name, fetchUrls]) ?? []);
  const path = repository?.path;
  useEffect(() => {
    if (!expanded || !path || !repository?.remotes.length) return;
    let active = true;
    setResults(Object.fromEntries(repository.remotes.map(({ name }) => [name, { loading: true }])));
    for (const { name } of repository.remotes) {
      const update = (result: Result) => { if (active) setResults((previous) => ({ ...previous, [name]: result })); };
      void api.remoteBranches(path, name).then((branches) => update({ loading: false, branches }))
        .catch((reason: unknown) => update({ loading: false, error: asError(reason).message }));
    }
    return () => { active = false; };
  }, [expanded, path, identity, retry, revision]);

  const branches = new Map<string, BranchTreeEntry>();
  for (const branch of repository?.branches ?? []) {
    if (branch.remote) branches.set(branch.name, branch);
  }
  for (const { name } of repository?.remotes ?? []) {
    const result = results[name];
    if (!result || !('branches' in result)) continue;
    for (const branch of result.branches) {
      const fullName = `${branch.remote}/${branch.name}`;
      if (!branches.has(fullName)) branches.set(fullName, { name: fullName, hash: branch.hash, current: false, remote: true, upstream: '', unfetched: branch });
    }
  }
  const loading = repository?.remotes.some(({ name }) => results[name]?.loading ?? true);
  return <CollapsibleSection title="远程分支" count={branches.size} collapsed={!expanded} onToggle={onToggle} toggleDisabled={Boolean(query)} actions={expanded && Boolean(repository?.remotes.length) &&
    <button className="icon-button" aria-label="重新查询远程分支" title="重新查询远程分支" aria-busy={loading} disabled={loading} onClick={() => setRetry((value) => value + 1)}>
      <RefreshCw size={13} className={loading ? 'spin' : undefined} />
    </button>}>
    {repository?.remotes.map(({ name }) => {
      const result = results[name];
      if (result && 'error' in result) return <p key={name} className="panel-hint remote-branch-error" role="alert">{name}：{result.error}。此远程仅显示本地已有引用。</p>;
      return null;
    })}
    <BranchTree remote branches={[...branches.values()]} query={query} selected={selected} collapsed={folders} onToggle={onFolderToggle}
      onSelect={onBrowse} onCheckout={onCheckout} onContext={onContext} />
    {repository && !branches.size && !loading && <p className="panel-hint">{repository.remotes.length ? '没有可显示的远程分支。' : '尚未配置远程仓库。'}</p>}
  </CollapsibleSection>;
}
