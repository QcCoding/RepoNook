import { useState } from 'react';
import type { HistoryFilters } from '../types';
import { Dialog } from './Dialog';

export const defaultColumns = { author: 80, date: 105, hash: 70 };
const blank = { author: '', since: '', until: '', path: '' };

export function HistoryOptions({ filters, fileScope, scope, columns, onColumns, onFilters, onClose }: {
  filters?: HistoryFilters; fileScope: boolean; scope: string; columns: typeof defaultColumns;
  onColumns: (value: typeof columns) => void; onFilters: (value?: HistoryFilters) => void; onClose: () => void;
}) {
  const [options, set] = useState(filters ?? blank);
  const [draft, resize] = useState(columns);
  return <Dialog title="筛选与显示" onClose={onClose}>
    <form className="dialog-form" onSubmit={event => {
      event.preventDefault();
      onColumns(draft);
      if (JSON.stringify(options) !== JSON.stringify(filters ?? blank)) onFilters(Object.values(options).some(Boolean) ? options : undefined);
      onClose();
    }}>
      <strong className="ellipsis" title={scope}>{scope}</strong>
      <label>作者或邮箱<input value={options.author} onChange={e => set({ ...options, author: e.target.value })}/></label>
      <div className="date-fields">
        <label>起始日期<input type="date" value={options.since} max={options.until} onChange={e => set({ ...options, since: e.target.value })}/></label>
        <label>结束日期<input type="date" value={options.until} min={options.since} onChange={e => set({ ...options, until: e.target.value })}/></label>
      </div>
      {!fileScope && <label>仓库相对路径<input value={options.path} onChange={e => set({ ...options, path: e.target.value })}/></label>}
      {(['author','date','hash'] as const).map(key => <div key={key} className="column-option">
        <label className="checkbox-field"><input type="checkbox" checked={!!draft[key]} onChange={e => resize({ ...draft, [key]: e.target.checked ? 110 : 0 })}/>
          {{author:'作者', date:'时间', hash:'提交编号'}[key]}</label>
        <input aria-label={key + ' 列宽'} type="range" min={65} max={230} disabled={!draft[key]} value={draft[key]} onChange={e => resize({ ...draft, [key]: +e.target.value })} />
      </div>)}
      <div className="dialog-actions"><button type="button" onClick={() => { set(blank); resize(defaultColumns); }}>重置</button><button className="primary">应用</button></div>
    </form>
  </Dialog>;
}
