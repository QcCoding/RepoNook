import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Directory } from './Directory';
import { api } from '../lib/api';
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
  onHistory: vi.fn(), onCompare: vi.fn(), onIgnore: vi.fn(), onBlame: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks(); directoryChildrenCache.clear();
  vi.mocked(api.directoryChildren).mockResolvedValue([folder, entry('other.txt'), ignored]);
  vi.mocked(api.searchDirectory).mockResolvedValue({ entries: [folder, match], incomplete: false });
});
afterEach(cleanup);

describe('directory file search', () => {
  it('defaults to filename search, hides ignored entries and opens matches from collapsed folders', async () => {
    render(<Directory {...props} />);
    await screen.findByText('other.txt');
    expect(screen.queryByText('hidden.txt')).toBeNull();
    expect(api.searchDirectory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '目录搜索设置' }));
    expect(screen.getAllByRole('checkbox').every(item => !(item as HTMLInputElement).checked)).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '中文' } });
    fireEvent.click(await screen.findByText('中文.txt'));
    expect(api.searchDirectory).toHaveBeenCalledWith('repo', { query: '中文', includeIgnored: false, searchContent: false, regex: false });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: match.path }));
    expect(screen.queryByText('other.txt')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清空目录搜索' }));
    expect(screen.getByText('other.txt')).toBeTruthy();
    expect(screen.queryByText('中文.txt')).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('applies all options and keeps an invalid expression editable', async () => {
    render(<Directory {...props} />);
    await screen.findByText('other.txt');
    fireEvent.click(screen.getByRole('button', { name: '目录搜索设置' }));
    for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
    expect(screen.getByText('hidden.txt')).toBeTruthy();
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
