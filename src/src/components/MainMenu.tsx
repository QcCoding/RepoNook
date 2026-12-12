import { type ReactNode, useRef } from 'react';

export const menuNames = ['文件', '仓库', '视图', '帮助'] as const;
export type Menu = typeof menuNames[number];

export function MainMenu({ active, select, content }: { active: Menu | null; select: (menu: Menu | null) => void; content: Record<Menu, ReactNode> }) {
  const root = useRef<HTMLElement>(null);
  return <nav aria-label="主菜单" ref={root} onKeyDown={event => {
    const key = event.key;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Escape'].includes(key)) return;
    event.preventDefault();
    const triggers = [...root.current!.querySelectorAll<HTMLButtonElement>('.menu-trigger')];
    const index = active ? menuNames.indexOf(active) : triggers.indexOf(event.target as HTMLButtonElement);
    if (key === 'Escape') { select(null); triggers[index]?.focus(); return; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const next = (index + (key === 'ArrowLeft' ? -1 : 1) + triggers.length) % triggers.length;
      triggers[next].focus();
      if (active) select(menuNames[next]);
      return;
    }
    if (!active) select(menuNames[index]);
    requestAnimationFrame(() => {
      const items = [...(root.current?.querySelectorAll<HTMLButtonElement>('.menu-popup button:enabled') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[key === 'ArrowDown' ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1]?.focus();
    });
  }}>{menuNames.map(name => <div className="menu-container" key={name} onClick={event => event.stopPropagation()}
    onMouseEnter={() => { if (active) select(name); }}>
    <button className={`menu-trigger ${active === name ? 'active' : ''}`} onClick={() => select(active === name ? null : name)} aria-expanded={active === name}>{name}</button>
    {active === name && <div className="menu-popup">{content[name]}</div>}
  </div>)}</nav>;
}
