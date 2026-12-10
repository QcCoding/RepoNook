import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { matchesShortcut, ShortcutContext } from './shortcuts';
import { searchRanges } from './diff-search';
import type { CodeSpan } from './diff-presentation';

export interface SearchSegment { id: string; text: string }
export interface TextMatch { segment: string; start: number; end: number }

export function useTextSearch(segments: SearchSegment[], identity: string, enabled = true) {
  const shortcuts = useContext(ShortcutContext);
  const host = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [request, setRequest] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const matches = useMemo(() => open && query ? segments.flatMap(({ id, text }) =>
    searchRanges(text, query).map(range => ({ segment: id, ...range }))) : [], [segments, query, open]);
  const currentIndex = matches.length ? Math.min(index, matches.length - 1) : -1;
  const current = matches[currentIndex];
  const show = () => {
    if (!open) previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true); setRequest(value => value + 1); setFocusRequest(value => value + 1);
  };
  const close = () => {
    setOpen(false);
    const target = previousFocus.current;
    if (target?.isConnected && !target.closest('[hidden]')) target.focus({ preventScroll: true });
    else host.current?.focus({ preventScroll: true });
  };
  useEffect(() => { setIndex(0); }, [identity, query]);
  useEffect(() => { if (!enabled) setOpen(false); }, [enabled]);
  useLayoutEffect(() => {
    if (open) { input.current?.focus(); input.current?.select(); }
  }, [open, focusRequest]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!enabled || !host.current || host.current.closest('[hidden]') ||
        document.querySelector('[role="dialog"]') ||
        event.target instanceof Element && event.target.closest('.terminal-pane')) return;
      if (open && event.key === 'Escape' && !event.isComposing && event.target instanceof Node && host.current.contains(event.target)) {
        event.preventDefault(); event.stopPropagation(); close(); return;
      }
      if (!matchesShortcut(event, shortcuts.find)) return;
      event.preventDefault(); event.stopPropagation();
      show();
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });
  return { host, input, open, query, current, currentIndex, count: matches.length, request, show, close,
    setQuery: (value: string) => { setQuery(value); setIndex(0); },
    navigate: (direction: number) => {
      if (matches.length) setIndex((currentIndex + direction + matches.length) % matches.length);
      setRequest(value => value + 1);
    },
  };
}

export type TextSearch = ReturnType<typeof useTextSearch>;

// Split syntax tokens at match boundaries without changing text or character widths.
export function highlightText(spans: CodeSpan[], query: string, active?: Pick<TextMatch, 'start' | 'end'>): CodeSpan[] {
  const ranges = searchRanges(spans.map(span => span.text).join(''), query);
  if (!ranges.length) return spans;
  let offset = 0; let index = 0;
  return spans.flatMap(span => {
    const result: CodeSpan[] = [];
    const end = offset + span.text.length;
    let position = offset;
    while (position < end) {
      while (ranges[index] && ranges[index].end <= position) index++;
      const range = ranges[index];
      const matched = range && range.start <= position;
      const next = Math.min(end, range ? matched ? range.end : range.start : end);
      const current = matched && active?.start === range.start && active.end === range.end;
      result.push({ text: span.text.slice(position - offset, next - offset),
        className: [span.className, matched && 'text-search-match', current && 'text-search-current'].filter(Boolean).join(' ') });
      position = next;
    }
    offset = end;
    return result;
  });
}
