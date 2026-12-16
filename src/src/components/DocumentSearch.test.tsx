import { changeText, editorView, selectText } from '../lib/editor-test-utils';
import { LocalUpdateContext } from '../lib/local-updates';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DocumentViewer } from './DocumentViewer';

const read = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ api: { readFile: read }, asError: (error: Error) => error }));
afterEach(cleanup);
const props = { repositoryPath: 'repo', hidden: false, onHistory: vi.fn(), busy: false, onDirty: vi.fn(), onSave: vi.fn(), saveRef: null };

it('keeps configuration diagnostics in the toolbar without a save row under the editor', async () => {
  read.mockResolvedValue({ path: 'settings.json', content: '{}', truncated: false, binary: false });
  const { container } = render(<DocumentViewer {...props} selection={{ path: 'settings.json', mode: 'file' }} />);
  const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
  changeText(editor, '{"changed":true}');
  expect(screen.getByText('JSON').closest('.document-toolbar')).toBeTruthy();
  expect(container.querySelector('.file-editor-actions')).toBeNull();
  expect(screen.queryByText('未保存')).toBeNull();
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  expect(props.onSave).toHaveBeenCalledWith('settings.json', '{}', '{"changed":true}', expect.any(Function));
});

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
  await screen.findByRole('heading', { name: 'Original' }, { timeout: 4000 });
  fireEvent.click(screen.getByRole('button', { name: '源码' }));
  const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
  changeText(editor, '# Unsaved needle');
  fireEvent.click(screen.getByRole('button', { name: '预览' }));
  await screen.findByRole('heading', { name: 'Unsaved needle' });
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
  fireEvent.change(screen.getByRole('textbox', { name: '查找文本' }), { target: { value: 'needle' } });
  expect(screen.getByRole('status').textContent).toBe('1 / 1');
  expect(editorView(editor).state.doc.toString()).toBe('# Unsaved needle');
  fireEvent.click(screen.getByRole('button', { name: '预览' }));
  await screen.findByRole('heading', { name: 'Unsaved needle' });
  fireEvent.keyDown(window, { key: 'h', ctrlKey: true });
  expect(screen.getByRole('textbox', { name: '替换文本' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('textbox', { name: '查找文本' }), { key: 'Escape' });
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(editorView(editor).state.doc.toString()).toBe('# Original');
});

it('ignores late reads from before a save, retains undo across it and resets history on external changes', async () => {
  const selection = { path: 'notes.txt', mode: 'file' } as const;
  const file = (content: string) => ({ path: selection.path, content, binary: false, truncated: false });
  read.mockResolvedValueOnce(file('start\nmiddle\nend'));
  const onSave = vi.fn((_file, _before, _after, done) => done());
  const document = (revision: number) => <LocalUpdateContext.Provider value={revision}>
    <DocumentViewer {...props} selection={selection} onSave={onSave} />
  </LocalUpdateContext.Provider>;
  const { rerender } = render(document(0));
  const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
  const view = editorView(editor);
  let finish!: (content: unknown) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  rerender(document(1));
  selectText(editor, 9);
  const type = (text: string) => act(() => view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' }));
  type('中');
  expect(view.state.selection.main.head).toBe(10);
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  await act(async () => finish(file('start\nmiddle\nend')));
  expect(view.state.doc.toString()).toBe('start\nmid中dle\nend');
  type('文');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('start\nmid中dle\nend');
  expect(view.state.selection.main.head).toBe(10);
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('start\nmiddle\nend');
  expect(view.state.selection.main.head).toBe(9);
  fireEvent.keyDown(editor, { key: 'y', ctrlKey: true });
  read.mockResolvedValueOnce(file('external'));
  rerender(document(2));
  await screen.findByText('external');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  fireEvent.keyDown(editor, { key: 'y', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('external');
  type('!');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('external');
  expect(onSave).toHaveBeenCalledTimes(1);
});
