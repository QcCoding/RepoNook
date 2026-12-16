import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Directory } from './Directory';
import { api } from '../lib/api';
import { LocalUpdateContext } from '../lib/local-updates';
import { directoryChildrenCache } from '../lib/secondary-cache';
import type { DirectoryEntry, DirectorySearchResult, Repository } from '../types';

vi.mock('../lib/api', () => ({ api: { directoryChildren: vi.fn(), searchDirectory: vi.fn() }, asError: (error: Error) => error }));
const entry = (path: string, extra: Partial<DirectoryEntry> = {}): DirectoryEntry => ({ path, name: path.split('/').at(-1)!, directory: false, expandable: false,
  ignored: false, tracked: false, committed: false, canCompare: false, canIgnore: true, status: '', ...extra });
const folder = entry('src', { directory: true, expandable: true });
const match = entry('src/中文.txt');
const ignored = entry('hidden.txt', { ignored: true });
const repository = { path: 'repo', files: [] } as unknown as Repository;
const onOpen = vi.fn(); const onToggle = vi.fn();
const props = { repository, revision: 0, visible: true, locked: false, collapsed: { src: true }, onToggle, onOpen,
  onOpenWith: vi.fn(), onEntryAction: vi.fn(), onHistory: vi.fn(), onCompare: vi.fn(), onIgnore: vi.fn(), onBlame: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks(); directoryChildrenCache.clear();
  vi.mocked(api.directoryChildren).mockResolvedValue([folder, entry('other.txt'), ignored]);
  vi.mocked(api.searchDirectory).mockResolvedValue({ entries: [folder, match], incomplete: false });
});
afterEach(cleanup);

describe('directory loading', () => {
  it('loads a newly expanded folder immediately even while the root is refreshing', async () => {
    const tree = (revision: number, collapsed: boolean) =>
      <LocalUpdateContext.Provider value={revision}><Directory {...props} collapsed={{ src: collapsed }} /></LocalUpdateContext.Provider>;
    const view = render(tree(0, true));
    await screen.findByText('other.txt');
    let finish!: (entries: DirectoryEntry[]) => void;
    vi.mocked(api.directoryChildren).mockImplementation(async (_, directory) => {
      if (directory === 'src') return [match];
      return new Promise(resolve => { finish = resolve; });
    });
    vi.useFakeTimers();
    try {
      await act(async () => view.rerender(tree(1, true)));
      expect(finish).toBeTypeOf('function');
      await act(async () => view.rerender(tree(1, false)));
      expect(screen.getByText('中文.txt')).toBeTruthy();
      expect(screen.getByText('other.txt')).toBeTruthy();
      expect(api.directoryChildren).toHaveBeenCalledTimes(3);
      await act(async () => finish([folder]));
      expect(screen.queryByText('other.txt')).toBeNull();
      expect(screen.getByText('中文.txt')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps expanded levels current even when there are more folders than shared cache slots', async () => {
    const folders = Array.from({ length: 151 }, (_, i) => entry(`folder-${i}`, { directory: true, expandable: true }));
    const collapsed = Object.fromEntries(folders.slice(0, 150).map(folder => [folder.path, false]));
    vi.mocked(api.directoryChildren).mockImplementation(async (_, directory) =>
      directory ? [entry(`${directory}/file.txt`)] : folders);
    const view = render(<Directory {...props} collapsed={collapsed} />);
    await waitFor(() => expect(api.directoryChildren).toHaveBeenCalledTimes(151));
    vi.mocked(api.directoryChildren).mockClear();
    await act(async () => view.rerender(<Directory {...props} collapsed={{ ...collapsed, 'folder-150': false }} />));
    expect(vi.mocked(api.directoryChildren).mock.calls).toEqual([['repo', 'folder-150']]);
  });

  it('windows wide folders and keeps the last file and folder keyboard controls usable', async () => {
    const files = Array.from({ length: 2160 }, (_, i) => entry(`src/file-${i}.ts`));
    vi.mocked(api.directoryChildren).mockImplementation(async (_, directory) => directory ? files : [folder]);
    const { container } = render(<Directory {...props} collapsed={{ src: false }} />);
    const first = await screen.findByText('file-0.ts');
    expect(first.closest('[role="treeitem"]')?.getAttribute('aria-level')).toBe('3');
    expect(container.querySelectorAll('.directory-entry').length).toBeLessThan(100);
    expect(screen.queryByText('file-2159.ts')).toBeNull();
    const scroll = container.querySelector('.directory-view')!;
    fireEvent.scroll(scroll, { target: { scrollTop: 2160 * 28 } });
    expect(screen.queryByText('file-0.ts')).toBeNull();
    fireEvent.click(screen.getByText('file-2159.ts'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: 'src/file-2159.ts' }));
    fireEvent.scroll(scroll, { target: { scrollTop: 0 } });
    fireEvent.keyDown(screen.getByText('src'), { key: 'ArrowLeft' });
    expect(onToggle).toHaveBeenCalledWith('src');
    expect(api.directoryChildren).toHaveBeenCalledTimes(2);
  });
});

describe('directory file search', () => {
  it('shows ignored folders and their children with a label by default, and hides them on request', async () => {
    const cache = entry('cache', { directory: true, expandable: true, ignored: true });
    vi.mocked(api.directoryChildren).mockImplementation(async (_, directory) =>
      directory ? [entry('cache/data.bin', { ignored: true })] : [cache, entry('notes.txt')]);
    const view = render(<Directory {...props} />);
    const row = await screen.findByText('cache');
    expect(row.nextElementSibling?.textContent).toBe('已忽略');
    expect(vi.mocked(api.directoryChildren).mock.calls).toEqual([['repo', '']]);
    fireEvent.click(row);
    expect(onToggle).toHaveBeenCalledWith('cache');
    view.rerender(<Directory {...props} collapsed={{ cache: false }} />);
    expect((await screen.findByText('data.bin')).nextElementSibling?.textContent).toBe('已忽略');
    expect(screen.getAllByText('已忽略')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '目录搜索设置' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '显示已忽略项' }));
    expect(screen.queryByText('cache')).toBeNull();
    expect(screen.queryByText('data.bin')).toBeNull();
    expect(screen.getByText('notes.txt')).toBeTruthy();
  });

  it('lists ignored entries but excludes them from recursive searches by default', async () => {
    render(<Directory {...props} />);
    await screen.findByText('other.txt');
    expect(screen.getByText('hidden.txt').nextElementSibling?.textContent).toBe('已忽略');
    expect(api.searchDirectory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '目录搜索设置' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '显示已忽略项' }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '搜索已忽略项' }).checked).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '中文' } });
    fireEvent.click(await screen.findByText('中文.txt'));
    expect(api.searchDirectory).toHaveBeenCalledWith('repo', { query: '中文', includeIgnored: false, searchContent: false, regex: false });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: match.path }));
    expect(screen.queryByText('other.txt')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清空目录搜索' }));
    expect(screen.getByText('other.txt')).toBeTruthy();
    expect(screen.getByText('hidden.txt')).toBeTruthy();
    expect(screen.queryByText('中文.txt')).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('applies all options and keeps an invalid expression editable', async () => {
    render(<Directory {...props} />);
    await screen.findByText('other.txt');
    fireEvent.click(screen.getByRole('button', { name: '目录搜索设置' }));
    for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
    expect(screen.queryByText('hidden.txt')).toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'needle.*' } });
    await screen.findByText('中文.txt');
    expect(api.searchDirectory).toHaveBeenLastCalledWith('repo', { query: 'needle.*', includeIgnored: true, searchContent: true, regex: true });
    vi.mocked(api.searchDirectory).mockRejectedValueOnce(new Error('正则表达式无效'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '[' } });
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '正则表达式无效 重试');
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('[');
    expect(screen.queryByText('中文.txt')).toBeNull();
    vi.mocked(api.searchDirectory).mockResolvedValue({ entries: [], incomplete: false });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'missing' } });
    expect(await screen.findByText('没有匹配的文件。')).toBeTruthy();
  });

  it('ignores late search responses after the query changes or clears', async () => {
    let finish!: (result: DirectorySearchResult) => void;
    vi.mocked(api.searchDirectory).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<Directory {...props} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'old' } });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new' } });
    await screen.findByText('中文.txt');
    fireEvent.click(screen.getByRole('button', { name: '清空目录搜索' }));
    await screen.findByText('other.txt');
    await act(async () => finish({ entries: [entry('old.txt')], incomplete: false }));
    expect(screen.queryByText('old.txt')).toBeNull();
    expect(screen.getByText('other.txt')).toBeTruthy();
  });
});
