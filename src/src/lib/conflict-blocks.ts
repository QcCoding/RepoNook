import { StateEffect, StateField, type ChangeDesc } from '@codemirror/state';

export interface ConflictBlock { start: number; end: number; ours: string; theirs: string }
export type ConflictSide = 'ours' | 'theirs';
type Choice = 'unresolved' | ConflictSide | 'both' | 'manual';
export interface ConflictRange { from: number; to: number; choice: Choice }

/** Offsets refer to the original draft, including its line endings. */
export function conflictBlocks(text: string, width = 7): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let start = -1, ours = '', theirs = '';
  let side: 'ours' | 'base' | 'theirs' = 'ours';
  const markers = ['<', '|', '=', '>'].map(char => char.repeat(width));
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0], at = match.index!;
    const body = line.replace(/\r?\n$/, '');
    const marker = markers.findIndex(prefix => body === prefix || body.startsWith(prefix + ' '));
    if (marker === 0) { start = at; side = 'ours'; ours = ''; theirs = ''; }
    else if (start >= 0) {
      if (marker === 1 && side === 'ours') side = 'base';
      else if (marker === 2 && side !== 'theirs') side = 'theirs';
      else if (marker === 3 && side === 'theirs') {
        blocks.push({ start, end: at + line.length, ours, theirs }); start = -1;
      } else if (side === 'ours') ours += line;
      else if (side === 'theirs') theirs += line;
    }
  }
  return blocks;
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
      const touched = edits.some(edit => edit.from < range.to && edit.to > range.from);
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
  blocks: readonly ConflictBlock[],
  original: string,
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
      if (choice === side) selected = 'unresolved';
      else if (choice === 'both') selected = side === 'ours' ? 'theirs' : 'ours';
      else if (choice !== 'unresolved') selected = 'both';
    }
    const block = blocks[position];
    const insert = selected === 'unresolved' ? original.slice(block.start, block.end)
      : selected === 'both' ? block.ours + block.theirs : block[selected];
    changes.push({ from, to, insert });
    offset += insert.length - (to - from);
    return { from: start, to: start + insert.length, choice: selected };
  });
  return { changes, ranges: next };
}
