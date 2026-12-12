import { expect, it } from 'vitest';
import { mergeDraft } from './conflict-blocks';

it('uses the Git ancestor section when repeated lines also match another position in the base', () => {
  const lines = (sequence: string) => sequence.split(' ').join('\n') + '\n';
  const prefix = lines('0 1 0 3 1 0'), suffix = lines('3 3 1 0 3 3');
  const sides = {
    base: lines('0 1 0 3 1 0 3 1 3 3 3 3 1 2 2 3 3 3 1 2'),
    ours: lines('0 1 0 3 1 0 0 3 3 1 0 3 3 3 1 2'),
    theirs: lines('0 1 0 3 1 0 3 1 1 3 3 1 2 2 3 3'),
  };
  const open = '<<<<<<< Updated upstream\n0\n', end = '=======\n3\n1\n1\n>>>>>>> Stashed changes\n';
  const oldBlock = lines('3 1 3 3');
  const before = prefix + oldBlock + suffix;
  const ancestorMerge = prefix + open + '||||||| base\n' + oldBlock + end + suffix;
  const result = prefix + open + end + suffix;
  const conflict = { ...sides, result, ancestorMerge, fingerprint: 'before' };
  expect(mergeDraft(conflict).text).toBe(before);
  expect(mergeDraft({ ...conflict, result: 'external change\n' + result }).text).toBe('external change\n' + before);
});
