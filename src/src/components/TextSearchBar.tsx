import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import type { TextSearch } from '../lib/use-text-search';

export function TextSearchBar({ search }: { search: TextSearch }) {
  if (!search.open) return null;
  return <div className="text-search-bar" role="search" aria-label="文本查找" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); search.close(); }
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); search.navigate(event.shiftKey ? -1 : 1); }
  }}>
    <Search size={15} aria-hidden="true" />
    <input ref={search.input} aria-label="查找文本" placeholder="查找文本" value={search.query} spellCheck={false}
      onChange={event => search.setQuery(event.target.value)} />
    <span className="text-search-count" role="status" aria-live="polite">{search.query ? search.count ? `${search.currentIndex + 1} / ${search.count}` : '无匹配' : '输入关键词'}</span>
    <button type="button" className="icon-button" aria-label="上一个匹配" title="上一个匹配 (Shift+Enter)" disabled={!search.count} onClick={() => search.navigate(-1)}><ArrowUp size={15} /></button>
    <button type="button" className="icon-button" aria-label="下一个匹配" title="下一个匹配 (Enter)" disabled={!search.count} onClick={() => search.navigate(1)}><ArrowDown size={15} /></button>
    <button type="button" className="icon-button" aria-label="关闭查找" title="关闭查找 (Esc)" onClick={search.close}><X size={15} /></button>
  </div>;
}
