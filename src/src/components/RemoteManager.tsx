import { useContext, useEffect, useRef, useState } from 'react';
import { LocalUpdateContext } from '../lib/local-updates';
import { FolderOpen, KeyRound, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, asError } from '../lib/api';
import type { AppError, CredentialInfo, PerformAction, Remote, RemoteInput, Repository } from '../types';
import { Dialog } from './Dialog';

interface Props {
  repository: Repository; busy: boolean; error: AppError | null; onClose: () => void;
  run: PerformAction;
}
type View = 'list' | 'edit' | 'remove' | 'credentials' | 'removeCredential';
const empty: RemoteInput = { originalName: null, name: '', url: '', pushUrl: '' };

export function RemoteManager({ repository, busy, error, onClose, run }: Props) {
  const localRevision = useContext(LocalUpdateContext);
  const lastCredential = useRef({ localRevision, identity: '' });
  const [view, setView] = useState<View>('list');
  const [selected, setSelected] = useState(repository.remotes[0]?.name ?? '');
  const [input, setInput] = useState<RemoteInput>(empty);
  const [push, setPush] = useState(false);
  const [credential, setCredential] = useState<CredentialInfo | null>(null);
  const [credentialError, setCredentialError] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [credentialRevision, setCredentialRevision] = useState(0);
  const remote = repository.remotes.find((item) => item.name === selected) ?? (view === 'list' ? repository.remotes[0] : undefined);
  const credentialUrl = remote ? push ? remote.pushUrl : remote.url : '';

  useEffect(() => {
    let active = true;
    const identity = JSON.stringify([repository.path, view, remote?.name, push]);
    const automatic = lastCredential.current.localRevision !== localRevision && lastCredential.current.identity === identity;
    lastCredential.current = { localRevision, identity };
    if (!automatic) { setPassword(''); setUsername(''); }
    setCredential(null); setCredentialError('');
    if (view === 'credentials' && remote) {
      void api.credential(repository.path, remote.name, push).then((status) => {
        if (active) { setCredential(status); if (!automatic) setUsername(status.username); }
      }).catch((value) => { if (active) setCredentialError(asError(value).message); });
    }
    return () => { active = false; };
  }, [view, repository.path, remote?.name, credentialUrl, push, credentialRevision]);

  const back = () => { setPassword(''); setView('list'); };
  const edit = (item?: Remote) => {
    if (item) setSelected(item.name);
    setInput(item ? { originalName: item.name, name: item.name, url: item.url, pushUrl: item.pushUrl === item.url ? '' : item.pushUrl } : empty);
    setView('edit');
  };
  const browse = async (field: 'url' | 'pushUrl') => {
    try {
      const value = await api.chooseDirectory('选择本地远程仓库');
      if (value) setInput((previous) => ({ ...previous, [field]: value }));
    } catch (value) { setCredentialError(asError(value).message); }
  };
  const title = view === 'edit' ? input.originalName ? '编辑远程库' : '添加远程库' : view === 'credentials' ? '远程凭据' : view === 'remove' ? '移除远程库' : view === 'removeCredential' ? '移除远程凭据' : '远程库';
  return <Dialog title={title} className={view === 'list' ? 'remote-dialog' : ''} busy={busy} onClose={onClose}>
    {view === 'list' ? <div className="remote-manager">
      <p className="remote-intro">第一项为默认推送目标。</p>
      <div className="remote-table-scroll"><table className="remote-table" aria-label="远程库列表"><thead><tr><th>名称</th><th>提取</th><th>推送</th></tr></thead>
        <tbody>{repository.remotes.map((item, index) => <tr key={item.name} aria-selected={remote?.name === item.name} tabIndex={0}
          onClick={() => setSelected(item.name)} onDoubleClick={() => { if (!busy) edit(item); }}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(item.name); } }}>
          <td><span>{item.name}</span>{index === 0 && <span className="remote-default">默认</span>}</td>
          <td title={item.fetchUrls.join('\n')}>{item.fetchUrls.map((url, i) => <div key={i}>{url}</div>)}</td>
          <td title={item.pushUrls.join('\n')}>{item.pushUrls.map((url, i) => <div key={i}>{url}</div>)}</td>
        </tr>)}</tbody></table>
        {!repository.remotes.length && <div className="remote-empty"><FolderOpen size={26} /><p>尚未配置远程库</p><span>添加网络地址或本地 Git 仓库路径。</span></div>}
      </div>
      <div className="remote-actions">
        <button disabled={busy} onClick={() => edit()}><Plus size={14} />添加</button>
        <button disabled={busy || !remote} onClick={() => edit(remote)}><Pencil size={14} />编辑</button>
        <button disabled={busy || !remote} onClick={() => { if (remote) setSelected(remote.name); setView('remove'); }}><Trash2 size={14} />移除</button>
        <button disabled={busy || !remote} onClick={() => { if (remote) setSelected(remote.name); setPush(false); setView('credentials'); }}><KeyRound size={14} />凭据</button>
        <span className="spacer" /><button disabled={busy} onClick={onClose}>关闭</button>
      </div>
      {error && <p role="alert" className="form-error">{error.message}</p>}
    </div> : view === 'edit' ? <form className="dialog-form" onSubmit={(event) => {
      event.preventDefault();
      const value = { ...input, name: input.name.trim(), url: input.url.trim(), pushUrl: input.pushUrl.trim() };
      void run('保存远程库', () => api.saveRemote(repository.path, value), { after: () => { setSelected(value.name); back(); } });
    }}>
      <label>远程名称<input autoFocus value={input.name} onChange={(event) => setInput({ ...input, name: event.target.value })} placeholder="origin" required disabled={busy} /></label>
      <label>提取地址<div className="path-field"><input value={input.url} onChange={(event) => setInput({ ...input, url: event.target.value })} placeholder="HTTPS / SSH 地址或本地 Git 仓库路径" required disabled={busy} /><button type="button" aria-label="选择本地提取仓库" className="icon-button" disabled={busy} onClick={() => { void browse('url'); }}><FolderOpen size={15} /></button></div></label>
      <label>推送地址<div className="path-field"><input value={input.pushUrl} onChange={(event) => setInput({ ...input, pushUrl: event.target.value })} placeholder="留空则使用提取地址" disabled={busy} /><button type="button" aria-label="选择本地推送仓库" className="icon-button" disabled={busy} onClick={() => { void browse('pushUrl'); }}><FolderOpen size={15} /></button></div></label>
      <p className="muted">保存后可通过“凭据”设置 HTTP(S) 用户名和访问令牌。SSH 使用系统密钥和 SSH Agent。</p>
      {input.originalName && remote && (remote.fetchUrls.length > 1 || remote.pushUrls.length > 1) && <p className="inline-notice">此远程原有多个地址，保存将统一为表单中的提取地址和推送地址。可将其他目标添加为独立远程库。</p>}
      {(error || credentialError) && <p role="alert" className="form-error">{error?.message || credentialError}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={back}>取消</button><button type="submit" className="primary" disabled={busy}>{busy ? '保存中…' : '确定保存'}</button></div>
    </form> : view === 'remove' ? <div className="dialog-form">
      <p>移除当前仓库的远程配置 <strong>{remote?.name}</strong> 及其本地远程跟踪引用。</p>
      <p className="muted">磁盘仓库与远程服务器内容保留。此仓库中不再使用的对应 RepoNook 凭据将一并移除。</p>
      {error && <p role="alert" className="form-error">{error.message}</p>}
      <div className="dialog-actions"><button disabled={busy} onClick={back}>取消</button><button className="danger-button" disabled={busy || !remote} onClick={() => { if (remote) void run('移除远程库', () => api.removeRemote(repository.path, remote.name), { after: back }); }}>确定移除</button></div>
    </div> : view === 'removeCredential' ? <div className="dialog-form">
      <p className="inline-notice">移除远程 {remote?.name} 的凭据？</p>
      <p>{credentialUrl}</p>
      <p className="muted">相同地址共用的提取和推送凭据会一并移除。之后使用现有 Git 凭据助手，或重新输入凭据保存。</p>
      {error && <p role="alert" className="form-error">{error.message}</p>}
      <div className="dialog-actions"><button disabled={busy} onClick={() => setView('credentials')}>取消</button><button className="danger-button" disabled={busy || !remote} onClick={() => { if (remote) void run('移除远程凭据', () => api.removeCredential(repository.path, remote.name, push), { refreshRepository: false, after: () => { setPassword(''); setCredentialRevision((value) => value + 1); setView('credentials'); } }); }}>确定移除</button></div>
    </div> : <form className="dialog-form" onSubmit={(event) => {
      event.preventDefault();
      if (!remote || !credential?.supported) return;
      void run('保存远程凭据', () => api.saveCredential(repository.path, remote.name, push, username.trim(), password), { refreshRepository: false, after: () => { setPassword(''); setCredentialRevision((value) => value + 1); } });
    }}>
      <div className="credential-heading"><KeyRound size={20} /><div><strong>{remote?.name}</strong><span>凭据按当前仓库和完整地址保存</span></div></div>
      <label>用于<select value={push ? 'push' : 'fetch'} disabled={busy} onChange={(event) => { setPassword(''); setPush(event.target.value === 'push'); }}><option value="fetch">提取 / 拉取</option><option value="push">推送</option></select></label>
      <p>{credentialUrl}</p>
      {remote?.url === remote?.pushUrl && <p className="muted">提取与推送地址相同，共用此凭据。</p>}
      {!credential && !credentialError ? <p className="muted"><LoaderCircle size={13} className="spin" /> 正在读取凭据状态…</p> : credential?.supported ? <>
        <p role="status" className="credential-status">{credential.saved ? `已保存 · ${credential.username}` : '未保存 RepoNook 凭据，将使用现有 Git 凭据助手。'}</p>
        <label>用户名<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required disabled={busy} /></label>
        <label>密码 / 访问令牌<input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={credential.saved ? '输入新值以替换已保存凭据' : '输入密码或个人访问令牌'} required disabled={busy} /></label>
        <p className="muted">敏感信息保存到系统凭据库。已有凭据仅显示保存状态和用户名。</p>
      </> : credential && <p className="inline-notice">SSH 地址使用系统密钥和 SSH Agent；本地仓库路径无需凭据。</p>}
      {(error || credentialError) && <p role="alert" className="form-error">{error?.message || credentialError}</p>}
      <div className="dialog-actions">
        {credential?.saved && <button type="button" className="danger-text" disabled={busy} onClick={() => setView('removeCredential')}>移除凭据</button>}
        <button type="button" disabled={busy} onClick={back}>取消</button>
        {credential?.supported && <button type="submit" className="primary" disabled={busy || !username.trim() || !password}>{busy ? '保存中…' : '确定保存'}</button>}
      </div>
    </form>}
  </Dialog>;
}
