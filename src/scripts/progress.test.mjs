import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendProgress, shanghaiTimestamp } from './progress.mjs';

test('uses Shanghai date at UTC day boundary', () => {
  assert.equal(shanghaiTimestamp(new Date('2026-11-14T17:00:00Z')), '2026-11-15 01:00:00 +08:00');
});

test('retains ten latest states and archives overflow under original date', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reponook-progress-'));
  try {
    for (let i = 0; i < 12; i++) {
      await appendProgress(root, { title: `状态-${i}`, done: `完成-${i}` }, new Date(`2026-11-${i < 2 ? '13' : '15'}T00:${String(i).padStart(2, '0')}:00Z`));
    }
    const current = await readFile(join(root, 'docs/progress.md'), 'utf8');
    const history = await readFile(join(root, 'docs/archive/progress/2026-11-13.md'), 'utf8');
    assert.equal((current.match(/^### /gm) || []).length, 10);
    assert.equal((history.match(/^### /gm) || []).length, 2);
    assert.ok(current.indexOf('状态-11') < current.indexOf('状态-10'));
    assert.match(history, /状态-0\n/);
    assert.match(history, /状态-1\n/);
    assert.deepEqual(await readdir(join(root, 'docs/archive/progress')), ['2026-11-13.md']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('does not overwrite an unrecognized progress document', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reponook-progress-'));
  try {
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs/progress.md'), 'existing user notes');
    await assert.rejects(appendProgress(root, { title: '测试' }), /边界标记/);
    assert.equal(await readFile(join(root, 'docs/progress.md'), 'utf8'), 'existing user notes');
  } finally { await rm(root, { recursive: true, force: true }); }
});
