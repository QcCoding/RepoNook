import { afterEach, expect, it, vi } from 'vitest';
import { SecondaryCache, remoteCacheKey } from './secondary-cache';

afterEach(() => vi.restoreAllMocks());

it('deduplicates reads, reuses fresh data, and retains old data during a failed refresh', async () => {
  const cache = new SecondaryCache<string[]>(1000, 2);
  let finish!: (value: string[]) => void;
  const read = vi.fn(() => new Promise<string[]>(resolve => { finish = resolve; }));
  const first = cache.read('repo', 'one', read);
  expect(cache.read('repo', 'one', read)).toBe(first);
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(1);
  finish(['cached']); await first;
  expect(await cache.read('repo', 'one', read)).toEqual(['cached']);
  expect(read).toHaveBeenCalledTimes(1);
  const failure = cache.read('repo', 'two', () => Promise.reject(new Error('offline')));
  expect(cache.peek('repo')).toEqual(['cached']);
  await expect(failure).rejects.toThrow('offline');
  expect(cache.peek('repo')).toEqual(['cached']);
});

it('rechecks after an invalidation during an existing read without issuing parallel duplicates', async () => {
  const cache = new SecondaryCache<number>(1000, 2);
  let finish!: (value: number) => void;
  const first = cache.read('repo', 'old', () => new Promise(resolve => { finish = resolve; }));
  const read = vi.fn(async () => 2);
  const second = cache.read('repo', 'new', read);
  const third = cache.read('repo', 'new', read);
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  finish(1); await first;
  expect(await second).toBe(2); expect(await third).toBe(2);
  expect(read).toHaveBeenCalledTimes(1);
});

it('expires snapshots and bounds cache growth while separating repositories and remote URLs', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  const cache = new SecondaryCache<number>(1000, 2);
  const read = vi.fn(async () => 1);
  await cache.read('first', '', read);
  clock.mockReturnValue(1001);
  await cache.read('first', '', read);
  expect(read).toHaveBeenCalledTimes(2);
  await cache.read('second', '', read); await cache.read('third', '', read);
  expect(cache.peek('first')).toBeUndefined();
  expect(cache.peek('second')).toBe(1);
  expect(remoteCacheKey('one', 'origin', ['url'])).not.toBe(remoteCacheKey('two', 'origin', ['url']));
  expect(remoteCacheKey('one', 'origin', ['old'])).not.toBe(remoteCacheKey('one', 'origin', ['new']));
});
