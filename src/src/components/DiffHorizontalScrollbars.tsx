import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { DisplayDiffSection } from '../lib/display';

interface Props { container: RefObject<HTMLDivElement | null>; sections: DisplayDiffSection[] }

export function DiffHorizontalScrollbars({ container, sections }: Props) {
  const bars = useRef<(HTMLDivElement | null)[]>([]);
  const panes = useRef<HTMLElement[]>([]);
  const position = useRef(0);
  const [sizes, setSizes] = useState({ widths: [0, 0], available: [0, 0], gutter: 0 });
  const synchronize = () => {
    for (const element of [...panes.current, ...bars.current]) {
      if (!element) continue;
      const target = position.current * Math.max(0, element.scrollWidth - element.clientWidth);
      if (Math.abs(element.scrollLeft - target) > 1) element.scrollLeft = target;
    }
  };
  const onHorizontalScroll = (source: HTMLElement) => {
    const range = source.scrollWidth - source.clientWidth;
    // Ignore events from our own synchronization, including browser pixel rounding.
    if (range <= 0 || Math.abs(source.scrollLeft - position.current * range) <= 1) return;
    position.current = Math.max(0, Math.min(1, source.scrollLeft / range));
    synchronize();
  };
  useLayoutEffect(() => {
    const viewport = container.current;
    if (!viewport) return;
    const files = Array.from(viewport.querySelectorAll<HTMLElement>('.diff-file'));
    const measure = () => {
      const top = viewport.getBoundingClientRect().top;
      const bottom = top + viewport.clientHeight;
      let visible = files[0]; let overlap = -1;
      for (const file of files) {
        const bounds = file.getBoundingClientRect();
        const height = Math.max(0, Math.min(bottom, bounds.bottom) - Math.max(top, bounds.top));
        if (height > overlap) { visible = file; overlap = height; }
      }
      const current = Array.from(visible?.querySelectorAll<HTMLElement>('.diff-pane') ?? []);
      if (current[0] !== panes.current[0]) {
        const source = current.find((pane) => pane.scrollWidth > pane.clientWidth);
        position.current = source ? source.scrollLeft / (source.scrollWidth - source.clientWidth) : 0;
      }
      panes.current = current;
      const widths = current.map((pane) => pane.scrollWidth);
      const available = current.map((pane) => pane.clientWidth);
      const gutter = viewport.offsetWidth - viewport.clientWidth;
      setSizes((previous) => previous.gutter === gutter && widths.every((width, index) => width === previous.widths[index] && available[index] === previous.available[index])
        ? previous : { widths, available, gutter });
      synchronize();
    };
    const onScroll = (event: Event) => {
      if (event.target === viewport) measure();
      else if (panes.current.includes(event.target as HTMLElement)) onHorizontalScroll(event.target as HTMLElement);
    };
    viewport.addEventListener('scroll', onScroll, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(viewport);
    viewport.querySelectorAll('.diff-pane, .diff-pane-code, .diff-editor').forEach((element) => observer?.observe(element));
    measure();
    return () => { observer?.disconnect(); viewport.removeEventListener('scroll', onScroll, true); };
  }, [container, sections]);
  useLayoutEffect(synchronize, [sizes]);
  const overflow = sizes.widths.map((width, index) => width > sizes.available[index]);
  return <div className="diff-horizontal-scrollbars" hidden={!overflow.some(Boolean)} style={{ paddingRight: sizes.gutter }}>
    {['旧版本', '新版本'].map((label, index) => <div className="diff-horizontal-scrollbar" key={label} ref={(element) => { bars.current[index] = element; }} aria-label={`${label}横向滚动`} tabIndex={overflow[index] ? 0 : -1} onScroll={(event) => onHorizontalScroll(event.currentTarget)}>
      <div style={{ width: sizes.widths[index], height: 1 }} />
    </div>)}
  </div>;
}
