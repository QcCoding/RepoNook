import { describe, expect, it } from 'vitest';
import { buildGraph, changedPaths, diffFolds, displayDiffSections, folderName, keepLoadedHistory, parseDiff, parseDiffSections, splitDiffLines } from './display';
import type { Commit, FileStatus, HistoryPage } from '../types';

describe('unified diff', () => {
  it('separates changes across one unchanged line without changing folding boundaries', () => {
    const content = '@@ -1,5 +1,5 @@\n-old1\n-old2\n+new1\n+new2\n same\n-old4\n-old5\n+new4\n+new5\n';
    const patch = '@@ -1,2 +1,2 @@\n-old1\n-old2\n+new1\n+new2\n@@ -4,2 +4,2 @@\n-old4\n-old5\n+new4\n+new5\n';
    for (const operations of [undefined, content, patch]) {
      const rows = displayDiffSections(content, operations, 'file.txt')[0].rows;
      expect(rows.map(row => row.hunk)).toEqual([0, 0, null, 1, 1]);
      expect(diffFolds(rows)).toEqual([]);
    }
    const added = displayDiffSections('@@ -0,0 +1,3 @@\n+one\n+two\n+three\n', undefined, 'new.txt')[0].rows;
    expect(added.map(row => row.hunk)).toEqual([0, 0, 0]);
  });

  it('shows all context without patch headings while retaining independent blocks for operations', () => {
    const header = 'diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n';
    const content = header + '@@ -1,20 +1,20 @@\n' + Array.from({ length: 20 }, (_, index) => index === 3 ? '-line 4\n+first\n' : index === 16 ? '-line 17\n+second\n' : ` line ${index + 1}\n`).join('');
    const patch = header + '@@ -1,7 +1,7 @@\n line 1\n line 2\n line 3\n-line 4\n+first\n line 5\n line 6\n line 7\n@@ -14,7 +14,7 @@\n line 14\n line 15\n line 16\n-line 17\n+second\n line 18\n line 19\n line 20\n';
    const rows = displayDiffSections(content, patch, 'file.txt')[0].rows;
    expect(rows).toHaveLength(20);
    expect(rows[0].left?.text).toBe(' line 1');
    expect(rows[19].right?.newNumber).toBe(20);
    expect(rows.filter((row) => row.hunk !== null).map((row) => row.hunk)).toEqual([0, 1]);
    expect(rows.some((row) => row.kind === 'hunk' || row.text.startsWith('@@'))).toBe(false);
    const both = displayDiffSections(content + content.replaceAll('file.txt', 'other.txt'), patch + patch.replaceAll('file.txt', 'other.txt'), 'compare');
    expect(both[1].rows.filter((row) => row.hunk !== null).map((row) => row.hunk)).toEqual([2, 3]);
  });
  it('aligns replacements, pure additions and deletions while preserving hunk numbers and missing-newline notes', () => {
    const rows = splitDiffLines(parseDiff('@@ -2,3 +2,4 @@\n context\n-old1\n-old2\n+new1\n+new2\n+new3\n\\ No newline at end of file\n@@ -12 +13,0 @@\n-gone\n@@ -20,0 +21 @@\n+added\n'), 4);
    expect(rows.filter((row) => row.kind === 'hunk').map((row) => row.hunk)).toEqual([4, 5, 6]);
    const code = rows.filter((row) => row.kind === 'code');
    expect(code[1].left?.oldNumber).toBe(3); expect(code[1].right?.newNumber).toBe(3);
    expect(code[3].left).toBeNull(); expect(code[3].right?.text).toBe('+new3');
    expect(code[4].right).toBeNull(); expect(code[4].left?.text).toBe('-gone');
    expect(code[5].left).toBeNull(); expect(code[5].right?.newNumber).toBe(21);
    expect(rows.some((row) => row.text.includes('No newline'))).toBe(true);
  });
  it('groups files including renamed, deleted, binary and quoted paths without treating source lines as headers', () => {
    const content = 'diff --git a/first.txt b/first.txt\n--- a/first.txt\n+++ b/first.txt\n@@ -1 +1 @@\n-old\n+++literal\n'
      + 'diff --git a/deleted.txt b/deleted.txt\ndeleted file mode 100644\n--- a/deleted.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n'
      + 'diff --git a/old b/new name.txt\nsimilarity index 100%\nrename from old\nrename to new name.txt\n'
      + 'diff --git a/image.bin b/image.bin\nBinary files a/image.bin and b/image.bin differ\n'
      + 'diff --git "a/tab\\tname.txt" "b/tab\\tname.txt"\n--- "a/tab\\tname.txt"\n+++ "b/tab\\tname.txt"\n@@ -1 +1 @@\n-a\n+b\n';
    const files = parseDiffSections(content, 'fallback');
    expect(files.map((file) => file.path)).toEqual(['first.txt', 'deleted.txt', 'new name.txt', 'image.bin', 'tab\tname.txt']);
    expect(files[0].lines.find((line) => line.text === '+++literal')?.kind).toBe('add');
    expect(files[4].lines.find((line) => line.text === '+b')?.newNumber).toBe(1);
  });
  it('resets hunk state between files in a commit comparison', () => {
    const lines = parseDiff('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/b b/b\nnew file mode 100644\n--- /dev/null\n+++ b/b\n@@ -0,0 +1 @@\n+second\n');
    expect(lines.filter((line) => line.kind === 'add').map((line) => line.text)).toEqual(['+new', '+second']);
    expect(lines.find((line) => line.text === '--- /dev/null')?.kind).toBe('meta');
    expect(lines.find((line) => line.text === '+second')?.newNumber).toBe(1);
  });
  it('tracks both line numbers across hunks and does not confuse file-like content with metadata', () => {
    const lines = parseDiff('--- a/file\n+++ b/file\n@@ -3,2 +3,3 @@\n context\n-old\n+new\n+++literal\n@@ -10 +11 @@\n-last\n+next\n');
    expect(lines.find((line) => line.text === '-old')).toMatchObject({ oldNumber: 4, newNumber: null, kind: 'remove' });
    expect(lines.find((line) => line.text === '+++literal')).toMatchObject({ newNumber: 5, kind: 'add' });
    expect(lines.find((line) => line.text === '+next')).toMatchObject({ newNumber: 11, kind: 'add' });
  });
});

describe('history graph', () => {
  it('connects both merge parents and collapses the joined lane', () => {
    const commits = [{ hash: 'merge', parents: ['left', 'right'] }, { hash: 'left', parents: ['root'] }, { hash: 'right', parents: ['root'] }, { hash: 'root', parents: [] }] as Commit[];
    const rows = buildGraph(commits);
    expect(rows[0].segments.filter((edge) => edge.half === 'bottom')).toHaveLength(2);
    expect(rows[0].width).toBe(2);
    expect(rows[2].segments.some((edge) => edge.half === 'bottom' && edge.from !== edge.to)).toBe(true);
    expect(rows[3].width).toBe(1);
  });
});

it('includes both rename paths when unstaging, without duplicates', () => {
  expect(changedPaths([{ path: 'new name', originalPath: 'old name' }, { path: 'old name', originalPath: null }] as FileStatus[])).toEqual(['new name', 'old name']);
});

it('shows no directory label for a file in the repository root', () => {
  expect(folderName('中文文件.md')).toBe('');
  expect(folderName('src/components/file.tsx')).toBe('src/components');
});

it('keeps already loaded history pages when the refreshed first page matches', () => {
  const page = { commits: [{ hash: 'a' }], hasMore: true } as HistoryPage;
  const loaded = { commits: [{ hash: 'a' }, { hash: 'b' }], hasMore: false } as HistoryPage;
  expect(keepLoadedHistory(loaded, page).commits).toHaveLength(2);
  expect(keepLoadedHistory(loaded, page).hasMore).toBe(false);
  expect(keepLoadedHistory(loaded, { ...page, hasMore: false }).commits).toHaveLength(1);
  expect(keepLoadedHistory(loaded, { ...page, commits: [{ ...page.commits[0], hash: 'different' }] }).commits).toHaveLength(1);
});
