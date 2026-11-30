import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

export function CollapsibleSection({ title, count, collapsed, onToggle, toggleDisabled, actions, children }: {
  title: string; count: number; collapsed: boolean; onToggle: () => void; toggleDisabled?: boolean; actions?: ReactNode; children: ReactNode;
}) {
  return <section className="collapsible-section" aria-label={title}>
    <div className="section-title"><button className="section-toggle" aria-label={`${title} ${count}`} aria-expanded={!collapsed} disabled={toggleDisabled} onClick={onToggle}>
      {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}<strong>{title}</strong><span className="count">{count}</span>
    </button>{actions}</div>
    {!collapsed && children}
  </section>;
}
