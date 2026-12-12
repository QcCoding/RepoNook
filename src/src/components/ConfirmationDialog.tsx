import { Dialog } from './Dialog';

export interface Confirmation {
  title: string;
  description: string;
  details?: string[];
  confirmAction: string;
  onConfirm: () => void;
  backup?: () => void;
}

export function ConfirmationDialog({ request, busy, onClose }: { request: Confirmation; busy: boolean; onClose: () => void }) {
  return <Dialog title={request.title} busy={busy} onClose={onClose}>
    <div className="dialog-form">
      <p className="inline-notice" style={{ whiteSpace: 'pre-wrap' }}>{request.description}</p>
      {request.backup && <button className="primary" disabled={busy} onClick={request.backup}>保留快照并撤销（替换上次快照）</button>}
      {!!request.details?.length && <ul className="confirmation-files">{request.details.map((file) => <li key={file}>{file}</li>)}</ul>}
      <div className="dialog-actions"><button disabled={busy} onClick={onClose}>取消</button><button className="danger-button" disabled={busy} onClick={request.onConfirm}>{busy ? '正在执行…' : `确定${request.confirmAction}`}</button></div>
    </div>
  </Dialog>;
}
