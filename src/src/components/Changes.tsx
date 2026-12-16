import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { FileCode2, Minus, Plus } from 'lucide-react';
import type { FileSelection, FileStatus } from '../types';
import { fileCode, fileName } from '../lib/display';
import { buildFileTree, visibleTreeFiles } from '../lib/file-tree';
import { FileTree } from './FileTree';
import { CollapsibleSection } from './CollapsibleSection';
import { FileContextMenu, type FileContextState } from './FileContextMenu';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

interface Props {
  working: FileStatus[]; staged: FileStatus[]; unmerged: FileStatus[]; locked: boolean;
  collapsed: Record<string, boolean>; onToggle: (key: string) => void;
  onOpen: (selection: FileSelection) => void;
  onOpenDocument: (file: FileStatus) => void;
  onOpenWith: (file: string) => void;
  onHistory: (file: FileStatus) => void;
  onConflict: (file: string) => void;
  onStage: (files: FileStatus[], unstage: boolean) => void;
  onStash?: (paths: string[]) => void;
  onDiscard: (files: FileStatus[]) => void;
  rootLabel: string; compact: boolean; treeCollapsed: (scope: string) => Record<string, boolean>; onTreeToggle: (scope: string, path: string) => void;
}

const groups = {
  unmerged: { title: '未合并的更改', label: '未合并文件', tree: '未合并目录树' },
  working: { title: '更改', label: '更改文件', tree: '更改目录树' },
  staged: { title: '暂存的更改', label: '暂存文件', tree: '暂存目录树' },
} as const;
type Group = keyof typeof groups;

export function Changes({ working, staged, unmerged, locked, collapsed, onToggle, onOpen, onOpenDocument, onOpenWith, onHistory, onConflict, onStage, onDiscard, onStash, rootLabel, compact, treeCollapsed, onTreeToggle }: Props) {
  const shortcuts = useContext(ShortcutContext);
  const [selected, setSelected] = useState<{ group: Group; paths: string[]; anchor: string }>({ group: 'working', paths: [], anchor: '' });
  const selectedPaths = useMemo(() => new Set(selected.paths), [selected.paths]);
  const [context, setContext] = useState<FileContextState | null>(null);
  const closeContext = useCallback(() => setContext(null), []);
  useEffect(() => {
    setSelected((previous) => {
      if (!previous.paths.length) return previous;
      const available = new Set({ working, staged, unmerged }[previous.group].map((file) => file.path));
      const paths = previous.paths.filter((path) => available.has(path));
      return paths.length === previous.paths.length ? previous : { ...previous, paths };
    });
  }, [working, staged, unmerged]);
  const choose = (event: MouseEvent, file: FileStatus, key: Group, files: FileStatus[]) => {
    const sameGroup = selected.group === key;
    let paths = [file.path];
    if (event.shiftKey && sameGroup && selected.anchor) {
      const start = files.findIndex((item) => item.path === selected.anchor);
      const end = files.indexOf(file);
      if (start >= 0) paths = files.slice(Math.min(start, end), Math.max(start, end) + 1).map((item) => item.path);
    } else if ((event.ctrlKey || event.metaKey) && sameGroup) {
      paths = selectedPaths.has(file.path) ? selected.paths.filter((path) => path !== file.path) : [...selected.paths, file.path];
    }
    setSelected({ group: key, paths, anchor: event.shiftKey && sameGroup ? selected.anchor : file.path });
    if (file.conflicted) { onConflict(file.path); return; }
    const inIndex = key === 'staged';
    const status = inIndex ? file.indexStatus : file.worktreeStatus;
    const originalPath = file.originalPath && (status === 'R' || status === 'C') ? file.originalPath : undefined;
    onOpen({ path: file.path, staged: inIndex, originalPath });
  };
  const menu = (event: MouseEvent, chosen: FileStatus[], key: Group, file?: FileStatus) => {
    event.preventDefault(); event.stopPropagation();
    if (locked) return;
    const hasConflict = key === 'unmerged';
    const inIndex = key === 'staged';
    const multiple = chosen.length > 1;
    const paths = chosen.map(item => item.path);
    setSelected({ group: key, paths, anchor: file?.path ?? chosen[0].path });
    setContext({ x: event.clientX, y: event.clientY, files: paths, items: copy => [
      ...(file && !hasConflict ? [
        { label: '打开', disabled: multiple, action: () => onOpenDocument(file) },
        { label: '打开方式', disabled: multiple, action: () => onOpenWith(file.path) },
      ] : []),
      ...(file?.conflicted ? [{ label: '打开合并编辑器', action: () => onConflict(file.path) }] : []),
      copy,
      ...(file ? [{ label: '查看历史记录', disabled: multiple || file.untracked || file.indexStatus === 'A', action: () => onHistory(file) }] : []),
      { label: inIndex ? '取消暂存' : '暂存', hint: hasConflict ? '包含冲突文件，暂存会将磁盘上的内容标记为已解决' : undefined, action: () => onStage(chosen, inIndex) },
      { label: '储藏', disabled: !onStash || hasConflict, action: () => onStash?.(paths) },
      ...(!inIndex ? [{ label: '撤销更改', danger: true, disabled: hasConflict, action: () => onDiscard(chosen) }] : []),
    ] });
  };
  const group = (files: FileStatus[], key: Group) => {
    const inIndex = key === 'staged';
    const labels = groups[key];
    const folders = treeCollapsed(key);
    const nodes = buildFileTree(files, compact, folders);
    const visible = visibleTreeFiles(nodes, folders);
    const chosen = selected.group === key ? files.filter(f => selectedPaths.has(f.path)) : [];
    const count = chosen.length;
    return <CollapsibleSection title={labels.title} count={files.length} collapsed={Boolean(collapsed[key])} onToggle={() => onToggle(key)}
      actions={key !== 'unmerged' && <button className="icon-button" aria-label={inIndex ? '取消全部暂存' : '暂存所有更改'} title={inIndex ? '取消全部暂存' : '暂存所有更改'} disabled={locked || !files.length} onClick={() => onStage(files, inIndex)}>{inIndex ? <Minus size={14} /> : <Plus size={14} />}</button>}>
      {count > 1 && <div className="change-selection-hint batch-actions">
        <span>已选 {count} 个文件</span>
        {key !== 'unmerged' && <>
          <button disabled={locked} onClick={() => onStage(chosen, inIndex)}>{inIndex ? '取消暂存' : '暂存'}</button>
          {onStash && <button disabled={locked} onClick={() => onStash(chosen.map(f => f.path))}>储藏</button>}
          {!inIndex && <button disabled={locked} className="danger-text" onClick={() => onDiscard(chosen)}>撤销</button>}
        </>}
      </div>}
      <div aria-label={labels.label} onKeyDown={(event) => {
        if (matchesShortcut(event.nativeEvent, shortcuts.selectChanges)) { event.preventDefault(); event.stopPropagation(); setSelected({ group: key, paths: files.map((file) => file.path), anchor: files[0]?.path ?? '' }); }
      }}>{!!files.length && <FileTree nodes={nodes} label={labels.tree} rootLabel={rootLabel} collapsed={folders} onToggle={(path) => onTreeToggle(key, path)}
        onFolderContextMenu={(event, path) => menu(event, path ? files.filter((item) => item.path.startsWith(path + '/')) : files, key)}
        renderFile={(file, depth) => <div className={`change-row ${selected.group === key && selectedPaths.has(file.path) ? 'selected' : ''}`} onContextMenu={(event) => {
          const chosen = selected.group === key && selectedPaths.has(file.path) ? files.filter((item) => selectedPaths.has(item.path)) : [file];
          menu(event, chosen, key, file);
        }}>
        <button className="change-file" style={{ paddingLeft: 25 + depth * 16 }} disabled={locked} aria-pressed={selected.group === key && selectedPaths.has(file.path)} title={`${file.originalPath ? `${file.originalPath} → ` : ''}${file.path}`} onClick={(event) => choose(event, file, key, visible)}><FileCode2 size={15} /><span className="ellipsis">{fileName(file.path)}</span><span className={`file-status status-${fileCode(file, inIndex)}`}>{fileCode(file, inIndex)}</span></button>
        <button className="icon-button stage-action" title={inIndex ? `取消暂存 ${file.path}` : file.conflicted ? `解决冲突后暂存 ${file.path}` : `暂存 ${file.path}`} aria-label={`${inIndex ? '取消暂存' : '暂存'} ${file.path}`} disabled={locked} onClick={() => onStage([file], inIndex)}>{inIndex ? <Minus size={14} /> : <Plus size={14} />}</button>
      </div>} />}</div>
    </CollapsibleSection>;
  };
  return <>{unmerged.length > 0 && group(unmerged, 'unmerged')}{group(working, 'working')}{group(staged, 'staged')}{context && <FileContextMenu root={rootLabel} state={context} onClose={closeContext} />}</>;
}
