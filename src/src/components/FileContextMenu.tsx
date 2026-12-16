import { useEffect, useState } from 'react';
import { api, asError } from '../lib/api';
import { ContextMenu, type ContextAction } from './ContextMenu';
import { useErrorToast } from './ErrorToasts';

export interface FileContextState {
  x: number;
  y: number;
  files: string[];
  items: (copy: ContextAction) => ContextAction[];
}

function pathText(root: string, files: string[], absolute: boolean) {
  const windows = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(root);
  const separator = windows ? '\\' : '/';
  const native = (path: string) => windows ? path.replaceAll('/', separator) : path;
  const base = native(root);
  const prefix = absolute ? base + (base.endsWith(separator) ? '' : separator) : '';
  return files.map(file => prefix + native(file)).join(windows ? '\r\n' : '\n');
}

export function FileContextMenu({ root, state, onClose }: { root: string; state: FileContextState; onClose: () => void }) {
  const notifyError = useErrorToast();
  const { x, y, files } = state;
  const [checked, setChecked] = useState<{ files: string[]; error?: string }>();
  useEffect(() => {
    let active = true;
    void api.checkCopyFiles(root, files).then(
      () => { if (active) setChecked({ files }); },
      error => { if (active) setChecked({ files, error: asError(error).message }); },
    );
    return () => { active = false; };
  }, [root, files]);
  const hint = checked?.files === files ? checked.error : '正在检查文件…';
  const copy = (write: () => Promise<void>) => async () => {
    try { await write(); } catch (error) { notifyError(error); }
  };
  const copyPaths = (absolute: boolean) => navigator.clipboard.writeText(pathText(root, files, absolute));
  const items = state.items({ label: '复制', children: [
    { label: '复制文件', disabled: hint !== undefined, hint, action: copy(() => api.copyFiles(root, files)) },
    { label: '相对路径', action: copy(() => copyPaths(false)) },
    { label: '完整路径', action: copy(() => copyPaths(true)) },
  ] });
  return <ContextMenu state={{ x, y, items }} onClose={onClose} />;
}
