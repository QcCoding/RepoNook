import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DocumentViewer } from './DocumentViewer';

const read = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ api: { readFile: read }, asError: (error: Error) => error }));
afterEach(cleanup);
const props = { repositoryPath: 'repo', hidden: false, onHistory: vi.fn(), busy: false, onDirty: vi.fn(), onSave: vi.fn(), saveRef: null };

it('searches the displayed portion of a truncated read-only file', async () => {
  read.mockResolvedValue({ path: 'large.txt', content: 'needle\nother\nneedle', truncated: true, binary: false });
  const { container } = render(<DocumentViewer {...props} selection={{ path: 'large.txt', mode: 'file' }} />);
  await screen.findByText('other');
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
  fireEvent.change(screen.getByRole('textbox', { name: '查找文本' }), { target: { value: 'needle' } });
  expect(screen.getByRole('status').textContent).toBe('1 / 2');
  expect(container.querySelectorAll('.text-search-match')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '下一个匹配' }));
  expect(screen.getByRole('status').textContent).toBe('2 / 2');
});

it('opens source search from Markdown preview and retains the unsaved draft', async () => {
  read.mockResolvedValue({ path: 'readme.md', content: '# Original', truncated: false, binary: false });
  render(<DocumentViewer {...props} selection={{ path: 'readme.md', mode: 'file' }} />);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '编辑文件内容' });
  fireEvent.change(editor, { target: { value: '# Unsaved needle' } });
  fireEvent.click(screen.getByRole('button', { name: '预览' }));
  await screen.findByRole('heading', { name: 'Unsaved needle' });
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
  fireEvent.change(screen.getByRole('textbox', { name: '查找文本' }), { target: { value: 'needle' } });
  expect(screen.getByRole('status').textContent).toBe('1 / 1');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '编辑文件内容' }).value).toBe('# Unsaved needle');
});
