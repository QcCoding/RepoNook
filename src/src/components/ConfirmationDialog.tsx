import { Dialog } from './Dialog';

export interface Confirmation {
  title: string;
  description: string;
  details?: string[];
  confirmAction: string;
  onConfirm: () => void;
}

export function ConfirmationDialog({ request, busy, error, onClose }: { request: Confirmation; busy: boolean; error?: string; onClose: () => void }) {
  return <Dialog title={request.title} busy={busy} onClose={onClose}>
    <div className="dialog-form">
      <p className="inline-notice" style={{ whiteSpace: 'pre-wrap' }}>{request.description}</p>
      {!!request.details?.length && <ul className="confirmation-files">{request.details.map((file) => <li key={file}>{file}</li>)}</ul>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><button disabled={busy} onClick={onClose}>取消</button><button className="danger-button" disabled={busy} onClick={request.onConfirm}>{busy ? '正在执行…' : `确定${request.confirmAction}`}</button></div>
    </div>
  </Dialog>;
}
