import { useState } from 'react';
import { Check, ChevronDown, ClipboardList, LoaderCircle, Settings2 } from 'lucide-react';
import type { ProjectPreferences, Repository } from '../types';
import { Dialog } from './Dialog';

interface Props {
  repo: Repository | null; busy: string; locked: boolean; canSubmit: boolean;
  message: string; amend: boolean; staged: number; working: number; options: ProjectPreferences;
  onMessage: (value: string) => void; onAmend: (value: boolean) => void;
  onOptions: (value: ProjectPreferences) => void; submit: () => void;
  recent: string[];
}

export function CommitForm({ repo, busy, locked, canSubmit, message, amend, staged, working, options, onMessage, onAmend, onOptions, submit, recent }: Props) {
  const [settings, setSettings] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [template, setTemplate] = useState('');
  const [only, setOnly] = useState(false);
  const [subject, ...lines] = message.split('\n');
  const body = lines.join('\n').replace(/^\n/, '');
  const all = !staged && !!working && !options.stagedOnly;
  const limit = [...subject].length;
  return <>
    <form className="commit-form" onSubmit={e => { e.preventDefault(); submit(); }}>
      <div className="commit-meta">
        <button type="button" className="icon-button" title={expanded ? '合并编辑' : '分开编辑标题与正文'} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}><ChevronDown size={14}/></button>
        <span className={limit > 72 ? 'merge-pending' : 'muted'} title="标题字符数">{limit} / 72</span>
        <span className="spacer" />
        {recent.length > 0 && <select aria-label="最近提交信息" value="" disabled={locked || !!message} onChange={e => onMessage(e.target.value)}>
          <option disabled value="">最近提交</option>{recent.map(m => <option key={m} value={m}>{m.split('\n')[0]}</option>)}
        </select>}
        <button type="button" className="icon-button" title="插入提交模板" disabled={locked || !options.template || !repo} onClick={() => onMessage(message ? message + '\n\n' + options.template : options.template!)}><ClipboardList size={14}/></button>
        <button type="button" className="icon-button" title="仓库提交偏好" disabled={!repo || locked} onClick={() => { setOnly(!!options.stagedOnly); setTemplate(options.template ?? ''); setSettings(true); }}><Settings2 size={14} /></button>
      </div>
      {expanded && <input aria-label="提交标题" value={subject} disabled={locked || !repo} placeholder="提交标题" onChange={e => onMessage(e.target.value + (body ? '\n\n' + body : ''))} />}
      <textarea aria-label={expanded ? '提交正文' : '提交信息'} placeholder={expanded ? '正文（可选）' : '输入提交信息…'} value={expanded ? body : message} disabled={!repo || locked}
        onChange={e => onMessage(expanded ? subject + (e.target.value ? '\n\n' + e.target.value : '') : e.target.value)} />
      <label className="amend-option"><input type="checkbox" checked={amend} disabled={!repo?.hasHead || locked || Boolean(repo.operation)} onChange={e => onAmend(e.target.checked)} />修改最近一次提交</label>
      {amend && <p className="amend-hint">Amend 将重写最近提交；请确认该提交尚未共享。</p>}
      {all && <p className="commit-scope">将提交全部更改，包含未跟踪文件。</p>}
      {!staged && options.stagedOnly && !amend && <p className="commit-scope">仅提交暂存区，请先暂存文件。</p>}
      <button type="submit" className="commit-button" disabled={locked || !message.trim() || !canSubmit}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={16} />}<span>{busy || (amend ? '修改最近提交' : staged || options.stagedOnly ? '提交暂存更改' : '提交全部更改')}</span></button>
    </form>
    {settings && <Dialog title="仓库提交偏好" onClose={() => setSettings(false)}>
      <div className="dialog-form">
        <label className="checkbox-field"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} />仅提交暂存区，不自动包含工作区文件</label>
        <label>提交模板<textarea rows={6} value={template} maxLength={4000} onChange={e => setTemplate(e.target.value)} /></label>
        <div className="dialog-actions"><button onClick={() => setSettings(false)}>取消</button>
          <button className="primary" onClick={() => { onOptions({ stagedOnly: only, template }); setSettings(false); }}>保存</button></div>
      </div>
    </Dialog>}
  </>;
}
