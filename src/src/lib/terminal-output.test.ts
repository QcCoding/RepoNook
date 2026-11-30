import { describe, expect, it, vi } from 'vitest';
import { createTerminalOutput } from './terminal-output';

describe('read-only xterm output', () => {
  it('drops user data, including control bytes and forged device replies, while still rendering output', async () => {
    const reply = vi.fn(); const view = createTerminalOutput(reply); const userData = vi.fn(); const binary = vi.fn();
    view.onData(userData); view.onBinary(binary);
    try {
      for (const value of ['dir\r', '\x03', '\x1b[1;1R', '\x1b]10;rgb:ffff/ffff/ffff\x07']) view.input(value, true);
      await new Promise<void>((resolve) => view.write('> dir\r\n真实输出', resolve));
      expect(userData).not.toHaveBeenCalled(); expect(binary).not.toHaveBeenCalled(); expect(reply).not.toHaveBeenCalled();
      expect(view.buffer.active.getLine(0)?.translateToString(true)).toBe('> dir');
      expect(view.buffer.active.getLine(1)?.translateToString(true)).toBe('真实输出');
      expect(view.options.disableStdin).toBe(true); expect(view.options.altClickMovesCursor).toBe(false);
    } finally { view.dispose(); }
  });

  it('answers split output queries from the actual cursor, independently of user data', async () => {
    const reply = vi.fn(); const view = createTerminalOutput(reply); const userData = vi.fn(); view.onData(userData);
    try {
      view.write('\x1b[3;9H\x1b[');
      await new Promise<void>((resolve) => view.write('6n\x1b[?6n\x1b[5n\x1b[c\x1b[>c', resolve));
      expect(reply.mock.calls).toEqual([['\x1b[3;9R'], ['\x1b[?3;9R'], ['\x1b[0n'], ['\x1b[?1;2c'], ['\x1b[>0;276;0c']]);
      expect(userData).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });

  it('restores selection after mouse requests without losing mixed display modes or text', async () => {
    const reply = vi.fn(); const view = createTerminalOutput(reply);
    try {
      view.write('\x1b[?1003;7hselectable output\x1b[');
      view.write('2;1Hsecond line');
      await vi.waitFor(() => {
        expect(view.buffer.active.getLine(0)?.translateToString(true)).toBe('selectable output');
        expect(view.buffer.active.getLine(1)?.translateToString(true)).toBe('second line');
        expect(view.modes.mouseTrackingMode).toBe('none');
      });
      expect(view.modes.wraparoundMode).toBe(true); expect(reply).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });

  it('keeps control-string payloads and split UTF-8 intact while filtering mouse modes across chunks', async () => {
    const reply = vi.fn(); const view = createTerminalOutput(reply); const titles = vi.fn(); view.onTitleChange(titles);
    try {
      for (const byte of new TextEncoder().encode('\x1b]2;title [?1003h\x07\x1b]2;aborted\x1b[?1003hvisible\r\n\x1b[?1002;1h中文🙂\x1b[?1l')) view.write(new Uint8Array([byte]));
      await new Promise<void>((resolve) => view.write('', resolve));
      expect(titles.mock.calls).toEqual([['title [?1003h'], ['aborted']]);
      expect(view.buffer.active.getLine(0)?.translateToString(true)).toBe('visible');
      expect(view.buffer.active.getLine(1)?.translateToString(true)).toBe('中文🙂');
      expect(view.modes.mouseTrackingMode).toBe('none'); expect(view.modes.applicationCursorKeysMode).toBe(false);
      expect(reply).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });
});
