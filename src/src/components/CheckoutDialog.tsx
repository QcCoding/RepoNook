import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { CheckoutOutcome, CheckoutStrategy } from '../types';
import { Dialog } from './Dialog';

export function CheckoutDialog({ name, preview, busy, error, onClose, onConfirm }: {
  name: string; preview: Extract<CheckoutOutcome, { kind: 'confirm' }>; busy: boolean; error?: string;
  onClose: () => void; onConfirm: (strategy: CheckoutStrategy) => void;
}) {
  const [strategy, setStrategy] = useState<CheckoutStrategy>('carry');
  return <Dialog title={`签出 '${name}'`} busy={busy} onClose={onClose}>
    <form className="dialog-form" onSubmit={(event) => { event.preventDefault(); if (!busy) onConfirm(strategy); }}>
      <p>有 {preview.files.length} 个文件尚未提交。</p>
      <fieldset className="checkout-options" disabled={busy}>
        <label><input type="radio" name="checkout-strategy" checked={strategy === 'carry'} onChange={() => setStrategy('carry')} /><span><strong>将更改带入 '{name}'</strong><small>签出后，在目标分支继续处理本地更改。</small></span></label>
        {!!preview.overlaps.length && <details className="checkout-overlaps" open><summary><TriangleAlert size={14} />{preview.overlaps.length} 个文件可能发生冲突</summary>
          <ul>{preview.overlaps.map((path) => <li key={path}>{path}</li>)}</ul>
        </details>}
        <label><input type="radio" name="checkout-strategy" checked={strategy === 'stash'} onChange={() => setStrategy('stash')} /><span><strong>储藏更改</strong><small>签出前储藏更改，之后可从储藏列表重新应用。</small></span></label>
        <label><input type="radio" name="checkout-strategy" checked={strategy === 'discard'} onChange={() => setStrategy('discard')} /><span><strong>放弃更改（强制签出）</strong><small>签出后丢弃未提交的更改，包括未跟踪文件。</small></span></label>
      </fieldset>
      {error && <p className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="submit" className={strategy === 'discard' ? 'danger-button' : 'primary'} disabled={busy}>确定签出</button><button type="button" onClick={onClose} disabled={busy}>取消</button></div>
    </form>
  </Dialog>;
}
