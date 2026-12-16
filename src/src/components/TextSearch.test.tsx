import { changeText, editorView, selectText } from '../lib/editor-test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { FileEditor } from './FileEditor';
import { DiffViewer } from './DiffViewer';
import { ShortcutsDialog } from './ShortcutsDialog';
import { ErrorToastProvider } from './ErrorToasts';
import { defaultShortcuts, readShortcuts, ShortcutContext } from '../lib/shortcuts';
import { installBrowserDefaultGuards } from '../lib/browser-defaults';

afterEach(cleanup);
const editorProps = { file: 'test.txt', original: 'Needle needle\n[needle]', label: '编辑文件内容', busy: false, hidden: false,
  autoFocus: false, onDirty: vi.fn(), onSave: vi.fn(), onSaved: vi.fn(), saveRef: null };
const openSearch = () => fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
const query = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: '查找文本' }), { target: { value } });

it('finds literal text across syntax tokens, cycles matches and returns focus without editing the file', () => {
  const { container } = render(<FileEditor {...editorProps} />);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  editor.focus(); openSearch(); query('needle');
  expect(screen.getByRole('status').textContent).toBe('1 / 3');
  expect(container.querySelectorAll('.cm-searchMatch')).toHaveLength(3);
  fireEvent.keyDown(screen.getByRole('textbox', { name: '查找文本' }), { key: 'Enter', shiftKey: true });
  expect(screen.getByRole('status').textContent).toBe('3 / 3');
  expect(editorView(editor).state.selection.main.from).toBe(15);
  fireEvent.click(screen.getByRole('button', { name: '下一个匹配' }));
  expect(screen.getByRole('status').textContent).toBe('1 / 3');
  query('[needle]');
  expect(screen.getByRole('status').textContent).toBe('1 / 1');
  query('absent');
  expect(screen.getByRole('status').textContent).toBe('无匹配');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下一个匹配' }).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole('textbox', { name: '查找文本' }), { key: 'Escape' });
  expect(screen.queryByRole('search')).toBeNull();
  expect(document.activeElement).toBe(editor);
  expect(editorView(editor).state.doc.toString()).toBe(editorProps.original);
  expect(container.querySelector('.cm-searchMatch')).toBeNull();
});

it('searches the unsaved file draft and uses the configured shortcut only for the visible document', () => {
  render(<ShortcutContext.Provider value={{ ...defaultShortcuts, find: 'Ctrl+G' }}>
    <div hidden><FileEditor {...editorProps} file="hidden.txt" /></div>
    <FileEditor {...editorProps} />
  </ShortcutContext.Provider>);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  changeText(editor, 'new draft new draft');
  openSearch(); expect(screen.queryByRole('search')).toBeNull();
  fireEvent.keyDown(editor, { key: 'g', ctrlKey: true });
  expect(screen.getAllByRole('search')).toHaveLength(1);
  query('draft'); expect(screen.getByRole('status').textContent).toBe('1 / 2');
  changeText(editor, 'draft');
  expect(screen.getByRole('status').textContent).toBe('1 / 1');
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(screen.queryByRole('search')).toBeNull();
});

it('uses the selection, wraps at EOF, navigates with F3 and undoes single and batch replacements independently', () => {
  render(<FileEditor {...editorProps} original="red Red red redwood" />);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  const view = editorView(editor);
  selectText(editor, 8, 11);
  fireEvent.keyDown(editor, { key: 'h', ctrlKey: true });
  const find = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '查找文本' });
  expect(find.value).toBe('red');
  expect(screen.getByRole('status').textContent).toBe('3 / 4');
  fireEvent.click(screen.getByRole('button', { name: '全字匹配' }));
  fireEvent.click(screen.getByRole('button', { name: '区分大小写' }));
  expect(screen.getByRole('status').textContent).toBe('2 / 2');
  fireEvent.keyDown(find, { key: 'F3' });
  expect(view.state.selection.main.from).toBe(0);
  fireEvent.keyDown(find, { key: 'F3', shiftKey: true });
  expect(view.state.selection.main.from).toBe(8);
  const replacement = screen.getByRole('textbox', { name: '替换文本' });
  fireEvent.change(replacement, { target: { value: 'blue' } });
  fireEvent.keyDown(replacement, { key: 'Enter' });
  expect(view.state.doc.toString()).toBe('red Red blue redwood');
  fireEvent.click(screen.getByRole('button', { name: '区分大小写' }));
  fireEvent.click(screen.getByRole('button', { name: '全部替换' }));
  expect(view.state.doc.toString()).toBe('blue blue blue redwood');
  fireEvent.keyDown(replacement, { key: 'Escape' });
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('red Red blue redwood');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('red Red red redwood');
  fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: true });
  expect(view.state.doc.toString()).toBe('red Red blue redwood');
});

it('finds selected multi-line text and moves between search and replacement with Tab', () => {
  render(<FileEditor {...editorProps} original={'a\nb\na\nb'} />);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  selectText(editor, 0, 3);
  fireEvent.keyDown(editor, { key: 'h', ctrlKey: true });
  const find = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '查找文本' });
  const replace = screen.getByRole('textbox', { name: '替换文本' });
  expect(find.value).toBe('a\nb');
  expect(screen.getByRole('status').textContent).toBe('1 / 2');
  fireEvent.keyDown(find, { key: 'Tab' });
  expect(document.activeElement).toBe(replace);
  fireEvent.change(replace, { target: { value: 'c\nd' } });
  fireEvent.keyDown(replace, { key: 'Enter', ctrlKey: true });
  expect(editorView(editor).state.doc.toString()).toBe('c\nd\nc\nd');
  fireEvent.keyDown(replace, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(find);
});

it('supports regex capture groups and disables invalid expressions and writes while busy', () => {
  const { rerender } = render(<FileEditor {...editorProps} original="a1 b2 c3" />);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  const view = editorView(editor);
  selectText(editor, 8);
  fireEvent.keyDown(editor, { key: 'h', ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: '正则表达式' }));
  query('(');
  expect(screen.getByRole('status').textContent).toBe('正则无效');
  const all = screen.getByRole<HTMLButtonElement>('button', { name: '全部替换' });
  expect(all.disabled).toBe(true);
  query('([a-z])([0-9])');
  expect(view.state.selection.main).toMatchObject({ from: 0, to: 2 });
  const replacement = screen.getByRole('textbox', { name: '替换文本' });
  fireEvent.change(replacement, { target: { value: '$2-$1' } });
  rerender(<FileEditor {...editorProps} original="a1 b2 c3" busy />);
  expect(all.disabled).toBe(true);
  fireEvent.keyDown(replacement, { key: 'Enter', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('a1 b2 c3');
  rerender(<FileEditor {...editorProps} original="a1 b2 c3" />);
  fireEvent.keyDown(replacement, { key: 'Enter', ctrlKey: true });
  expect(view.state.doc.toString()).toBe('1-a 2-b 3-c');
});

it('does not steal terminal or dialog shortcuts', () => {
  const { rerender } = render(<><FileEditor {...editorProps} /><div className="terminal-pane"><input aria-label="terminal" /></div></>);
  fireEvent.keyDown(screen.getByLabelText('terminal'), { key: 'f', ctrlKey: true });
  expect(screen.queryByRole('search')).toBeNull();
  rerender(<><FileEditor {...editorProps} /><div role="dialog"><input aria-label="dialog input" /></div></>);
  fireEvent.keyDown(screen.getByLabelText('dialog input'), { key: 'f', ctrlKey: true });
  expect(screen.queryByRole('search')).toBeNull();
});

it('finds unchanged folded text on both sides and navigates virtual rows', () => {
  const lines = Array.from({ length: 2000 }, (_, index) => ` row ${index + 1}\n`).join('');
  const content = '@@ -1,2001 +1,2001 @@\n' + lines + '-old\n+new\n';
  const { container } = render(<DiffViewer diff={{ path: 'large.txt', content, binary: false, truncated: false }}
    selection={{ path: 'large.txt', staged: false, commit: 'abc' }} loading={false} error="" />);
  expect(screen.queryByText('row 1500')).toBeNull();
  openSearch(); query('row 1500');
  expect(screen.getByRole('status').textContent).toBe('1 / 2');
  expect(container.querySelector<HTMLElement>('.diff-scroll')!.scrollTop).toBeGreaterThan(30000);
  expect(within(screen.getByLabelText('旧版本')).getByText('row 1500').className).toContain('text-search-current');
  fireEvent.click(screen.getByRole('button', { name: '下一个匹配' }));
  expect(within(screen.getByLabelText('新版本')).getByText('row 1500').className).toContain('text-search-current');
  expect(container.querySelectorAll('.diff-side-row').length).toBeLessThan(300);
  fireEvent.click(screen.getByRole('button', { name: '关闭查找' }));
  expect(screen.queryByText('row 1500')).toBeNull();
});

it('finds and highlights the live editable diff without losing its draft or save behavior', () => {
  const save = vi.fn();
  const { container } = render(<DiffViewer diff={{ path: 'edit.txt', content: '@@ -1 +1 @@\n-old\n+original\n', worktree: 'original', binary: false, truncated: false }}
    selection={{ path: 'edit.txt', staged: false }} loading={false} error="" onSave={save} onDirty={vi.fn()} />);
  const editor = screen.getByRole('textbox', { name: '编辑当前内容' });
  const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'draft draft' } }));
  openSearch(); query('draft');
  expect(screen.getByRole('status').textContent).toBe('1 / 2');
  expect(container.querySelectorAll('.cm-content .text-search-match')).toHaveLength(2);
  query('old');
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'old old' } }));
  expect(screen.getByRole('status').textContent).toBe('1 / 3');
  expect(container.querySelectorAll('.cm-content .text-search-match')).toHaveLength(2);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'draft draft' } }));
  query('draft');
  act(() => view.dispatch({ changes: { from: 5, to: view.state.doc.length, insert: '' } }));
  expect(screen.getByRole('status').textContent).toBe('1 / 1');
  fireEvent.click(screen.getByRole('button', { name: '关闭查找' }));
  expect(view.state.doc.toString()).toBe('draft');
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  expect(save).toHaveBeenCalledWith('edit.txt', 'original', 'draft', expect.any(Function));
});

it('saves a custom find shortcut and rejects conflicts', () => {
  const save = vi.fn();
  render(<ErrorToastProvider><ShortcutsDialog shortcuts={defaultShortcuts} onSave={save} onClose={vi.fn()} /></ErrorToastProvider>);
  const button = screen.getByRole('button', { name: '修改查找文本快捷键' });
  fireEvent.click(button); fireEvent.keyDown(button, { key: 's', ctrlKey: true });
  expect(screen.getByRole('alert').textContent).toContain('保存当前文件');
  fireEvent.keyDown(button, { key: 'g', ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: '确定' }));
  expect(readShortcuts(save.mock.calls[0][0]).find).toBe('Ctrl+G');
});

it('preserves older custom shortcuts when Ctrl+F was already assigned', () => {
  const { find: _find, ...previous } = defaultShortcuts;
  const migrated = readShortcuts({ ...previous, openRepository: 'Ctrl+F' });
  expect(migrated.openRepository).toBe('Ctrl+F');
  expect(migrated.find).toBe('Ctrl+Shift+F');
  expect(readShortcuts(migrated)).toEqual(migrated);
});

it('migrates existing Ctrl+H bindings without losing customized shortcuts', () => {
  const { replace: _replace, ...previous } = defaultShortcuts;
  const migrated = readShortcuts({ ...previous, find: 'Ctrl+H' });
  expect(migrated.find).toBe('Ctrl+H');
  expect(migrated.replace).toBe('Ctrl+Shift+H');
  expect(readShortcuts(migrated)).toEqual(migrated);
});

it('blocks browser defaults while preserving custom actions, editing and terminal input', () => {
  const uninstall = installBrowserDefaultGuards();
  try {
    for (const key of ['F5', 'F12', 'F11']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    }
    render(<FileEditor {...editorProps} />);
    openSearch(); expect(screen.getByRole('search')).toBeTruthy();
    for (const key of ['c', 'v', 'x', 'a', 'z']) {
      const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(event); expect(event.defaultPrevented).toBe(false);
    }
    const wheel = new WheelEvent('wheel', { ctrlKey: true, cancelable: true });
    window.dispatchEvent(wheel); expect(wheel.defaultPrevented).toBe(true);
  } finally { uninstall(); }
});
