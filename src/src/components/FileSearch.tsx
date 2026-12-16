import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, CaseSensitive, ChevronDown, ChevronRight, Regex, Replace, ReplaceAll, WholeWord, X } from 'lucide-react';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceAll, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search';
import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { matchesShortcut, type Shortcuts } from '../lib/shortcuts';

interface Props {
  view: EditorView; state: EditorState; panel: HTMLElement; hidden: boolean; busy: boolean;
  shortcuts: Shortcuts; request?: { replace: boolean }; save: () => void;
}

export function FileSearch({ view, state, panel, hidden, busy, shortcuts, request, save }: Props) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState(() => new SearchQuery({ search: '', literal: true }));
  const input = useRef<HTMLTextAreaElement>(null);
  const replacement = useRef<HTMLTextAreaElement>(null);
  const anchor = useRef(0);
  const handled = useRef<Props['request']>(undefined);
  const matches = useMemo(() => {
    const starts: number[] = [];
    if (open && query.valid) {
      const cursor = query.getCursor(state.doc);
      for (let match = cursor.next(); !match.done; match = cursor.next()) starts.push(match.value.from);
    }
    return starts;
  }, [open, state.doc, query.search, query.caseSensitive, query.wholeWord, query.regexp]);
  // When an edit collapses the selection, indicate the next result without
  // moving the user's caret. Search wraps past the end of the document.
  const current = Math.max(0, matches.findIndex(from => from >= state.selection.main.from));
  const canReplace = !busy && matches.length > 0;

  function update(next: SearchQuery, select: boolean) {
    setQuery(next);
    view.dispatch({ effects: setSearchQuery.of(next) });
    if (!select || !next.valid) return;
    const cursor = next.getCursor(view.state);
    let match = cursor.next();
    const first = match.done ? undefined : match.value;
    while (!match.done && match.value.from < anchor.current) match = cursor.next();
    const result = match.done ? first : match.value;
    if (result) {
      const { from, to } = result;
      view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }), userEvent: 'select.search' });
    }
  }

  function show(replace: boolean) {
    const { from, to } = view.state.selection.main;
    anchor.current = from;
    const selected = view.state.sliceDoc(from, to);
    const seed = selected && (!open || view.hasFocus);
    openSearchPanel(view);
    setOpen(true);
    setExpanded(replace);
    update(seed ? new SearchQuery({ ...query, search: selected, regexp: false, literal: true }) : query, true);
    if (open) { input.current?.focus(); input.current?.select(); }
  }

  function close() {
    closeSearchPanel(view);
    setOpen(false);
    if (!hidden) view.focus();
  }

  function navigate(backwards: boolean) {
    if (!query.valid) return;
    (backwards ? findPrevious : findNext)(view);
    anchor.current = view.state.selection.main.from;
  }

  useLayoutEffect(() => {
    if (hidden && open) close();
    if (!hidden && request && request !== handled.current) {
      handled.current = request;
      show(request.replace);
    }
  }, [hidden, request]);
  useLayoutEffect(() => {
    if (open) { input.current?.focus(); input.current?.select(); }
  }, [open]);
  useEffect(() => {
    if (hidden) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || view.dom.closest('[hidden]') || document.querySelector('[role="dialog"]')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.terminal-pane') || target?.closest('input,textarea,[contenteditable]') && !view.dom.contains(target)) return;
      const replace = matchesShortcut(event, shortcuts.replace);
      if (replace || matchesShortcut(event, shortcuts.find)) {
        event.preventDefault(); event.stopPropagation();
        show(replace);
      } else if (matchesShortcut(event, shortcuts.saveFile)) {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) save();
      } else if (event.key === 'F3' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault(); event.stopPropagation();
        if (query.valid) navigate(event.shiftKey);
        else show(false);
      } else if (open && event.key === 'Escape' && target && view.dom.contains(target)) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });

  if (!open) return null;
  const toggle = (option: 'caseSensitive' | 'wholeWord' | 'regexp') => {
    const regexp = option === 'regexp' ? !query.regexp : query.regexp;
    update(new SearchQuery({ ...query, [option]: !query[option], literal: !regexp }), true);
    input.current?.focus();
  };
  const apply = (all: boolean) => {
    if (!canReplace) return;
    (all ? replaceAll : replaceNext)(view);
    anchor.current = view.state.selection.main.from;
    replacement.current?.focus();
  };
  return createPortal(<div className="file-search" role="search" aria-label="文本查找" onKeyDown={event => {
    if (event.nativeEvent.isComposing || !(event.target instanceof HTMLTextAreaElement)) return;
    if (expanded && event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const from = event.shiftKey ? replacement : input;
      const to = event.shiftKey ? input : replacement;
      if (event.target === from.current) {
        event.preventDefault(); to.current?.focus(); to.current?.select();
      }
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault(); event.stopPropagation();
    if (event.target === replacement.current) apply(event.ctrlKey || event.metaKey);
    else navigate(event.shiftKey);
  }}>
    <div className="file-search-row">
      <button className="icon-button" aria-label={expanded ? '收起替换' : '展开替换'} aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button>
      <textarea ref={input} rows={query.search.split('\n', 4).length} wrap="off" aria-label="查找文本" placeholder="查找文本" value={query.search} spellCheck={false}
        aria-invalid={!!query.search && !query.valid} onChange={event => update(new SearchQuery({ ...query, search: event.target.value }), true)} />
      <button className="icon-button" aria-label="区分大小写" title="区分大小写" aria-pressed={query.caseSensitive} onClick={() => toggle('caseSensitive')}><CaseSensitive size={17} /></button>
      <button className="icon-button" aria-label="全字匹配" title="全字匹配" aria-pressed={query.wholeWord} onClick={() => toggle('wholeWord')}><WholeWord size={17} /></button>
      <button className="icon-button" aria-label="正则表达式" title="正则表达式" aria-pressed={query.regexp} onClick={() => toggle('regexp')}><Regex size={16} /></button>
      <span className="text-search-count" role="status" aria-live="polite">{!query.search ? '输入关键词' : !query.valid ? '正则无效'
        : matches.length ? (current + 1) + ' / ' + matches.length : '无匹配'}</span>
      <button className="icon-button" aria-label="上一个匹配" title="上一个匹配 (Shift+F3)" disabled={!matches.length} onClick={() => navigate(true)}><ArrowUp size={15} /></button>
      <button className="icon-button" aria-label="下一个匹配" title="下一个匹配 (F3)" disabled={!matches.length} onClick={() => navigate(false)}><ArrowDown size={15} /></button>
      <button className="icon-button" aria-label="关闭查找" title="关闭查找 (Esc)" onClick={close}><X size={15} /></button>
    </div>
    {expanded && <div className="file-search-row">
      <textarea ref={replacement} rows={query.replace.split('\n', 4).length} wrap="off" aria-label="替换文本" placeholder="替换文本" value={query.replace} spellCheck={false}
        onChange={event => update(new SearchQuery({ ...query, replace: event.target.value }), false)} />
      <button aria-label="替换" title="替换 (Enter)" disabled={!canReplace} onClick={() => apply(false)}><Replace size={15} />替换</button>
      <button aria-label="全部替换" title="全部替换 (Ctrl+Enter)" disabled={!canReplace} onClick={() => apply(true)}><ReplaceAll size={15} />全部替换</button>
    </div>}
  </div>, panel);
}
