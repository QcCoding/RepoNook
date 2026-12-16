import { useEffect, useRef, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import { defaultExtensionView, normalizeExtension, openMethodName, type OpenMethod } from '../lib/file-preview';
import type { Preferences } from '../types';
import { Dialog } from './Dialog';
import { OpenMethodPicker } from './OpenWithDialog';

type Defaults = Preferences['openDefaults'];
type Format = { extension: string; name: string; category: string };

const groups: Record<string, Record<string, string>> = {
  '文本与文档': {
    txt: '纯文本', md: 'Markdown', markdown: 'Markdown', mdx: 'MDX', pdf: 'PDF', log: '日志', rtf: '富文本',
    doc: 'Word', docx: 'Word', xls: 'Excel', xlsx: 'Excel', ppt: 'PowerPoint', pptx: 'PowerPoint',
  },
  '图片与设计': {
    png: 'PNG', jpg: 'JPEG', jpeg: 'JPEG', gif: 'GIF', webp: 'WebP', svg: 'SVG', ico: '图标', bmp: '位图',
    avif: 'AVIF', tif: 'TIFF', tiff: 'TIFF', heic: 'HEIC', psd: 'Photoshop', ai: 'Illustrator',
  },
  '数据与配置': {
    json: 'JSON', jsonc: 'JSONC', xml: 'XML', yaml: 'YAML', yml: 'YAML', toml: 'TOML', ini: 'INI',
    conf: '配置文件', cfg: '配置文件', csv: 'CSV', tsv: 'TSV', sql: 'SQL', db: '数据库', sqlite: 'SQLite',
  },
  '网页与前端': {
    html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'Sass', less: 'Less', js: 'JavaScript', mjs: 'JavaScript',
    cjs: 'JavaScript', ts: 'TypeScript', jsx: 'React JSX', tsx: 'React TSX', vue: 'Vue', svelte: 'Svelte',
  },
  '源码与脚本': {
    py: 'Python', java: 'Java', kt: 'Kotlin', c: 'C', h: 'C / C++ 头文件', cpp: 'C++', hpp: 'C++ 头文件',
    cs: 'C#', go: 'Go', rs: 'Rust', swift: 'Swift', php: 'PHP', rb: 'Ruby', lua: 'Lua', dart: 'Dart',
    sh: 'Shell', bat: '批处理', cmd: '批处理', ps1: 'PowerShell', diff: '差异', patch: '补丁',
  },
  '音频与视频': {
    mp3: 'MP3', wav: 'WAV', flac: 'FLAC', m4a: 'M4A', ogg: 'Ogg', mp4: 'MP4', mov: 'QuickTime',
    mkv: 'Matroska', avi: 'AVI', webm: 'WebM',
  },
  '压缩包与二进制': {
    zip: 'ZIP', '7z': '7-Zip', rar: 'RAR', tar: 'TAR', gz: 'Gzip', jar: 'Java 归档', bin: '二进制',
    dll: '动态链接库', exe: '可执行文件', wasm: 'WebAssembly', dat: '数据文件',
  },
};

const common = Object.entries(groups).flatMap(([category, extensions]) =>
  Object.entries(extensions).map(([suffix, name]) => ({ category, extension: '.' + suffix, name })));
const included = new Set(common.map(item => item.extension));

export function OpenDefaultsDialog({ defaults, onSave, onClose }: {
  defaults: Defaults; onSave: (value: Defaults) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(defaults);
  const [suffix, setSuffix] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const candidate = normalizeExtension(suffix);
  const exists = included.has(candidate) || Object.hasOwn(draft, candidate);
  const invalid = !!suffix.trim() && suffix.trim() !== '.' && !candidate;
  const extra = Object.keys(draft).filter(ext => !included.has(ext)).sort()
    .map(extension => ({ extension, name: '自定义', category: '自定义格式' }));
  const search = query.trim().toLowerCase();
  const formats: Format[] = [...common, ...extra].filter(({ extension, name, category }) =>
    extension.includes(search) || name.toLowerCase().includes(search) || category.includes(search));
  const active = formats.find(item => item.extension === selected)
    ?? formats.find(item => item.extension === (search.startsWith('.') ? search : '.' + search))
    ?? formats[0];
  const ext = active?.extension;
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [ext, search, invalid]);
  const change = (value?: OpenMethod) => {
    setDraft(previous => {
      const next = { ...previous };
      // Custom formats live in the preferences even when using the built-in method.
      if (value && (!included.has(ext) || value !== defaultExtensionView(ext))) next[ext] = value;
      else delete next[ext];
      return next;
    });
  };
  const filter = (text: string) => { setQuery(text); setSelected(''); };
  const addExtension = () => {
    if (!candidate || busy) return;
    if (!exists) setDraft(previous => ({ ...previous, [candidate]: defaultExtensionView(candidate) }));
    setSuffix('');
    setQuery('');
    setSelected(candidate);
  };
  const removeExtension = () => {
    change();
    setSelected('');
  };

  return <Dialog title="默认打开方式" className="open-defaults open-with" busy={busy} onClose={onClose}>
    <div className="open-defaults-body">
      <div className="format-browser">
        <label className="search-field">
          <Search size={15} />
          <input aria-label="搜索文件格式" placeholder="搜索后缀、格式或分类…" value={query} disabled={busy}
            onChange={event => filter(event.target.value)} />
          {query && <button className="icon-button" aria-label="清空搜索" disabled={busy} onClick={() => filter('')}><X size={14} /></button>}
        </label>
        <div className="format-list" ref={list} role="group" aria-label="文件格式" onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          const next = formats[formats.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1)];
          if (next) {
            setSelected(next.extension);
            list.current?.querySelectorAll('button')[formats.indexOf(next)]?.focus();
          }
        }}>
          {formats.map(({ extension, name, category }, index) => {
            const value = draft[extension];
            const label = openMethodName(value ?? defaultExtensionView(extension));
            return <div key={extension}>
              {formats[index - 1]?.category !== category && <h3>{category}</h3>}
              <button aria-label={extension + ' ' + name} aria-pressed={ext === extension} disabled={busy}
                tabIndex={ext === extension ? 0 : -1} onClick={() => setSelected(extension)}
                title={extension + ' · ' + (typeof value === 'object' && value.kind === 'custom' ? value.path : label)}>
                <code className="ellipsis">{extension}</code>
                <span className="ellipsis">{name}</span>
                <span className={value ? 'ellipsis brand-text' : 'ellipsis muted'}>{label}</span>
              </button>
            </div>;
          })}
          {!formats.length && <p className="panel-hint">没有匹配的文件格式。</p>}
        </div>
        <form className="format-add" onSubmit={event => { event.preventDefault(); addExtension(); }}>
          <input aria-label="文件后缀" placeholder="输入新后缀，如 .xyz" spellCheck={false} autoComplete="off"
            disabled={busy} value={suffix} onChange={event => setSuffix(event.target.value)}
            aria-invalid={invalid} aria-describedby={invalid ? 'format-error' : undefined} />
          <button type="submit" disabled={busy || !candidate} className="brand-text">
            {exists ? <><Search size={15} />定位后缀</> : <><Plus size={15} />添加后缀</>}
          </button>
          {invalid && <span id="format-error" role="alert">请输入单个后缀，如 xyz 或 .xyz。</span>}
        </form>
      </div>
      {active ? <section className="format-options" aria-label={ext + ' 的打开方式'}>
        <div className="format-title">
          <strong className="ellipsis" title={ext}>{ext}</strong><span className="muted">{active.name}</span>
          {!included.has(ext) && <button disabled={busy} onClick={removeExtension}><Trash2 size={14} />移除后缀</button>}
        </div>
        <OpenMethodPicker key={ext} extension={ext} saved={draft[ext] === defaultExtensionView(ext) ? undefined : draft[ext]}
          busy={busy} setBusy={setBusy} onChange={change} onReset={() => change(defaultExtensionView(ext))} />
      </section> : <div className="empty-state">试试其他后缀或分类名称。</div>}
    </div>
    <div className="dialog-actions">
      <span className="muted">对本机所有仓库生效，不修改系统文件关联。</span>
      <button disabled={busy} onClick={onClose}>取消</button>
      <button className="primary" disabled={busy} onClick={() => onSave(draft)}>确定保存</button>
    </div>
  </Dialog>;
}
