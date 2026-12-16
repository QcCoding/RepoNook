import { changeText, editorView, selectText } from '../lib/editor-test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FileEditor } from './FileEditor';
import { DiffViewer } from './DiffViewer';
import { EditorView } from '@codemirror/view';
import { lineOrigins, rightDiffContent } from '../lib/line-history';
import { parseDiff } from '../lib/display';
import type { LineAttribution, LineHistoryEntry } from '../types';

const mocks = vi.hoisted(() => ({ annotations: vi.fn(), history: vi.fn() }));
vi.mock('../lib/api', () => ({ api: { lineAnnotations: mocks.annotations, lineHistory: mocks.history }, asError: (reason: Error) => reason }));
afterEach(() => { cleanup(); vi.useRealTimers(); });
const author = (line: number): LineAttribution => ({ line, hash: String(line).repeat(40), author: `Author ${line}`, time: 1794700800,
  summary: `Edit ${line}`, email: `${line}@example.invalid`, originalLine: line + 4, originalPath: 'previous.txt', content: `line ${line}` });
const entry = (hash = '1'.repeat(40)): LineHistoryEntry => ({ commit: { hash, author: 'Earlier author', email: 'earlier@example.invalid',
  date: '2026-11-15T00:00:00Z', parents: [], subject: 'Earlier change', refs: [] }, message: 'Earlier change\n\nDetailed explanation',
  path: 'previous.txt', originalPath: null, line: 5, side: 'right', patch: '@@ -5 +5 @@\n-before\n+after' });
const props = { file: 'file.txt', original: 'line 1\nline 2\nline 3', label: '编辑文件内容', busy: false, hidden: false, autoFocus: false,
  onDirty: vi.fn(), onSave: vi.fn(), onSaved: vi.fn(), saveRef: null };
beforeEach(() => { vi.resetAllMocks(); mocks.annotations.mockResolvedValue([author(1), author(2), author(3)]); mocks.history.mockResolvedValue({ entries: [entry()], hasMore: false, incomplete: false }); });

it('maps replacements to their previous lines and leaves pure insertions without history', () => {
  expect(lineOrigins('one\ntwo\nthree', 'new\none\nchanged\nthree')).toEqual([{ line: null, modified: true }, { line: 1, modified: false }, { line: 2, modified: true }, { line: 3, modified: false }]);
  expect(lineOrigins('one\ntwo\nthree', 'two\nthree')).toEqual([{ line: 2, modified: false }, { line: 3, modified: false }]);
});

it('reconstructs the right snapshot without borrowing left newline markers or renumbering partial hunks', () => {
  expect(rightDiffContent(parseDiff('@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n'))).toBe('new\n');
  expect(rightDiffContent(parseDiff('@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n'))).toBe('new');
  expect(rightDiffContent(parseDiff('@@ -10 +10 @@\n-old\n+new\n'))).toBeUndefined();
});

it('follows the caret rather than mouse movement, caches attribution and marks edits uncommitted', async () => {
  render(<FileEditor {...props} lineHistory={{ repository: 'repo', onOpen: vi.fn() }} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '第 1 行提交历史' }).getAttribute('title')).toContain('Author 1'));
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  fireEvent.mouseMove(editor, { clientY: 90 });
  expect(screen.getByRole('button', { name: '第 1 行提交历史' })).toBeTruthy();
  selectText(editor, 8);
  expect(screen.getByRole('button', { name: '第 2 行提交历史' }).getAttribute('title')).toContain('Author 2');
  expect(mocks.annotations).toHaveBeenCalledTimes(1);
  changeText(editor, 'inserted\nline 1\nchanged\nline 3');
  selectText(editor, 18);
  expect(screen.getByRole('button', { name: '第 3 行提交历史' }).getAttribute('title')).toContain('未提交');
  fireEvent.click(screen.getByRole('button', { name: '第 3 行提交历史' }));
  await screen.findByText('当前行有未提交修改，以下展示修改前对应行的历史。');
  expect(mocks.history).toHaveBeenCalledWith('repo', 'previous.txt', '2'.repeat(40), 6, 0);
  selectText(editor, 10);
  expect(screen.getByRole('button', { name: '第 2 行提交历史' }).getAttribute('title')).toContain('Author 1');
  expect(mocks.annotations).toHaveBeenCalledTimes(1);
});

it('shows only an info icon in the numbered gutter and lets saved uncommitted lines open their previous history', async () => {
  mocks.annotations.mockResolvedValue([{ ...author(1), hash: '0'.repeat(40), previous: { hash: 'a'.repeat(40), line: 12, path: 'before.txt' } }]);
  const { container } = render(<FileEditor {...props} lineHistory={{ repository: 'repo', onOpen: vi.fn() }} />);
  const icon = screen.getByRole('button', { name: '第 1 行提交历史' });
  await waitFor(() => expect(icon.getAttribute('title')).toContain('未提交修改'));
  expect(icon.textContent).toBe('');
  expect(icon.querySelector('.lucide-info')).toBeTruthy();
  expect(icon.closest('.cm-gutters')).toBeTruthy();
  expect(Array.from(container.querySelectorAll('.cm-lineNumbers .cm-gutterElement:not(.cm-gutterElement[style*="visibility: hidden"])'), node => node.textContent)).toEqual(['', '2', '3']);
  fireEvent.click(icon);
  await screen.findByText(/Detailed explanation/);
  expect(mocks.history).toHaveBeenCalledWith('repo', 'before.txt', 'a'.repeat(40), 12, 0);
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  fireEvent.wheel(screen.getByRole('dialog'), { deltaY: 120 });
  expect(editorView(editor).scrollDOM.scrollTop).toBe(0);
  selectText(editor, 8);
  expect(Array.from(container.querySelectorAll('.cm-lineNumbers .cm-gutterElement:not(.cm-gutterElement[style*="visibility: hidden"])'), node => node.textContent)).toEqual(['1', '', '3']);
});

it('does not attach a neighboring history to a newly inserted line', async () => {
  render(<FileEditor {...props} lineHistory={{ repository: 'repo', onOpen: vi.fn() }} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '第 1 行提交历史' }).getAttribute('title')).toContain('Author 1'));
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  changeText(editor, 'brand new\n' + props.original);
  selectText(editor, 2);
  fireEvent.click(screen.getByRole('button', { name: '第 1 行提交历史' }));
  expect(screen.getByText('当前行是新增内容，尚无对应的提交历史。')).toBeTruthy();
  expect(mocks.history).not.toHaveBeenCalled();
});

it('virtualizes large files with line numbers in the editor scroll container', () => {
  const original = Array.from({ length: 2000 }, (_, index) => 'line ' + (index + 1)).join('\n');
  render(<FileEditor {...props} original={original} />);
  const view = editorView(screen.getByRole('textbox', { name: '编辑文件内容' }));
  expect(view.state.doc.lines).toBe(2000);
  expect(view.scrollDOM.querySelector('.cm-lineNumbers')).toBeTruthy();
  expect(view.scrollDOM.querySelectorAll('.cm-line').length).toBeLessThan(200);
  expect(view.scrollDOM.querySelectorAll('.cm-gutterElement').length).toBeLessThan(200);
});

it('loads history on demand, opens an exact historical file/line and reuses loaded history', async () => {
  const onOpen = vi.fn();
  render(<FileEditor {...props} lineHistory={{ repository: 'repo', onOpen }} />);
  const summary = await screen.findByRole('button', { name: '第 1 行提交历史' });
  await waitFor(() => expect(summary.getAttribute('title')).toContain('Author 1'));
  expect(mocks.history).not.toHaveBeenCalled();
  fireEvent.click(summary);
  const dialog = await screen.findByRole('dialog', { name: '第 1 行提交历史详情' });
  await within(dialog).findByText(/Detailed explanation/);
  expect(mocks.history).toHaveBeenCalledWith('repo', 'previous.txt', '1'.repeat(40), 5, 0);
  fireEvent.click(within(dialog).getByRole('button', { name: '查看此次变更' }));
  expect(onOpen).toHaveBeenCalledWith(entry());
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(summary);
  await screen.findByText(/Detailed explanation/);
  expect(mocks.history).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('ignores an old line history response after the caret changes', async () => {
  let finish!: (value: { entries: LineHistoryEntry[]; hasMore: boolean; incomplete: boolean }) => void;
  mocks.history.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<FileEditor {...props} lineHistory={{ repository: 'repo', onOpen: vi.fn() }} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '第 1 行提交历史' }).getAttribute('title')).toContain('Author 1'));
  fireEvent.click(screen.getByRole('button', { name: '第 1 行提交历史' }));
  const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
  selectText(editor, 8);
  await act(async () => finish({ entries: [entry()], hasMore: false, incomplete: false }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: '第 2 行提交历史' }).getAttribute('title')).toContain('Author 2');
});

it('does not enable annotations for other file editors', () => {
  render(<FileEditor {...props} />);
  expect(screen.queryByRole('button', { name: /行提交历史/ })).toBeNull();
  expect(mocks.annotations).not.toHaveBeenCalled();
});

it('reveals and highlights a requested historical line in a virtualized diff', () => {
  const content = '@@ -1,1800 +1,1800 @@\n' + Array.from({ length: 1800 }, (_, i) => i === 1 ? '-before\n+after\n' : ` line ${i + 1}\n`).join('');
  const { container } = render(<DiffViewer diff={{ path: 'file.txt', content, binary: false, truncated: false }}
    selection={{ path: 'file.txt', commit: 'abc', staged: false, targetLine: 1500, targetSide: 'right' }} loading={false} error="" />);
  expect(container.querySelector('.line-history-target')?.textContent).toContain('line 1500');
  expect(container.querySelector('.diff-scroll')!.scrollTop).toBeGreaterThan(30000);
  expect(container.querySelectorAll('.diff-side-row').length).toBeLessThan(300);
});

it('shows history only on the selected right diff row, uses the displayed commit, and supports keyboard navigation', async () => {
  const onOpen = vi.fn();
  const revision = 'a'.repeat(40);
  const { container } = render(<DiffViewer diff={{ path: 'file.txt', content: '@@ -1,3 +1,3 @@\n line 1\n-before\n+line 2\n line 3\n', binary: false, truncated: false }}
    selection={{ path: 'file.txt', commit: revision, staged: false }} loading={false} error="" repositoryPath="repo" onLineHistory={onOpen} />);
  const panes = container.querySelectorAll<HTMLElement>('.diff-pane');
  fireEvent.click(within(panes[0]).getByText('before'));
  expect(screen.queryByRole('button', { name: /行提交历史/ })).toBeNull();
  fireEvent.click(within(panes[1]).getByText('line 2'));
  const icon = await screen.findByRole('button', { name: '第 2 行提交历史' });
  await waitFor(() => expect(icon.title).toContain('Author 2'));
  expect(mocks.annotations).toHaveBeenCalledWith('repo', 'file.txt', 'line 1\nline 2\nline 3\n', revision);
  expect(icon.closest('.line-number')?.textContent).toBe('');
  fireEvent.keyDown(panes[1], { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('button', { name: '第 3 行提交历史' }));
  await screen.findByText(/Detailed explanation/);
  fireEvent.click(screen.getByRole('button', { name: '查看此次变更' }));
  expect(onOpen).toHaveBeenCalledWith(entry());
  expect(mocks.annotations).toHaveBeenCalledTimes(1);
});

it('uses each review file revision including untracked stash files', async () => {
  const content = 'diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-old\n+line 1\n'
    + 'diff --git a/new.txt b/new.txt\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new line\n';
  const { container } = render(<DiffViewer diff={{ path: 'review', content, binary: false, truncated: false,
    historySource: { revision: 'stash', files: { 'new.txt': 'untracked' } } }}
    selection={{ path: 'review', staged: false }} loading={false} error="" label="提交 / 储藏" repositoryPath="repo" onLineHistory={vi.fn()} />);
  const panes = container.querySelectorAll<HTMLElement>('.diff-pane');
  fireEvent.click(within(panes[1]).getByText('line 1'));
  await waitFor(() => expect(mocks.annotations).toHaveBeenCalledWith('repo', 'file.txt', 'line 1\n', 'stash'));
  fireEvent.click(within(panes[3]).getByText('new line'));
  await waitFor(() => expect(mocks.annotations).toHaveBeenCalledWith('repo', 'new.txt', 'new line\n', 'untracked'));
  expect(screen.getAllByRole('button', { name: /行提交历史/ })).toHaveLength(1);
});

it('uses the staged right snapshot instead of different worktree contents', async () => {
  const { container } = render(<DiffViewer diff={{ path: 'file.txt', content: '@@ -1 +1 @@\n-old\n+staged\n', worktree: 'worktree\n', binary: false, truncated: false }}
    selection={{ path: 'file.txt', staged: true }} loading={false} error="" repositoryPath="repo" onLineHistory={vi.fn()} onSave={vi.fn()} onDirty={vi.fn()} />);
  fireEvent.click(within(container.querySelectorAll<HTMLElement>('.diff-pane')[1]).getByText('staged'));
  await waitFor(() => expect(mocks.annotations).toHaveBeenCalledWith('repo', 'file.txt', 'staged\n'));
});

it('replaces the editable right caret line number and follows unsaved line insertions', async () => {
  const { container } = render(<DiffViewer diff={{ path: 'file.txt', content: '@@ -1,3 +1,3 @@\n line 1\n-old\n+line 2\n line 3\n', worktree: 'line 1\nline 2\nline 3\n', binary: false, truncated: false }}
    selection={{ path: 'file.txt', staged: false }} loading={false} error="" repositoryPath="repo" onLineHistory={vi.fn()} onSave={vi.fn()} onDirty={vi.fn()} />);
  const input = screen.getByRole('textbox', { name: '编辑当前内容' });
  const view = EditorView.findFromDOM(input.closest<HTMLElement>('.cm-editor')!)!;
  fireEvent.focus(input);
  act(() => { view.dispatch({ selection: { anchor: view.state.doc.line(2).from } }); });
  const icon = await screen.findByRole('button', { name: '第 2 行提交历史' });
  await waitFor(() => expect(icon.title).toContain('Author 2'));
  expect(icon.closest('.cm-lineNumbers')).toBeTruthy();
  expect(icon.closest('.cm-gutterElement')?.textContent).toBe('');
  for (const number of [1, 3, 2]) {
    act(() => { view.dispatch({ selection: { anchor: view.state.doc.line(number).from } }); });
    const cells = Array.from(container.querySelectorAll('.cm-lineNumbers .cm-gutterElement')).filter(cell => (cell as HTMLElement).style.visibility !== 'hidden');
    expect(cells.map(cell => cell.textContent)).toEqual(['1', '2', '3', '4'].map(n => n === String(number) ? '' : n));
    expect(cells[number - 1].querySelector('button')?.getAttribute('aria-label')).toBe(`第 ${number} 行提交历史`);
  }
  act(() => { view.dispatch({ changes: { from: 0, insert: 'inserted\n' } }); });
  await waitFor(() => expect(screen.getByRole('button', { name: '第 3 行提交历史' }).title).toContain('Author 2'));
  fireEvent.click(screen.getByRole('button', { name: '第 3 行提交历史' }));
  await screen.findByText(/Detailed explanation/);
  expect(mocks.history).toHaveBeenCalledWith('repo', 'previous.txt', '2'.repeat(40), 6, 0);
  expect(container.querySelectorAll('.line-history-icon')).toHaveLength(1);
});
