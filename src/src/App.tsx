import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, ReactNode } from 'react';
import {
  ArrowDownToLine, ArrowUpFromLine, Check,
  ChevronRight, CircleCheck, CircleX, CodeXml, Download, FileCode2, Files,
  FolderGit2, FolderOpen, GitBranch, GitCommitHorizontal, GitFork, HardDrive, History as HistoryIcon,
  Folders, LoaderCircle, Moon, PanelBottom, Plus, Search,
  Settings2, Sun, Terminal, X,
} from 'lucide-react';
import logo from './assets/reponook.svg';
import { api, asError, desktop } from './lib/api';
import type { GitTaskRequest } from './lib/api';
import { changedPaths, fileName, keepLoadedHistory } from './lib/display';
import { LocalUpdateContext, retainEqual } from './lib/local-updates';
import { defaultPreferences, readPreferences, savePreferences } from './lib/preferences';
import { formatShortcut, matchesShortcut, ShortcutContext, type ShortcutAction } from './lib/shortcuts';
import { Dialog } from './components/Dialog';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { DiffViewer } from './components/DiffViewer';
import { History } from './components/History';
import { CommitChanges } from './components/CommitChanges';
import { Splitter } from './components/Splitter';
import { BranchTree } from './components/BranchTree';
import { CollapsibleSection } from './components/CollapsibleSection';
import { useGitActions } from './components/GitActions';
import { WindowControls } from './components/WindowControls';
import { RemoteManager } from './components/RemoteManager';
import { Changes } from './components/Changes';
import { Directory } from './components/Directory';
import { DocumentViewer, type DocumentSelection } from './components/DocumentViewer';
import type { SaveFile } from './components/FileEditor';
import { ConfirmationDialog } from './components/ConfirmationDialog';
import { CheckoutDialog } from './components/CheckoutDialog';
import type { BranchTreeEntry } from './components/BranchTree';
import { RepositorySelector } from './components/RepositorySelector';
import { RemoteBranches } from './components/RemoteBranches';
import { WorkbenchPanel, type TerminalRequest } from './components/WorkbenchPanel';
import { ConflictEditor } from './components/ConflictEditor';
import { SettingsDialog, defaultGitSettings } from './components/SettingsDialog';
import { ReflogDialog, WorktreeDialog } from './components/RepositoryManagement';
import { TagList } from './components/TagList';
import { remoteBranchName, tracks } from './lib/branches';
import type { Confirmation } from './components/ConfirmationDialog';
import type { ActionResult, AppError, Commit, DirectoryEntry, FileDiff, FileSelection, FileStatus, HistoryPage, LogEntry, Preferences, RemoteBranch, Repository, PerformAction, SyncOperation } from './types';
import type { BranchCheckout, CheckoutOutcome, CheckoutStrategy, LineHistoryEntry } from './types';

type Modal = 'clone' | 'init' | 'branch' | 'about' | 'shortcuts' | 'remotes' | 'settings' | 'tags' | 'worktrees' | 'reflog' | null;
const menuNames = ['文件', '仓库', '视图', '帮助'] as const;
type Menu = typeof menuNames[number];
type Tab = 'history' | 'diff' | 'review' | 'document' | 'conflict';
interface HistoryScope { revision: string | null; label: string; divergence: boolean; file?: { path: string; directory: boolean }; remote?: RemoteBranch }
const emptyHistory: HistoryPage = { commits: [], hasMore: false };
const initialHistoryScope: HistoryScope = { revision: 'HEAD', label: 'HEAD', divergence: false };

function currentHistoryScope(repository: Repository): HistoryScope {
  return { revision: repository.detached ? 'HEAD' : `refs/heads/${repository.branch}`, label: repository.branch, divergence: false };
}

async function historyPage(path: string, scope: HistoryScope, skip: number, query: string, fetchRemote = true) {
  if (!skip && scope.remote && fetchRemote) await api.fetchRemoteBranch(path, scope.remote.remote, scope.remote.name);
  if (query) return api.searchHistory(path, { query, skip, revision: scope.revision, divergence: scope.divergence, file: scope.file });
  return scope.file ? api.fileHistory(path, scope.file.path, scope.file.directory, skip) : api.history(path, skip, scope.revision, scope.divergence);
}

function ToolButton({ children, label, onClick, disabled, primary = false }: { children: ReactNode; label: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return <button className={`tool-button ${primary ? 'primary' : ''}`} onClick={onClick} disabled={disabled} title={label}>{children}<span>{label}</span></button>;
}

export default function App() {
  const [preferences, setPreferences] = useState<Preferences>(readPreferences);
  const startupPath = useRef(desktop ? preferences.lastRepositoryPath : null);
  const [repository, setRepository] = useState<Repository | null>(null);
  const repoRef = useRef<Repository | null>(null);
  const [gitVersion, setGitVersion] = useState('检测 Git…');
  const [gitSettings, setGitSettings] = useState(defaultGitSettings);
  const [loading, setLoading] = useState(Boolean(startupPath.current));
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlight = useRef(false);
  const refreshId = useRef(0);
  const pendingFocus = useRef(false);
  const [refreshCompleted, setRefreshCompleted] = useState(0);
  const [localRevision, setLocalRevision] = useState(0);
  const [changesRevision, setChangesRevision] = useState(0);
  const [manualRevision, setManualRevision] = useState(0);
  const [directoryRevision, setDirectoryRevision] = useState(0);
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const [gitTask, setGitTask] = useState<{ id: string; output: string; cancelling: boolean } | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const logId = useRef(0);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [branchInput, setBranchInput] = useState('');
  const [checkoutPrompt, setCheckoutPrompt] = useState<{ request: BranchCheckout; preview: Extract<CheckoutOutcome, { kind: 'confirm' }> } | null>(null);
  const [tab, setTab] = useState<Tab>('history');
  const [rightTab, setRightTab] = useState<'commit' | 'changes' | 'directory'>('changes');
  const [commitTabOpen, setCommitTabOpen] = useState(false);
  const [documentFile, setDocumentFile] = useState<DocumentSelection | null>(null);
  const [documentDirty, setDocumentDirty] = useState(false);
  const [diffDirty, setDiffDirty] = useState(false);
  const documentSave = useRef<(() => void) | null>(null);
  const diffSave = useRef<(() => void) | null>(null);
  const [diffDraftRevision, setDiffDraftRevision] = useState(0);
  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [conflictDirty, setConflictDirty] = useState(false);
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const diffIdentity = useRef('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [diffNotice, setDiffNotice] = useState('');
  const latestDiff = useRef({ diff, dirty: diffDirty });
  latestDiff.current = { diff, dirty: diffDirty };
  const [selectedCommit, setSelectedCommit] = useState<Commit | null>(null);
  const [inspectedCommit, setInspectedCommit] = useState<Commit | null>(null);
  const [commitSearch, setCommitSearch] = useState({ repository: '', commit: '', query: '' });
  const commitSearchQuery = commitSearch.repository === repository?.path && commitSearch.commit === inspectedCommit?.hash ? commitSearch.query : '';
  const [selectedHashes, setSelectedHashes] = useState<string[]>([]);
  const [historyScope, setHistoryScope] = useState<HistoryScope>(initialHistoryScope);
  const [historySearch, setHistorySearch] = useState('');
  const historyQuery = historySearch.trim();
  const scopeRef = useRef<HistoryScope>(initialHistoryScope);
  const historyRequest = useRef(0);
  const [scopedPage, setScopedPage] = useState<HistoryPage | null>(null);
  const latestHistoryPage = useRef(scopedPage);
  latestHistoryPage.current = scopedPage;
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyNotice, setHistoryNotice] = useState('');
  const [review, setReview] = useState<{ path: string; title: string; diff: FileDiff } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [amend, setAmend] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');
  const branchQuery = repoSearch.trim();
  const [remoteRevision, setRemoteRevision] = useState(0);
  const [pushTarget, setPushTarget] = useState<{ path: string; name: string } | null>(null);
  const [terminalRequest, setTerminalRequest] = useState<TerminalRequest | null>(null);
  const [outputRequest, setOutputRequest] = useState(0);
  const [terminalRuns, setTerminalRuns] = useState<Record<string, ReadonlySet<string>>>({});
  const terminalRunsRef = useRef(terminalRuns);
  const localBranches = repository?.branches.filter((branch) => !branch.remote) ?? [];
  if (repository?.branch && !repository.hasHead && !localBranches.some((branch) => branch.current)) {
    localBranches.unshift({ name: repository.branch, current: true, remote: false, hash: '', upstream: '' });
  }
  const workingFiles = repository?.files.filter((file) => !file.conflicted && (file.unstaged || file.untracked)) ?? [];
  const unmergedFiles = repository?.files.filter((file) => file.conflicted) ?? [];
  const stagedFiles = repository?.files.filter((file) => file.staged) ?? [];
  const conflicted = unmergedFiles.length > 0;
  const emptyCherryPick = repository?.operation === 'cherry-pick' && !repository.files.some((file) => !file.untracked);
  const canSubmit = Boolean(repository && !repository.operation && !conflicted && (stagedFiles.length || workingFiles.length || amend));
  const message = repository ? drafts[repository.path] ?? '' : '';
  const locked = Boolean(busy) || loading || Boolean(repository && terminalRuns[repository.path]);
  const pushRemote = repository?.remotes.find((item) => pushTarget?.path === repository.path && item.name === pushTarget.name)?.name ?? repository?.remotes[0]?.name ?? '';

  const patchPreferences = (patch: Partial<Preferences>) => setPreferences((previous) => ({ ...previous, ...patch }));
  const addLog = useCallback((label: string, body = '', failed = false) => {
    const text = body.length > 131072 ? `前面的输出已省略。\n${body.slice(-131072)}` : body;
    setLogs((previous) => [...previous.slice(-199), { id: ++logId.current, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), label, body: text, error: failed }]);
  }, []);
  const report = useCallback((value: unknown, label?: string) => {
    const issue = asError(value);
    setError(issue); setOutputRequest((value) => value + 1);
    addLog(label ? `失败 · ${label}` : issue.message, [label ? issue.message : '', issue.details].filter(Boolean).join('\n'), true);
    setPreferences((previous) => ({ ...previous, showOutput: true }));
  }, [addLog]);

  const changeHistoryScope = useCallback((scope: HistoryScope, preserve = false) => {
    scopeRef.current = scope;
    historyRequest.current++;
    setHistoryScope(scope);
    setHistoryNotice('');
    if (!preserve) { setHistorySearch(''); setScopedPage(null); setHistoryLoading(true); }
    setLoadingMore(false);
    if (!preserve) { setSelectedCommit(null); setSelectedHashes([]); }
  }, []);

  const selectCurrentHistory = useCallback((repo: Repository, preserve = false) => {
    changeHistoryScope(currentHistoryScope(repo), preserve);
    if (repo.detached) return;
    setPreferences((previous) => {
      const collapsedBranches = { ...previous.collapsedBranches };
      const parts = repo.branch.split('/');
      for (let index = 1; index < parts.length; index++) {
        delete collapsedBranches[`${repo.path}:local:${parts.slice(0, index).join('/')}`];
      }
      return { ...previous, collapsedSections: { ...previous.collapsedSections, local: false }, collapsedBranches };
    });
  }, [changeHistoryScope]);

  const refresh = useCallback(async (reason: 'manual' | 'focus' | 'open' | 'restore' | 'operation', path?: string) => {
    const quiet = reason === 'focus';
    const opening = reason === 'open' || reason === 'restore';
    const target = path ?? repoRef.current?.path;
    if (!target) return false;
    if (quiet && (refreshInFlight.current || busyRef.current || terminalRunsRef.current[target])) {
      pendingFocus.current = true;
      return false;
    }
    if (quiet) pendingFocus.current = false;
    const request = ++refreshId.current;
    refreshInFlight.current = true;
    if (opening) setLoading(true);
    else if (!quiet) setRefreshing(true);
    try {
      if (quiet) {
        const files = await api.changedFiles(target);
        if (request !== refreshId.current || repoRef.current?.path !== target) return false;
        if (busyRef.current || terminalRunsRef.current[target]) { pendingFocus.current = true; return false; }
        const next = { ...repoRef.current, files };
        repoRef.current = next;
        setRepository(previous => retainEqual(previous, next));
        setChangesRevision(value => value + 1);
        // Let changes and the active diff update before loading the remaining repository metadata.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (request !== refreshId.current) return false;
      }
      const next = await api.repository(target);
      if (request !== refreshId.current) return false;
      if (quiet && (busyRef.current || terminalRunsRef.current[target])) {
        pendingFocus.current = true;
        return false;
      }
      const previous = repoRef.current;
      const switched = previous?.path !== next.path;
      const currentScope = currentHistoryScope(next);
      const previousScope = previous && currentHistoryScope(previous);
      const { revision, divergence } = scopeRef.current;
      const followsCheckout = previousScope && revision === previousScope.revision &&
        (currentScope.revision !== previousScope.revision || currentScope.label !== previousScope.label);
      const missingBranch = revision !== currentScope.revision &&
        (revision?.startsWith('refs/heads/') || revision?.startsWith('refs/remotes/')) &&
        (!scopeRef.current.remote || previous?.branches.some((branch) => branch.remote && `refs/remotes/${branch.name}` === revision)) &&
        !next.branches.some((branch) => `refs/${branch.remote ? 'remotes' : 'heads'}/${branch.name}` === revision);
      repoRef.current = next;
      setRepository(previous => retainEqual(previous, next));
      if (quiet) setLocalRevision(value => value + 1);
      if (reason === 'manual' || opening) setManualRevision((value) => value + 1);
      if (!quiet) {
        setDirectoryRevision((value) => value + 1);
      }
      if (reason === 'manual') setRemoteRevision((value) => value + 1);
      setPushTarget((previous) => previous?.path === next.path && next.remotes.some((item) => item.name === previous.name) ? previous : null);
      if (switched) {
        setConfirmation(null); setModal(null);
        setSelection(null); setDiff(null); setTab('history'); setAmend(false); setPushTarget(null); setDocumentFile(null);
        setDocumentDirty(false); setDiffDirty(false);
        setCommitTabOpen(false); setInspectedCommit(null); setRightTab((previous) => previous === 'commit' ? 'changes' : previous);
        setRepoSearch(''); setCheckoutPrompt(null);
        setConflictFile(null); setConflictDirty(false); setReview(null);
      }
      if (opening || switched || followsCheckout || missingBranch || (divergence && !next.upstream)) {
        selectCurrentHistory(next, quiet && !switched);
      }
      if (opening) {
        setPushTarget(null);
        setError(null);
        setPreferences((previous) => ({ ...previous, lastRepositoryPath: next.path,
          recent: reason === 'open' ? [{ path: next.path, name: next.name, openedAt: new Date().toISOString() }, ...previous.recent.filter((item) => item.path !== next.path)].slice(0, 20) : previous.recent }));
        addLog('打开仓库', next.path);
      }
      return true;
    } catch (value) { if (request === refreshId.current && !quiet) report(value); return false; }
    finally { if (request === refreshId.current) { refreshInFlight.current = false; setLoading(false); setRefreshing(false); setRefreshCompleted(value => value + 1); } }
  }, [addLog, selectCurrentHistory, report]);

  useEffect(() => {
    if (pendingFocus.current && !refreshInFlight.current && !busyRef.current &&
        repoRef.current && !terminalRunsRef.current[repoRef.current.path]) void refresh('focus');
  }, [refreshCompleted, busy, terminalRuns, refresh]);

  const perform = useCallback<PerformAction>(async (label, operation, { after, refreshRepository = true } = {}) => {
    if (busyRef.current || (repoRef.current && terminalRunsRef.current[repoRef.current.path])) return;
    busyRef.current = true; setBusy(label); setError(null);
    addLog(`开始 · ${label}`);
    const currentPath = repoRef.current?.path;
    try {
      const result = await operation();
      addLog(`成功 · ${label}`, [result.message === label ? '' : result.message, result.stdout, result.stderr].filter(Boolean).join('\n'));
      await after?.();
    } catch (value) { report(value, label); }
    finally {
      if (refreshRepository && currentPath && currentPath === repoRef.current?.path) await refresh('operation', currentPath);
      busyRef.current = false; setBusy('');
    }
  }, [addLog, refresh, report]);

  const runGitTask = async (label: string, operation: (task: GitTaskRequest) => Promise<ActionResult>) => {
    const id = crypto.randomUUID();
    let output = '';
    setGitTask({ id, output, cancelling: false });
    patchPreferences({ showOutput: true });
    setOutputRequest((value) => value + 1);
    try {
      return await operation({ id, onOutput: (text) => {
        output = (output + text).slice(-32768);
        setGitTask((current) => current?.id === id ? { ...current, output } : current);
      } });
    } catch (error) {
      if (output) addLog(label, output);
      throw error;
    } finally {
      setGitTask((current) => current?.id === id ? null : current);
    }
  };
  const performGitTask = (label: string, operation: (task: GitTaskRequest) => Promise<ActionResult>, after?: () => void | Promise<void>) => {
    void perform(label, () => runGitTask(label, operation), { after });
  };
  const cancelGitTask = () => {
    if (!gitTask || gitTask.cancelling) return;
    const { id } = gitTask;
    setGitTask({ ...gitTask, cancelling: true });
    void api.cancelGitTask(id).catch((reason: unknown) => {
      setGitTask((current) => current?.id === id ? { ...current, cancelling: false } : current);
      report(reason);
    });
  };

  const discardConflictDraft = (action: () => void) => {
    if (!conflictDirty) { action(); return; }
    setConfirmation({ title: '放弃未保存的冲突结果', description: `${conflictFile} 的编辑还未保存。`, confirmAction: '放弃',
      onConfirm: () => { setConfirmation(null); action(); } });
  };
  const discardFileDraft = (view: 'document' | 'diff' | 'all', action: () => void) => {
    const documentPending = view !== 'diff' && documentDirty;
    const diffPending = view !== 'document' && diffDirty;
    if (!documentPending && !diffPending) { action(); return; }
    setConfirmation({ title: '放弃未保存的编辑', description: [documentPending && documentFile?.path, diffPending && selection?.path].filter(Boolean).join('\n'),
      confirmAction: '放弃', onConfirm: () => {
        setConfirmation(null);
        if (view === 'document') setDocumentDirty(false);
        if (view === 'diff') setDiffDirty(false);
        action();
      } });
  };
  const openRepository = async (path?: string) => {
    if (busyRef.current) return;
    try {
      const selected = path ?? await api.chooseDirectory('打开 Git 仓库');
      if (selected) {
        if ((conflictDirty || documentDirty || diffDirty) && selected !== repository?.path) {
          discardFileDraft('all', () => discardConflictDraft(() => { void refresh('open', selected); }));
        }
        else await refresh('open', selected);
      }
    } catch (value) { report(value); }
  };
  const submit = () => {
    if (!repository || !message.trim() || !canSubmit) return;
    const path = repository.path;
    const all = !stagedFiles.length && workingFiles.length > 0;
    const paths = all ? changedPaths(workingFiles) : null;
    const label = amend ? '修改最近一次提交' : all ? '提交全部更改' : '提交暂存更改';
    performGitTask(label, task => api.commit(path, message, amend, paths, task), () => {
      setDrafts(previous => ({ ...previous, [path]: '' })); setAmend(false);
    });
  };
  const refreshRemotes = useCallback(() => setRemoteRevision((value) => value + 1), []);
  const synchronize = (operation: SyncOperation, branch?: string) => {
    if (!repository) return;
    const label = operation === 'fetch' ? (branch ? '提取' : '获取远程更新') : operation === 'pull' ? '拉取（仅快进）' : '推送提交';
    const remote = operation === 'push' ? pushRemote : null;
    performGitTask(branch ? `${label} · ${branch}` : label, (task) => branch
      ? api.sync(repository.path, operation, remote, task, branch)
      : api.sync(repository.path, operation, remote, task), refreshRemotes);
  };
  const openFile = (file: FileSelection) => discardFileDraft('diff', () => {
    if (diffDirty) setDiffDraftRevision((current) => current + 1);
    setSelection(file); setTab('diff');
  });
  const openDocument = (file: DocumentSelection) => discardFileDraft('document', () => { setDocumentFile(file); setTab('document'); });
  const openLineHistory = (entry: LineHistoryEntry) => discardFileDraft('diff', () => {
    if (!repository) return;
    if (diffDirty) setDiffDraftRevision(value => value + 1);
    showCommit(entry.commit, [entry.commit.hash]);
    setCommitSearch({ repository: repository.path, commit: entry.commit.hash, query: '' });
    setSelection({ path: entry.path, commit: entry.commit.hash, staged: false, originalPath: entry.originalPath ?? undefined, targetLine: entry.line, targetSide: entry.side });
    setTab('diff');
  });
  const saveFile = (view: 'document' | 'diff'): SaveFile => (file, expected, content, onSaved) => {
    if (!repository) return;
    void perform('保存工作区文件', () => api.saveFile(repository.path, file, expected, content), { after: () => {
      onSaved();
      if (view === 'diff' && documentFile?.path === file && !documentDirty) {
        setDocumentFile((current) => current?.path === file ? { ...current } : current);
      }
      if (view === 'diff' || !diffDirty) {
        setSelection((current) => current?.path === file && !current.commit ? { ...current } : current);
      }
    } });
  };
  const editDocument = useCallback(() => {
    if (repoRef.current && documentFile) void api.openExternalEditor(repoRef.current.path, documentFile.path).catch(report);
  }, [documentFile, report]);
  const openConflict = (file: string) => {
    if (file === conflictFile) { setTab('conflict'); return; }
    discardConflictDraft(() => { setConflictDirty(false); setConflictFile(file); setTab('conflict'); });
  };
  const closeConflict = () => {
    setConflictFile(null); setConflictDirty(false);
    setTab((current) => current === 'conflict' ? 'history' : current);
  };
  const stageFiles = (files: FileStatus[], unstage: boolean) => {
    if (!repository || !files.length) return;
    if (!unstage && conflictDirty && files.some((file) => conflictFile === file.path)) { setTab('conflict'); return; }
    const paths = changedPaths(files, unstage ? 'indexStatus' : 'worktreeStatus');
    void perform(unstage ? '取消暂存' : '暂存文件', () => api.stage(repository.path, paths, unstage));
  };
  const discardFiles = (files: FileStatus[]) => {
    if (!repository || !files.length || locked) return;
    const repo = repository;
    void perform('检查待撤销文件', async () => {
      const preview = await api.previewDiscard(repo.path, files.map((file) => file.path));
      if (repoRef.current?.path === repo.path) {
        setConfirmation({ title: '撤销所选更改',
          description: `将撤销 ${preview.length} 个文件的未暂存更改。已跟踪文件恢复到暂存区版本，已暂存内容保留；未跟踪文件将从磁盘删除。被丢弃的内容无法通过 RepoNook 恢复。`,
          details: preview.map((file) => `${file.path}${file.untracked ? '（删除未跟踪文件）' : ''}`), confirmAction: '撤销',
          onConfirm: () => { void perform('撤销所选更改', () => api.discard(repo.path, preview), { after: () => setConfirmation(null) }); },
        });
      }
      return { message: '已检查待撤销文件，请确认', stdout: '', stderr: '' };
    }, { refreshRepository: false });
  };
  const applyDiffHunk = (hunk: number, discard: boolean) => {
    if (!repository || !selection || !diff || diffLoading || diffError || diffDirty || locked || selection.staged || selection.commit || selection.baseline || selection.originalPath) return;
    const selected = selection;
    const repo = repository;
    const expected = diff.content;
    const apply = () => {
      void perform(discard ? '撤销变更块' : '暂存变更块', () => api.applyDiffHunk(repo.path, selected.path, expected, hunk, discard ? 'discard' : 'stage'), { after: () => {
        if (discard) setConfirmation(null);
        setSelection((current) => current === selected ? { ...selected } : current);
        if (discard && documentFile?.path === selected.path && !documentDirty) setDocumentFile({ ...documentFile });
      } });
    };
    if (!discard) { apply(); return; }
    setError(null);
    setConfirmation({ title: '撤销变更块',
      description: `将撤销 ${selected.path} 的第 ${hunk + 1} 个变更块。其他变更块及暂存内容保留。\n被丢弃的内容无法通过 RepoNook 恢复。`,
      confirmAction: '撤销', onConfirm: apply,
    });
  };
  const ignoreItem = (entry: DirectoryEntry) => {
    if (!repository || locked || !entry.canIgnore) return;
    const repo = repository;
    void perform('检查忽略和取消跟踪范围', async () => {
      const preview = await api.previewIgnore(repo.path, entry.path);
      if (repoRef.current?.path === repo.path) setConfirmation({
        title: '忽略和取消跟踪项目',
        description: preview.trackedPaths.length
          ? `将 ${preview.path} 加入根目录 .gitignore，并取消跟踪 ${preview.trackedPaths.length} 个文件。磁盘文件保留，取消跟踪会作为删除记录进入暂存区。`
          : `将 ${preview.path} 加入根目录 .gitignore。磁盘文件保留。`,
        details: preview.trackedPaths.filter((file) => file !== preview.path), confirmAction: '忽略',
        onConfirm: () => { void perform('忽略和取消跟踪项目', () => api.ignore(repo.path, preview), { after: () => setConfirmation(null) }); },
      });
      return { message: '已检查忽略范围，请确认', stdout: '', stderr: '' };
    }, { refreshRepository: false });
  };
  const removeRecent = (item: { path: string; name: string }) => {
    setError(null);
    setConfirmation({ title: '移除最近仓库', description: `从最近打开中移除 ${item.name}？\n${item.path}\n仅移除访问记录，保留磁盘仓库和当前会话。`, confirmAction: '移除',
      onConfirm: () => { setPreferences((previous) => ({ ...previous, recent: previous.recent.filter((entry) => entry.path !== item.path) })); setConfirmation(null); },
    });
  };
  const runCheckout = (request: BranchCheckout, unfetched?: RemoteBranch, strategy?: CheckoutStrategy) => {
    if (!repository || locked) return;
    const path = repository.path;
    void perform('签出分支', async () => {
      if (unfetched) {
        const label = '获取目标远程分支';
        const fetched = await runGitTask(label, (task) => api.fetchRemoteBranch(path, unfetched.remote, unfetched.name, task));
        addLog(fetched.message, [fetched.stdout, fetched.stderr].filter(Boolean).join('\n'));
      }
      const outcome = await api.checkoutBranch(path, { ...request, ...(strategy && { strategy }) });
      if (outcome.kind === 'confirm') {
        setCheckoutPrompt({ request: { ...request, fingerprint: outcome.fingerprint }, preview: outcome });
        return { message: '等待选择签出方式', stdout: request.name, stderr: '' };
      }
      setCheckoutPrompt(null);
      changeHistoryScope({ revision: `refs/heads/${request.name}`, label: request.name, divergence: false });
      setTab('history');
      setDirectoryRevision((value) => value + 1);
      if (outcome.retainedChanges) showOutput();
      return outcome.result;
    });
  };
  const checkout = (branch: BranchTreeEntry) => {
    if (!repository || locked || branch.current) return;
    const tracking = branch.remote ? localBranches.filter((item) => tracks(item, branch.name) && (!item.checkedOut || item.current)) : [];
    const tracked = tracking.find((item) => item.current) ?? tracking[0];
    const remote = branch.unfetched?.remote ?? repository.remotes.filter((item) => branch.name.startsWith(`${item.name}/`))
      .sort((a, b) => b.name.length - a.name.length)[0]?.name;
    const request = branch.remote && !tracked
      ? { name: remoteBranchName(repository, branch, remote), upstream: branch.name }
      : { name: tracked?.name ?? branch.name };
    discardConflictDraft(() => runCheckout(request, branch.unfetched));
  };
  const loadMore = async () => {
    if (!repository || loadingMore || historyLoading) return;
    const path = repository.path;
    const scope = scopeRef.current;
    if (!scopedPage?.hasMore) return;
    const skip = scopedPage.commits.length;
    const request = historyRequest.current;
    setLoadingMore(true);
    try {
      const page = await historyPage(path, scope, skip, historyQuery);
      if (repoRef.current?.path !== path || request !== historyRequest.current) return;
      setScopedPage((previous) => {
        if (previous?.commits.length !== skip) return previous;
        const hashes = new Set(previous.commits.map((commit) => commit.hash));
        return { commits: [...previous.commits, ...page.commits.filter((commit) => !hashes.has(commit.hash))], hasMore: page.hasMore };
      });
    } catch (value) { if (repoRef.current?.path === path && request === historyRequest.current) report(value); }
    finally { if (request === historyRequest.current) setLoadingMore(false); }
  };

  const browseHistory = useCallback((revision: string | null, label: string, divergence = false) => {
    if (locked) return;
    changeHistoryScope({ revision, label, divergence });
    setTab('history');
  }, [changeHistoryScope, locked]);
  const browseFileHistory = (entry: Pick<DirectoryEntry, 'path' | 'directory'>) => {
    changeHistoryScope({ revision: null, label: `${entry.directory ? '目录' : '文件'}历史：${entry.path}`, divergence: false, file: { path: entry.path, directory: entry.directory } });
    setTab('history');
  };
  const changeHistorySearch = (value: string) => {
    setHistorySearch(value);
    if (value.trim() === historyQuery) return;
    historyRequest.current++; setScopedPage(null); setSelectedCommit(null); setSelectedHashes([]); setLoadingMore(false); setHistoryLoading(true);
  };
  const displayHistory = scopedPage ?? emptyHistory;
  const selectCommit = (commit: Commit, hashes: string[]) => {
    setSelectedCommit(commit); setSelectedHashes(hashes);
  };
  const showCommit = (commit: Commit, hashes: string[]) => {
    if (!commitTabOpen || inspectedCommit?.hash !== commit.hash) setCommitSearch({ repository: repository?.path ?? '', commit: commit.hash, query: '' });
    selectCommit(commit, hashes); setInspectedCommit(commit); setTab('history'); setCommitTabOpen(true); setRightTab('commit');
  };
  const closeCommitTab = () => {
    setCommitTabOpen(false); setRightTab((previous) => previous === 'commit' ? 'changes' : previous);
  };
  const actions = useGitActions({ runGitTask, repository, commits: displayHistory.commits, selectedHashes, locked, revision: historyScope.revision, divergence: historyScope.divergence, perform, browse: browseHistory, refreshRemotes, synchronize, pushRemote, checkout,
    fileHistory: historyScope.file, select: selectCommit, showCommit, review: (path, title, value) => { if (repoRef.current?.path === path) { setReview({ path, title, diff: value }); setTab('review'); } }, refresh: () => { void refresh('manual'); } });
  const branchTip = repository?.branches.find((branch) => `refs/${branch.remote ? 'remotes' : 'heads'}/${branch.name}` === historyScope.revision)?.hash ?? historyScope.remote?.hash;
  const upstreamTip = historyScope.divergence ? repository?.branches.find((branch) => branch.name === repository.upstream)?.hash : undefined;
  const historyTip = historyScope.divergence ? `${repository?.head}:${repository?.upstream}:${upstreamTip}`
    : historyScope.file || historyScope.revision === 'HEAD' || historyScope.revision === `refs/heads/${repository?.branch}` ? repository?.head : branchTip;
  const outgoingBranch = repository?.branches.find(branch => !branch.remote &&
    (historyScope.file || historyScope.divergence || historyScope.revision === 'HEAD' ? branch.current && !repository.detached : `refs/heads/${branch.name}` === historyScope.revision));
  const outgoingUpstream = repository?.branches.find(branch => outgoingBranch?.upstreamRef
    ? `refs/${branch.remote ? 'remotes' : 'heads'}/${branch.name}` === outgoingBranch.upstreamRef : branch.name === outgoingBranch?.upstream);
  const outgoingRevision = outgoingBranch?.upstream ? `refs/heads/${outgoingBranch.name}` : null;
  const outgoingKey = JSON.stringify([repository?.path, outgoingRevision, outgoingBranch?.hash, outgoingBranch?.upstream, outgoingUpstream?.hash, manualRevision, localRevision]);
  const [outgoing, setOutgoing] = useState<{ key: string; hashes: string[] }>();
  useEffect(() => {
    if (!repository?.hasHead || !outgoingRevision) return;
    let active = true;
    void api.outgoingCommits(repository.path, outgoingRevision).then(hashes => {
      if (active) setOutgoing({ key: outgoingKey, hashes });
    }).catch(reason => { if (active) { setOutgoing({ key: outgoingKey, hashes: [] }); report(reason); } });
    return () => { active = false; };
  }, [repository?.path, repository?.hasHead, outgoingRevision, outgoingKey, report]);
  const outgoingHashes = useMemo(() => new Set(outgoing?.key === outgoingKey ? outgoing.hashes : []), [outgoing, outgoingKey]);
  const loadedHistoryTip = useRef<string | undefined>(undefined);
  const loadedHistoryScope = useRef<HistoryScope | null>(null);
  const lastHistoryRequest = useRef({ scope: null as HistoryScope | null, path: '', manualRevision: 0 });
  useEffect(() => {
    if (!repository) return;
    const scope = scopeRef.current;
    const request = ++historyRequest.current;
    let active = true;
    const fetchRemote = lastHistoryRequest.current.scope !== scope || lastHistoryRequest.current.path !== repository.path ||
      lastHistoryRequest.current.manualRevision !== manualRevision;
    lastHistoryRequest.current = { scope, path: repository.path, manualRevision };
    const sameTip = historyTip !== undefined && loadedHistoryTip.current === historyTip;
    if (!scopedPage) setHistoryLoading(true);
    setLoadingMore(false);
    const load = () => { void historyPage(repository.path, scope, 0, historyQuery, fetchRemote).then(async (page) => {
      const loadedPage = latestHistoryPage.current;
      const keepCount = loadedPage?.commits.length ?? 0;
      const anchor = loadedHistoryScope.current === scope ? loadedPage?.commits.at(-1)?.hash : undefined;
      if (!sameTip) {
        while (page.hasMore && (page.commits.length < keepCount ||
            anchor && page.commits.length < keepCount + 100 && !page.commits.some(commit => commit.hash === anchor)) && active && historyRequest.current === request) {
          const more = await historyPage(repository.path, scope, page.commits.length, historyQuery, false);
          if (!more.commits.length) break;
          page = { commits: [...page.commits, ...more.commits], hasMore: more.hasMore };
        }
      }
      if (!active || historyRequest.current !== request) return;
      loadedHistoryTip.current = historyTip;
      loadedHistoryScope.current = scope;
      setHistoryNotice('');
      const currentPage = sameTip ? keepLoadedHistory(loadedPage, page) : page;
      setScopedPage(previous => retainEqual(previous, currentPage));
      setSelectedCommit((previous) => currentPage.commits.find((commit) => commit.hash === previous?.hash) ?? currentPage.commits[0] ?? null);
      setSelectedHashes((previous) => { const valid = previous.filter((hash) => currentPage.commits.some((commit) => commit.hash === hash)); return valid.length ? valid : currentPage.commits[0] ? [currentPage.commits[0].hash] : []; });
    }).catch((value: unknown) => { if (active && historyRequest.current === request) {
      if (scopedPage) setHistoryNotice(`${asError(value).message}，当前保留上次读取的历史。`);
      else report(value);
    } }).finally(() => { if (active && historyRequest.current === request) setHistoryLoading(false); }); };
    const timer = historyQuery ? window.setTimeout(load, 250) : undefined;
    if (timer === undefined) load();
    return () => { active = false; window.clearTimeout(timer); };
  }, [repository?.path, historyTip, manualRevision, localRevision, historyScope, historyQuery, report]);
  const toggleSection = (key: string) => patchPreferences({ collapsedSections: { ...preferences.collapsedSections, [key]: !preferences.collapsedSections[key] } });
  const fileTreeCollapsed = (scope: string) => {
    const prefix = `${repository?.path ?? ''}:${scope}:`;
    return Object.fromEntries(Object.entries(preferences.collapsedFiles).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]));
  };
  const toggleFileTree = (scope: string, path: string) => {
    const key = `${repository?.path ?? ''}:${scope}:${path}`;
    const fallback = scope === 'directory' && path !== '';
    setPreferences((previous) => ({ ...previous, collapsedFiles: { ...previous.collapsedFiles, [key]: !(previous.collapsedFiles[key] ?? fallback) } }));
  };
  const branchTreeOptions = (scope: 'local' | 'remote') => {
    const prefix = `${repository?.path ?? ''}:${scope}:`;
    const folders = Object.fromEntries(Object.entries(preferences.collapsedBranches).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]));
    const toggle = (path: string) => {
      if (branchQuery) return;
      const key = `${prefix}${path}`;
      setPreferences((previous) => ({ ...previous, collapsedBranches: { ...previous.collapsedBranches, [key]: !previous.collapsedBranches[key] } }));
    };
    return { folders, toggle };
  };
  const localTree = branchTreeOptions('local');
  const remoteTree = branchTreeOptions('remote');

  useEffect(() => { savePreferences(preferences); }, [preferences]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = preferences.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--editor-bg').trim());
  }, [preferences.theme]);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--ui-font-size', `${preferences.fontSize}px`);
  }, [preferences.fontSize]);
  useEffect(() => {
    const target = startupPath.current;
    startupPath.current = null;
    if (target) void refresh('restore', target);
  }, [refresh]);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void api.settings().then((value) => { if (active) setGitSettings(value); })
      .catch((value: unknown) => { if (active) report(value); });
    return () => { active = false; };
  }, [report]);
  useEffect(() => {
    if (!desktop) { setGitVersion('界面预览'); return; }
    let active = true;
    void api.detectGit().then((version) => { if (active) setGitVersion(version); }).catch((value: unknown) => { if (active) { setGitVersion('Git 不可用'); report(value); } });
    return () => { active = false; };
  }, [gitSettings.gitPath, report]);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    let wasBlurred = false;
    void api.onWindowFocusChanged((focused) => {
      if (active && wasBlurred && focused) void refresh('focus');
      wasBlurred = !focused;
    })
      .then((stop) => { if (active) unlisten = stop; else stop(); })
      .catch((reason: unknown) => { if (active) report(reason); });
    return () => { active = false; unlisten?.(); };
  }, [refresh, report]);
  const liveDiffRevision = selection?.commit ? 0 : changesRevision;
  useEffect(() => {
    if (!repository || !selection) return;
    let active = true;
    const identity = JSON.stringify([repository.path, selection]);
    const sameFile = diffIdentity.current === identity;
    if (!sameFile) { setDiff(null); setDiffError(''); setDiffNotice(''); diffIdentity.current = identity; }
    if (!sameFile || !latestDiff.current.diff) setDiffLoading(true);
    void api.diff(repository.path, selection).then((value) => {
      if (!active) return;
      setDiffError(''); setDiffNotice('');
      if (sameFile && latestDiff.current.dirty) {
        if (retainEqual(latestDiff.current.diff, value) !== latestDiff.current.diff) setDiffNotice('文件已在外部变化，已保留未保存的编辑。重新打开文件可读取最新内容。');
        return;
      }
      setDiff(previous => retainEqual(previous, value));
    }).catch((value: unknown) => { if (active) setDiffError(asError(value).message); }).finally(() => { if (active) setDiffLoading(false); });
    return () => { active = false; };
  }, [repository?.path, selection, liveDiffRevision]);
  const terminalBusy = useCallback((path: string, id: string, running: boolean) => {
    const previous = terminalRunsRef.current;
    if (Boolean(previous[path]?.has(id)) === running) return;
    const ids = new Set(previous[path]);
    if (running) ids.add(id); else ids.delete(id);
    const next = { ...previous };
    if (ids.size) next[path] = ids; else delete next[path];
    terminalRunsRef.current = next;
    setTerminalRuns(next);
  }, []);
  const requestTerminal = (newSession: boolean) => {
    if (!repository || !desktop || loading) return;
    if (preferences.outputHeight < 240) patchPreferences({ outputHeight: 240 });
    setTerminalRequest({ repository, newSession });
  };
  const openTerminal = () => requestTerminal(false);
  const showOutput = () => { patchPreferences({ showOutput: true }); setOutputRequest((value) => value + 1); };
  const copyRepositoryPath = async () => {
    if (!repository) return;
    try {
      await navigator.clipboard.writeText(repository.path);
      addLog('已复制仓库路径', repository.path);
    } catch (value) { report(value, '复制仓库路径'); }
  };
  const currentSave = tab === 'document' ? documentSave : tab === 'diff' ? diffSave : null;
  const canSaveCurrentFile = !locked && (tab === 'document' && documentDirty || tab === 'diff' && diffDirty && !diffLoading && !diffError);
  const saveCurrentFile = () => { if (canSaveCurrentFile) currentSave?.current?.(); };
  useEffect(() => {
    const closeMenu = () => setMenu(null);
    document.addEventListener('click', closeMenu);
    return () => document.removeEventListener('click', closeMenu);
  }, []);
  useEffect(() => {
    const disableDefault = (event: Event) => event.preventDefault();
    document.addEventListener('contextmenu', disableDefault);
    return () => document.removeEventListener('contextmenu', disableDefault);
  }, []);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
      if (modal || confirmation || checkoutPrompt || actions.hasPrompt) return;
      const shortcuts = preferences.shortcuts;
      const inTerminal = event.target instanceof Element && event.target.closest('.terminal-pane');
      const action = matchesShortcut(event, shortcuts.openTerminal) ? openTerminal
        : matchesShortcut(event, shortcuts.refresh) ? () => { if (!locked) void refresh('manual'); }
        : inTerminal ? null
        : matchesShortcut(event, shortcuts.openRepository) ? () => { if (!locked && desktop) void openRepository(); }
        : matchesShortcut(event, shortcuts.submit) ? () => { if (!locked) submit(); }
        : null;
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) action();
      }
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });

  const menuAction = (label: string, action: () => void, disabled = false, shortcut?: ShortcutAction) => (
    <button key={label} disabled={disabled} onClick={() => { setMenu(null); action(); }}>
      <span>{label}</span>{shortcut && <kbd>{formatShortcut(preferences.shortcuts[shortcut])}</kbd>}
    </button>
  );
  const menuContent: Record<Menu, ReactNode> = {
    文件: <>
      {menuAction('打开仓库', () => { void openRepository(); }, locked || !desktop, 'openRepository')}
      {menuAction('克隆仓库', () => { setPathInput(''); setUrlInput(''); setModal('clone'); }, locked || !desktop)}
      {menuAction('初始化仓库', () => { setPathInput(''); setModal('init'); }, locked || !desktop)}
      <hr />
      {menuAction('保存当前文件', saveCurrentFile, !canSaveCurrentFile, 'saveFile')}
      <hr />
      {menuAction('设置', () => setModal('settings'), locked)}
    </>,
    仓库: <>
      {menuAction('刷新仓库', () => { void refresh('manual'); }, !repository || locked, 'refresh')}
      {menuAction('复制仓库路径', copyRepositoryPath, !repository || loading)}
      {menuAction('在文件管理器中显示', () => { if (repository) void api.reveal(repository.path).catch(report); }, !repository || !desktop)}
      <hr />
      {menuAction('新建并切换分支', () => { setBranchInput(''); setModal('branch'); }, !repository?.hasHead || locked)}
      {menuAction('Reflog 恢复', () => { setError(null); setModal('reflog'); }, !repository || locked)}
      {menuAction('工作树管理', () => { setError(null); setModal('worktrees'); }, !repository || locked)}
      {menuAction('本地标签', () => { setError(null); setModal('tags'); }, !repository || locked)}
      {menuAction('远程库与凭据', () => { setError(null); setModal('remotes'); }, !repository || locked)}
    </>,
    视图: <>
      {menuAction(repository?.detached ? '查看当前 HEAD 历史' : '查看当前分支历史', () => {
        if (repository) { selectCurrentHistory(repository); setRepoSearch(''); setTab('history'); }
      }, !repository || locked)}
      <hr />
      {menuAction('打开命令行', openTerminal, !repository || !desktop || loading, 'openTerminal')}
      {menuAction(preferences.showOutput ? '关闭输出标签' : '显示输出标签', () => preferences.showOutput ? patchPreferences({ showOutput: false }) : showOutput())}
      <hr />
      {menuAction('恢复默认布局', () => patchPreferences({ leftWidth: defaultPreferences.leftWidth, rightWidth: defaultPreferences.rightWidth, outputHeight: defaultPreferences.outputHeight, showOutput: true }))}
    </>,
    帮助: <>
      {menuAction('自定义快捷键', () => setModal('shortcuts'))}
      {menuAction('关于 RepoNook', () => setModal('about'))}
    </>,
  };
  const closeModal = () => { if (!locked) setModal(null); };
  const chooseTarget = async () => { try { const selected = await api.chooseDirectory(modal === 'clone' ? '选择空目录作为克隆目标' : '选择仓库目录'); if (selected) setPathInput(selected); } catch (value) { report(value); } };
  const submitModal = (event: FormEvent) => {
    event.preventDefault();
    if (locked) return;
    if (modal === 'init' || modal === 'clone') {
      const target = pathInput.trim();
      discardFileDraft('all', () => discardConflictDraft(() => {
        const openTarget = async () => { setModal(null); await refresh('open', target); };
        if (modal === 'clone') performGitTask('克隆仓库', (task) => api.clone(urlInput.trim(), target, task), openTarget);
        else void perform('初始化仓库', () => api.init(target), { after: openTarget });
      }));
    } else if (repository && modal === 'branch') {
      void perform('创建并切换分支', () => api.branch(repository.path, branchInput.trim(), 'create'), { after: () => setModal(null) });
    }
  };

  return <LocalUpdateContext.Provider value={localRevision}><ShortcutContext.Provider value={preferences.shortcuts}><div className="app-shell" style={{ '--left-width': `${preferences.leftWidth}px`, '--right-width': `${preferences.rightWidth}px`, '--output-height': `${preferences.outputHeight}px` } as CSSProperties}>
    <header className="menubar"><div className="app-brand" title="RepoNook Git 工作台"><img src={logo} width={21} height={21} alt="" /><strong>RepoNook</strong></div><nav aria-label="主菜单">{menuNames.map((name) => <div className="menu-container" key={name} onClick={(event) => event.stopPropagation()}><button className={`menu-trigger ${menu === name ? 'active' : ''}`} onClick={() => setMenu(menu === name ? null : name)} aria-expanded={menu === name}>{name}</button>{menu === name && <div className="menu-popup">{menuContent[name]}</div>}</div>)}</nav><div className="window-drag-area" data-tauri-drag-region /><button className="icon-button" onClick={() => patchPreferences({ theme: preferences.theme === 'dark' ? 'light' : 'dark' })} title="切换主题" aria-label="切换主题">{preferences.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}</button><WindowControls /></header>
    <div className="main-toolbar"><RepositorySelector repository={repository} recent={preferences.recent} disabled={locked || !desktop} onOpen={(path) => { void openRepository(path); }} onRemove={removeRecent} /><div className="toolbar-divider" /><ToolButton label="获取" onClick={() => synchronize('fetch')} disabled={!repository?.remotes.length || locked}><Download size={15} /></ToolButton><ToolButton label="拉取" onClick={() => synchronize('pull')} disabled={!repository?.remotes.length || locked}><ArrowDownToLine size={15} /></ToolButton><ToolButton label="推送" onClick={() => synchronize('push')} disabled={!repository?.remotes.length || !repository.hasHead || repository.detached || locked}><ArrowUpFromLine size={15} /></ToolButton>
      <span className="spacer" />
      <select className="push-target" aria-label="推送目标" title={repository?.remotes.find((item) => item.name === pushRemote)?.pushUrl ?? '选择推送目标'} value={pushRemote} disabled={!repository?.remotes.length || locked}
        onChange={(event) => { if (repository) setPushTarget({ path: repository.path, name: event.target.value }); }}>
        {!repository?.remotes.length && <option value="">无推送目标</option>}{repository?.remotes.map((item, index) => <option value={item.name} key={item.name}>{item.name}{index === 0 ? '（默认）' : ''}</option>)}
      </select><button className="icon-button" title="远程库与凭据" aria-label="远程库与凭据" disabled={!repository || locked} onClick={() => { setError(null); setModal('remotes'); }}><Settings2 size={15} /></button></div>
    {!desktop && <div className="preview-banner"><CodeXml size={14} /><span>界面预览 · 运行 <code>npm run tauri dev</code> 后可操作真实 Git 仓库</span></div>}
    {error && <div className="error-banner" role="alert"><CircleX size={15} /><strong>{error.message}</strong><button onClick={showOutput}>查看输出</button><span className="spacer" /><button className="icon-button" onClick={() => setError(null)} aria-label="关闭错误"><X size={14} /></button></div>}
    <div className="workbench">
      <aside className="explorer"><div className="panel-heading"><span>资源管理器</span></div>
        <div className="explorer-search"><Search size={13} /><input placeholder="筛选分支" aria-label="筛选分支" value={repoSearch} onChange={(event) => setRepoSearch(event.target.value)} /></div>
        <div className="explorer-scroll"><CollapsibleSection title="本地分支" count={localBranches.length} collapsed={!branchQuery && Boolean(preferences.collapsedSections.local)} onToggle={() => toggleSection('local')} toggleDisabled={Boolean(branchQuery)} actions={<button className="icon-button" title="新建分支" aria-label="新建分支" onClick={() => { setBranchInput(''); setModal('branch'); }} disabled={!repository?.hasHead || locked}><Plus size={13} /></button>}>
          <BranchTree branches={localBranches} query={branchQuery} selected={historyScope.revision} collapsed={localTree.folders} onToggle={localTree.toggle}
            onSelect={(branch) => browseHistory(`refs/heads/${branch.name}`, branch.name)} onCheckout={checkout} onContext={actions.branchContext} />
          {!repository && <p className="panel-hint">打开仓库以浏览分支。</p>}</CollapsibleSection>
          <RemoteBranches key={repository?.path ?? ''} repository={repository} query={branchQuery} collapsed={Boolean(preferences.collapsedSections.remote)} onToggle={() => toggleSection('remote')}
            folders={remoteTree.folders} onFolderToggle={remoteTree.toggle} selected={historyScope.revision} onBrowse={(branch) => {
              if (locked) return;
              changeHistoryScope({ revision: `refs/remotes/${branch.name}`, label: branch.name, divergence: false, remote: branch.unfetched });
              setTab('history');
            }}
            onContext={actions.branchContext} onCheckout={checkout} revision={remoteRevision} locked={locked} />
        </div><div className="explorer-footer"><HardDrive size={13} /><span className="ellipsis" title={repository?.path}>{repository?.path ?? '本地 Git 工作区'}</span></div>
      </aside>
      <Splitter label="调整仓库面板宽度" value={preferences.leftWidth} min={180} max={360} onChange={(leftWidth) => patchPreferences({ leftWidth })} />
      <main className="center-column"><div className="editor-area">
        <div className="document-tabs" role="tablist" aria-label="文档标签">
          <button role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}><HistoryIcon size={14} /><span>{repository ? '提交历史' : '欢迎'}</span></button>
          {selection && <div className={`document-tab ${tab === 'diff' ? 'active' : ''}`}><button role="tab" aria-selected={tab === 'diff'} onClick={() => setTab('diff')} title={selection.path}><FileCode2 size={14} /><span className="ellipsis">{fileName(selection.path)}{diffDirty && ' •'}</span></button><button className="tab-close" aria-label="关闭差异标签" title="关闭" disabled={locked} onClick={() => discardFileDraft('diff', () => { setSelection(null); setDiff(null); if (tab === 'diff') setTab('history'); })}><X size={12} /></button></div>}
          {review?.path === repository?.path && review && <div className={`document-tab ${tab === 'review' ? 'active' : ''}`}><button role="tab" aria-selected={tab === 'review'} onClick={() => setTab('review')} title={review.title}><FileCode2 size={14} /><span className="ellipsis">{review.title}</span></button><button className="tab-close" aria-label="关闭比较或储藏标签" title="关闭" onClick={() => { setReview(null); if (tab === 'review') setTab('history'); }}><X size={12} /></button></div>}
          {documentFile && <div className={`document-tab ${tab === 'document' ? 'active' : ''}`}><button role="tab" aria-selected={tab === 'document'} onClick={() => setTab('document')} title={documentFile.path}><FileCode2 size={14} /><span className="ellipsis">{documentFile.mode === 'blame' ? '批注 · ' : ''}{fileName(documentFile.path)}{documentDirty && ' •'}</span></button><button className="tab-close" aria-label="关闭文件内容或批注标签" title="关闭" disabled={locked} onClick={() => discardFileDraft('document', () => { setDocumentFile(null); if (tab === 'document') setTab('history'); })}><X size={12} /></button></div>}
          {conflictFile && <div className={`document-tab ${tab === 'conflict' ? 'active' : ''}`}><button role="tab" aria-selected={tab === 'conflict'} onClick={() => setTab('conflict')} title={conflictFile}><FileCode2 size={14} /><span className="ellipsis">冲突 · {fileName(conflictFile)}{conflictDirty && ' •'}</span></button><button className="tab-close" aria-label="关闭冲突编辑" onClick={() => discardConflictDraft(closeConflict)} disabled={locked}><X size={12} /></button></div>}
        </div>
        {loading ? <div className="empty-state"><LoaderCircle size={30} className="spin" /><h3>正在打开仓库…</h3></div> : !repository ? <div className="welcome"><div className="welcome-topline"><img src={logo} width={18} height={18} alt="" /><span>RepoNook WORKBENCH</span><span className="version-pill">v0.1.0</span></div><h1>从一个仓库开始<span>让每次变更清晰可见。</span></h1><p className="welcome-description">在熟悉的工作台中管理代码、审查差异、追踪历史。</p><div className="welcome-actions"><button className="welcome-primary" disabled={!desktop || locked} onClick={() => { void openRepository(); }}><FolderOpen size={21} /><span><strong>打开本地仓库</strong><small>继续你的工作</small></span><ChevronRight size={16} /></button><button disabled={!desktop || locked} onClick={() => { setPathInput(''); setUrlInput(''); setModal('clone'); }}><Download size={21} /><span><strong>克隆远程仓库</strong><small>从一个远程地址开始</small></span><ChevronRight size={16} /></button><button disabled={!desktop || locked} onClick={() => { setPathInput(''); setModal('init'); }}><Plus size={21} /><span><strong>创建 Git 仓库</strong><small>记录项目的第一次提交</small></span><ChevronRight size={16} /></button></div><div className="welcome-bottom"><div><h3><Files size={15} />一个完整的工作流</h3><p className="welcome-flow">查看变更 <ChevronRight size={11} /> 审查差异 <ChevronRight size={11} /> 暂存提交</p><p className="muted">系统 Git · 原生桌面 · 你的现有配置</p><div className="welcome-decoration"><GitCommitHorizontal size={17} /><span /><GitCommitHorizontal size={17} /><span /><GitFork size={17} /></div></div></div></div>
          : tab === 'document' || tab === 'conflict' || tab === 'diff' ? null
          : tab === 'review' && review?.path === repository.path ? <DiffViewer diff={review.diff} selection={{ path: review.title, staged: false }} loading={false} error="" label="提交 / 储藏" repositoryPath={repository.path} onLineHistory={openLineHistory} />
          : <History outgoingHashes={outgoingHashes} repository={repository} history={displayHistory} selected={selectedCommit} onSelect={selectCommit} onLoadMore={() => { void loadMore(); }} loadingMore={loadingMore} selectedHashes={selectedHashes} onContext={actions.commitContext} scopeLabel={historyScope.label} notice={historyNotice} showGraph={!historyScope.file || historyScope.file.directory} query={historySearch} onSearch={changeHistorySearch} loading={historyLoading} onNavigate={actions.navigate} />}
        {repository && (selection || tab === 'diff') && <DiffViewer diff={diff} selection={selection} loading={diffLoading} error={diffError} notice={diffNotice} onStageHunk={(hunk) => applyDiffHunk(hunk, false)} onDiscardHunk={(hunk) => applyDiffHunk(hunk, true)} busy={locked || Boolean(modal || confirmation)} dirty={diffDirty} draftRevision={diffDraftRevision}
          searchQuery={commitTabOpen && selection?.commit === inspectedCommit?.hash ? commitSearchQuery : ''}
          hidden={tab !== 'diff' || loading} repositoryPath={repository.path} onSave={saveFile('diff')} onDirty={setDiffDirty} saveRef={diffSave} onLineHistory={openLineHistory} onEditWorktree={() => { if (selection) openDocument({ path: selection.path, mode: 'file' }); }} />}
        {repository && <DocumentViewer repositoryPath={repository.path} selection={documentFile} hidden={tab !== 'document' || loading} onHistory={browseHistory} onEdit={gitSettings.editorPath ? editDocument : undefined}
          busy={locked} onSave={saveFile('document')} onDirty={setDocumentDirty} saveRef={documentSave}
          onLineHistory={openLineHistory} />}
        {repository && conflictFile && <ConflictEditor key={`${repository.path}\0${conflictFile}`} repository={repository.path} file={conflictFile} active={tab === 'conflict' && !loading} locked={locked || Boolean(modal || confirmation)}
          layout={preferences.conflictLayout} onLayout={(conflictLayout) => patchPreferences({ conflictLayout })}
          onDirty={setConflictDirty} onResolved={closeConflict} onDiscardDraft={discardConflictDraft} perform={perform} onEdit={gitSettings.editorPath ? () => { void api.openExternalEditor(repository.path, conflictFile).catch(report); } : undefined} />}
      </div><WorkbenchPanel repository={repository} logs={logs} showOutput={preferences.showOutput} height={preferences.outputHeight} theme={preferences.theme} fontSize={preferences.fontSize} terminalRequest={terminalRequest} outputRequest={outputRequest} liveOutput={gitTask?.output}
        onShowOutput={(showOutput) => patchPreferences({ showOutput })} onHeight={(outputHeight) => patchPreferences({ outputHeight })} onBusy={terminalBusy} onNewTerminal={() => requestTerminal(true)} canOpenTerminal={Boolean(repository && desktop && !loading)}
        onClear={() => { setError(null); setConfirmation({ title: '清空输出', description: '清空当前会话的全部 Git 输出记录？清空后无法恢复。', confirmAction: '清空', onConfirm: () => { setLogs([]); setConfirmation(null); } }); }} />
      </main>
      <Splitter label="调整更改面板宽度" value={preferences.rightWidth} min={260} max={560} reverse onChange={(rightWidth) => patchPreferences({ rightWidth })} />
      <aside className="changes-panel"><div className="right-panel-header"><div className="right-panel-tabs" role="tablist" aria-label="右侧面板">
        {commitTabOpen && <div className={`right-panel-tab ${rightTab === 'commit' ? 'active' : ''}`}><button id="commit-changes-tab" role="tab" aria-selected={rightTab === 'commit'} aria-controls="commit-changes" onClick={() => setRightTab('commit')}>提交变更</button><button className="tab-close" aria-label="关闭提交变更标签" title="关闭提交变更" onClick={closeCommitTab}><X size={12} /></button></div>}
        <button role="tab" aria-selected={rightTab === 'changes'} className={rightTab === 'changes' ? 'active' : ''} onClick={() => setRightTab('changes')}>Git 变更</button><button role="tab" aria-selected={rightTab === 'directory'} className={rightTab === 'directory' ? 'active' : ''} onClick={() => setRightTab('directory')}>目录</button>
      </div>
      {repository && rightTab !== 'directory' && <button className="icon-button compact-changes-button" aria-label="合并单链目录" title={preferences.compactChanges ? '逐层显示目录' : '合并单链目录'} aria-pressed={preferences.compactChanges} onClick={() => patchPreferences({ compactChanges: !preferences.compactChanges })}><Folders size={15} /></button>}
      </div>
        {commitTabOpen && repository && <div id="commit-changes" role="tabpanel" aria-labelledby="commit-changes-tab" className="commit-inspector" hidden={rightTab !== 'commit'}>
          {inspectedCommit ? <CommitChanges key={`${repository.path}\0${inspectedCommit.hash}`} repositoryPath={repository.path} commit={inspectedCommit} compact={preferences.compactChanges}
            query={commitSearchQuery} onQueryChange={(query) => setCommitSearch({ repository: repository.path, commit: inspectedCommit.hash, query })}
            collapsed={fileTreeCollapsed('history')} onToggle={(path) => toggleFileTree('history', path)} onOpen={openFile} onError={report} /> : <p className="panel-hint">选择提交，查看详情和变更文件。</p>}
        </div>}
        {repository ? <Directory key={repository.path} repository={repository} revision={directoryRevision} visible={rightTab === 'directory'} locked={locked} collapsed={fileTreeCollapsed('directory')} onToggle={(path) => toggleFileTree('directory', path)} onOpen={(entry) => openDocument({ path: entry.path, mode: 'file' })} onHistory={browseFileHistory} onCompare={(entry) => { if (entry.canCompare) openFile({ path: entry.path, staged: false, baseline: 'head' }); }} onIgnore={ignoreItem} onBlame={(entry) => openDocument({ path: entry.path, mode: 'blame' })} /> : rightTab === 'directory' && <p className="panel-hint">打开仓库后浏览工作目录。</p>}
        <div className="git-changes-content" hidden={rightTab !== 'changes'}><div className="changes-branch"><GitBranch size={14} /><strong className="ellipsis">{repository?.branch ?? '未打开仓库'}</strong>{repository && <span className="count">{repository.files.length}</span>}</div>{repository?.operation && <div className="operation-state"><strong>正在进行 {repository.operation}</strong><p>{conflicted ? '打开未合并的文件，接受合并后继续。' : emptyCherryPick ? '当前挑拣没有待提交的更改。' : '可继续完成或中止当前操作。'}</p><div>{emptyCherryPick ? <button disabled={locked} onClick={actions.skipEmptyCherryPick}>跳过空提交</button> : <button disabled={locked || conflicted} onClick={actions.continueOperation}>继续操作</button>}<button disabled={locked} onClick={actions.abortOperation}>中止操作</button></div></div>}
        <div className="changes-scroll">
          <Changes key={repository?.path ?? 'welcome'} working={workingFiles} staged={stagedFiles} unmerged={unmergedFiles} locked={locked} collapsed={preferences.collapsedSections} onToggle={toggleSection} onOpen={openFile} onOpenDocument={(file) => openDocument({ path: file.path, mode: 'file' })} onHistory={(file) => browseFileHistory({ path: file.originalPath ?? file.path, directory: false })} onConflict={openConflict} onStash={repository?.hasHead && !repository.operation && !conflicted ? actions.createStash : undefined} onStage={stageFiles} onDiscard={discardFiles} rootLabel={repository?.path ?? ''} compact={preferences.compactChanges} treeCollapsed={fileTreeCollapsed} onTreeToggle={toggleFileTree} />
          <CollapsibleSection title="储藏" count={repository?.stashes.length ?? 0} collapsed={Boolean(preferences.collapsedSections[`stashes:${repository?.path ?? ''}`])} onToggle={() => toggleSection(`stashes:${repository?.path ?? ''}`)} actions={<button className="icon-button" aria-label="储藏更改" title="储藏更改" onClick={() => actions.createStash()} disabled={locked || !repository?.hasHead || !repository.files.length || conflicted || Boolean(repository.operation)}><Plus size={14} /></button>}>
            {!!repository?.stashes.length && <div className="stash-repository" title={repository.path}>当前仓库：{repository.name}</div>}
            {repository?.stashes.map((stash) => <button className="stash-row" key={`${repository.path}:${stash.hash}`} aria-label={stash.message + ' ' + stash.reference} onClick={() => actions.showStash(stash)} onContextMenu={(event) => actions.stashContext(event, stash)} disabled={locked} title={stash.message + '\n右键应用、弹出或删除'}><FolderGit2 size={14} /><span className="ellipsis">{stash.message}</span><span className="muted">{stash.reference}</span></button>)}
          </CollapsibleSection>
          {repository && !repository.files.length && <div className="clean-state"><CircleCheck size={25} strokeWidth={1.4} /><span>工作区干净</span><small>没有待提交的更改</small></div>}
        </div>
        <form className="commit-form" onSubmit={(event) => { event.preventDefault(); submit(); }}><textarea aria-label="提交信息" placeholder="输入提交信息…" value={message} disabled={!repository || locked} onChange={(event) => { if (repository) setDrafts((previous) => ({ ...previous, [repository.path]: event.target.value })); }} /><label className="amend-option"><input type="checkbox" checked={amend} disabled={!repository?.hasHead || locked || Boolean(repository.operation)} onChange={(event) => { const checked = event.target.checked; setAmend(checked); if (repository) setDrafts((previous) => ({ ...previous, [repository.path]: checked ? message || repository.headMessage : '' })); }} />修改最近一次提交</label>{amend && <p className="amend-hint">Amend 将重写最近提交；请确认该提交尚未共享。</p>}{!stagedFiles.length && !!workingFiles.length && <p className="commit-scope">将提交全部更改，包含未跟踪文件。</p>}<button type="submit" className="commit-button" disabled={locked || !message.trim() || !canSubmit}>{busy ? <LoaderCircle size={15} className="spin" /> : <Check size={16} />}<span>{busy || (amend ? '修改最近提交' : stagedFiles.length ? '提交暂存更改' : '提交全部更改')}</span></button></form>
        </div>
      </aside>
    </div>
    <footer className="statusbar"><span className="status-brand"><img src={logo} width={16} height={16} alt="" /></span>{repository ? <><span><GitBranch size={12} />{repository.branch}</span><span><Files size={12} />{repository.files.length} 个更改</span></> : <span><CircleCheck size={12} />就绪</span>}<span className="spacer" />{(busy || loading || refreshing) && <span><LoaderCircle size={12} className="spin" />{busy || (loading ? '打开仓库…' : '刷新中…')}</span>}{gitTask && !modal && <button onClick={cancelGitTask} disabled={gitTask.cancelling}>{gitTask.cancelling ? '正在取消…' : '取消 Git 任务'}</button>}<button onClick={openTerminal} disabled={!repository || !desktop || loading} title="打开命令行"><Terminal size={13} />命令行</button><button onClick={() => preferences.showOutput ? patchPreferences({ showOutput: false }) : showOutput()} title="显示或关闭输出"><PanelBottom size={13} />输出</button><span className="git-version">{gitVersion}</span></footer>
    {actions.dialogs}
    {confirmation && <ConfirmationDialog request={confirmation} busy={locked} error={error?.message} onClose={() => { if (!locked) setConfirmation(null); }} />}
    {checkoutPrompt && <CheckoutDialog name={checkoutPrompt.request.name} preview={checkoutPrompt.preview} busy={locked} error={error?.message}
      onClose={() => { if (!locked) setCheckoutPrompt(null); }} onConfirm={(strategy) => runCheckout(checkoutPrompt.request, undefined, strategy)} />}
    {modal === 'remotes' && repository && <RemoteManager key={repository.path} repository={repository} busy={locked} error={error} run={perform} onClose={() => { if (!locked) setModal(null); }} />}
    {modal === 'settings' && <SettingsDialog settings={gitSettings} fontSize={preferences.fontSize} onClose={closeModal}
      onSaved={(value, fontSize) => { setGitSettings(value); patchPreferences({ fontSize }); setModal(null); }} />}
    {modal === 'reflog' && repository && <ReflogDialog repository={repository} locked={locked} error={error?.message} perform={perform} onClose={closeModal} />}
    {modal === 'worktrees' && repository && <WorktreeDialog repository={repository} locked={locked} error={error?.message} perform={perform} onClose={closeModal} onOpen={path => { setModal(null); void openRepository(path); }} />}
    {modal === 'tags' && repository && <TagList repository={repository} locked={locked} error={error && [error.message, error.details].filter(Boolean).join('\n') || undefined} perform={perform} onClose={closeModal}
      onOpen={(tag) => { setModal(null); browseHistory(`refs/tags/${tag.name}`, `标签 · ${tag.name}`); }} />}
    {modal === 'shortcuts' && <ShortcutsDialog shortcuts={preferences.shortcuts} onSave={(shortcuts) => { patchPreferences({ shortcuts }); setModal(null); }} onClose={() => setModal(null)} />}
    {modal && modal !== 'worktrees' && modal !== 'reflog' && modal !== 'remotes' && modal !== 'settings' && modal !== 'tags' && modal !== 'shortcuts' && <Dialog title={modal === 'clone' ? '克隆远程仓库' : modal === 'init' ? '初始化仓库' : modal === 'branch' ? '新建并切换分支' : '关于 RepoNook'} onClose={closeModal} busy={locked}>
      {gitTask && <div className="git-task-progress"><span className="ellipsis" role="status">{gitTask.output.trimEnd().split('\n').at(-1) || busy}</span><button type="button" onClick={cancelGitTask} disabled={gitTask.cancelling}>{gitTask.cancelling ? '正在取消…' : '取消 Git 任务'}</button></div>}
      {modal === 'about' ? <div className="about-content"><div className="about-brand"><img src={logo} width={36} height={36} alt="" /><h2>RepoNook <small>0.1.0</small></h2></div><p>管理仓库、审查差异、追踪提交历史。</p><p className="muted">使用系统 Git，兼容现有配置与凭据。</p><div className="about-tech"><span><Settings2 size={14} />{gitVersion}</span></div><button className="primary dialog-ok" onClick={closeModal}>确定</button></div>
        : <form className="dialog-form" onSubmit={submitModal}>
          {(modal === 'clone' || modal === 'init') && <>{modal === 'clone' && <label>远程地址<input autoFocus value={urlInput} onChange={(event) => setUrlInput(event.target.value)} placeholder="https://github.com/owner/repository.git" required disabled={locked} /></label>}<label>{modal === 'clone' ? '目标目录（新目录或空目录）' : '仓库目录'}<div className="path-field"><input autoFocus={modal !== 'clone'} aria-label="仓库目录" value={pathInput} onChange={(event) => setPathInput(event.target.value)} placeholder="输入本地目录的完整路径" required disabled={locked} /><button type="button" className="icon-button" aria-label="浏览目录" onClick={() => { void chooseTarget(); }} disabled={locked}><FolderOpen size={16} /></button></div></label>{modal === 'init' && <p className="muted">在目标目录执行 git init，保留目录内现有文件。</p>}</>}
          {modal === 'branch' && <label>分支名称<input autoFocus value={branchInput} onChange={(event) => setBranchInput(event.target.value)} placeholder="feature/my-change" required disabled={locked} /></label>}
          {error && <p className="form-error">{error.message}</p>}
          <div className="dialog-actions"><button type="button" onClick={closeModal} disabled={locked}>取消</button><button type="submit" className="primary" disabled={locked}>{locked && <LoaderCircle size={14} className="spin" />}{locked ? busy || '正在打开…' : modal === 'clone' ? '确定克隆' : modal === 'init' ? '确定初始化' : modal === 'branch' ? '确定新建' : '确定打开'}</button></div>
        </form>}
    </Dialog>}
  </div></ShortcutContext.Provider></LocalUpdateContext.Provider>;
}
