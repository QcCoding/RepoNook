import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { FolderOpen } from 'lucide-react';
import type { ActionResult, Branch, Commit, FileDiff, GitOperation, PerformAction, Repository, Stash, SyncOperation } from '../types';
import { api, type GitTaskRequest } from '../lib/api';
import { remoteBranchName } from '../lib/branches';
import { Dialog } from './Dialog';
import { ContextMenu } from './ContextMenu';
import type { ContextAction, ContextState } from './ContextMenu';
import type { BranchTreeEntry } from './BranchTree';

interface Field { key: string; label: string; value: string; type?: 'textarea' | 'checkbox' | 'directory'; options?: { value: string; label: string }[]; optional?: boolean }
interface Prompt { title: string; description?: string; confirmAction: string; danger?: boolean; fields?: Field[]; refreshRepository?: boolean; execute: (values: Record<string, string>) => Promise<ActionResult> }
interface Props {
  repository: Repository | null; commits: Commit[]; selectedHashes: string[]; locked: boolean; revision: string | null; divergence: boolean;
  perform: PerformAction;
  runGitTask: (label: string, operation: (task: GitTaskRequest) => Promise<ActionResult>) => Promise<ActionResult>;
  browse: (revision: string | null, label: string, divergence?: boolean) => void;
  select: (commit: Commit, hashes: string[]) => void; review: (path: string, title: string, diff: FileDiff) => void; refresh: () => void;
  showCommit: (commit: Commit, hashes: string[]) => void;
  fileHistory?: { path: string; directory: boolean };
  refreshRemotes: () => void;
  synchronize: (operation: SyncOperation, branch: string) => void;
  pushRemote: string;
  checkout: (branch: BranchTreeEntry) => void;
}

export function useGitActions({ runGitTask, repository: repo, commits, selectedHashes, locked, revision, divergence, perform, browse, select, showCommit, fileHistory, review, refresh, refreshRemotes, synchronize, pushRemote, checkout }: Props) {
  const [context, setContext] = useState<ContextState | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const closeContext = useCallback(() => setContext(null), []);
  useEffect(() => { setContext(null); setPrompt(null); }, [repo?.path]);
  const ask = (next: Prompt) => { setContext(null); setValues(Object.fromEntries((next.fields ?? []).map((field) => [field.key, field.value]))); setPrompt(next); };
  const operation = (label: string, request: GitOperation) => { if (repo) void perform(label, () => api.operation(repo.path, request)); };
  const historyTask = (path: string, label: string, request: GitOperation) => {
    setPrompt(null);
    return runGitTask(label, task => api.operation(path, request, task));
  };
  const confirm = (title: string, confirmAction: string, description: string, request: GitOperation, danger = false) => {
    if (repo) ask({ title, confirmAction, description, danger, execute: () => request.kind === 'merge'
      ? historyTask(repo.path, title, request) : api.operation(repo.path, request) });
  };
  const isOperating = Boolean(repo?.operation);
  const branchRef = (b: Branch) => `refs/${b.remote ? 'remotes' : 'heads'}/${b.name}`;
  const createBranch = (hash: string, initialName = '') => {
    if (!repo) return;
    ask({ title: '新建分支', confirmAction: '新建', fields: [{ key: 'name', label: '分支名称', value: initialName }, { key: 'checkout', label: '创建后签出新分支', type: 'checkbox', value: 'false' }],
      execute: (v) => api.operation(repo.path, { kind: 'createBranch', commit: hash, name: v.name.trim(), checkout: v.checkout === 'true' }) });
  };
  const renameBranch = (branch: Branch) => {
    if (!repo) return;
    ask({ title: '重命名本地分支', confirmAction: '重命名', fields: [{ key: 'name', label: '新分支名称', value: branch.name }], execute: (v) => api.operation(repo.path, { kind: 'renameBranch', name: branch.name, newName: v.name.trim() }) });
  };
  const deleteBranch = (branch: Branch) => {
    if (!repo) return;
    void perform('检查本地分支', async () => {
      const { tip, merged } = await api.previewBranchDeletion(repo.path, branch.name);
      ask({ title: '删除本地分支', confirmAction: '删除', danger: true,
        description: merged
          ? `分支 ${branch.name} 的提交已合入当前分支。`
          : `分支 ${branch.name} 还有未合入当前分支的提交。删除后，未被其他分支或标签保留的提交可能无法找回。`,
        execute: () => api.operation(repo.path, { kind: 'deleteLocalBranch', name: branch.name, expectedTip: tip, allowUnmerged: !merged }) });
      return { message: '已检查本地分支', stdout: branch.name, stderr: '' };
    }, { refreshRepository: false });
  };
  const branchContext = (event: MouseEvent, branch: BranchTreeEntry) => {
    event.preventDefault(); event.stopPropagation();
    if (!repo || locked) return;
    const remoteTarget = branch.remote ? branch.unfetched?.remote ?? repo.remotes
      .filter((remote) => branch.name.startsWith(`${remote.name}/`))
      .sort((a, b) => b.name.length - a.name.length)[0]?.name : undefined;
    if (branch.remote) {
      setContext({ x: event.clientX, y: event.clientY, items: [
        { label: '签出', disabled: isOperating, action: () => checkout(branch) },
        { label: '新建本地分支', disabled: isOperating, action: () => ask({
          title: '新建本地分支', description: `新分支将跟踪 ${branch.name}。`, confirmAction: '新建',
          fields: [{ key: 'name', label: '本地分支名称', value: remoteBranchName(repo, branch, remoteTarget) }],
          execute: async (v) => {
            if (branch.unfetched) await api.fetchRemoteBranch(repo.path, branch.unfetched.remote, branch.unfetched.name);
            return api.createTrackingBranch(repo.path, v.name.trim(), branch.name);
          },
        }) },
        { label: '删除', danger: true, disabled: !repo.remotes.some((remote) => remote.name === remoteTarget && remote.pushUrls.length === 1),
          action: () => ask({ title: '删除远程分支', confirmAction: '删除', description: `将向远程发送删除 ${branch.name} 的请求，其他协作者将受到影响。`, danger: true, execute: async () => {
            const result = await api.operation(repo.path, { kind: 'deleteRemoteBranch', name: branch.name, ...(branch.unfetched && { remote: branch.unfetched.remote }) });
            refreshRemotes();
            return result;
          } }) },
      ] });
      return;
    }
    const items: ContextAction[] = [
      { label: '查看提交历史', action: () => browse(branchRef(branch), branch.name) },
      { label: '签出分支', disabled: branch.current || isOperating, action: () => checkout(branch) },
      { label: '基于此分支新建分支', disabled: isOperating || !branch.hash, action: () => createBranch(branch.hash) },
      { label: '合并到当前分支', disabled: branch.current || !repo.hasHead || isOperating, action: () => confirm('合并分支', '合并', `将 ${branch.name} 合并到当前分支 ${repo.branch}。需要干净的工作区。`, { kind: 'merge', commit: branch.hash }) },
      { label: '-' },
    ];
      const canSync = Boolean(branch.hash) && !isOperating;
      const canPush = repo.remotes.some((remote) => remote.name === pushRemote && remote.pushUrls.length === 1);
      const canFetch = branch.upstreamRef?.startsWith('refs/remotes/') &&
        repo.remotes.some((remote) => remote.name === branch.upstreamRemote && remote.fetchUrls.length === 1);
      const localUpstream = branch.upstreamRemote === '.' && branch.upstreamRef?.startsWith('refs/heads/') && Boolean(branch.sync);
      items.push(
      { label: '推送', disabled: !canSync || !canPush, action: () => synchronize('push', branch.name) },
      { label: '拉取', disabled: !canSync || (!canFetch && !localUpstream) || (!branch.current && branch.checkedOut),
        hint: '仅快进', action: () => synchronize('pull', branch.name) },
      { label: '提取', disabled: !canSync || !canFetch, action: () => synchronize('fetch', branch.name) },
      { label: '-' },
      { label: '重命名', disabled: isOperating || !branch.hash, action: () => renameBranch(branch) },
      { label: '设置跟踪分支', disabled: !branch.hash || !repo.branches.some((b) => b.remote), action: () => ask({ title: '设置跟踪分支', confirmAction: '跟踪', fields: [{ key: 'upstream', label: '远程跟踪分支', value: branch.upstream || repo.branches.find((b) => b.remote)?.name || '', options: repo.branches.filter((b) => b.remote).map((b) => ({ value: b.name, label: b.name })) }], execute: (v) => api.operation(repo.path, { kind: 'trackBranch', name: branch.name, upstream: v.upstream }) }) },
      { label: '取消跟踪分支', disabled: !branch.upstream, action: () => operation('取消跟踪分支', { kind: 'trackBranch', name: branch.name, upstream: null }) },
      { label: '删除', danger: true, disabled: branch.current || branch.checkedOut || isOperating,
        hint: branch.current || branch.checkedOut ? '此分支正在工作树中使用' : undefined, action: () => deleteBranch(branch) },
      );
    setContext({ x: event.clientX, y: event.clientY, items });
  };
  const compare = (commit: Commit, chosen: Commit[], file?: string) => {
    if (!repo) return;
    const from = chosen.length === 2 ? chosen[1] : commits.find((c) => c.hash === commit.parents[0]) ?? commits.find((c) => c.hash !== commit.hash);
    const to = chosen.length === 2 ? chosen[0] : commit;
    const options = commits.map((c) => ({ value: c.hash, label: `${c.hash.slice(0, 8)} · ${c.subject}` }));
    ask({ title: file ? '比较文件版本' : '比较提交', description: file, refreshRepository: false,
      fields: [{ key: 'from', label: '起始提交', value: from?.hash ?? commit.hash, options }, { key: 'to', label: '目标提交', value: to.hash, options }], confirmAction: '比较',
      execute: async (v) => { if (v.from === v.to) throw { message: '请选择两个不同的提交' }; const diff = file ? await api.compareFile(repo.path, v.from, v.to, file) : await api.compare(repo.path, v.from, v.to); review(repo.path, `比较 ${file ? `${file} · ` : ''}${v.from.slice(0, 8)} → ${v.to.slice(0, 8)}`, diff); return { message: '已比较提交', stdout: `${v.from}\n${v.to}`, stderr: '' }; } });
  };
  const navigate = (commit: Commit, direction: 'parents' | 'children') => {
    if (!repo) return;
    void perform('查找关联提交', async () => {
      const related = (await api.related(repo.path, commit.hash))[direction];
      if (!related.length) throw { message: direction === 'parents' ? '此提交没有父级' : '没有可见的子级提交' };
      if (related.length === 1) { browse(related[0].hash, `提交 ${related[0].hash.slice(0, 8)}`); showCommit(related[0], [related[0].hash]); }
      else ask({ refreshRepository: false, title: direction === 'parents' ? '选择父级提交' : '选择子级提交', fields: [{ key: 'hash', label: '提交', value: related[0].hash, options: related.map((c) => ({ value: c.hash, label: `${c.hash.slice(0, 8)} · ${c.subject}` })) }], confirmAction: '定位', execute: async (v) => { const target = related.find((c) => c.hash === v.hash)!; browse(target.hash, `提交 ${target.hash.slice(0, 8)}`); showCommit(target, [target.hash]); return { message: '已定位提交', stdout: target.hash, stderr: '' }; } });
      return { message: '已查找关联提交', stdout: '', stderr: '' };
    }, { refreshRepository: false });
  };
  const commitContext = (event: MouseEvent, commit: Commit) => {
    event.preventDefault(); event.stopPropagation();
    if (!repo || locked) return;
    const hashes = selectedHashes.includes(commit.hash) ? selectedHashes : [commit.hash];
    select(commit, hashes);
    const chosen = commits.filter((c) => hashes.includes(c.hash));
    if (fileHistory && !fileHistory.directory) {
      setContext({ x: event.clientX, y: event.clientY, items: [
        { label: '查看提交详情', action: () => showCommit(commit, hashes) },
        { label: '比较', disabled: commits.length < 2, action: () => compare(commit, chosen, fileHistory.path) },
        { label: '比较提交', disabled: commits.length < 2, action: () => compare(commit, chosen) },
      ] });
      return;
    }
    const target = { expectedBranch: repo.branch, expectedHead: repo.head };
    const canChangeBranch = !repo.detached && Boolean(repo.head) && !isOperating;
    const otherBranch = (revision?.startsWith('refs/heads/') || revision?.startsWith('refs/remotes/')) && revision !== `refs/heads/${repo.branch}`;
    const canCheckCommit = canChangeBranch && !otherBranch;
    const isHead = canCheckCommit && commit.hash === repo.head;
    let next = repo.head; let validSquash = canCheckCommit && chosen.length >= 2 && !repo.files.length;
    for (let i = 0; i < chosen.length && validSquash; i++) { const current = chosen.find((c) => c.hash === next); if (!current || current.parents.length > 1) validSquash = false; next = current?.parents[0] ?? ''; }
    const change = (kind: 'revert' | 'cherryPick') => ask({ title: kind === 'revert' ? '还原提交' : '挑拣提交', confirmAction: kind === 'revert' ? '还原' : '挑拣',
      description: `${commit.subject}（${commit.hash.slice(0, 8)}）\n${kind === 'revert' ? `在 ${repo.branch} 创建反向提交，撤销所选提交的影响。` : `将所选提交的更改应用到 ${repo.branch} 并创建提交。`}需要干净的工作区。`,
      fields: commit.parents.length > 1 ? [{ key: 'mainline', label: '主线父提交', value: '1', options: commit.parents.map((hash, i) => ({ value: String(i + 1), label: `${i + 1} · ${hash.slice(0, 12)}` })) }] : [],
      execute: (v) => historyTask(repo.path, kind === 'revert' ? '还原提交' : '挑拣提交', { kind, commit: commit.hash, mainline: v.mainline ? Number(v.mainline) : null, ...target }) });
    const items = (inCurrentHistory: boolean): ContextAction[] => [
      { label: '签出（分离 HEAD）', disabled: isOperating, action: () => confirm('签出提交', '签出', `签出 ${commit.hash}，进入分离 HEAD 状态。若需要保留后续新提交，请创建分支。`, { kind: 'checkout', commit: commit.hash }) },
      { label: '查看提交详情', action: () => showCommit(commit, hashes) },
      { label: '比较提交', disabled: commits.length < 2, action: () => compare(commit, chosen) },
      { label: '-' },
      { label: '新建分支', disabled: isOperating, action: () => createBranch(commit.hash) },
      { label: '新建标签', action: () => ask({ title: '新建本地标签', confirmAction: '新建', fields: [{ key: 'name', label: '标签名称', value: '' }, { key: 'annotation', label: '附注（轻量标签留空）', value: '', type: 'textarea', optional: true }], execute: (v) => api.operation(repo.path, { kind: 'createTag', commit: commit.hash, name: v.name.trim(), ...(v.annotation.trim() && { annotation: v.annotation }) }) }) },
      { label: '-' },
      { label: '还原', disabled: !inCurrentHistory, hint: '适用于当前本地分支历史中的提交', action: () => change('revert') },
      { label: '重置', disabled: !inCurrentHistory, hint: '适用于当前本地分支历史中的提交', children: [
        { label: '保留更改（--mixed）', action: () => confirm('重置并保留更改', '重置', `将 ${repo.branch} 重置到 ${commit.hash}。暂存区会重置，工作区内容保留，差异变为未暂存更改。`, { kind: 'reset', commit: commit.hash, mode: 'mixed', ...target }, true) },
        { label: '删除更改（--hard）', danger: true, action: () => confirm('重置并删除更改', '重置', `将 ${repo.branch} 重置到 ${commit.hash}，重置暂存区和工作区。受影响的本地更改将丢失，阻碍检出目标内容的未跟踪文件也可能被移除。`, { kind: 'reset', commit: commit.hash, mode: 'hard', ...target }, true) },
      ] },
      { label: '挑拣', disabled: !canChangeBranch, action: () => change('cherryPick') },
      { label: 'Squash 提交', disabled: !validSquash, hint: '选择当前本地分支末尾连续的至少两项普通提交，包含 HEAD；工作区需干净。', action: () => ask({ title: 'Squash 提交', confirmAction: '压缩', description: `将所选 ${chosen.length} 项提交合并为一个提交，重写当前分支历史，保留最终文件内容。请确认这些提交尚未共享。`, danger: true,
        fields: [{ key: 'message', label: '合并后的提交信息', value: [...chosen].reverse().map((c) => c.subject).join('\n\n'), type: 'textarea' }], execute: (v) => api.operation(repo.path, { kind: 'squash', commits: chosen.map((c) => c.hash), message: v.message, ...target }) }) },
      { label: '-' },
      { label: '转到子级', action: () => navigate(commit, 'children') },
      { label: '转到父级', disabled: !commit.parents.length, action: () => navigate(commit, 'parents') },
      { label: '-' },
      { label: '刷新', action: refresh },
      { label: `${divergence ? '✓ ' : ''}仅显示传出/传入`, disabled: !repo.upstream || repo.detached || Boolean(otherBranch), action: () => browse(`refs/heads/${repo.branch}`, divergence ? repo.branch : `${repo.branch} · 传出/传入`, !divergence) },
      { label: '-' },
      { label: '新建工作树', disabled: isOperating, action: () => ask({ title: '新建工作树', confirmAction: '新建', fields: [{ key: 'name', label: '新分支名称', value: '' }, { key: 'directory', label: '工作树目录', value: '', type: 'directory' }], execute: (v) => api.operation(repo.path, { kind: 'createWorktree', commit: commit.hash, name: v.name.trim(), directory: v.directory.trim() }) }) },
    ];
    const menu = { x: event.clientX, y: event.clientY, items: items(isHead) };
    setContext(menu);
    if (canCheckCommit && !isHead) {
      void api.currentBranchContainsCommit(repo.path, repo.branch, repo.head, commit.hash).then((belongs) => {
        if (belongs) setContext((current) => current === menu ? { ...menu, items: items(true) } : current);
      }).catch(() => { /* Keep history actions unavailable when the current branch cannot be verified. */ });
    }
  };
  const createStash = (files?: string[]) => {
    if (!repo) return;
    ask({ title: files ? '储藏所选文件' : '储藏更改', confirmAction: '储藏', description: files ? files.join('\n') : '保存暂存区和工作区的更改并清理已保存内容。忽略的文件不会加入储藏。', fields: [{ key: 'message', label: '储藏说明（可选）', value: '', optional: true }, { key: 'untracked', label: '包含未跟踪文件', value: 'true', type: 'checkbox' }], execute: (v) => api.operation(repo.path, { ...(files ? { kind: 'stashFiles' as const, files } : { kind: 'stashCreate' as const }), message: v.message, includeUntracked: v.untracked === 'true' }) });
  };
  const showStash = (stash: Stash) => {
    if (!repo) return;
    void perform('读取储藏详情', async () => { const diff = await api.stashDiff(repo.path, stash.hash); review(repo.path, `${stash.reference} · ${stash.message}`, diff); return { message: '已打开储藏详情', stdout: stash.hash, stderr: '' }; }, { refreshRepository: false });
  };
  const stashContext = (event: MouseEvent, stash: Stash) => {
    event.preventDefault(); event.stopPropagation();
    if (!repo || locked) return;
    setContext({ x: event.clientX, y: event.clientY, items: [
      { label: '查看储藏详情', action: () => showStash(stash) },
      { label: '应用储藏', disabled: isOperating, action: () => confirm('应用储藏', '应用', `应用 ${stash.reference}：${stash.message}，恢复暂存状态并保留储藏。发生冲突时储藏也会保留。`, { kind: 'stashApply', hash: stash.hash, pop: false }) },
      { label: '弹出储藏', disabled: isOperating, action: () => confirm('弹出储藏', '弹出', `应用 ${stash.reference}：${stash.message}，成功后删除该储藏。发生冲突时保留储藏。`, { kind: 'stashApply', hash: stash.hash, pop: true }) },
      { label: '-' },
      { label: '删除储藏', danger: true, action: () => confirm('删除储藏', '删除', `删除 ${stash.reference}：${stash.message}\n此操作不会将储藏内容应用到工作区。`, { kind: 'stashDrop', hash: stash.hash }, true) },
    ] });
  };
  const continueOperation = () => { if (repo?.operation) operation('继续 Git 操作', { kind: 'continue', operation: repo.operation }); };
  const abortOperation = () => { if (repo?.operation) confirm('中止 Git 操作', '中止', `中止当前 ${repo.operation} 操作，Git 将恢复操作前状态，冲突解决过程中所做的更改可能丢失。`, { kind: 'abort', operation: repo.operation }, true); };
  const skipEmptyCherryPick = () => confirm('跳过空 Cherry-pick', '跳过', '当前挑拣未产生待提交的更改。跳过这个提交？', { kind: 'skipEmptyCherryPick' });
  const dialogs = <>
    {context && <ContextMenu state={context} onClose={closeContext} />}
    {prompt && <Dialog title={prompt.title} onClose={() => { if (!locked) setPrompt(null); }} busy={locked}>
      <form className="dialog-form" onSubmit={(event) => { event.preventDefault(); if (!locked) void perform(prompt.title, () => prompt.execute(values), { after: () => setPrompt(null), refreshRepository: prompt.refreshRepository }); }}>
        {prompt.description && <p className={prompt.danger ? 'inline-notice' : 'muted'} style={{ whiteSpace: 'pre-wrap' }}>{prompt.description}</p>}
        {prompt.fields?.map((field) => field.type === 'checkbox' ? <label className="checkbox-field" key={field.key}><input type="checkbox" checked={values[field.key] === 'true'} disabled={locked} onChange={(event) => setValues({ ...values, [field.key]: String(event.target.checked) })} />{field.label}</label>
          : <label key={field.key}>{field.label}{field.options ? <select value={values[field.key]} disabled={locked} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}>{field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : field.type === 'textarea' ? <textarea aria-label={field.label} value={values[field.key]} required={!field.optional} disabled={locked} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />
              : <div className="path-field"><input value={values[field.key]} required={!field.optional} disabled={locked} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />{field.type === 'directory' && <button type="button" className="icon-button" aria-label="选择工作树目录" disabled={locked} onClick={() => { void api.chooseDirectory('选择工作树目录').then((directory) => { if (directory) setValues((previous) => ({ ...previous, [field.key]: directory })); }); }}><FolderOpen size={15} /></button>}</div>}</label>)}
        <div className="dialog-actions"><button type="button" disabled={locked} onClick={() => setPrompt(null)}>取消</button><button type="submit" className={prompt.danger ? 'danger-button' : 'primary'} disabled={locked}>{locked ? '正在执行…' : `确定${prompt.confirmAction}`}</button></div>
      </form>
    </Dialog>}
  </>;
  return { branchContext, commitContext, createStash, showStash, stashContext, dialogs, navigate, continueOperation, abortOperation, skipEmptyCherryPick, hasPrompt: Boolean(prompt) };
}
