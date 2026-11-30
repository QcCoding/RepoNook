import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import type { Repository, TerminalEvent } from '../types';

const mocks = vi.hoisted(() => ({
  startTerminal: vi.fn(), writeTerminal: vi.fn(), resizeTerminal: vi.fn(), closeTerminal: vi.fn(),
  terminalPaths: vi.fn(), terminalCompletions: vi.fn(), output: vi.fn(),
  data: undefined as ((value: string) => void) | undefined,
  key: undefined as ((event: KeyboardEvent) => boolean) | undefined,
  csi: new Map<string, (params: number[]) => boolean>(),
}));
vi.mock('../lib/api', () => ({ api: mocks, asError: (error: unknown) => ({ message: String(error) }) }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 20; options: Record<string, unknown>; loadAddon() {} focus() {} dispose() {}
  constructor(options: Record<string, unknown>) { this.options = options; }
  open(host: HTMLElement) { const area = document.createElement('textarea'); area.readOnly = !!this.options.disableStdin; host.append(area); }
  buffer = { active: { cursorX: 8, cursorY: 2 } };
  parser = { registerCsiHandler(id: { prefix?: string; final: string }, callback: (params: number[]) => boolean) { mocks.csi.set(`${id.prefix ?? ''}${id.final}`, callback); return { dispose() {} }; } };
  attachCustomKeyEventHandler(callback: (event: KeyboardEvent) => boolean) { mocks.key = callback; }
  onWriteParsed() { return { dispose() {} }; }
  write(data: Uint8Array) { mocks.output(data); } writeln() {}
  onData(callback: (data: string) => void) { mocks.data = callback; return { dispose() {} }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
import { TerminalPane } from './TerminalPane';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.data = undefined; mocks.key = undefined; mocks.csi.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  mocks.startTerminal.mockResolvedValue({ shell: 'Windows PowerShell' });
  mocks.writeTerminal.mockResolvedValue(undefined); mocks.closeTerminal.mockResolvedValue(undefined);
  mocks.resizeTerminal.mockResolvedValue(undefined); mocks.terminalPaths.mockResolvedValue([]);
  mocks.terminalCompletions.mockResolvedValue({ branches: [], tags: [], remotes: [], scripts: [] });
});
afterEach(cleanup);

async function mount() {
  const onBusy = vi.fn();
  const repository = { path: 'D:/仓库', name: '仓库' } as Repository;
  render(<TerminalPane repository={repository} active theme="dark" onBusy={onBusy} />);
  await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledOnce());
  const [, id, , , receive] = mocks.startTerminal.mock.calls[0] as [string, string, number, number, (event: TerminalEvent) => void];
  await act(async () => receive({ kind: 'ready', cwd: repository.path }));
  return { id, receive, onBusy, input: screen.getByRole('combobox', { name: '命令输入' }) as HTMLInputElement };
}

describe('terminal command transport and display', () => {
  it('still answers startup device queries after StrictMode remounts, while user controls remain disabled', async () => {
    const repository = { path: 'D:/仓库', name: '仓库' } as Repository;
    render(<StrictMode><TerminalPane repository={repository} active theme="dark" onBusy={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(2));
    const [, id, , , receive] = mocks.startTerminal.mock.calls[1] as [string, string, number, number, (event: TerminalEvent) => void];
    expect(id).not.toBe(mocks.startTerminal.mock.calls[0][1]);
    await act(async () => { mocks.csi.get('n')?.([6]); });
    expect(mocks.writeTerminal.mock.calls).toEqual([[id, '\x1b[3;9R']]);
    expect((screen.getByRole('combobox', { name: '命令输入' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '中止' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => receive({ kind: 'ready', cwd: repository.path }));
    expect((screen.getByRole('combobox', { name: '命令输入' }) as HTMLInputElement).disabled).toBe(false);
  });

  it('sends dir verbatim once from the bottom, keeping the directory header free of status text and controls', async () => {
    const view = await mount(); const user = userEvent.setup();
    const stop = screen.getByRole('button', { name: '中止' }) as HTMLButtonElement;
    expect(stop.closest('form')).toBe(view.input.closest('form')); expect(stop.disabled).toBe(true);
    const header = screen.getByLabelText('当前目录').parentElement!;
    expect(header.textContent).toBe('D:/仓库'); expect(header.querySelector('button')).toBeNull();
    expect(screen.queryByText(/Windows PowerShell|就绪|运行中/)).toBeNull();
    await user.type(view.input, 'dir'); await user.keyboard('{Enter}');
    await waitFor(() => expect(mocks.writeTerminal).toHaveBeenLastCalledWith(view.id, 'dir\r'));
    expect(mocks.writeTerminal.mock.calls).toEqual([[view.id, 'dir\r']]);
    expect(view.input.disabled).toBe(false); expect(stop.disabled).toBe(false); expect(document.activeElement).toBe(view.input);
  });

  it('never transports output-area typing, Enter, clicks, paste, drop, or Ctrl+C, whether idle or running', async () => {
    const view = await mount(); const user = userEvent.setup();
    const region = screen.getByRole('region', { name: '命令行输出 仓库' });
    const outputInput = region.querySelector('textarea')!;
    expect(outputInput.readOnly).toBe(true);
    for (const phase of ['ready', 'running']) {
      if (phase === 'running') await act(async () => view.receive({ kind: 'busy' }));
      await user.click(outputInput); await user.dblClick(outputInput);
      fireEvent.mouseDown(outputInput, { altKey: true, button: 0 });
      fireEvent.input(outputInput, { target: { value: 'dir' } });
      fireEvent.keyDown(outputInput, { key: 'Enter' });
      fireEvent.paste(outputInput, { clipboardData: { getData: () => 'dir\r' } });
      fireEvent.drop(outputInput, { dataTransfer: { getData: () => 'dir\r' } });
      // Even data shaped like an internal terminal reply has no input listener.
      await act(async () => { mocks.data?.('dir\r'); mocks.data?.('\x1b[3;9R'); });
      const copy = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true });
      expect(mocks.key?.(copy)).toBe(false); expect(copy.defaultPrevented).toBe(false);
      expect(mocks.writeTerminal).not.toHaveBeenCalled();
    }
    expect(view.input.disabled).toBe(false);
  });

  it('retains device replies from parsed output instead of forwarding user onData', async () => {
    const view = await mount();
    await act(async () => { mocks.csi.get('n')?.([6]); });
    expect(mocks.writeTerminal.mock.calls).toEqual([[view.id, '\x1b[3;9R']]);
    expect(mocks.data).toBeUndefined();
  });

  it('keeps real output and errors, sends interaction replies from the bottom and interrupts without sending the draft', async () => {
    const view = await mount(); const user = userEvent.setup();
    expect(screen.getByLabelText('当前目录').textContent).toBe('D:/仓库');
    await user.type(view.input, 'Read-Host'); await user.keyboard('{Enter}');
    await act(async () => {
      view.receive({ kind: 'busy' });
      view.receive({ kind: 'data', data: [62, 32, 82, 101, 97, 100, 45, 72, 111, 115, 116, 13, 10] });
    });
    await user.type(view.input, 'interactive reply'); await user.keyboard('{Enter}');
    await waitFor(() => expect(mocks.writeTerminal).toHaveBeenLastCalledWith(view.id, 'interactive reply\r'));
    expect(mocks.output).toHaveBeenCalledWith(new Uint8Array([62, 32, 82, 101, 97, 100, 45, 72, 111, 115, 116, 13, 10]));
    await user.type(view.input, 'unfinished reply');
    await user.click(screen.getByRole('button', { name: '中止' }));
    await waitFor(() => expect(mocks.writeTerminal).toHaveBeenLastCalledWith(view.id, '\x03'));
    expect(mocks.writeTerminal.mock.calls).toEqual([[view.id, 'Read-Host\r'], [view.id, 'interactive reply\r'], [view.id, '\x03']]);
    await act(async () => { view.receive({ kind: 'ready', cwd: 'D:/仓库/中文 目录' }); });
    expect(screen.getByLabelText('当前目录').textContent).toBe('D:/仓库/中文 目录');
    expect(view.input.disabled).toBe(false);
    expect(view.input.value).toBe(''); expect(mocks.startTerminal).toHaveBeenCalledOnce();
    expect((screen.getByRole('button', { name: '中止' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { view.receive({ kind: 'error', message: '真实错误' }); });
    expect(screen.getByRole('alert').textContent).toBe('真实错误');
  });

  it('disables submission and interruption after exit, with restart available next to the input', async () => {
    const view = await mount(); const user = userEvent.setup();
    await act(async () => view.receive({ kind: 'exit', code: 0 }));
    expect(view.input.disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: '中止' }));
    fireEvent.submit(view.input.closest('form')!); expect(mocks.writeTerminal).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '重新启动' }).closest('form')).toBe(view.input.closest('form'));
    await user.click(screen.getByRole('button', { name: '重新启动' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(2));
    expect(mocks.closeTerminal).toHaveBeenCalledWith(view.id);
  });

  it('closes a session after a write failure and unlocks the repository after closing', async () => {
    const view = await mount(); const user = userEvent.setup();
    let finishClose!: () => void;
    mocks.closeTerminal.mockImplementationOnce(() => new Promise<void>((resolve) => { finishClose = resolve; }));
    mocks.writeTerminal.mockRejectedValueOnce(new Error('write failed'));
    await user.type(view.input, 'dir'); await user.keyboard('{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('write failed');
    expect(mocks.closeTerminal).toHaveBeenCalledWith(view.id);
    expect(view.onBusy).toHaveBeenLastCalledWith('D:/仓库', view.id, true);
    await act(async () => finishClose());
    expect(view.onBusy).toHaveBeenLastCalledWith('D:/仓库', view.id, false);
    expect(view.input.disabled).toBe(true);
    expect(screen.getByRole('button', { name: '重新启动' })).toBeTruthy();
  });
});
