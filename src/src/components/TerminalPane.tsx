import { useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api, asError } from '../lib/api';
import { createTerminalOutput } from '../lib/terminal-output';
import { CommandInput } from './CommandInput';
import type { Repository } from '../types';

interface Props { repository: Repository; active: boolean; theme: 'dark' | 'light'; fontSize?: number; onBusy: (path: string, id: string, busy: boolean) => void }
type Phase = 'starting' | 'ready' | 'running' | 'ended';
export function TerminalPane(props: Props) {
  const [revision, setRevision] = useState(0);
  return <TerminalSession key={revision} {...props} onRestart={() => setRevision((value) => value + 1)} />;
}

function TerminalSession({ repository, active, theme, fontSize = 13, onBusy, onRestart }: Props & { onRestart: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<() => void>(() => {});
  const input = useRef<HTMLInputElement>(null);
  const [sessionId, setSessionId] = useState('');
  const [cwd, setCwd] = useState(repository.path);
  const [status, setStatus] = useState<Phase>('starting');
  const ready = status === 'ready'; const running = status === 'running'; const ended = status === 'ended';
  const [error, setError] = useState('');
  const busyCallback = useRef(onBusy); busyCallback.current = onBusy;
  const phase = useRef<Phase>('starting');
  const initiallyFocused = useRef(false);
  const transition = (next: Phase) => { phase.current = next; setStatus(next); };
  const write = useRef<(data: string) => void>(() => {});
  useEffect(() => {
    let alive = true;
    let started = false;
    let writes = Promise.resolve();
    transition('starting');
    const id = crypto.randomUUID();
    setSessionId(id);
    const finish = () => {
      transition('ended');
      busyCallback.current(repository.path, id, false);
    };
    const fail = (message: string) => {
      if (!alive || phase.current === 'ended') return;
      phase.current = 'ended';
      setError(message);
      void api.closeTerminal(id).catch((value: unknown) => {
        if (alive) setError(`${message}\n${asError(value).message}`);
      }).finally(() => { if (alive) finish(); });
    };
    const queueWrite = (data: string) => {
      writes = writes.then(async () => {
        if (alive && phase.current !== 'ended') await api.writeTerminal(id, data);
      }).catch((value: unknown) => fail(asError(value).message));
    };
    write.current = queueWrite;
    const view = createTerminalOutput(queueWrite);
    const sizing = new FitAddon(); view.loadAddon(sizing); view.open(host.current!);
    terminal.current = view;
    busyCallback.current(repository.path, id, true);
    const resize = () => {
      if (!host.current?.clientWidth || !host.current?.clientHeight) return;
      sizing.fit();
      if (started && phase.current !== 'ended') void api.resizeTerminal(id, view.cols, view.rows).catch((value: unknown) => { if (alive && phase.current !== 'ended') setError(asError(value).message); });
    };
    const observer = new ResizeObserver(resize); observer.observe(host.current!); resize();
    fit.current = resize;
    const startup = api.startTerminal(repository.path, id, view.cols, view.rows, (event) => {
      if (!alive || phase.current === 'ended') return;
      if (event.kind === 'data') view.write(new Uint8Array(event.data));
      else if (event.kind === 'ready') { transition('ready'); setCwd(event.cwd); busyCallback.current(repository.path, id, false); }
      else if (event.kind === 'busy') { transition('running'); busyCallback.current(repository.path, id, true); }
      else if (event.kind === 'error') fail(event.message);
      else if (event.kind === 'exit') {
        finish();
        view.writeln(`\r\n[会话已结束，退出码 ${event.code}]`);
      }
    }).then(() => {
      if (!alive) return api.closeTerminal(id).catch(() => {});
      started = true; resize();
    }).catch((value: unknown) => fail(asError(value).message));
    return () => {
      alive = false; phase.current = 'ended'; observer.disconnect(); view.dispose(); terminal.current = null; fit.current = () => {};
      void Promise.all([startup, api.closeTerminal(id).catch(() => {})]).then(() => busyCallback.current(repository.path, id, false));
    };
  }, [repository.path]);
  useEffect(() => {
    if (!terminal.current) return;
    terminal.current.options.theme = theme === 'dark' ? { background: '#1e1e1e', foreground: '#d4d4d4', cursor: '#b58aff', selectionBackground: '#594273' } : { background: '#ffffff', foreground: '#34343c', cursor: '#7950ac', selectionBackground: '#d8c8ed' };
  }, [theme, repository.path]);
  useEffect(() => {
    if (terminal.current) { terminal.current.options.fontSize = fontSize; fit.current(); }
  }, [fontSize]);
  useEffect(() => { if (active) { fit.current(); input.current?.focus(); } }, [active]);
  useEffect(() => { if (ready && active && !initiallyFocused.current) { initiallyFocused.current = true; input.current?.focus(); } }, [ready, active]);
  const execute = (value: string) => {
    if (phase.current !== 'ready') return;
    transition('running');
    busyCallback.current(repository.path, sessionId, true); write.current(`${value}\r`);
  };
  const reply = (value: string) => {
    if (phase.current === 'running') write.current(`${value}\r`);
  };
  const interrupt = () => {
    if (phase.current !== 'running') return;
    write.current('\x03'); input.current?.focus();
  };
  return <div className="terminal-pane" hidden={!active}>
    <div className="terminal-status"><span className="terminal-directory ellipsis" aria-label="当前目录" title={cwd}>{cwd}</span></div>
    {error && <div className="terminal-error" role="alert">{error}</div>}
    <div className="terminal-screen" ref={host} role="region" aria-label={`命令行输出 ${repository.name}`} onPasteCapture={(event) => { event.preventDefault(); event.stopPropagation(); }} onDropCapture={(event) => { event.preventDefault(); event.stopPropagation(); }} onDragOverCapture={(event) => event.preventDefault()} onBeforeInputCapture={(event) => event.preventDefault()} />
    <CommandInput sessionId={sessionId} cwd={cwd} ready={ready} running={running} ended={ended} active={active} inputRef={input} onExecute={execute} onReply={reply} onInterrupt={interrupt} onRestart={onRestart} />
  </div>;
}
