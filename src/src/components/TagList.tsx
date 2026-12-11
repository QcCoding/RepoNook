import { useContext, useEffect, useState } from 'react';
import { LocalUpdateContext, retainEqual } from '../lib/local-updates';
import { Tag } from 'lucide-react';
import type { GitOperation, GitTag, PerformAction, Repository } from '../types';
import { api } from '../lib/api';
import { useErrorToast } from './ErrorToasts';
import { Dialog } from './Dialog';

interface Props {
  repository: Repository; locked: boolean; perform: PerformAction;
  onOpen: (tag: GitTag) => void; onClose: () => void;
}
export function TagList({ repository, locked, perform, onOpen, onClose }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const [tags, setTags] = useState<GitTag[] | null>(null);
  const [query, setQuery] = useState('');
  const notifyError = useErrorToast();
  const [readFailed, setReadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<GitTag | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [annotation, setAnnotation] = useState('');
  const [remove, setRemove] = useState(false);
  const remotes = repository.remotes.filter(r => r.pushUrls.length === 1);
  const [remote, setRemote] = useState(remotes[0]?.name ?? '');
  useEffect(() => {
    let active = true; setReadFailed(false);
    void api.tags(repository.path).then((value) => { if (active) setTags(previous => retainEqual(previous, value)); })
      .catch((reason: unknown) => { if (active) { setReadFailed(true); notifyError(reason); } });
    return () => { active = false; };
  }, [repository.path, revision, localRevision, notifyError]);
  const execute = (title: string, operation: GitOperation) => void perform(title, () => api.operation(repository.path, operation), {
    after: () => { setRevision(v => v + 1); setSelected(null); setCreating(false); setRemove(false); setName(''); setAnnotation(''); }
  });
  const visible = tags?.filter((tag) => tag.name.toLowerCase().includes(query.toLowerCase()));
  return <Dialog title="本地标签" onClose={onClose} busy={locked}><div className="dialog-form">
    <input aria-label="筛选标签" placeholder="筛选标签…" value={query} onChange={e => setQuery(e.target.value)} />
    <ul className="tag-list">{visible?.map(tag => <li key={tag.name}>
      <button disabled={!tag.commit || locked} title="浏览提交历史" onClick={() => onOpen(tag)}><Tag size={14}/><span>{tag.name}</span><code>{tag.hash}</code></button>
      <button disabled={locked} onClick={() => { setSelected(tag); setCreating(false); setRemove(false); }}>管理</button>
    </li>)}</ul>
    {!visible?.length && !readFailed && <p className="muted">{!tags ? '正在读取标签…' : tags.length ? '没有匹配的标签。' : '此仓库没有本地标签。'}</p>}
    <button disabled={locked || !repository.hasHead} onClick={() => { setSelected(null); setCreating(true); }}>在当前 HEAD 新建标签</button>
    {creating && <form className="dialog-form" onSubmit={e => { e.preventDefault(); execute('新建标签', {
      kind: 'createTag', commit: repository.head, name: name.trim(), ...(annotation.trim() && { annotation }) }); }}>
      <label>标签名称<input required value={name} disabled={locked} onChange={e => setName(e.target.value)} /></label>
      <label>附注（轻量标签留空）<textarea value={annotation} disabled={locked} onChange={e => setAnnotation(e.target.value)} /></label>
      <button className="primary" disabled={locked}>确定新建</button></form>}
    {selected && <section className="dialog-form"><strong>{selected.name}</strong><pre>{selected.annotation ?? '轻量标签'}</pre>
      <label>发布到远程<select value={remote} disabled={locked || !remotes.length} onChange={e => setRemote(e.target.value)}>{remotes.map(r => <option key={r.name}>{r.name}</option>)}</select></label>
      <div className="management-actions"><button className="primary" disabled={locked || !remotes.some(r => r.name === remote)}
        onClick={() => execute('发布标签', { kind: 'pushTag', name: selected.name, expected: selected.oid, remote })}>发布选中标签</button>
        <button disabled={locked} onClick={() => setRemove(true)}>删除本地标签</button></div>
      {remove && <div className="management-actions"><span>删除本地 {selected.name}？</span><button disabled={locked} onClick={() => setRemove(false)}>取消</button>
        <button className="danger-button" disabled={locked} onClick={() => execute('删除本地标签', { kind: 'deleteTag', name: selected.name, expected: selected.oid })}>确定删除</button></div>}
    </section>}
  </div></Dialog>;
}
