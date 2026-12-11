import { useState } from 'react';
import { useErrorToast } from './ErrorToasts';
import { Dialog } from './Dialog';
import { captureShortcut, defaultShortcuts, formatShortcut, shortcutActions, shortcutConflict, shortcutIds } from '../lib/shortcuts';
import type { ShortcutAction, Shortcuts } from '../lib/shortcuts';

export function ShortcutsDialog({ shortcuts, onSave, onClose }: { shortcuts: Shortcuts; onSave: (shortcuts: Shortcuts) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(shortcuts);
  const [capture, setCapture] = useState<ShortcutAction | null>(null);
  const [discard, setDiscard] = useState(false);
  const notifyError = useErrorToast();
  const close = () => {
    if (shortcutIds.some((id) => draft[id] !== shortcuts[id])) {
      setCapture(null);
      setDiscard(true);
    } else onClose();
  };
  if (discard) return <Dialog key="discard" title="放弃快捷键更改？" onClose={() => setDiscard(false)}>
    <div className="dialog-form">
      <p>当前更改尚未保存。</p>
      <div className="dialog-actions"><button onClick={() => setDiscard(false)}>取消</button><button className="danger-button" onClick={onClose}>确定放弃</button></div>
    </div>
  </Dialog>;
  return <Dialog key="shortcuts" title="快捷键" className="shortcuts-dialog" onClose={close}>
    <div className="dialog-form shortcut-form">
      <p className="muted">点击组合后按下新快捷键。支持带 Ctrl、Cmd 或 Alt 的组合及功能键。命令输入还支持方向键等单键。</p>
      <div className="shortcut-list">{shortcutIds.map((id) => <div key={id}>
        <span>{shortcutActions[id][0]}</span>
        <button type="button" aria-label={`修改${shortcutActions[id][0]}快捷键`} aria-pressed={capture === id}
          onClick={() => setCapture(id)}
          onBlur={() => setCapture(null)}
          onKeyDown={(event) => {
            if (capture !== id || event.key === 'Tab') return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') { setCapture(null); return; }
            const binding = captureShortcut(id, event.nativeEvent);
            if (!binding) return;
            const next = { ...draft, [id]: binding };
            const conflict = shortcutConflict(next, id);
            if (conflict) { notifyError(`此组合已用于「${shortcutActions[conflict][0]}」。`); return; }
            setDraft(next); setCapture(null);
          }}><kbd>{capture === id ? '按下新组合' : formatShortcut(draft[id])}</kbd></button>
      </div>)}</div>
      <div className="dialog-actions">
        <button onClick={() => { setDraft(defaultShortcuts); setCapture(null); }}>重置</button>
        <button className="primary" onClick={() => onSave(draft)}>确定</button>
      </div>
    </div>
  </Dialog>;
}
