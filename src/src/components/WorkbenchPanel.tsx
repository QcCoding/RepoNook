import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { List, Plus, Terminal, Trash2, X } from 'lucide-react';
import { Splitter } from './Splitter';
import type { LogEntry, Repository } from '../types';

const TerminalPane = lazy(() => import('./TerminalPane').then((module) => ({ default: module.TerminalPane })));

type Tab = 'output' | number;
interface Panel { repository?: Repository; sessions: number[]; selected: Tab; lastTerminal?: number }
const emptyPanel: Panel = { sessions: [], selected: 'output' };
const terminalLabel = (number: number) => number === 1 ? '命令行' : `命令行 ${number}`;
export interface TerminalRequest { repository: Repository; newSession: boolean }

export function WorkbenchPanel({ collapsed, maxHeight, repository, logs, showOutput, height, theme, fontSize, terminalRequest, outputRequest, liveOutput, onShowOutput, onHeight, onClear, onBusy, onNewTerminal, canOpenTerminal }: {
  collapsed?: boolean; maxHeight?: number;
  repository: Repository | null; logs: LogEntry[]; showOutput: boolean; height: number; theme: 'dark' | 'light'; terminalRequest: TerminalRequest | null; outputRequest: number;
  fontSize: number;
  liveOutput?: string;
  onShowOutput: (show: boolean) => void; onHeight: (height: number) => void; onClear: () => void;
  onBusy: (path: string, id: string, busy: boolean) => void;
  onNewTerminal: () => void; canOpenTerminal: boolean;
}) {
  const [panels, setPanels] = useState<Record<string, Panel>>({});
  const seenTerminalRequest = useRef<TerminalRequest | null>(null);
  const seenOutputRequest = useRef(outputRequest);
  const output = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const path = repository?.path ?? '';
  const panel = panels[path] ?? emptyPanel;
  const hasTerminal = panel.sessions.length > 0;
  const active = panel.selected === 'output' && !showOutput ? panel.lastTerminal ?? 'output' : panel.selected;
  const visible = !collapsed && (showOutput || hasTerminal);
  useEffect(() => {
    if (!terminalRequest || terminalRequest === seenTerminalRequest.current) return;
    seenTerminalRequest.current = terminalRequest;
    const { repository: target, newSession } = terminalRequest;
    setPanels((previous) => {
      const current = previous[target.path] ?? emptyPanel;
      const create = newSession || current.lastTerminal === undefined;
      const next = create ? (current.sessions.at(-1) ?? 0) + 1 : current.lastTerminal!;
      return { ...previous, [target.path]: { repository: target, sessions: create ? [...current.sessions, next] : current.sessions, selected: next, lastTerminal: next } };
    });
  }, [terminalRequest]);
  useEffect(() => {
    if (outputRequest === seenOutputRequest.current) return;
    seenOutputRequest.current = outputRequest;
    setPanels((previous) => previous[path] ? { ...previous, [path]: { ...previous[path], selected: 'output' } } : previous);
  }, [outputRequest, path]);
  useEffect(() => { if (output.current) output.current.scrollTop = output.current.scrollHeight; }, [logs, liveOutput, active, visible]);
  useEffect(() => { tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active, path, visible]);
  const select = (tab: Tab) => setPanels((previous) => {
    const current = previous[path];
    return current ? { ...previous, [path]: { ...current, selected: tab, lastTerminal: tab === 'output' ? current.lastTerminal : tab } } : previous;
  });
  const closeTerminal = (number: number) => setPanels((previous) => {
    const current = previous[path];
    if (!current) return previous;
    const index = current.sessions.indexOf(number);
    const sessions = current.sessions.filter((id) => id !== number);
    if (!sessions.length) {
      const next = { ...previous }; delete next[path]; return next;
    }
    const neighbor = sessions[Math.min(index, sessions.length - 1)];
    return { ...previous, [path]: { ...current, sessions, selected: current.selected === number ? neighbor : current.selected, lastTerminal: current.lastTerminal === number ? neighbor : current.lastTerminal } };
  });
  return <>
    {visible && <Splitter label="调整输出面板高度" value={height} min={hasTerminal ? 150 : 90} max={maxHeight ?? 500} reverse vertical onChange={onHeight} />}
    <section className="output-panel" aria-label="输出与命令行" hidden={!visible}>
      <div className="panel-heading bottom-panel-tabs"><div ref={tabs} role="tablist" aria-label="底部面板标签">
        {panel.sessions.map((number) => <div key={number} className={`bottom-panel-tab ${active === number ? 'active' : ''}`}>
          <button role="tab" aria-selected={active === number} onClick={() => select(number)}><Terminal size={13} />{terminalLabel(number)}</button>
          <button className="tab-close" aria-label={`关闭${terminalLabel(number)}标签`} title="关闭命令行并结束会话" onClick={() => closeTerminal(number)}><X size={12} /></button>
        </div>)}
        {showOutput && <div className={`bottom-panel-tab ${active === 'output' ? 'active' : ''}`}><button role="tab" aria-selected={active === 'output'} onClick={() => select('output')}><List size={13} />输出</button><button className="tab-close" aria-label="关闭输出标签" title="关闭输出" onClick={() => onShowOutput(false)}><X size={12} /></button></div>}
      </div>{canOpenTerminal && <button className="icon-button" title="新建命令行" aria-label="新建命令行" onClick={onNewTerminal}><Plus size={15} /></button>}
      <span className="spacer" />{active === 'output' && <button className="icon-button" title="清空输出" aria-label="清空输出" onClick={onClear}><Trash2 size={12} /></button>}</div>
      {showOutput && <div className="output-content" hidden={active !== 'output'} ref={output}>{!logs.length && <div className="output-idle"><span className="output-dot" />RepoNook 已就绪。Git 操作结果将在此显示。</div>}{logs.map((entry) => <div className={`output-entry ${entry.error ? 'error' : ''}`} key={entry.id}><span className="output-time">[{entry.time}]</span><strong>{entry.label}</strong>{entry.body && <pre>{entry.body}</pre>}</div>)}{liveOutput && <div className="output-entry"><pre>{liveOutput}</pre></div>}</div>}
      {Object.values(panels).flatMap(({ repository: target, sessions }) => target ? sessions.map((number) => {
        const selected = visible && target.path === path && active === number;
        return <Suspense key={`${target.path}\0${number}`} fallback={selected ? <p className="panel-hint">正在打开命令行…</p> : null}>
          <TerminalPane repository={selected && repository ? repository : target} active={selected} theme={theme} fontSize={fontSize} onBusy={onBusy} />
        </Suspense>;
      }) : [])}
    </section>
  </>;
}
