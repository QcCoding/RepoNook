import { diffLines } from 'diff';
import type { DiffLine } from './display';

// Reconstruct the displayed right snapshot, including its final newline. Never
// treat partial hunks as a complete file with renumbered lines.
export function rightDiffContent(lines: DiffLine[]): string | undefined {
  let result = '';
  let next = 1;
  let right = false;
  for (const line of lines) {
    if (line.kind === 'add' || line.kind === 'context') {
      if (line.newNumber !== next++) return undefined;
      result += line.text.slice(1).replace(/\r$/, '') + '\n';
      right = true;
    } else if (line.kind === 'remove') right = false;
    else if (right && line.text.startsWith('\\')) result = result.slice(0, -1);
  }
  return result;
}

export interface LineOrigin { line: number | null; modified: boolean }

// Pair replacement lines within a change block with their previous versions.
// Pure insertions have no predecessor; never borrow a neighboring line's history.
export function lineOrigins(original: string, draft: string): LineOrigin[] {
  if (original === draft) return draft.split('\n').map((_, index) => ({ line: index + 1, modified: false }));
  const changes = diffLines(original, draft, { timeout: 25 });
  if (!changes) return draft.split('\n').map(() => ({ line: null, modified: true }));
  let oldLine = 1;
  let removed: { start: number; count: number } | undefined;
  const lines: LineOrigin[] = [];
  for (const change of changes) {
    if (change.removed) { removed = { start: oldLine, count: change.count ?? 0 }; oldLine += removed.count; continue; }
    for (let index = 0; index < (change.count ?? 0); index++) lines.push(change.added
      ? { line: removed && index < removed.count ? removed.start + index : null, modified: true }
      : { line: oldLine++, modified: false });
    removed = undefined;
  }
  return lines;
}
