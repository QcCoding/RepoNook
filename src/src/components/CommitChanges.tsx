import { useEffect, useState } from 'react';
import { Check, Copy, FileCode2, GitCommitHorizontal, UserRound } from 'lucide-react';
import { FileTree } from './FileTree';
import { api, asError } from '../lib/api';
import { fileName, formatDate } from '../lib/display';
import { buildFileTree } from '../lib/file-tree';
import type { Commit, CommitFile, FileSelection } from '../types';

export function CommitChanges({ repositoryPath, commit, compact, collapsed, onToggle, onOpen, onError }: {
  repositoryPath: string; commit: Commit; compact: boolean; collapsed: Record<string, boolean>;
  onToggle: (path: string) => void; onOpen: (file: FileSelection) => void; onError: (reason: unknown) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [files, setFiles] = useState<CommitFile[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.commitFiles(repositoryPath, commit.hash).then((value) => { if (active) setFiles(value); }).catch((reason: unknown) => {
      if (!active) return;
      setError(asError(reason).message);
      onError(reason);
    });
    return () => { active = false; };
  }, [repositoryPath, commit.hash, onError]);

  return <>
    <div className="inspector-header"><GitCommitHorizontal size={17} /><strong className="ellipsis" title={commit.subject}>{commit.subject}</strong>
      <button className="icon-button" aria-label="复制提交编号" title="复制提交编号" onClick={() => { void navigator.clipboard.writeText(commit.hash).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
    </div>
    <div className="commit-metadata"><span title={commit.author}><UserRound size={12} /><span className="ellipsis">{commit.author}</span></span><span title={commit.date}>{formatDate(commit.date)}</span><code title={commit.hash}>{commit.hash.slice(0, 12)}</code></div>
    <div className="commit-files">
      {error ? <p className="panel-hint">{error}</p> : !files ? <p className="panel-hint">正在读取提交文件…</p> : files.length ?
        <FileTree nodes={buildFileTree(files, compact, collapsed)} label="提交文件目录树" rootLabel={repositoryPath} collapsed={collapsed} onToggle={onToggle} renderFile={(file, depth) =>
          <button className="commit-file" style={{ paddingLeft: 25 + depth * 16 }} onClick={() => onOpen({ path: file.path, staged: false, commit: commit.hash, originalPath: file.originalPath ?? undefined })} title={file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}>
            <FileCode2 size={15} /><span className="ellipsis">{fileName(file.path)}</span><span className={`file-status status-${file.status}`}>{file.status}</span>
          </button>} /> : <p className="panel-hint">此提交没有可显示的变更文件。</p>}
    </div>
  </>;
}
