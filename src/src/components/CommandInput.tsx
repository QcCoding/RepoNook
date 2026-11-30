import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { CornerDownLeft, RefreshCw, Square } from 'lucide-react';
import { api, asError } from '../lib/api';
import { commandSuggestions, pathToken } from '../lib/command-suggestions';
import type { CommandSuggestion } from '../lib/command-suggestions';
import type { PathCompletion, TerminalCompletionContext } from '../types';
import { matchesShortcut, ShortcutContext } from '../lib/shortcuts';

interface Props {
  sessionId: string; cwd: string; ready: boolean; running: boolean; ended: boolean; active: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onExecute: (command: string) => void; onReply: (reply: string) => void;
  onInterrupt: () => void; onRestart: () => void;
}
const emptyContext: TerminalCompletionContext = { branches: [], tags: [], remotes: [], scripts: [] };

export function CommandInput({ sessionId, cwd, ready, running, ended, active, inputRef, onExecute, onReply, onInterrupt, onRestart }: Props) {
  const shortcuts = useContext(ShortcutContext);
  const id = useId(); const list = useRef<HTMLDivElement>(null); const ghostView = useRef<HTMLDivElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [command, setCommand] = useState(''); const [caret, setCaret] = useState(0);
  const [history, setHistory] = useState<string[]>([]); const [historyIndex, setHistoryIndex] = useState(-1);
  const draft = useRef(''); const [context, setContext] = useState(emptyContext);
  const [paths, setPaths] = useState<PathCompletion[]>([]); const [contextError, setContextError] = useState('');
  const [selected, setSelected] = useState(0); const [dismissed, setDismissed] = useState(false); const [forced, setForced] = useState(false);
  // Replies belong to the running process. Never carry an unfinished reply into
  // the next shell prompt, where Enter would otherwise execute it as a command.
  useLayoutEffect(() => {
    setCommand(''); setCaret(0); setHistoryIndex(-1); draft.current = '';
    setSelected(0); setDismissed(false); setForced(false); pendingCaret.current = null;
  }, [ready, running, ended]);
  useEffect(() => {
    if (!ready || !active) return;
    let alive = true; setContext(emptyContext); setContextError('');
    void api.terminalCompletions(sessionId).then((value) => { if (alive) { setContext(value); setContextError(value.warnings?.join('；') ?? ''); } }).catch((error: unknown) => { if (alive) setContextError(asError(error).message); });
    return () => { alive = false; };
  }, [sessionId, cwd, ready, active]);
  const token = pathToken(command, caret);
  const prefix = token?.prefix;
  useEffect(() => {
    setPaths([]);
    if (prefix === undefined || !ready || !active || dismissed) return;
    let alive = true;
    const timer = window.setTimeout(() => { void api.terminalPaths(sessionId, prefix).then((value) => { if (alive) setPaths(value); }).catch(() => { if (alive) setPaths([]); }); }, 100);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [sessionId, prefix, cwd, ready, active, dismissed]);
  const suggestions = ready && !dismissed ? commandSuggestions(command, caret, history, context, paths, forced) : [];
  const index = Math.min(selected, Math.max(0, suggestions.length - 1)); const choice = suggestions[index];
  const ghost = caret === command.length && choice?.value.startsWith(command) ? choice.value.slice(command.length) : '';
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    inputRef.current?.focus(); inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [command, caret, inputRef]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [index]);
  const update = (value: string, position: number) => {
    setCommand(value); setCaret(position); setSelected(0); setDismissed(false); setForced(false); setPaths([]);
  };
  const accept = (suggestion: CommandSuggestion) => {
    pendingCaret.current = suggestion.caret; update(suggestion.value, suggestion.caret); setHistoryIndex(-1);
  };
  const recall = (direction: number) => {
    if (!history.length) return;
    if (historyIndex === -1) draft.current = command;
    const next = Math.max(-1, Math.min(history.length - 1, historyIndex + direction));
    const value = next < 0 ? draft.current : history[history.length - 1 - next];
    setHistoryIndex(next); pendingCaret.current = value.length; update(value, value.length); setDismissed(true);
  };
  const execute = () => {
    if (ended || !ready && !running || ready && !command.trim()) return;
    const value = command; update('', 0); setHistoryIndex(-1); draft.current = '';
    if (ready) {
      setHistory((previous) => [...previous.filter((item) => item !== value), value].slice(-100)); onExecute(value);
    } else onReply(value);
    inputRef.current?.focus();
  };
  const navigate = (direction: 1 | -1) => {
    if (suggestions.length) setSelected((value) => (value - direction + suggestions.length) % suggestions.length);
    else recall(direction);
  };
  return <form className="command-composer" onSubmit={(event) => { event.preventDefault(); execute(); }}>
    {suggestions.length > 0 && <div className="command-completion-popup" aria-label="命令补全提示">
      <div className="command-completion-heading">补全建议 · {suggestions.length} 项</div>
      <div ref={list} className="command-suggestions" role="listbox" id={id} aria-label="命令预测与补全">{suggestions.map((suggestion, option) => <button type="button" role="option" tabIndex={-1} id={`${id}-${option}`} aria-selected={option === index} key={suggestion.value} className={option === index ? 'selected' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => accept(suggestion)} onMouseEnter={() => setSelected(option)} title={`${suggestion.value}\n${suggestion.description}`}><code>{suggestion.label}</code><small>{suggestion.description}</small></button>)}</div>
      {choice && <div className="command-completion-detail"><code>{choice.value}</code><span>{choice.description}</span></div>}
    </div>}
    <span className="command-prompt">❯</span><div className="command-input-wrap"><div ref={ghostView} className="command-ghost" aria-hidden="true"><span>{command}</span>{ghost}</div><input ref={inputRef} role="combobox" aria-label="命令输入" aria-autocomplete={ready ? 'both' : 'none'} aria-expanded={suggestions.length > 0} aria-controls={id} aria-activedescendant={choice ? `${id}-${index}` : undefined} autoComplete="off" spellCheck={false} value={command} placeholder={ended ? '会话已结束，可重新启动' : ready ? '输入命令…' : running ? '命令运行中 · 在此输入交互回复' : '正在启动命令行…'} disabled={ended || !ready && !running} onChange={(event) => { update(event.target.value, event.target.selectionStart ?? event.target.value.length); setHistoryIndex(-1); }} onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? command.length)} onScroll={(event) => { if (ghostView.current) ghostView.current.scrollLeft = event.currentTarget.scrollLeft; }} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) { if (event.key === 'Enter') event.preventDefault(); return; }
      const matches = (binding: string) => matchesShortcut(event.nativeEvent, binding);
      if (ready && matches(shortcuts.terminalSuggestions)) { event.preventDefault(); setDismissed(false); setForced(true); }
      else if (running && matches(shortcuts.terminalInterrupt) && event.currentTarget.selectionStart === event.currentTarget.selectionEnd) { event.preventDefault(); onInterrupt(); }
      else if (matches(shortcuts.terminalDismiss)) { event.preventDefault(); setDismissed(true); }
      else if (choice && matches(shortcuts.terminalAccept)) { event.preventDefault(); accept(choice); }
      else if (ghost && matches(shortcuts.terminalAcceptPrediction) && event.currentTarget.selectionStart === command.length && event.currentTarget.selectionStart === event.currentTarget.selectionEnd) { event.preventDefault(); accept(choice); }
      else if (ready && matches(shortcuts.terminalPrevious)) { event.preventDefault(); navigate(1); }
      else if ((suggestions.length || ready && historyIndex >= 0) && matches(shortcuts.terminalNext)) { event.preventDefault(); navigate(-1); }
      else if (matches(shortcuts.terminalExecute)) { event.preventDefault(); if (!event.repeat) execute(); }
      else if (event.key === 'Enter') event.preventDefault();
    }} /></div><button type="submit" className="icon-button" disabled={ended || !running && (!ready || !command.trim())} title={running ? '发送交互回复' : '执行命令'} aria-label={running ? '发送交互回复' : '执行命令'}><CornerDownLeft size={15} /></button>
    <button type="button" className="command-stop" disabled={!running || ended} title="中止当前命令" onClick={onInterrupt}><Square size={12} fill="currentColor" />中止</button>
    {ended && <button type="button" className="text-button" onClick={onRestart}><RefreshCw size={12} />重新启动</button>}
    {ready && contextError && <span className="command-completion-warning" title={`动态补全暂不可用：${contextError}`}>动态补全暂不可用</span>}
  </form>;
}
