import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { api, desktop } from '../lib/api';
import type { GitSettings } from '../types';
import { useErrorToast } from './ErrorToasts';
import { Dialog } from './Dialog';

export const defaultGitSettings: GitSettings = { gitPath: '', userName: '', userEmail: '', editorPath: '' };

export function SettingsDialog({ settings, fontSize, onSaved, onClose, project }: {
  project?: string;
  settings: GitSettings; fontSize: number; onSaved: (settings: GitSettings, fontSize: number) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [size, setSize] = useState(fontSize);
  const [saving, setSaving] = useState(false);
  const notifyError = useErrorToast();
  const setEditor = (value: string) => {
    if (project) setDraft(previous => ({ ...previous, projectEditors: { ...previous.projectEditors, [project]: value } }));
  };
  const fields = [
    { key: 'gitPath', label: 'Git 可执行文件', file: true, placeholder: '使用系统 PATH' },
    { key: 'userName', label: '默认提交者姓名', file: false, placeholder: '使用 Git 配置' },
    { key: 'userEmail', label: '默认提交者邮箱', file: false, placeholder: '使用 Git 配置' },
    { key: 'editorPath', label: '外部编辑器', file: true, placeholder: '选择编辑器可执行文件' },
  ] as const;
  return <Dialog title="设置" busy={saving} onClose={onClose}>
    <form className="dialog-form" onSubmit={(event) => {
      event.preventDefault(); setSaving(true);
      void (desktop ? api.saveSettings(draft) : Promise.resolve(draft))
        .then((saved) => onSaved(saved, size))
        .catch(notifyError)
        .finally(() => setSaving(false));
    }}>
      {fields.map(({ key, label, file, placeholder }) => <label key={key}>{label}<div className="path-field">
        <input aria-label={label} value={draft[key]} placeholder={placeholder} disabled={saving || !desktop} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
        {file && <button type="button" className="icon-button" aria-label={`选择${label}`} disabled={saving || !desktop} onClick={() => {
          void api.chooseExecutable(label).then((path) => { if (path) setDraft((previous) => ({ ...previous, [key]: path })); })
            .catch(notifyError);
        }}><FolderOpen size={15} /></button>}
      </div></label>)}
      {project && <label>当前仓库编辑器<div className="path-field">
        <input aria-label="当前仓库编辑器" placeholder="跟随全局设置" value={draft.projectEditors?.[project] ?? ''} disabled={saving || !desktop} onChange={e => setEditor(e.target.value)}/>
        <button type="button" className="icon-button" title="选择当前仓库编辑器" disabled={saving || !desktop}
          onClick={() => void api.chooseExecutable('当前仓库编辑器').then(path => { if (path) setEditor(path); }).catch(notifyError)}><FolderOpen size={15}/></button>
      </div></label>}
      <label>界面和命令行字号<select value={size} disabled={saving} onChange={(event) => setSize(Number(event.target.value))}>
        {[11, 12, 13, 14, 15, 16].map((value) => <option key={value} value={value}>{value} px</option>)}
      </select></label>
      <div className="dialog-actions"><button type="button" disabled={saving} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? '正在保存…' : '确定保存'}</button></div>
    </form>
  </Dialog>;
}
