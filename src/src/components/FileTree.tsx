import type { MouseEvent, ReactNode } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderGit2 } from 'lucide-react';
import type { FileNode } from '../lib/file-tree';

export function FileTree<T extends { path: string }>({ nodes, label, rootLabel, collapsed, onToggle, onFolderContextMenu, renderFile }: {
  nodes: FileNode<T>[]; label: string; rootLabel: string; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; renderFile: (file: T, depth: number) => ReactNode;
  onFolderContextMenu?: (event: MouseEvent, path: string) => void;
}) {
  const folder = (path: string, name: string, depth: number, children: FileNode<T>[], root = false) => {
    const expanded = !collapsed[path];
    return <div role="treeitem" aria-expanded={expanded} key={`directory:${path}`}>
      <button className="file-tree-folder" title={name} aria-label={`文件夹 ${root ? rootLabel : path}`} aria-expanded={expanded} style={{ paddingLeft: 7 + depth * 16 }} onClick={() => onToggle(path)} onContextMenu={onFolderContextMenu && ((event) => onFolderContextMenu(event, path))} onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' && expanded || event.key === 'ArrowRight' && !expanded) { event.preventDefault(); onToggle(path); }
      }}>{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{root ? <FolderGit2 size={15} /> : <Folder size={15} />}<span className="ellipsis">{name}</span></button>
      {expanded && <div role="group">{render(children, depth + 1)}</div>}
    </div>;
  };
  const render = (items: FileNode<T>[], depth: number): ReactNode => items.map((node) => node.file
    ? <div role="treeitem" key={`file:${node.path}`}>{renderFile(node.file, depth)}</div>
    : folder(node.path, node.name, depth, node.children));
  return <div className="file-tree" role="tree" aria-label={label}>{folder('', rootLabel, 0, nodes, true)}</div>;
}
