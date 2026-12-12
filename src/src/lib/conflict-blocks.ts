import { StateEffect, StateField, type ChangeDesc } from '@codemirror/state';
import { diffArrays } from 'diff';
import type { ConflictFile } from '../types';

interface ConflictBlock { start: number; end: number; ours: string; theirs: string; base?: string }
export type ConflictSide = 'ours' | 'theirs';
type Choice = 'base' | ConflictSide | 'both' | 'manual';
export interface ConflictRange { from: number; to: number; choice: Choice }

/** Offsets refer to the original draft, including its line endings. */
export function conflictBlocks(text: string, width = 7): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let start = -1, ours = '', theirs = '', base: string | undefined;
  let side: 'ours' | 'base' | 'theirs' = 'ours';
  const markers = ['<', '|', '=', '>'].map(char => char.repeat(width));
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0], at = match.index!;
    const body = line.replace(/\r?\n$/, '');
    const marker = markers.findIndex(prefix => body === prefix || body.startsWith(prefix + ' '));
    if (marker === 0) { start = at; side = 'ours'; ours = ''; theirs = ''; base = undefined; }
    else if (start >= 0) {
      if (marker === 1 && side === 'ours') { side = 'base'; base = ''; }
      else if (marker === 2 && side !== 'theirs') side = 'theirs';
      else if (marker === 3 && side === 'theirs') {
        blocks.push({ start, end: at + line.length, ours, theirs, base }); start = -1;
      } else if (side === 'ours') ours += line;
      else if (side === 'theirs') theirs += line;
      else base += line;
    }
  }
  return blocks;
}

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const lineBody = (line: string) => line.replace(/\r?\n$/, '');

// Two-way markers omit the ancestor. Align the current-side projection with
// index stage 1, keeping the working tree's already-merged context verbatim.
function ancestorSections(blocks: ConflictBlock[], context: string[], ancestor: string) {
  const base = linesOf(ancestor);
  const projected: string[] = [];
  const append = (text: string) => { for (const line of linesOf(text)) projected.push(lineBody(line)); };
  const spans = blocks.map((block, index) => {
    append(context[index]);
    const start = projected.length;
    append(block.ours);
    return { start, end: projected.length };
  });
  append(context[blocks.length]);
  // Lines unique to one version cannot anchor a match. Excluding them keeps
  // wholly rewritten regions inexpensive to align.
  const oldLines = base.map(lineBody);
  const baseText = new Set(oldLines), projectedText = new Set(projected);
  const indicesIn = (lines: string[], other: Set<string>) => lines.flatMap((line, i) => other.has(line) ? [i] : []);
  const oldIndices = indicesIn(oldLines, projectedText), newIndices = indicesIn(projected, baseText);
  const changes = diffArrays(oldIndices, newIndices, { comparator: (a, b) => oldLines[a] === projected[b] });
  const anchors: { current: number; base: number }[] = [{ current: -1, base: -1 }];
  let oldIndex = 0, newIndex = 0;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      for (let i = 0; i < change.count; i++) anchors.push({ current: newIndices[newIndex + i], base: oldIndices[oldIndex + i] });
    }
    if (!change.added) oldIndex += change.count;
    if (!change.removed) newIndex += change.count;
  }
  anchors.push({ current: projected.length, base: base.length });
  let cursor = 1, consumed = 0;
  return spans.map(({ start, end }) => {
    while (anchors[cursor].current < start) cursor++;
    const from = Math.max(consumed, anchors[cursor - 1].base + 1);
    while (anchors[cursor].current < end) cursor++;
    consumed = anchors[cursor].base;
    return base.slice(from, consumed).join('');
  });
}

function splitMerge(text: string, width?: number) {
  const parsed = conflictBlocks(text, width);
  const context = [...parsed.map((block, i) => text.slice(parsed[i - 1]?.end ?? 0, block.start)),
    text.slice(parsed.at(-1)?.end ?? 0)];
  return { parsed, context };
}

function sourceProjection(merge: ReturnType<typeof splitMerge>, side: ConflictSide) {
  return merge.parsed.map((block, i) => merge.context[i] + block[side]).join('') + merge.context.at(-1);
}

export function mergeDraft(conflict: ConflictFile) {
  let original = conflict.result ?? '';
  const ancestor = conflict.base;
  const crlf = original.includes('\r\n') && !/(?:^|[^\r])\n/.test(original);
  let working = splitMerge(original, conflict.markerSize);
  if (conflict.ancestorMerge && working.parsed.some(block => block.base === undefined)) {
    let reference = conflict.ancestorMerge;
    if (crlf) reference = reference.replace(/\r?\n/g, '\r\n');
    else if (!original.includes('\r\n')) reference = reference.replaceAll('\r\n', '\n');
    const canonical = splitMerge(reference, conflict.markerSize);
    if (canonical.parsed.length && (['ours', 'theirs'] as const).every(side =>
      sourceProjection(working, side) === sourceProjection(canonical, side))) {
      working = canonical;
      original = reference;
    } else {
      // A partially edited working file may contain only some of Git's blocks.
      // Reuse unambiguous ancestor sections while retaining all outside edits.
      const key = (block: ConflictBlock) => block.ours + '\0' + block.theirs;
      const known = new Map<string, string | undefined>();
      for (const block of canonical.parsed) {
        const pair = key(block);
        known.set(pair, known.has(pair) && known.get(pair) !== block.base ? undefined : block.base);
      }
      for (const block of working.parsed) block.base ??= known.get(key(block));
    }
  }
  const { parsed, context } = working;
  const sections = ancestor && parsed.some(block => block.base === undefined)
    ? ancestorSections(parsed, context, ancestor) : [];
  const blocks = parsed.map((block, i) => {
    const newline = original[original.indexOf('\n', block.start) - 1] === '\r' ? '\r\n' : '\n';
    // Git inserts a newline to put the next marker on its own line, even
    // when the corresponding index blob has no final newline.
    const fileEnding = (section: string, version: string | null) => {
      if (block.end !== original.length || !section.endsWith('\n') || version == null || version.endsWith('\n')) return section;
      const trimmed = section.replace(/\r?\n$/, '');
      return version.replaceAll('\r\n', '\n').endsWith(trimmed.replaceAll('\r\n', '\n')) ? trimmed : section;
    };
    const section = sections[i] ?? '';
    let base = block.base ?? (crlf ? section.replace(/\r?\n/g, '\r\n') : section);
    if (base && !base.endsWith('\n') && block.end < original.length) base += newline;
    return { ...block, base: fileEnding(base, ancestor), ours: fileEnding(block.ours, conflict.ours),
      theirs: fileEnding(block.theirs, conflict.theirs), newline };
  });
  let text = '';
  const ranges = blocks.map((block, i): ConflictRange => {
    text += context[i];
    const from = text.length;
    text += block.base;
    return { from, to: text.length, choice: 'base' };
  });
  return { blocks, context, text: text + context[blocks.length], ranges };
}

export const setConflictRanges = StateEffect.define<readonly ConflictRange[]>();

export const conflictRanges = StateField.define<readonly ConflictRange[]>({
  create: () => [],
  update(ranges, transaction) {
    let specified: readonly ConflictRange[] | undefined;
    for (const effect of transaction.effects) {
      if (effect.is(setConflictRanges)) specified = effect.value;
    }
    if (specified) return specified;
    if (!transaction.docChanged) return ranges;
    const edits: { from: number; to: number }[] = [];
    transaction.changes.iterChangedRanges((from, to) => edits.push({ from, to }));
    return ranges.map(range => {
      const touched = edits.some(edit => edit.from === edit.to
        ? edit.from >= range.from && (edit.from < range.to || edit.from === range.from ||
          (edit.from === range.to && range.to === transaction.startState.doc.length))
        : edit.from < range.to && edit.to > range.from);
      return {
        ...mapRange(range, transaction.changes),
        choice: touched ? 'manual' : range.choice,
      };
    });
  },
});

function mapRange(range: ConflictRange, changes: ChangeDesc): ConflictRange {
  const from = changes.mapPos(range.from, 1);
  return { ...range, from, to: Math.max(from, changes.mapPos(range.to, -1)) };
}

export function chooseConflictSide(
  blocks: readonly (ConflictBlock & { base: string; newline: string })[],
  ranges: readonly ConflictRange[],
  side: ConflictSide,
  index?: number,
) {
  let offset = 0;
  const changes: { from: number; to: number; insert: string }[] = [];
  const next = ranges.map((range, position): ConflictRange => {
    const { from, to, choice } = range;
    const start = from + offset;
    if (choice === 'manual' || (index !== undefined && index !== position)) {
      return { ...range, from: start, to: to + offset };
    }
    let selected: Choice = side;
    if (index !== undefined) {
      if (choice === side) selected = 'base';
      else if (choice === 'both') selected = side === 'ours' ? 'theirs' : 'ours';
      else if (choice !== 'base') selected = 'both';
    }
    const block = blocks[position];
    const separator = block.ours && block.theirs && !block.ours.endsWith('\n') ? block.newline : '';
    const insert = selected === 'both' ? block.ours + separator + block.theirs : block[selected];
    changes.push({ from, to, insert });
    offset += insert.length - (to - from);
    return { from: start, to: start + insert.length, choice: selected };
  });
  return { changes, ranges: next };
}
