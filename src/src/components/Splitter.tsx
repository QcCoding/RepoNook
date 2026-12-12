import { useRef } from 'react';

interface Props { label: string; value: number; min: number; max: number; reverse?: boolean; vertical?: boolean; onChange: (value: number) => void }
export function Splitter({ label, value, min, max, reverse = false, vertical = false, onChange }: Props) {
  const start = useRef({ pointer: 0, value: 0 });
  return <div className={`splitter ${vertical ? 'horizontal' : ''}`} role="separator" aria-label={label} aria-orientation={vertical ? 'horizontal' : 'vertical'} tabIndex={0} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)}
    title={label + ' · 双击恢复默认尺寸'}
    onDoubleClick={() => onChange(vertical ? 240 : reverse ? 360 : 232)}
    onPointerDown={(event) => {
      start.current = { pointer: vertical ? event.clientY : event.clientX, value };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    }}
    onPointerMove={(event) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const delta = ((vertical ? event.clientY : event.clientX) - start.current.pointer) * (reverse ? -1 : 1);
      onChange(Math.min(max, Math.max(min, start.current.value + delta)));
    }}
    onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onKeyDown={(event) => {
      const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (direction) { event.preventDefault(); onChange(Math.min(max, Math.max(min, value + direction * 10 * (reverse ? -1 : 1)))); }
    }} />;
}
