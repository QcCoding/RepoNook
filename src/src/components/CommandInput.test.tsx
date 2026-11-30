import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import userEvent from '@testing-library/user-event';
import { CommandInput } from './CommandInput';
import type { TerminalCompletionContext } from '../types';

const mocks = vi.hoisted(() => ({ terminalPaths: vi.fn(), terminalCompletions: vi.fn() }));
vi.mock('../lib/api', () => ({ api: mocks, asError: (error: unknown) => ({ message: String(error) }) }));
const context: TerminalCompletionContext = { branches: [], tags: ['v1.0'], remotes: ['origin'], scripts: [{ name: 'build:long', command: 'tsc -b && vite build --mode production' }] };
beforeEach(() => { vi.resetAllMocks(); mocks.terminalCompletions.mockResolvedValue(context); mocks.terminalPaths.mockResolvedValue([]); });
afterEach(cleanup);
function mount(cwd = 'D:/repo') {
  const onExecute = vi.fn(); const onReply = vi.fn(); const onInterrupt = vi.fn(); const onRestart = vi.fn(); const inputRef = createRef<HTMLInputElement>();
  const props = { sessionId: 'session', cwd, ready: true, running: false, ended: false, active: true, inputRef, onExecute, onReply, onInterrupt, onRestart };
  return { ...render(<CommandInput {...props} />), props, onExecute, onReply, onInterrupt, input: () => screen.getByRole('combobox', { name: '命令输入' }) as HTMLInputElement };
}

describe('command input interactions', () => {
  it('offers more than eight candidates, continues after Tab, and executes only on Enter', async () => {
    const user = userEvent.setup(); const view = mount(); await user.type(view.input(), 'git ');
    expect(within(screen.getByRole('listbox')).getAllByRole('option').length).toBeGreaterThan(20);
    await user.type(view.input(), 'dif'); await user.keyboard('{Tab}');
    expect(view.input().value).toBe('git diff ');
    expect(screen.getByRole('option', { name: /--cached/ })).toBeTruthy();
    await user.type(view.input(), '--ca'); await user.keyboard('{Tab}');
    expect(view.input().value).toBe('git diff --cached '); expect(view.onExecute).not.toHaveBeenCalled();
    await user.keyboard('{Enter}'); expect(view.onExecute).toHaveBeenCalledWith('git diff --cached ');
    expect(view.input().value).toBe('');
  });
  it('completes a token at the caret and preserves later arguments', async () => {
    const user = userEvent.setup(); const view = mount(); await user.click(view.input());
    const value = 'git diff --ca README.md';
    fireEvent.change(view.input(), { target: { value, selectionStart: 13 } });
    fireEvent.select(view.input(), { target: { selectionStart: 13, selectionEnd: 13 } });
    await user.keyboard('{Tab}');
    expect(view.input().value).toBe('git diff --cached README.md');
    expect(view.input().selectionStart).toBe('git diff --cached'.length);
  });
  it('shows full script descriptions, supports Escape and composition, and recalls multiple commands', async () => {
    const user = userEvent.setup(); const view = mount(); await user.type(view.input(), 'npm run b');
    expect(screen.getByRole('option', { name: /tsc -b && vite build --mode production/ })).toBeTruthy();
    await user.keyboard('{Escape}'); expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(view.input(), { key: 'Enter', isComposing: true }); expect(view.onExecute).not.toHaveBeenCalled();
    await user.keyboard('{Enter}'); await user.type(view.input(), 'git status'); await user.keyboard('{Enter}');
    await user.keyboard('{ArrowUp}'); expect(view.input().value).toBe('git status');
    await user.keyboard('{ArrowUp}'); expect(view.input().value).toBe('npm run b');
    await user.keyboard('{ArrowDown}'); expect(view.input().value).toBe('git status');
    await user.keyboard('{ArrowDown}'); expect(view.input().value).toBe('');
  });
  it('ignores outdated directory context and path queries after moving the caret or directory', async () => {
    let resolveContext!: (value: TerminalCompletionContext) => void;
    mocks.terminalCompletions.mockImplementationOnce(() => new Promise((resolve) => { resolveContext = resolve; }));
    const user = userEvent.setup(); const view = mount();
    view.rerender(<CommandInput {...view.props} cwd="D:/other" />);
    await waitFor(() => expect(mocks.terminalCompletions).toHaveBeenCalledTimes(2));
    await act(async () => resolveContext({ ...context, scripts: [{ name: 'bad-old', command: 'old package' }] }));
    await user.type(view.input(), 'npm run ');
    expect(screen.queryByRole('option', { name: /bad-old/ })).toBeNull();
    expect(screen.getByRole('option', { name: /build:long/ })).toBeTruthy();
    let resolvePaths!: (value: { name: string; directory: boolean }[]) => void;
    mocks.terminalPaths.mockImplementationOnce(() => new Promise((resolve) => { resolvePaths = resolve; }));
    await user.clear(view.input()); await user.type(view.input(), 'git add a');
    await waitFor(() => expect(mocks.terminalPaths).toHaveBeenCalledWith('session', 'a'));
    await user.type(view.input(), 'b');
    await act(async () => resolvePaths([{ name: 'a-old.txt', directory: false }]));
    expect(screen.queryByRole('option', { name: /a-old/ })).toBeNull();
  });
  it('sends running-process replies only from the input, including blank lines, without completion or command history', async () => {
    const user = userEvent.setup(); const view = mount();
    await user.type(view.input(), 'Read-Host'); await user.keyboard('{Enter}');
    view.rerender(<CommandInput {...view.props} ready={false} running />);
    const queries = mocks.terminalCompletions.mock.calls.length;
    expect(view.input().disabled).toBe(false);
    await user.type(view.input(), 'git '); await user.keyboard('{ArrowUp}');
    expect(view.input().value).toBe('git '); expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{Enter}'); await user.keyboard('{Enter}');
    expect(view.onReply.mock.calls).toEqual([['git '], ['']]);
    expect(view.onExecute.mock.calls).toEqual([['Read-Host']]);
    expect(mocks.terminalCompletions).toHaveBeenCalledTimes(queries);
    await user.type(view.input(), 'unfinished reply');
    view.rerender(<CommandInput {...view.props} />);
    expect(view.input().value).toBe('');
    await user.keyboard('{Escape}{ArrowUp}'); expect(view.input().value).toBe('Read-Host');
  });
  it('keeps copy and IME separate from interruption and never submits a draft via the stop button', async () => {
    const user = userEvent.setup(); const view = mount();
    expect((screen.getByRole('button', { name: '中止' }) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<CommandInput {...view.props} ready={false} running />);
    await user.type(view.input(), '中文回复');
    fireEvent.keyDown(view.input(), { key: 'Enter', isComposing: true }); expect(view.onReply).not.toHaveBeenCalled();
    view.input().setSelectionRange(0, 2);
    fireEvent.keyDown(view.input(), { key: 'c', ctrlKey: true }); expect(view.onInterrupt).not.toHaveBeenCalled();
    view.input().setSelectionRange(4, 4);
    fireEvent.keyDown(view.input(), { key: 'c', ctrlKey: true }); expect(view.onInterrupt).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: '中止' }));
    expect(view.onInterrupt).toHaveBeenCalledTimes(2); expect(view.onExecute).not.toHaveBeenCalled(); expect(view.onReply).not.toHaveBeenCalled();
    expect(view.input().value).toBe('中文回复');
  });
});
