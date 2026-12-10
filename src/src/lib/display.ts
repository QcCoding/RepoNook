import type { Commit, FileStatus, HistoryPage } from '../types';

export const graphColors = ['var(--brand)', 'var(--graph-cyan)', 'var(--yellow)', 'var(--green)', 'var(--red)', 'var(--graph-indigo)'];
export interface GraphSegment { from: number; to: number; half: 'top' | 'bottom'; color: number }
export interface GraphRow { lane: number; width: number; segments: GraphSegment[] }

export function buildGraph(commits: Commit[]): GraphRow[] {
  let lanes: string[] = [];
  return commits.map((commit) => {
    if (!lanes.includes(commit.hash)) lanes.push(commit.hash);
    const before = [...lanes];
    const lane = before.indexOf(commit.hash);
    const after = before.filter((hash) => hash !== commit.hash);
    let insert = lane;
    for (const parent of commit.parents) {
      if (!after.includes(parent)) after.splice(Math.min(insert++, after.length), 0, parent);
    }
    const segments: GraphSegment[] = [];
    before.forEach((hash, index) => {
      segments.push({ from: index, to: index, half: 'top', color: index });
      if (hash !== commit.hash && after.includes(hash)) segments.push({ from: index, to: after.indexOf(hash), half: 'bottom', color: index });
    });
    commit.parents.forEach((hash, index) => segments.push({ from: lane, to: after.indexOf(hash), half: 'bottom', color: lane + index }));
    lanes = after;
    return { lane, width: Math.max(1, before.length, after.length), segments };
  });
}

export interface DiffLine { kind: 'add' | 'remove' | 'context' | 'meta' | 'hunk'; oldNumber: number | null; newNumber: number | null; text: string }
export function parseDiff(content: string): DiffLine[] {
  let oldNumber = 0;
  let newNumber = 0;
  let inHunk = false;
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((text) => {
    if (text.startsWith('diff --git ') || text.startsWith('diff --cc ') || text.startsWith('diff --combined ')) inHunk = false;
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNumber = Number(hunk[1]); newNumber = Number(hunk[2]); inHunk = true;
      return { kind: 'hunk', oldNumber: null, newNumber: null, text };
    }
    if (!inHunk || text.startsWith('\\')) return { kind: 'meta', oldNumber: null, newNumber: null, text };
    if (text.startsWith('+')) return { kind: 'add', oldNumber: null, newNumber: newNumber++, text };
    if (text.startsWith('-')) return { kind: 'remove', oldNumber: oldNumber++, newNumber: null, text };
    return { kind: 'context', oldNumber: oldNumber++, newNumber: newNumber++, text };
  });
}

export interface DiffSection { path: string; lines: DiffLine[] }
export interface SplitDiffRow { kind: 'code' | 'hunk' | 'meta'; left: DiffLine | null; right: DiffLine | null; text: string; hunk: number | null }
export function splitDiffLines(lines: DiffLine[], firstHunk = 0): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let hunk = firstHunk;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.kind === 'remove' || line.kind === 'add') {
      const left: DiffLine[] = [];
      const right: DiffLine[] = [];
      const notes: string[] = [];
      while (i < lines.length && (lines[i].kind === 'remove' || lines[i].kind === 'add' || lines[i].text.startsWith('\\'))) {
        const next = lines[i++];
        if (next.kind === 'remove') left.push(next);
        else if (next.kind === 'add') right.push(next);
        else notes.push(next.text);
      }
      for (let row = 0; row < Math.max(left.length, right.length); row++) rows.push({ kind: 'code', left: left[row] ?? null, right: right[row] ?? null, text: '', hunk: null });
      notes.forEach((text) => rows.push({ kind: 'meta', left: null, right: null, text, hunk: null }));
    } else {
      i++;
      if (line.kind === 'context') rows.push({ kind: 'code', left: line, right: line, text: '', hunk: null });
      else if (line.kind === 'hunk') rows.push({ kind: 'hunk', left: null, right: null, text: line.text, hunk: hunk++ });
      else if (!/^(diff --|index |--- |\+\+\+ )/.test(line.text)) rows.push({ kind: 'meta', left: null, right: null, text: line.text, hunk: null });
    }
  }
  return rows;
}
function diffPath(value: string): string {
  const raw = value.split('\t')[0];
  if (!raw.startsWith('"')) return raw;
  const bytes: number[] = [];
  const escapes: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
  for (let i = 1; i < raw.length - 1; i++) {
    if (raw[i] === '\\') {
      const octal = raw.slice(i + 1).match(/^[0-7]{1,3}/)?.[0];
      if (octal) { bytes.push(parseInt(octal, 8)); i += octal.length; continue; }
      i++; bytes.push(...new TextEncoder().encode(escapes[raw[i]] ?? raw[i]));
    } else {
      const character = String.fromCodePoint(raw.codePointAt(i)!);
      bytes.push(...new TextEncoder().encode(character)); i += character.length - 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseDiffSections(content: string, fallback: string): DiffSection[] {
  const blocks: string[][] = [];
  for (const line of content.split('\n')) {
    if (/^diff --(?:git|cc|combined) /.test(line) || !blocks.length) blocks.push([]);
    blocks.at(-1)!.push(line);
  }
  return blocks.filter((block) => block.some(Boolean)).map((block) => {
    const lines = parseDiff(block.join('\n'));
    const metadata = lines.filter((line) => line.kind === 'meta');
    const old = metadata.find((line) => line.text.startsWith('--- '))?.text.slice(4);
    const next = metadata.find((line) => line.text.startsWith('+++ '))?.text.slice(4);
    const renamed = metadata.find((line) => line.text.startsWith('rename to '))?.text.slice(10);
    const copied = metadata.find((line) => line.text.startsWith('copy to '))?.text.slice(8);
    const header = metadata.find((line) => line.text.startsWith('diff --git '))?.text;
    const path = next && next !== '/dev/null' ? diffPath(next).replace(/^b\//, '')
      : old && old !== '/dev/null' ? diffPath(old).replace(/^a\//, '')
      : renamed || copied ? diffPath((renamed ?? copied)!)
      : header?.includes(' b/') ? header.slice(header.lastIndexOf(' b/') + 3) : fallback;
    return { path, lines };
  });
}

export interface DisplayDiffSection { path: string; rows: SplitDiffRow[] }
export interface DiffFold { from: number; to: number }
const diffContextLines = 3;

export function diffFolds(rows: SplitDiffRow[]): DiffFold[] {
  if (!rows.some((row) => row.hunk !== null)) return [];
  const folds: DiffFold[] = [];
  for (let start = 0; start < rows.length;) {
    if (rows[start].left?.kind !== 'context') { start++; continue; }
    let end = start + 1;
    while (rows[end]?.left?.kind === 'context' &&
      rows[end].left!.oldNumber === rows[end - 1].left!.oldNumber! + 1 &&
      rows[end].right!.newNumber === rows[end - 1].right!.newNumber! + 1) end++;
    if (end - start > diffContextLines * 2) {
      const from = start + (start > 0 ? diffContextLines : 0);
      const to = end - (end < rows.length ? diffContextLines : 0);
      folds.push({ from, to });
    }
    start = end;
  }
  return folds;
}

export function displayDiffSections(content: string, patch: string | undefined, fallback: string): DisplayDiffSection[] {
  let nextHunk = 0;
  const blocks = parseDiffSections(patch ?? content, fallback).map((section) => {
    const oldLines = new Map<number, number>();
    const newLines = new Map<number, number>();
    let hunk: number | null = null;
    for (const line of section.lines) {
      if (line.kind === 'hunk' || line.kind === 'context') hunk = null;
      else if (line.kind === 'remove' || line.kind === 'add') {
        if (hunk === null) hunk = nextHunk++;
        if (line.kind === 'remove' && line.oldNumber !== null) oldLines.set(line.oldNumber, hunk);
        if (line.kind === 'add' && line.newNumber !== null) newLines.set(line.newNumber, hunk);
      }
    }
    return { path: section.path, oldLines, newLines };
  });
  return parseDiffSections(content, fallback).map((section, index) => {
    const block = blocks[index]?.path === section.path ? blocks[index] : blocks.find((item) => item.path === section.path);
    const rows = splitDiffLines(section.lines).filter((row) => row.kind !== 'hunk').map((row) => ({ ...row,
      hunk: row.kind === 'code' ? (row.left?.kind === 'remove' ? block?.oldLines.get(row.left.oldNumber!) : undefined)
        ?? (row.right?.kind === 'add' ? block?.newLines.get(row.right.newNumber!) : undefined) ?? null : null,
    }));
    return { path: section.path, rows };
  });
}

export function fileName(path: string): string { return path.split(/[/\\]/).at(-1) ?? path; }
export function folderName(path: string): string {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return separator >= 0 ? path.slice(0, separator) : '';
}

export function keepLoadedHistory(previous: HistoryPage | null, next: HistoryPage): HistoryPage {
  if (!previous || !next.hasMore || previous.commits.length <= next.commits.length) return next;
  const samePrefix = next.commits.every((commit, index) => previous.commits[index]?.hash === commit.hash);
  return samePrefix ? { commits: [...next.commits, ...previous.commits.slice(next.commits.length)], hasMore: previous.hasMore } : next;
}
export function fileCode(file: FileStatus, staged: boolean): string {
  if (file.conflicted) return 'U';
  if (file.untracked) return '?';
  return (staged ? file.indexStatus : file.worktreeStatus).trim() || 'M';
}
export function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
export function changedPaths(files: FileStatus[], side?: 'indexStatus' | 'worktreeStatus'): string[] {
  const paths = new Set<string>();
  for (const file of files) {
    paths.add(file.path);
    if (file.originalPath && (!side || file[side] === 'R')) paths.add(file.originalPath);
  }
  return [...paths];
}
