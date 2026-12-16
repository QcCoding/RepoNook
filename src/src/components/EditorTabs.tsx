import { createRef, useEffect, useRef, useState, type RefObject } from 'react';
import { FileCode2, GitCompare, Pin, X } from 'lucide-react';
import { fileName } from '../lib/display';
import { api, asError } from '../lib/api';
import { retainEqual } from '../lib/local-updates';
import type { FileDiff, FileSelection, LineHistoryEntry } from '../types';
import type { DocumentSelection } from './DocumentViewer';
import type { FileSession, SaveFile } from './FileEditor';
import { DiffViewer } from './EditorViews';
import { ContextMenu } from './ContextMenu';

type Source = { kind: 'diff'; file: FileSelection } | { kind: 'document'; file: DocumentSelection };
export type EditorTab = Source & {
  id: string; instance: string; pinned: boolean; dirty: boolean; save: RefObject<(() => void) | null>;
  session?: RefObject<FileSession | null>;
};

export function createTab(source: Source): EditorTab {
  const hex = source.kind === 'document' && source.file.view === 'hex';
  const key = source.kind === 'document' ? hex ? 'hex' : source.file.mode : [source.file.commit, source.file.staged, source.file.baseline, source.file.originalPath];
  return { ...source, id: JSON.stringify([source.kind, source.file.path, key]), instance: crypto.randomUUID(), pinned: false, dirty: false, save: createRef(),
    session: key === 'file' ? createRef<FileSession>() : undefined };
}

export function editorLabel(tab: EditorTab) {
  const prefix = tab.kind === 'document' ? tab.file.mode === 'blame' ? '批注' : tab.file.view === 'hex' ? 'HEX' : '文件'
    : tab.file.commit?.slice(0, 8) || (tab.file.staged ? '暂存区' : tab.file.baseline ? 'HEAD' : '工作区');
  return prefix + ' · ' + tab.file.path;
}

export function EditorTabs({ tabs, selected, locked, select, update, close }: {
  tabs: EditorTab[]; selected?: string; locked: boolean;
  select: (item: EditorTab) => void; update: (items: EditorTab[]) => void; close: (items: EditorTab[]) => void;
}) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const current = tabs.find(t => t.id === menu?.id);
  const dragged = useRef<string | undefined>(undefined);
  const active = useRef<HTMLDivElement>(null);
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [selected]);
  const pin = (tab: EditorTab) => update(tabs.map(t => t === tab ? { ...t, pinned: !t.pinned } : t));
  return <>
    {tabs.map(tab => {
      const isActive = selected === tab.id;
      const Icon = tab.kind === 'diff' ? GitCompare : FileCode2;
      const label = editorLabel(tab);
      return <div key={tab.id} ref={isActive ? active : undefined} draggable className={`document-tab${isActive ? ' active' : ''}`}
        onDragStart={e => { dragged.current = tab.id; e.dataTransfer.setData('text/plain', tab.file.path); }}
        onDragOver={e => e.preventDefault()} onDragEnd={() => { dragged.current = undefined; }}
        onDrop={e => {
          e.preventDefault();
          const from = tabs.findIndex(t => t.id === dragged.current);
          if (from < 0) return;
          const next = [...tabs];
          next.splice(tabs.indexOf(tab), 0, ...next.splice(from, 1));
          update(next);
        }}
        onContextMenu={e => { e.preventDefault(); setMenu({ id: tab.id, x: e.clientX, y: e.clientY }); }}>
        <button role="tab" aria-selected={isActive} title={label} onClick={() => select(tab)} onDoubleClick={() => pin(tab)}>
          {tab.pinned ? <Pin size={13}/> : <Icon size={14}/>}
          <span className="ellipsis">{tab.kind === 'document' && tab.file.mode === 'blame' ? '批注 · ' : tab.kind === 'document' && tab.file.view === 'hex' ? 'HEX · ' : ''}{fileName(tab.file.path)}{tab.dirty && ' •'}</span>
        </button>
        {!tab.pinned && <button className="tab-close" aria-label={tab.kind === 'diff' ? '关闭差异标签' : '关闭文件内容或批注标签'} title={'关闭 ' + label} disabled={locked} onClick={() => close([tab])}><X size={12}/></button>}
      </div>;
    })}
    {current && menu && <ContextMenu onClose={() => setMenu(undefined)} state={{ ...menu, items: [
      { label: current.pinned ? '取消固定' : '固定标签', action: () => pin(current) },
      { label: '关闭其他标签', disabled: locked, action: () => close(tabs.filter(t => !t.pinned && t !== current)) },
      { label: '关闭未固定标签', disabled: locked, action: () => close(tabs.filter(t => !t.pinned)) },
    ] }}/>}
  </>;
}

export function DiffTab({ item, path, revision, hidden, locked, onDirty, onSave, onHistory, onHunk, edit, query }: {
  item: Extract<EditorTab, { kind: 'diff' }>; path: string; revision: number; hidden: boolean; locked: boolean;
  onDirty: (dirty: boolean) => void; onSave: SaveFile; onHistory: (entry: LineHistoryEntry) => void;
  onHunk: (file: FileSelection, diff: FileDiff, hunk: number, discard: boolean) => void; edit: () => void; query: string;
}) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const latest = useRef({ dirty: item.dirty, diff });
  latest.current = { dirty: item.dirty, diff };
  const tick = item.file.commit ? 0 : revision;
  useEffect(() => {
    let active = true;
    void api.diff(path, item.file).then(value => {
      if (!active) return;
      setError('');
      const { dirty, diff } = latest.current;
      const next = retainEqual(diff, value);
      setNotice(dirty && diff !== next ? '文件已在外部变化，已保留未保存的编辑。重新打开文件可读取最新内容。' : '');
      if (!dirty) setDiff(next);
    }).catch(e => { if (active) setError(asError(e).message); });
    return () => { active = false; };
  }, [path, item.file, tick]);
  const apply = (hunk: number, discard: boolean) => {
    if (diff && !error && !item.dirty && !locked) onHunk(item.file, diff, hunk, discard);
  };
  return <DiffViewer diff={diff} selection={item.file} loading={!diff && !error} error={error} notice={notice}
    onStageHunk={hunk => apply(hunk, false)} onDiscardHunk={hunk => apply(hunk, true)} busy={locked} dirty={item.dirty}
    searchQuery={query} hidden={hidden} repositoryPath={path} onSave={onSave} onDirty={onDirty} saveRef={item.save}
    onLineHistory={onHistory} onEditWorktree={edit} />;
}
