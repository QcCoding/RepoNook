import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { desktop } from '../lib/api';

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let active = true; let cleanup: (() => void) | undefined;
    const window = getCurrentWindow();
    const update = () => { void window.isMaximized().then((value) => { if (active) setMaximized(value); }).catch(() => {}); };
    update();
    void window.onResized(update).then((unlisten) => { if (active) cleanup = unlisten; else unlisten(); }).catch(() => {});
    return () => { active = false; cleanup?.(); };
  }, []);
  if (!desktop) return null;
  return <div className="window-controls">
    <button aria-label="最小化" title="最小化" onClick={() => { void getCurrentWindow().minimize(); }}><Minus size={14} /></button>
    <button aria-label={maximized ? '还原窗口' : '最大化'} title={maximized ? '还原窗口' : '最大化'} onClick={() => { void getCurrentWindow().toggleMaximize(); }}>{maximized ? <Copy size={12} /> : <Square size={12} />}</button>
    <button className="window-close" aria-label="关闭窗口" title="关闭窗口" onClick={() => { void getCurrentWindow().close(); }}><X size={16} /></button>
  </div>;
}
