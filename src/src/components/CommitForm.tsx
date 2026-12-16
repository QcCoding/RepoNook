import { Check, LoaderCircle } from 'lucide-react';
import type { Repository } from '../types';

interface Props {
  repo: Repository | null; busy: string; locked: boolean; canSubmit: boolean;
  message: string; amend: boolean; staged: number; working: number;
  onMessage: (value: string) => void; onAmend: (value: boolean) => void; submit: () => void;
}

export function CommitForm({ repo, busy, locked, canSubmit, message, amend, staged, working, onMessage, onAmend, submit }: Props) {
  return <form className="commit-form" onSubmit={e => { e.preventDefault(); submit(); }}>
    <textarea aria-label="提交信息" placeholder="输入提交信息…" value={message} disabled={!repo || locked}
      onChange={e => onMessage(e.target.value)} />
    <label className="amend-option"><input type="checkbox" checked={amend} disabled={!repo?.hasHead || locked || Boolean(repo.operation)} onChange={e => onAmend(e.target.checked)} />修改最近一次提交</label>
    {amend && <p className="amend-hint">Amend 将重写最近提交，请确认该提交尚未共享。</p>}
    {!staged && working > 0 && <p className="commit-scope">将提交全部更改，包含未跟踪文件。</p>}
    <button type="submit" className="commit-button" disabled={locked || !message.trim() || !canSubmit}>
      {busy ? <LoaderCircle size={15} className="spin" /> : <Check size={16} />}
      <span>{busy || (amend ? '修改最近提交' : staged ? '提交暂存更改' : '提交全部更改')}</span>
    </button>
  </form>;
}
