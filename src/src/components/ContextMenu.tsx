import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';

export interface ContextAction { label: string; action?: () => void; disabled?: boolean; danger?: boolean; hint?: string; children?: ContextAction[] }
export interface ContextState { x: number; y: number; items: ContextAction[] }
export function ContextMenu({ state, onClose }: { state: ContextState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: state.x, top: state.y });
  const [submenu, setSubmenu] = useState<string | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (box) setPosition({ left: Math.max(6, Math.min(state.x, window.innerWidth - box.width - 6)), top: Math.max(6, Math.min(state.y, window.innerHeight - box.height - 6)) });
  }, [state.x, state.y]);
  useLayoutEffect(() => {
    const panel = ref.current?.querySelector<HTMLElement>('.context-submenu');
    if (!panel) return;
    panel.style.transform = '';
    const { top, bottom } = panel.getBoundingClientRect();
    const shift = Math.max(6 - top, Math.min(0, window.innerHeight - 6 - bottom));
    if (shift) panel.style.transform = `translateY(${shift}px)`;
  }, [submenu, position]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (event: Event) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const close = () => onClose();
    document.addEventListener('pointerdown', outside); window.addEventListener('resize', close); window.addEventListener('blur', close);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', close); window.removeEventListener('blur', close); previous?.focus(); };
  }, [onClose]);
  const items = (actions: ContextAction[], nested = false) => actions.map((item, i) => item.label === '-' ? <hr role="separator" key={i} /> : <div className="context-item" key={item.label} onMouseEnter={() => { if (!nested) setSubmenu(item.children && !item.disabled ? item.label : null); }}>
    <button role="menuitem" title={item.hint} disabled={item.disabled} className={item.danger ? 'danger-text' : ''} aria-haspopup={item.children ? 'menu' : undefined} aria-expanded={item.children ? submenu === item.label : undefined}
      onClick={() => { if (item.children) setSubmenu(item.label); else { onClose(); item.action?.(); } }}>
      <span>{item.label}</span>{item.children && <ChevronRight size={13} />}
    </button>{item.children && !item.disabled && submenu === item.label && <div role="menu" aria-label={item.label} className={`context-submenu ${position.left > window.innerWidth / 2 ? 'opens-left' : ''}`}>{items(item.children, true)}</div>}
  </div>);
  return createPortal(<div ref={ref} className="context-menu" role="menu" aria-label="Git 操作" style={position} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
    if (event.key === 'ArrowLeft') setSubmenu(null);
    if (event.key === 'ArrowRight' && document.activeElement?.getAttribute('aria-haspopup') === 'menu') (document.activeElement as HTMLButtonElement).click();
  }}>{items(state.items)}</div>, document.body);
}
