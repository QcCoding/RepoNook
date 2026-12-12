import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { desktop } from '../lib/api';
import { Dialog } from './Dialog';

interface Draft { label: string; save?: () => void; review: () => void }

export function ExitGuard({ drafts, busy, report }: { drafts: Draft[]; busy: boolean; report: (error: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const protectedWindow = useRef(false);
  protectedWindow.current = busy || drafts.length > 0;
  const destroy = () => { void getCurrentWindow().destroy().catch(report); };
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let stop: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested?.(event => {
      if (!active || protectedWindow.current) event.preventDefault();
      if (active && protectedWindow.current) setOpen(true);
    }).then(unlisten => { if (active) stop = unlisten; else unlisten(); }).catch(report);
    return () => { active = false; stop?.(); };
  }, [report]);
  useEffect(() => {
    if (closing && !busy) {
      setClosing(false);
      if (!drafts.length) void getCurrentWindow().destroy().catch(report);
    }
  }, [busy, closing, drafts.length, report]);
  if (!open) return null;
  return <Dialog title="关闭 RepoNook" onClose={() => setOpen(false)} className="exit-dialog">
    <div className="dialog-form">
      {busy && <p role="status">任务正在执行，请等待任务结束或返回工作台取消任务。</p>}
      {drafts.length > 0 && <p>以下内容尚未保存：</p>}
      {drafts.map(d => <div key={d.label} className="draft-row">
        <button className="ellipsis" title={d.label} onClick={() => { setOpen(false); d.review(); }}>{d.label}</button>
        {d.save && <button disabled={busy} onClick={() => { setClosing(drafts.length === 1); d.save?.(); }}>{drafts.length === 1 ? '保存并关闭' : '保存'}</button>}
        {!d.save && <button onClick={() => { setOpen(false); d.review(); }}>返回处理</button>}
      </div>)}
      <div className="dialog-actions"><button onClick={() => setOpen(false)}>取消</button>
        <button disabled={busy} className={drafts.length ? 'danger-button' : 'primary'} onClick={destroy}>{drafts.length ? '放弃并关闭' : '关闭'}</button></div>
    </div>
  </Dialog>;
}
