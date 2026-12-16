import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppWindow, Binary, Eye, FilePenLine, FolderOpen, RotateCcw } from 'lucide-react';
import { api, asError } from '../lib/api';
import { defaultExtensionView, extensionPreviewType, fileExtension, openMethodName, type FileApplication, type OpenMethod } from '../lib/file-preview';
import { Dialog } from './Dialog';

interface Props {
  repository: string;
  file: string;
  directory?: boolean;
  saved?: OpenMethod;
  failure?: string;
  onOpen: (method: OpenMethod, remember: boolean) => Promise<void>;
  onReset: () => void;
  onClose: () => void;
}

type Choice = OpenMethod | 'manager';

function matches(a: Choice, b: Choice) {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.kind === 'system' ? b.kind === 'system' && a.id === b.id : b.kind === 'custom' && a.path === b.path;
}

export function OpenWithDialog({ onClose, ...props }: Props) {
  const [busy, setBusy] = useState(false);
  return <Dialog title="打开方式" className="open-with" busy={busy} onClose={onClose}>
    <div className="open-with-file ellipsis" title={props.file}>{props.file}</div>
    <OpenMethodPicker {...props} onClose={onClose} busy={busy} setBusy={setBusy} />
  </Dialog>;
}

type PickerProps = { busy: boolean; setBusy: (value: boolean) => void } & (
  | Props
  | { extension: string; saved?: OpenMethod; onChange: (method: OpenMethod) => void; onReset: () => void }
);

export function OpenMethodPicker(props: PickerProps) {
  const { busy, setBusy, saved, onReset } = props;
  const settings = 'extension' in props;
  const directory = !settings && props.directory;
  const ext = settings ? props.extension : directory ? '' : fileExtension(props.file);
  const fallback = directory ? 'manager' : defaultExtensionView(ext);
  const current = saved ?? fallback;
  const failure = settings ? undefined : props.failure;
  const [temporary, setTemporary] = useState<Choice>(failure ? fallback : current);
  const method = settings ? current : temporary;
  const [custom, setCustom] = useState('');
  const [apps, setApps] = useState<FileApplication[]>();
  const [warning, setWarning] = useState('');
  const [error, setError] = useState(failure);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.chosen')?.scrollIntoView?.({ block: 'nearest' });
  }, [apps, method]);

  const repository = settings ? undefined : props.repository;
  const file = settings ? undefined : props.file;
  useEffect(() => {
    let active = true;
    const request = repository && file ? api.fileApplications(repository, file) : api.extensionApplications(ext);
    void request.then(items => {
      if (active) setApps(items);
    }).catch(reason => {
      if (active) { setApps([]); setWarning(asError(reason).message); }
    });
    return () => { active = false; };
  }, [repository, file, ext]);

  // Keep the initial ordering while changing settings with the arrow keys.
  const pinned = settings ? temporary : current;
  const systemDefault = typeof pinned === 'object' && pinned.kind === 'system' ? pinned : null;
  const savedApp = apps?.find(app => app.id === systemDefault?.id);
  const savedPath = typeof pinned === 'object' && pinned.kind === 'custom' ? pinned.path : '';
  const canOpen = !busy && (typeof method === 'string' || method.kind === 'custom' || apps?.some(app => app.id === method.id));
  const select = (value: Choice) => {
    if (settings && value !== 'manager') props.onChange(value);
    else setTemporary(value);
    setError('');
  };
  const chooseCustom = async () => {
    setBusy(true);
    try {
      const path = await api.chooseExecutable('自定义打开应用');
      if (path) { setCustom(path); select({ kind: 'custom', path }); }
    } catch (reason) { setError(asError(reason).message); }
    finally { setBusy(false); }
  };
  const open = async (remember: boolean) => {
    if (settings || !canOpen) return;
    setBusy(true);
    try {
      if (method === 'manager') {
        await api.openInFileManager(props.repository, props.file);
        props.onClose();
      } else await props.onOpen(method, remember);
    } catch (reason) { setError(asError(reason).message); setBusy(false); }
  };
  const option = (value: Choice, icon: ReactNode, hint?: string, disabled = false) => {
    const label = value === 'manager' ? '文件管理器' : openMethodName(value);
    const checked = matches(method, value);
    return <label key={typeof value === 'string' ? value : value.kind === 'system' ? 'system-' + value.id : 'custom-' + value.path}
      className={checked ? 'chosen' : ''} title={hint ?? label}>
      <input type="radio" name="open-method" aria-label={label} checked={checked} disabled={disabled || busy}
        onChange={() => select(value)} />
      {icon}<span className="ellipsis">{label}</span>
      {matches(settings ? fallback : current, value) && <span className="tag">{settings ? '内置默认' : '默认'}</span>}
      {disabled && <span className="muted">{hint}</span>}
    </label>;
  };
  const appOption = (app: FileApplication) => option({ kind: 'system', id: app.id, name: app.name },
    app.icon ? <img width="16" height="16" alt="" src={app.icon} /> : <AppWindow size={16} />, app.id);
  const customOption = (path: string) => option({ kind: 'custom', path }, <AppWindow size={16} />, path);
  const supportsPreview = Boolean(extensionPreviewType(ext));
  return <>
    {error && <div className="inline-notice" role="alert">{error}</div>}
    <div ref={list} className="open-with-list" role="radiogroup" aria-label="选择打开方式">
      {directory ? option('manager', <FolderOpen size={16} />) : <>
        {option('editor', <FilePenLine size={16} />)}
        {option('preview', <Eye size={16} />, supportsPreview ? undefined : '此格式不支持预览', !supportsPreview)}
        {option('hex', <Binary size={16} />)}
      </>}
      <hr />
      {savedApp && appOption(savedApp)}
      {systemDefault && apps && !savedApp && option(systemDefault, <AppWindow size={16} />, '不可用', true)}
      {savedPath && customOption(savedPath)}
      {custom && custom !== savedPath && customOption(custom)}
      {apps?.filter(app => app !== savedApp).map(appOption)}
      {!apps?.length && (!directory || !apps || warning) && <p className="muted" role="status">{warning || (apps ? '系统未提供关联应用' : '正在查询系统应用…')}</p>}
    </div>
    <div className="open-with-tools">
      <button disabled={busy} onClick={chooseCustom}><FolderOpen size={15} />自定义打开应用…</button>
      {saved && <button disabled={busy} onClick={() => {
        onReset(); setTemporary(fallback); setError('');
      }}><RotateCcw size={14} />恢复默认</button>}
    </div>
    {!settings && <div className="dialog-actions">
      <span className="muted ellipsis">{directory ? '文件夹仅本次生效' : ext ? ext + ' 文件 · 仅限 RepoNook' : '无后缀文件仅本次生效'}</span>
      <button disabled={!canOpen} onClick={() => void open(false)}>仅本次</button>
      {ext && <button className="primary" disabled={!canOpen} onClick={() => void open(true)}>设为默认并打开</button>}
    </div>}
  </>;
}
