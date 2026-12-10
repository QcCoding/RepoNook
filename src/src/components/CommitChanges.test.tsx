import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommitChanges } from './CommitChanges';
import { api } from '../lib/api';
import type { Commit, FileDiff } from '../types';

vi.mock('../lib/api', () => ({ api: { commitFiles: vi.fn(), diff: vi.fn() }, asError: (reason: Error) => reason }));
const commit: Commit = { hash: 'abc123', subject: 'change', author: 'Test', email: '', date: '', parents: [], refs: [] };
const files = [
  { path: 'src/renamed.txt', originalPath: 'old.txt', status: 'R' },
  { path: 'src/other.txt', originalPath: null, status: 'M' },
  { path: 'image.png', originalPath: null, status: 'M' },
];
const diff = (path: string, content: string): FileDiff => ({ path, content, binary: false, truncated: false });
const onOpen = vi.fn(); const onToggle = vi.fn(); const onError = vi.fn();
function Harness({ hash = commit.hash, collapsed = {} }: { hash?: string; collapsed?: Record<string, boolean> }) {
  const [query, setQuery] = useState('');
  return <CommitChanges key={hash} repositoryPath="repo" commit={{ ...commit, hash }} compact collapsed={collapsed}
    query={query} onQueryChange={setQuery} onOpen={onOpen} onToggle={onToggle} onError={onError} />;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.commitFiles).mockResolvedValue(files);
  vi.mocked(api.diff).mockImplementation(async (_repository, file) => file.path === 'src/renamed.txt'
    ? diff(file.path, '@@ -1,2 +1,2 @@\n context only\n-Needle old\n+new\n')
    : file.path === 'image.png' ? { ...diff(file.path, '+Needle'), binary: true }
    : diff(file.path, '@@ -1 +1 @@\n-other\n+different\n'));
});
afterEach(cleanup);

describe('commit changes search', () => {
  it('filters by changed content, opens renamed files, reuses reads and restores collapsed folders on clear', async () => {
    render(<Harness collapsed={{ src: true }} />);
    await screen.findByRole('tree');
    expect(api.diff).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'needle' } });
    fireEvent.click(await screen.findByTitle('old.txt → src/renamed.txt'));
    expect(screen.queryByTitle('src/other.txt')).toBeNull();
    expect(screen.queryByTitle('image.png')).toBeNull();
    expect(onOpen).toHaveBeenCalledWith({ path: 'src/renamed.txt', originalPath: 'old.txt', staged: false, commit: commit.hash });
    expect(api.diff).toHaveBeenCalledTimes(3);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'context only' } });
    expect(await screen.findByText('没有匹配的变更内容。')).toBeTruthy();
    expect(api.diff).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: '清空提交变更搜索' }));
    expect(screen.getByRole('button', { name: '文件夹 src' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTitle('image.png')).toBeTruthy();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('ignores late results after changing the query or commit', async () => {
    let resolveOld!: (value: FileDiff) => void;
    vi.mocked(api.diff).mockImplementation((_repository, file) => new Promise((resolve) => {
      if (file.commit === commit.hash && file.path === files[0].path) resolveOld = resolve;
      else resolve(diff(file.path, '@@ -0,0 +1 @@\n+fresh\n'));
    }));
    const { rerender } = render(<Harness />);
    await screen.findByRole('tree');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'needle' } });
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fresh' } });
    rerender(<Harness hash="new-commit" />);
    await screen.findByTitle('src/other.txt');
    await act(async () => resolveOld(diff(files[0].path, '@@ -0,0 +1 @@\n+needle\n')));
    expect(screen.getByTitle('src/other.txt')).toBeTruthy();
    expect(screen.queryByText('没有匹配的变更内容。')).toBeNull();
  });

  it('keeps successful matches and reports incomplete searches when a file cannot be read', async () => {
    vi.mocked(api.diff).mockImplementation(async (_repository, file) => {
      if (file.path === 'image.png') throw new Error('read failed');
      return { ...diff(file.path, '@@ -0,0 +1 @@\n+needle\n'), truncated: true };
    });
    render(<Harness />);
    await screen.findByRole('tree');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'needle' } });
    expect(await screen.findByTitle('src/other.txt')).toBeTruthy();
    expect(screen.getByText(/1 个文件读取失败/)).toBeTruthy();
    expect(screen.getByText(/部分差异过大/)).toBeTruthy();
  });
});
