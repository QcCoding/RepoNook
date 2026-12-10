import { useContext, useEffect, useRef, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { api, asError } from '../lib/api';
import type { CommitFile, PerformAction, ReflogEntry, Repository, WorktreeInfo } from '../types';
import { Dialog } from './Dialog';

interface Props { repository: Repository; locked: boolean; error?: string; perform: PerformAction; onClose: () => void }

export function ReflogDialog({ repository, locked, error, perform, onClose }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const loaded = useRef('');
  const [branch, setBranch] = useState('');
  const [page, setPage] = useState(0);
  const [entries, setEntries] = useState<ReflogEntry[] | null>(null);
  const [selected, setSelected] = useState<ReflogEntry | null>(null);
  const [files, setFiles] = useState<CommitFile[] | null>(null);
  const [readError, setReadError] = useState('');
  const [name, setName] = useState('');
  useEffect(() => {
    let live = true;
    const identity = JSON.stringify([repository.path, branch, page]);
    setReadError('');
    if (loaded.current !== identity) { setEntries(null); setSelected(null); setName(''); loaded.current = identity; }
    void api.reflog(repository.path, branch || null, page * 100).then(rows => { if (live) setEntries(previous => retainEqual(previous, rows)); })
      .catch(e => { if (live) setReadError(asError(e).message); });
    return () => { live = false; };
  }, [repository.path, branch, page, localRevision]);
  useEffect(() => {
    let live = true; setFiles(null);
    if (selected) void api.commitFiles(repository.path, selected.hash).then(rows => { if (live) setFiles(rows); })
      .catch(e => { if (live) setReadError(asError(e).message); });
    return () => { live = false; };
  }, [repository.path, selected]);
  return <Dialog title="Reflog 恢复" onClose={onClose} busy={locked}><div className="dialog-form">
    <label>日志来源<select value={branch} disabled={locked} onChange={e => { setPage(0); setBranch(e.target.value); }}>
      <option value="">当前工作树 HEAD</option>{repository.branches.filter(b => !b.remote && b.hash).map(b => <option key={b.name}>{b.name}</option>)}</select></label>
    <div className="management-list">{entries?.map((entry, i) => <button key={i} disabled={locked} aria-pressed={selected?.hash === entry.hash && selected?.date === entry.date && selected?.action === entry.action}
      onClick={() => { setReadError(''); setSelected(entry); }}><code>{entry.hash.slice(0, 12)}</code> {entry.action}<small>{entry.date}</small></button>)}
      {!entries?.length && !readError && <p>{entries ? '没有更多日志' : '正在读取日志…'}</p>}</div>
    <div className="management-actions"><button disabled={!page || locked} onClick={() => setPage(page - 1)}>上一页</button>
      <button disabled={entries?.length !== 100 || locked} onClick={() => setPage(page + 1)}>下一页</button></div>
    {selected && <form className="dialog-form" onSubmit={e => {
      e.preventDefault(); void perform('创建恢复分支', () => api.operation(repository.path, { kind: 'createBranch', name: name.trim(), commit: selected.hash, checkout: false }), { after: onClose });
    }}><strong>{selected.subject}</strong><code>{selected.hash}</code>
      <div className="management-list">{files?.map(f => <div key={f.path}>{f.status}　{f.path}</div>)}</div>
      <label>恢复分支名称<input value={name} required disabled={locked} onChange={e => setName(e.target.value)} /></label>
      <button className="primary" disabled={locked || !name.trim() || !files}>创建恢复分支</button></form>}
    {(readError || error) && <p role="alert">{readError || error}</p>}
  </div></Dialog>;
}

export function WorktreeDialog({ repository, locked, error, perform, onClose, onOpen }: Props & { onOpen: (path: string) => void }) {
  const localRevision = useContext(LocalUpdateContext);
  const [items, setItems] = useState<WorktreeInfo[]>([]);
  const [revision, setRevision] = useState(0);
  const [readError, setReadError] = useState('');
  const [removal, setRemoval] = useState<WorktreeInfo | 'prune' | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('');
  useEffect(() => {
    let live = true; setReadError('');
    void api.worktrees(repository.path).then(rows => { if (live) setItems(previous => retainEqual(previous, rows)); }).catch(e => { if (live) setReadError(asError(e).message); });
    return () => { live = false; };
  }, [repository.path, revision, localRevision]);
  const stale = items.filter(item => item.prunable && !item.locked).map(item => item.path);
  const refreshList = () => { setRemoval(null); setRevision(v => v + 1); };
  return <Dialog title="工作树管理" onClose={onClose} busy={locked}><div className="dialog-form">
    <div className="management-list">{items.map(item => <section key={item.path}><strong>{item.branch || '分离 HEAD'}　{item.head.slice(0, 10)}</strong>
      <div>{item.path}</div><small>{[item.main && '主工作树', item.current && '当前打开', item.locked && '已锁定',
        item.prunable ? '记录已失效' : item.dirty === null ? '状态不可读' : item.dirty ? '有未提交更改' : '干净'].filter(Boolean).join(' · ')}</small>
      <div className="management-actions"><button disabled={locked || item.current || item.prunable || item.dirty === null} onClick={() => onOpen(item.path)}>打开</button>
        <button disabled={locked || item.main || item.current || item.locked || item.prunable || item.dirty !== false} onClick={() => { setCreating(false); setRemoval(item); }}>移除</button></div>
    </section>)}</div>
    <div className="management-actions"><button disabled={locked} onClick={refreshList}>刷新</button>
      <button disabled={locked || !repository.hasHead} onClick={() => { setCreating(true); setRemoval(null); }}>从当前 HEAD 新建</button>
      <button disabled={locked || !stale.length} onClick={() => { setCreating(false); setRemoval('prune'); }}>清理失效记录</button></div>
    {creating && <form className="dialog-form" onSubmit={e => { e.preventDefault();
      void perform('新建工作树', () => api.operation(repository.path, { kind: 'createWorktree', commit: repository.head, name: name.trim(), directory }), {
        after: () => { setCreating(false); setName(''); setDirectory(''); refreshList(); }
      });
    }}><label>新分支名称<input required value={name} disabled={locked} onChange={e => setName(e.target.value)} /></label>
      <label>工作树目录<input required value={directory} disabled={locked} onChange={e => setDirectory(e.target.value)} /></label>
      <div className="management-actions"><button type="button" disabled={locked} onClick={() => void api.chooseDirectory('选择工作树目录').then(path => { if (path) setDirectory(path); }).catch(e => setReadError(asError(e).message))}>选择目录</button>
        <button className="primary" disabled={locked}>确定新建</button></div></form>}
    {removal && <section><p>{removal === 'prune' ? '清理以下失效工作树记录' : '移除工作树目录，保留本地分支'}</p>
      <pre>{removal === 'prune' ? stale.join('\n') : removal.path}</pre>
      <div className="management-actions"><button disabled={locked} onClick={() => setRemoval(null)}>取消</button>
        <button disabled={locked} className="danger-button" onClick={() => void perform('移除工作树记录', () => api.operation(repository.path, removal === 'prune' ?
          { kind: 'pruneWorktrees', expected: stale } : { kind: 'removeWorktree', expected: removal }), { after: refreshList })}>确定{removal === 'prune' ? '清理' : '移除'}</button></div></section>}
    {(error || readError) && <p role="alert">{error || readError}</p>}
  </div></Dialog>;
}
