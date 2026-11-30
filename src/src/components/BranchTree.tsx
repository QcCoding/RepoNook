import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Folder, GitBranch } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { Branch, RemoteBranch } from '../types';

export type BranchTreeEntry = Branch & { unfetched?: RemoteBranch };
interface Node { name: string; path: string; children: Map<string, Node>; branch?: BranchTreeEntry }
function branchNodes(branches: BranchTreeEntry[]): Node[] {
  const root: Node = { name: '', path: '', children: new Map() };
  for (const branch of branches) {
    let node = root;
    for (const name of branch.name.split('/')) {
      if (!node.children.has(name)) node.children.set(name, { name, path: node.path ? `${node.path}/${name}` : name, children: new Map() });
      node = node.children.get(name)!;
    }
    node.branch = branch;
  }
  return [...root.children.values()];
}

export function BranchTree({ branches, remote, query, selected, collapsed, onToggle, onSelect, onCheckout, onContext }: {
  branches: BranchTreeEntry[]; remote?: boolean; query: string; selected: string | null; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; onSelect: (branch: BranchTreeEntry) => void; onContext: (event: MouseEvent, branch: BranchTreeEntry) => void;
  onCheckout: (branch: BranchTreeEntry) => void;
}) {
  const needle = query.toLocaleLowerCase();
  const matching = branches.filter((b) => b.name.toLocaleLowerCase().includes(needle));
  const render = (nodes: Node[], depth: number) => nodes.sort((a, b) => Number(!a.children.size) - Number(!b.children.size) || a.name.localeCompare(b.name)).map((node) => {
    const branch = node.branch;
    const expanded = Boolean(query) || !collapsed[node.path];
    const reference = branch ? `refs/${branch.remote ? 'remotes' : 'heads'}/${branch.name}` : '';
    const sync = branch?.sync;
    const syncDescription = sync ? `落后 ${sync.behind} 个提交，领先 ${sync.ahead} 个提交` : undefined;
    return <div role="treeitem" aria-expanded={node.children.size ? expanded : undefined} aria-selected={branch ? selected === reference : undefined} key={node.path}>
      {branch && <button className={`tree-row branch-row ${branch.current ? 'current' : ''} ${selected === reference ? 'browsed' : ''}`} style={{ paddingLeft: 24 + depth * 14 }}
        aria-label={`${branch.remote ? '远程' : '本地'}分支 ${branch.name}`} aria-description={syncDescription} title={`${branch.name}${branch.upstream ? ` → ${branch.upstream}` : ''}\n单击浏览历史，双击签出`}
        onClick={(event) => { if (event.detail < 2) onSelect(branch); }} onDoubleClick={() => onCheckout(branch)} onContextMenu={(event) => onContext(event, branch)}>
        <GitBranch size={14} /><span className="ellipsis">{node.name}</span>{branch.current && <Check size={13} className="brand-text" />}{branch.unfetched && <span className="tag">尚未获取</span>}
        {sync && (sync.behind > 0 || sync.ahead > 0) && <span className="branch-sync" title={syncDescription} aria-hidden="true"><ArrowDown size={11} />{sync.behind}<ArrowUp size={11} />{sync.ahead}</span>}
      </button>}
      {!!node.children.size && <button className="tree-row branch-group" aria-label={`分支组 ${node.path}`} aria-expanded={expanded} disabled={Boolean(query)} onClick={() => onToggle(node.path)} style={{ paddingLeft: 10 + depth * 14 }}>
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<Folder size={14} /><span className="ellipsis">{node.name}</span>
      </button>}
      {!!node.children.size && expanded && <div role="group">{render([...node.children.values()], depth + 1)}</div>}
    </div>;
  });
  return <div role="tree" aria-label={(remote ?? branches[0]?.remote) ? '远程分支树' : '本地分支树'}>{render(branchNodes(matching), 0)}{!!branches.length && !matching.length && <p className="panel-hint">没有匹配的分支。</p>}</div>;
}
