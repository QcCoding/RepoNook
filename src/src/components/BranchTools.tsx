import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Star } from 'lucide-react';
import type { Branch, Commit, GitOperation, PerformAction, ProjectPreferences, Repository } from '../types';
import { api, asError, type GitTaskRequest } from '../lib/api';
import { Dialog } from './Dialog';

const modes = ['本地分支', '变基', '整理提交', '受保护推送'] as const;
type Mode = typeof modes[number];
type Step = { commit: Commit; verb: string };

export function BranchTools({ repository, preferences, onOptions, locked, dirty, pushRemote, perform, runTask, close, checkout }: {
  repository: Repository; preferences: ProjectPreferences; onOptions: (value: ProjectPreferences) => void;
  locked: boolean; dirty: boolean; pushRemote: string; perform: PerformAction;
  runTask: (label: string, action: (task: GitTaskRequest) => ReturnType<typeof api.operation>) => ReturnType<typeof api.operation>;
  close: () => void; checkout: (branch: Branch) => void;
}) {
  const [repo] = useState(repository);
  const [mode, setMode] = useState<Mode>('本地分支');
  const [merged, setMerged] = useState<Record<string,string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [filter, setFilter] = useState('');
  const [history, setHistory] = useState<Commit[]>([]);
  const [plan, setPlan] = useState<Step[]>([]);
  const [remoteHead, setRemoteHead] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState('');
  const [loading, setLoading] = useState(true);
  const favorites = preferences.favoriteBranches ?? [];
  const recent = preferences.recentBranches ?? [];
  const rank = (name: string) => favorites.includes(name) ? -100 : recent.includes(name) ? recent.indexOf(name) : 100;
  const branches = repo.branches.filter(b => !b.remote).sort((a,b) => rank(a.name) - rank(b.name));
  const remote = repo.remotes.find(r => r.name === pushRemote);
  const stale = repo.branch !== repository.branch || repo.head !== repository.head;
  const blocked = !!repository.operation || dirty || stale || locked || !repo.hasHead || repo.detached;
  const localTip = { expectedHead: repo.head, expectedBranch: repo.branch };
  const resetPlan = (commits: Commit[], count: number) => setPlan(commits.slice(0, count).reverse().map(commit => ({ commit, verb: 'pick' })));
  useEffect(() => {
    let active = true;
    setError(''); setLoading(true); setRemoteHead('');
    const read = async () => {
      if (mode === '本地分支') {
        const value = await api.mergedBranches(repo.path);
        if (active) setMerged(value);
      } else if (mode === '整理提交') {
        const page = await api.history(repo.path, 0, repo.head);
        const commits: Commit[] = [];
        for (const commit of page.commits) {
          if (commit.parents.length !== 1 || commits.length === 50) break;
          commits.push(commit);
        }
        if (active) { setHistory(commits); resetPlan(commits, 5); }
      } else if (mode === '受保护推送') {
        if (!remote || remote.pushUrls.length !== 1 || remote.fetchUrls.length !== 1 || remote.url !== remote.pushUrl) throw new Error('仅支持收发地址相同且唯一的远程库。');
        const rows = await api.remoteBranches(repo.path, remote.name);
        const tip = rows.find(row => row.name === repo.branch)?.hash;
        if (!tip) throw new Error('远程没有同名分支，请使用普通推送。');
        if (active) setRemoteHead(tip);
      }
    };
    void read().catch(reason => { if (active) setError(asError(reason).message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [mode, repo, remote]);

  const move = (index: number, by: number) => {
    const next = [...plan];
    next.splice(index + by, 0, ...next.splice(index, 1));
    setPlan(next);
  };
  const destination = branches.find(b => b.name === target);
  const titles = { 本地分支: '清理已合并分支', 变基: '变基当前分支', 整理提交: '重写提交历史', 受保护推送: '覆盖远程同名分支' };
  const title = titles[mode];
  const disabled = blocked || loading || !!error || (mode === '本地分支' ? !selected.length
    : mode === '受保护推送' ? !remoteHead || remoteHead === repo.head
    : !!repository.files.length || (mode === '变基' ? !destination : plan.find(step => step.verb !== 'drop')?.verb !== 'pick'));
  const apply = () => {
    if (disabled || !confirm || (mode === '受保护推送' && typed !== repo.branch)) return;
    void perform(title, async () => {
      if (mode === '本地分支') {
        const done: string[] = [];
        for (const name of selected) {
          try {
            await api.operation(repo.path, { kind: 'deleteLocalBranch', name, expectedTip: merged[name], allowUnmerged: false });
            done.push(name);
          } catch (reason) {
            setSelected(selected.filter(s => !done.includes(s)));
            throw { message: '已删除 ' + done.length + ' 个分支，停止于 ' + name, details: asError(reason).message };
          }
        }
        return { message: title, stdout: done.join('\n'), stderr: '' };
      }
      if (mode === '受保护推送' && remote) {
        const op: GitOperation = { kind: 'leasePush', ...localTip, remote: remote.name, expectedUrl: remote.pushUrl, expectedRemote: remoteHead };
        return runTask(title, task => api.operation(repo.path, op, task));
      }
      const interactive = mode === '整理提交';
      return api.operation(repo.path, { kind: 'rebase', ...localTip, target: interactive ? '' : target,
        expectedTarget: interactive ? history[plan.length - 1].parents[0] : destination!.hash,
        plan: interactive ? plan.map(step => [step.verb, step.commit.hash]) : [] });
    }, { after: close }).finally(() => setConfirm(false));
  };
  return <Dialog title="分支与历史管理" onClose={close} busy={locked} className="branch-tools">
    <div className="dialog-form">
      <div className="mode-tools">{modes.map(m => <button key={m} aria-pressed={mode === m} disabled={locked || confirm}
        onClick={() => { setMode(m); setTyped(''); }}>{m}</button>)}</div>
      <strong className="ellipsis" title={repo.branch}>{repo.branch} · {repo.head.slice(0,10)}</strong>
      {stale ? <p role="alert">分支已变化，请重新打开。</p> : dirty ? <p>存在未保存的编辑，请先保存。</p> : null}
      {error && <p role="alert">{error}</p>}
      {loading && <p>读取中…</p>}
      {mode === '本地分支' && !confirm && <>
        <input aria-label="筛选本地分支" value={filter} onChange={e => setFilter(e.target.value)} placeholder="筛选本地分支"/>
        <div className="branch-options">{branches.filter(b => b.name.toLowerCase().includes(filter.toLowerCase())).map(b => {
          const favorite = favorites.includes(b.name);
          const eligible = !b.current && !b.checkedOut && !favorite && Object.hasOwn(merged,b.name);
          return <div key={b.name}>
            <input type="checkbox" aria-label={'清理 ' + b.name} checked={selected.includes(b.name)} disabled={!eligible || locked}
              onChange={e => setSelected(e.target.checked ? [...selected,b.name] : selected.filter(n => n !== b.name))}/>
            <button className="icon-button" title={favorite ? '取消收藏' : '收藏分支'} aria-pressed={favorite} onClick={() => {
              onOptions({ favoriteBranches: favorite ? favorites.filter(n => n !== b.name) : [b.name,...favorites] });
              setSelected(selected.filter(n => n !== b.name));
            }}><Star size={14}/></button>
            <span className="ellipsis" title={b.name}>{b.name}</span>
            <small>{b.current ? '当前' : b.checkedOut ? '其他工作树' : eligible ? '已合并' : recent.includes(b.name) ? '最近使用' : ''}</small>
            <button disabled={b.current || b.checkedOut || blocked} onClick={() => { close(); checkout(b); }}>签出</button>
          </div>;
        })}</div>
      </>}
      {mode === '变基' && <label>变基到<select value={target} disabled={confirm} onChange={e => setTarget(e.target.value)}>
        <option value="">选择本地分支</option>{branches.filter(b => !b.current).map(b => <option key={b.name} value={b.name}>{b.name} · {b.hash}</option>)}
      </select></label>}
      {mode === '整理提交' && !loading && <>
        {!history.length ? <p>没有可整理的连续非合并提交。</p> : <label>从 HEAD 向前<select disabled={confirm} value={plan.length} onChange={e => resetPlan(history, +e.target.value)}>
          {history.map((c,i) => <option key={c.hash} value={i+1}>{i+1} 个提交 · {c.subject}</option>)}
        </select></label>}
        <div className="branch-options">{plan.map((s,i) => <div key={s.commit.hash}>
          <button className="icon-button" title="提前" disabled={confirm || !i} onClick={() => move(i,-1)}><ArrowUp size={14}/></button>
          <button className="icon-button" title="推后" disabled={confirm || i === plan.length-1} onClick={() => move(i,1)}><ArrowDown size={14}/></button>
          <span className="ellipsis" title={s.commit.subject}>{s.commit.hash.slice(0,7)} · {s.commit.subject}</span>
          <select aria-label={'操作 ' + s.commit.hash} value={s.verb} disabled={confirm} onChange={e => setPlan(plan.map(step => step === s ? { ...step, verb: e.target.value } : step))}>
            <option value="pick">保留</option><option value="fixup">合入前一项</option><option value="drop">丢弃</option>
          </select>
        </div>)}</div>
      </>}
      {mode === '受保护推送' && remoteHead && <p>{remote?.pushUrl}<br/>{pushRemote}/{repo.branch}：{remoteHead.slice(0,12)} → {repo.head.slice(0,12)}</p>}
      {(mode === '变基' || mode === '整理提交') && !!repository.files.length && <p>需要干净的工作区和暂存区。</p>}
      {confirm && <div className="inline-notice">
        {mode === '本地分支' ? <p>将删除以下本地分支：{selected.join('、')}</p> : mode === '受保护推送' ?
          <label>可能覆盖他人提交。输入分支名 {repo.branch} 确认<input value={typed} onChange={e => setTyped(e.target.value)}/></label>
          : <p>可能重写已共享的提交。若发生冲突，可在 Git 变更中继续或中止变基。</p>}
      </div>}
      <div className="dialog-actions"><button disabled={locked} onClick={() => confirm ? setConfirm(false) : close()}>{confirm ? '返回' : '取消'}</button>
        <button className={confirm ? 'danger-button' : 'primary'} disabled={disabled || confirm && mode === '受保护推送' && typed !== repo.branch}
          onClick={() => confirm ? apply() : setConfirm(true)}>{confirm ? '确定' : ''}{title}{mode === '本地分支' ? ' (' + selected.length + ')' : ''}</button>
      </div>
    </div>
  </Dialog>;
}
