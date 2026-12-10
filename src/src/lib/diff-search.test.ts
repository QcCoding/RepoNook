import { describe, expect, it } from 'vitest';
import { highlightSearch, matchesChangedLine, searchRanges } from './diff-search';
import { parseDiff } from './display';

describe('commit content search', () => {
  it('matches literal text, repeated matches and Unicode case folding without shifting offsets', () => {
    expect(searchRanges('İ中文 A.b a.b axb', 'a.b')).toEqual([{ start: 4, end: 7 }, { start: 8, end: 11 }]);
    expect(searchRanges('x [a]+ y', '[a]+')).toEqual([{ start: 2, end: 6 }]);
    expect(searchRanges('anything', '')).toEqual([]);
  });

  it('searches additions and deletions but excludes metadata and unchanged context', () => {
    const lines = parseDiff('diff --git a/needle b/needle\n@@ -1,2 +1,2 @@\n needle\n-NEEDLE old\n+needle new\n');
    expect(lines.filter((line) => matchesChangedLine(line, 'needle')).map((line) => line.kind)).toEqual(['remove', 'add']);
  });

  it('highlights across syntax token boundaries and restores the original spans on clear', () => {
    const spans = [{ text: 'const value', className: 'hljs-keyword' }, { text: ' = "value";', className: 'hljs-string' }];
    const highlighted = highlightSearch(spans, 'value = "value');
    expect(highlighted.filter((span) => span.className.includes('diff-search-match')).map((span) => span.text).join('')).toBe('value = "value');
    expect(highlighted.map((span) => span.text).join('')).toBe('const value = "value";');
    expect(highlighted[1].className).toContain('hljs-keyword');
    expect(highlightSearch(spans, '')).toBe(spans);
  });
});
