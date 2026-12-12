import { useEffect, useMemo, useRef, useState } from 'react';
import { FileCode2, Command } from 'lucide-react';
import { api, asError } from '../lib/api';
import { Dialog } from './Dialog';

export interface CommandItem { label: string; action: () => void; disabled?: boolean }

export function matchScore(text: string, query: string) {
  const value = text.toLowerCase();
  if (!query) return 0;
  const at = value.indexOf(query);
  if (at >= 0) return at;
  let i = 0;
  for (const char of query) {
    const next = value.indexOf(char, i);
    if (next < 0) return -1;
    i = next + char.length;
  }
  return 10000 + i;
}

export function QuickPicker({ path, commands, onOpen, onClose }: {
  path?: string; commands: CommandItem[]; onOpen: (path: string) => void; onClose: () => void;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState(path ? '正在读取目录…' : '');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!path) return;
    let active = true;
    void api.searchDirectory(path, { query: '', includeIgnored: false, searchContent: false, regex: false }).then(result => {
      if (!active) return;
      setFiles(result.entries.filter(e => !e.directory && !e.readError).map(e => e.path));
      setNotice(result.incomplete ? '部分目录无法读取' : '');
    }).catch(e => { if (active) setNotice(asError(e).message); });
    return () => { active = false; };
  }, [path]);
  const results = useMemo(() => {
    const key = query.trim().toLowerCase().replaceAll('\\', '/');
    const names = path ? files : commands.filter(c => !c.disabled).map(c => c.label);
    return names.map(label => ({ label, score: matchScore(label, key) })).filter(v => v.score >= 0)
      .sort((a, b) => a.score - b.score).slice(0, 100);
  }, [files, query, path, commands]);
  useEffect(() => { list.current?.children[index]?.scrollIntoView?.({ block: 'nearest' }); }, [index, query]);
  const select = (i: number) => {
    const label = results[i]?.label;
    if (!label) return;
    onClose();
    if (path) onOpen(label); else commands.find(c => c.label === label && !c.disabled)?.action();
  };
  return <Dialog title={path ? '快速打开文件' : '命令面板'} onClose={onClose} className="quick-picker">
    <div className="picker-body">
      <input aria-label="筛选结果" placeholder={path ? '文件名或路径' : '搜索命令'} value={query}
        onChange={event => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (!results.length || e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); select(index); }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault(); setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length);
          }
        }} />
      <div className="picker-list" ref={list}>{results.map(({ label }, i) =>
        <button key={label} title={label} className={i === index ? 'chosen' : ''} onClick={() => select(i)}>
          {path ? <FileCode2 size={15}/> : <Command size={15}/>}<span className="ellipsis">{label}</span>
        </button>)}</div>
      {(notice || !results.length) && <p className="muted">{notice || '没有匹配结果'}</p>}
    </div>
  </Dialog>;
}
