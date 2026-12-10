import type { CodeSpan } from './diff-presentation';
import type { DiffLine } from './display';

export function searchRanges(text: string, query: string): { start: number; end: number }[] {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  return Array.from(text.matchAll(pattern), (match) => ({ start: match.index, end: match.index + match[0].length }));
}

export function matchesChangedLine(line: DiffLine | null, query: string): boolean {
  return Boolean(query && line && (line.kind === 'add' || line.kind === 'remove') && searchRanges(line.text.slice(1), query).length);
}

// Match the complete line before splitting syntax tokens, so a match can cross token boundaries.
export function highlightSearch(spans: CodeSpan[], query: string): CodeSpan[] {
  const ranges = searchRanges(spans.map((span) => span.text).join(''), query);
  if (!ranges.length) return spans;
  const result: CodeSpan[] = [];
  let offset = 0;
  let rangeIndex = 0;
  for (const span of spans) {
    let position = offset;
    const end = offset + span.text.length;
    while (position < end) {
      while (ranges[rangeIndex] && ranges[rangeIndex].end <= position) rangeIndex++;
      const range = ranges[rangeIndex];
      const matched = range && range.start <= position;
      const next = Math.min(end, range ? matched ? range.end : range.start : end);
      result.push({ text: span.text.slice(position - offset, next - offset), className: `${span.className}${matched ? ' diff-search-match' : ''}`.trim() });
      position = next;
    }
    offset = end;
  }
  return result;
}
