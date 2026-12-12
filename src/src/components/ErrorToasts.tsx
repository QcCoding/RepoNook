import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CircleX, X } from 'lucide-react';
import { asError } from '../lib/api';
import type { AppError } from '../types';

interface Toast extends AppError { id: number; onShowOutput?: () => void; retry?: () => void }
type NotifyError = (error: unknown, onShowOutput?: () => void, retry?: () => void) => void;

function suggestion(issue: AppError) {
  const text = issue.message + ' ' + issue.details;
  if (/cannot lock ref|reference already exists|index\.lock/i.test(text)) return '检查是否有其他 Git 进程在操作仓库，稍后刷新。';
  if (/authentication failed|permission denied|凭据无效/i.test(text)) return '检查远程地址、凭据或 SSH 密钥。';
  if (/non-fast-forward|stale info|fetch first|无法快进/i.test(text)) return '获取远程更新并检查分支差异后再操作。';
  if (/timed? out|could not resolve|failed to connect/i.test(text)) return '检查网络连接、代理和远程地址。';
  return '';
}
const ErrorToastContext = createContext<NotifyError | null>(null);
const visibleMs = 5000;
const fadeMs = 180;

export function useErrorToast(): NotifyError {
  const notify = useContext(ErrorToastContext);
  if (!notify) throw new Error('Missing ErrorToastProvider');
  return notify;
}

function ErrorToast({ toast, onRemove }: { toast: Toast; onRemove: (id: number) => void }) {
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const timer = closing
      ? window.setTimeout(() => onRemove(toast.id), fadeMs)
      : window.setTimeout(() => setClosing(true), visibleMs);
    return () => window.clearTimeout(timer);
  }, [closing, toast.id, onRemove]);

  return <div className="error-toast" data-closing={closing}>
    <CircleX size={17} aria-hidden="true" />
    <div className="toast-content">
      <div role="alert"><strong>{toast.message}</strong>
        {toast.details && toast.details !== toast.message && <div className="toast-details">{toast.details}</div>}
      </div>
      {toast.onShowOutput && <button type="button" className="toast-output" onMouseDown={event => event.preventDefault()} onClick={toast.onShowOutput}>查看输出</button>}
      {suggestion(toast) && <div>{suggestion(toast)}</div>}
      {toast.retry && <button type="button" className="toast-output" onClick={() => { onRemove(toast.id); toast.retry?.(); }}>重新获取</button>}
    </div>
    <button type="button" className="icon-button" aria-label="关闭错误" onMouseDown={event => event.preventDefault()} onClick={() => setClosing(true)}><X size={15} /></button>
  </div>;
}

export function ErrorToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const notify = useCallback<NotifyError>((error, onShowOutput, retry) => {
    const toast = { ...asError(error), id: ++nextId.current, onShowOutput, retry };
    setToasts(previous => [toast, ...previous]);
  }, []);
  const remove = useCallback((id: number) => setToasts(previous => previous.filter(toast => toast.id !== id)), []);
  return <ErrorToastContext.Provider value={notify}>
    {children}
    {createPortal(<div className="toast-stack" role="region" aria-label="错误通知" style={{ '--toast-fade': `${fadeMs}ms` } as CSSProperties}>
      {toasts.map(toast => <ErrorToast key={toast.id} toast={toast} onRemove={remove} />)}
    </div>, document.body)}
  </ErrorToastContext.Provider>;
}
