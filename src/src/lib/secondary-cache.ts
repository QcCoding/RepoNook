import { api } from './api';
import type { DirectoryEntry, RemoteBranch } from '../types';

interface Entry<T> { value?: T; version?: string; time: number; pending?: Promise<T>; pendingVersion?: string }

// Session-only, bounded cache. Failed reads retain the last successful snapshot.
export class SecondaryCache<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(private ttl: number, private capacity: number) {}

  peek(key: string): T | undefined { return this.entries.get(key)?.value; }
  clear() { this.entries.clear(); }

  read(key: string, version: string, load: () => Promise<T>): Promise<T> {
    let entry = this.entries.get(key);
    if (!entry) { entry = { time: 0 }; this.entries.set(key, entry); }
    this.entries.delete(key); this.entries.set(key, entry);
    if (entry.pending) {
      if (entry.pendingVersion === version) return entry.pending;
      // A newer invalidation waits for the current read, then checks once more.
      return entry.pending.catch(() => {}).then(() => this.read(key, version, load));
    }
    if (entry.value !== undefined && entry.version === version && Date.now() - entry.time < this.ttl) return Promise.resolve(entry.value);
    const current = entry;
    current.pendingVersion = version;
    current.pending = Promise.resolve().then(load).then(value => {
      current.value = value; current.version = version; current.time = Date.now();
      return value;
    }).finally(() => {
      current.pending = undefined;
      for (const [key, entry] of this.entries) {
        if (this.entries.size <= this.capacity) break;
        if (!entry.pending) this.entries.delete(key);
      }
    });
    return current.pending;
  }
}

interface DirectorySnapshot { entries: DirectoryEntry[]; children: Map<string, DirectoryEntry[]> }
export const directoryCache = new SecondaryCache<DirectorySnapshot>(30_000, 4);
export const directoryChildrenCache = new SecondaryCache<DirectoryEntry[]>(30_000, 128);
export const directoryCacheKey = (path: string, directory: string) => JSON.stringify([path, directory]);
export const remoteBranchCache = new SecondaryCache<RemoteBranch[]>(60_000, 24);
export const remoteCacheKey = (path: string, name: string, urls: string[]) => JSON.stringify([path, name, urls]);

export async function readDirectory(path: string): Promise<DirectorySnapshot> {
  const entries = await api.directory(path);
  const previous = directoryCache.peek(path);
  let same = previous?.entries.length === entries.length;
  const children = new Map<string, DirectoryEntry[]>();
  for (let index = 0; index < entries.length; index++) {
    if (index && index % 512 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const entry = entries[index];
    if (same && JSON.stringify(previous!.entries[index]) !== JSON.stringify(entry)) same = false;
    const parent = entry.path.substring(0, entry.path.lastIndexOf('/'));
    const siblings = children.get(parent);
    if (siblings) siblings.push(entry); else children.set(parent, [entry]);
  }
  return same ? previous! : { entries, children };
}
