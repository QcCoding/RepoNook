import { Terminal } from '@xterm/xterm';

// Mouse-reporting modes disable xterm's normal text selection even when stdin
// is disabled. Filter only those modes before rendering. Keep split sequences
// intact; injecting a reset into a partial sequence would corrupt later output.
class OutputTerminal extends Terminal {
  private state: 'text' | 'escape' | 'csi' = 'text';
  private pending: number[] = [];

  override write(data: string | Uint8Array, callback?: () => void) {
    const output: number[] = [];
    for (const byte of typeof data === 'string' ? new TextEncoder().encode(data) : data) {
      if (byte === 27) {
        output.push(...this.pending); this.pending = [byte]; this.state = 'escape';
      } else if (this.state === 'escape') {
        this.pending.push(byte);
        if (byte === 91) this.state = 'csi';
        else {
          output.push(...this.pending); this.pending = [];
          this.state = 'text';
        }
      } else if (this.state === 'csi') {
        this.pending.push(byte);
        if (byte >= 64 && byte <= 126) {
          const sequence = String.fromCharCode(...this.pending);
          if (/^\x1b\[\?[\d;]+[hl]$/.test(sequence)) {
            const modes = sequence.slice(3, -1).split(';').filter((mode) => ![9, 1000, 1002, 1003].includes(Number(mode)));
            // Keep an inert CSI when all modes are removed: its ESC may also
            // terminate an OSC/DCS string, which must not absorb following text.
            output.push(...new TextEncoder().encode(`\x1b[?${modes.length ? modes.join(';') : '0'}${sequence.at(-1)}`));
          } else output.push(...this.pending);
          this.pending = []; this.state = 'text';
        } else if (this.pending.length >= 1024 || byte === 24 || byte === 26) {
          output.push(...this.pending); this.pending = []; this.state = 'text';
        }
      } else output.push(byte);
    }
    super.write(new Uint8Array(output), callback);
  }
}

/** A display terminal: user input never shares the PTY reply channel. */
export function createTerminalOutput(reply: (data: string) => void): Terminal {
  const view = new OutputTerminal({
    fontFamily: "'Cascadia Code', Consolas, monospace", fontSize: 13, scrollback: 3000,
    disableStdin: true, altClickMovesCursor: false, cursorBlink: false, minimumContrastRatio: 4.5,
    cursorInactiveStyle: 'none', allowProposedApi: false,
    linkHandler: { activate() {} },
  });
  // Leave copy to the browser/xterm selection handler, without translating keys
  // to control characters or clearing the selection on Ctrl+C.
  view.attachCustomKeyEventHandler((event) => {
    if (event.type === 'keydown' && (event.key === 'PageUp' || event.key === 'PageDown')) {
      event.preventDefault(); view.scrollPages(event.key === 'PageUp' ? -1 : 1);
    }
    return false;
  });
  // disableStdin also suppresses xterm's internal replies. ConPTY/PSReadLine
  // require CPR; derive replies only from parsed shell output, never onData.
  view.parser.registerCsiHandler({ final: 'n' }, (params) => {
    if (params[0] === 5) reply('\x1b[0n');
    else if (params[0] === 6) reply(`\x1b[${view.buffer.active.cursorY + 1};${view.buffer.active.cursorX + 1}R`);
    return true;
  });
  view.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => {
    if (params[0] === 6) reply(`\x1b[?${view.buffer.active.cursorY + 1};${view.buffer.active.cursorX + 1}R`);
    return true;
  });
  view.parser.registerCsiHandler({ final: 'c' }, (params) => {
    if (params[0] === 0) reply('\x1b[?1;2c');
    return true;
  });
  view.parser.registerCsiHandler({ prefix: '>', final: 'c' }, (params) => {
    if (params[0] === 0) reply('\x1b[>0;276;0c');
    return true;
  });
  return view;
}
