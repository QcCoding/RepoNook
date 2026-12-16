import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import type { ActionResult, AppError, BlameResult, BranchDeletionPreview, CommitFile, ConflictFile, CredentialInfo, DirectoryEntry, DiscardFile, FileDiff, FileSelection, GitOperation, GitSettings, GitTag, ReflogEntry, WorktreeInfo, HistoryPage, HistorySearch, IgnorePreview, PathCompletion, RelatedCommits, RemoteBranch, RemoteInput, Repository, TerminalEvent, TerminalCompletionContext } from '../types';
import type { BranchCheckout, CheckoutOutcome, CommitSync } from '../types';
import type { FileStatus } from '../types';
import type { ExternalApplication, FileApplication } from './file-preview';

export const desktop = isTauri();

function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!desktop) return Promise.reject({ message: '请在 RepoNook 桌面应用中操作仓库', details: '在工程的 src/ 目录运行 npm run tauri dev 启动完整应用。当前为界面预览。' } satisfies AppError);
  return invoke<T>(name, args);
}

export interface GitTaskRequest { id: string; onOutput: (text: string) => void }

function taskArguments(task: GitTaskRequest) {
  const onOutput = new Channel<{ text: string }>();
  onOutput.onmessage = ({ text }) => task.onOutput(text);
  return { taskId: task.id, onOutput };
}

export const api = {
  onWindowFocusChanged: (handler: (focused: boolean) => void) => getCurrentWindow().listen<boolean>('workbench-focus-changed', ({ payload }) => handler(payload)),
  detectGit: () => command<string>('detect_git'),
  settings: () => command<GitSettings>('get_settings'),
  saveSettings: (settings: GitSettings) => command<GitSettings>('save_settings', { settings }),
  repository: (path: string) => command<Repository>('get_repository', { path }),
  mergedBranches: (path: string) => command<Record<string, string>>('merged_branches', { path }),
  reflog: (path: string, branch: string | null, skip: number) => command<ReflogEntry[]>('get_reflog', { path, branch, skip }),
  worktrees: (path: string) => command<WorktreeInfo[]>('get_worktrees', { path }),
  tags: (path: string) => command<GitTag[]>('get_tags', { path }),
  history: (path: string, skip: number, revision: string | null = null, divergence = false) => command<HistoryPage>('get_history', { path, skip, revision, divergence }),
  commitSync: (path: string, revision: string) => command<CommitSync>('get_commit_sync', { path, revision }),
  searchHistory: (path: string, search: HistorySearch) => command<HistoryPage>('search_history', { path, search }),
  diff: (path: string, file: FileSelection) => command<FileDiff>('get_diff', { path, file: file.path, staged: file.staged, commit: file.commit ?? null, baseline: file.baseline ?? null, original: file.originalPath ?? null }),
  directory: (path: string) => command<DirectoryEntry[]>('get_directory', { path }),
  searchDirectory: (path: string, search: import('../types').DirectorySearch) => command<import('../types').DirectorySearchResult>('search_directory', { path, search }),
  directoryChildren: (path: string, directory: string) => command<DirectoryEntry[]>('get_directory_children', { path, directory }),
  checkCopyFiles: (path: string, files: string[]) => command<void>('check_copy_files', { path, files }),
  copyFiles: (path: string, files: string[]) => command<void>('copy_files', { path, files }),
  openInFileManager: (path: string, file: string) => command<void>('open_in_file_manager', { path, file }),
  renameEntry: (path: string, file: string, directory: boolean, name: string) =>
    command<ActionResult>('rename_entry', { path, file, directory, name }),
  deleteEntry: (path: string, file: string, directory: boolean) => command<ActionResult>('delete_entry', { path, file, directory }),
  changedFiles: (path: string) => command<FileStatus[]>('get_changed_files', { path }),
  readFile: (path: string, file: string) => command<FileDiff>('read_file', { path, file }),
  readHexPage: (path: string, file: string, offset: number) =>
    command<{ size: number; offset: number; bytes: number[] }>('read_hex_page', { path, file, offset }),
  fileApplications: (path: string, file: string) => command<FileApplication[]>('file_applications', { path, file }),
  extensionApplications: (extension: string) => command<FileApplication[]>('extension_applications', { extension }),
  openWithApplication: (path: string, file: string, application: ExternalApplication) =>
    command<void>('open_with_application', { path, file, application }),
  saveFile: (path: string, file: string, expected: string, content: string) => command<ActionResult>('save_worktree_file', { path, file, expected, content }),
  filePreview: async (path: string, file: string) => {
    const bytes = await command<ArrayBuffer | number[]>('read_file_preview', { path, file });
    return Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes;
  },
  openExternalEditor: (path: string, file: string) => command<void>('open_external_editor', { path, file }),
  fileHistory: (path: string, file: string, directory: boolean, skip: number) => command<HistoryPage>('get_file_history', { path, file, directory, skip }),
  blame: (path: string, file: string) => command<BlameResult>('get_blame', { path, file }),
  lineAnnotations: (path: string, file: string, content: string, revision?: string) => command<import('../types').LineAttribution[]>('get_line_annotations', { path, file, content, revision: revision ?? null }),
  lineHistory: (path: string, file: string, revision: string, line: number, skip = 0) => command<import('../types').LineHistoryPage>('get_line_history', { path, file, revision, line, skip }),
  previewIgnore: (path: string, file: string) => command<IgnorePreview>('preview_ignore', { path, file }),
  ignore: (path: string, expected: IgnorePreview) => command<ActionResult>('ignore_item', { path, expected }),
  commitFiles: (path: string, hash: string) => command<CommitFile[]>('get_commit_files', { path, hash }),
  conflict: (path: string, file: string) => command<ConflictFile>('get_conflict', { path, file }),
  saveConflict: (path: string, file: string, expected: string, content: string | null) => command<ConflictFile>('save_conflict', { path, file, expected, content }),
  stageConflict: (path: string, file: string, expected: string) => command<ActionResult>('stage_conflict', { path, file, expected }),
  init: (path: string) => command<ActionResult>('init_repository', { path }),
  clone: (url: string, path: string, task: GitTaskRequest) => command<ActionResult>('clone_repository', { url, path, ...taskArguments(task) }),
  stage: (path: string, files: string[], unstage: boolean, task?: GitTaskRequest) => command<ActionResult>('stage_files', {
    path, files, unstage, ...(task ? taskArguments(task) : { onOutput: new Channel() }),
  }),
  previewDiscard: (path: string, files: string[]) => command<DiscardFile[]>('preview_discard', { path, files }),
  discard: (path: string, files: DiscardFile[]) => command<ActionResult>('discard_files', { path, files }),
  applyDiffHunk: (path: string, file: string, expected: string, hunk: number, operation: 'stage' | 'unstage' | 'discard') => command<ActionResult>('apply_diff_hunk', { path, file, expected, hunk, operation }),
  commit: (path: string, message: string, amend: boolean, paths: string[] | null, task: GitTaskRequest) => command<ActionResult>('commit_changes', { path, message, amend, paths, ...taskArguments(task) }),
  operation: (path: string, operation: GitOperation, task?: GitTaskRequest) => command<ActionResult>(task ? 'git_task_operation' : 'git_operation', { path, operation, ...(task && taskArguments(task)) }),
  compare: (path: string, from: string, to: string) => command<FileDiff>('compare_commits', { path, from, to }),
  compareFile: (path: string, from: string, to: string, file: string) => command<FileDiff>('compare_commits', { path, from, to, file }),
  stashDiff: (path: string, hash: string) => command<FileDiff>('get_stash_diff', { path, hash }),
  related: (path: string, hash: string) => command<RelatedCommits>('get_related_commits', { path, hash }),
  branch: (path: string, name: string, operation: 'switch' | 'create' | 'delete', remote = false) => command<ActionResult>('branch_operation', { path, name, operation, remote }),
  previewBranchDeletion: (path: string, name: string) => command<BranchDeletionPreview>('preview_branch_deletion', { path, name }),
  currentBranchContainsCommit: (path: string, branch: string, expectedHead: string, commit: string) => command<boolean>('current_branch_contains_commit', { path, branch, expectedHead, commit }),
  sync: (path: string, operation: 'fetch' | 'pull' | 'push', remote: string | null, task: GitTaskRequest, branch?: string) => command<ActionResult>('sync_repository', { path, operation, remote, branch, ...taskArguments(task) }),
  cancelGitTask: (taskId: string) => command<void>('cancel_git_task', { taskId }),
  saveRemote: (path: string, remote: RemoteInput) => command<ActionResult>('save_remote', { path, remote }),
  remoteBranches: (path: string, remote: string) => command<RemoteBranch[]>('get_remote_branches', { path, remote }),
  fetchRemoteBranch: (path: string, remote: string, branch: string, task?: GitTaskRequest) => command<ActionResult>('fetch_remote_branch', {
    path, remote, branch, ...(task ? taskArguments(task) : { onOutput: new Channel() }),
  }),
  checkoutBranch: (path: string, request: BranchCheckout) => command<CheckoutOutcome>('checkout_branch', { path, request }),
  createTrackingBranch: (path: string, name: string, upstream: string) => command<ActionResult>('create_tracking_branch', { path, name, upstream }),
  startTerminal: (path: string, sessionId: string, columns: number, rows: number, receive: (event: TerminalEvent) => void) => {
    const onEvent = new Channel<TerminalEvent>(); onEvent.onmessage = receive;
    return command<{ shell: string }>('start_terminal', { path, sessionId, columns, rows, onEvent });
  },
  writeTerminal: (sessionId: string, data: string) => command<void>('write_terminal', { sessionId, data }),
  resizeTerminal: (sessionId: string, columns: number, rows: number) => command<void>('resize_terminal', { sessionId, columns, rows }),
  closeTerminal: (sessionId: string) => command<void>('close_terminal', { sessionId }),
  terminalPaths: (sessionId: string, prefix: string) => command<PathCompletion[]>('terminal_paths', { sessionId, prefix }),
  terminalCompletions: (sessionId: string) => command<TerminalCompletionContext>('terminal_completions', { sessionId }),
  removeRemote: (path: string, name: string) => command<ActionResult>('remove_remote', { path, name }),
  credential: (path: string, name: string, push: boolean) => command<CredentialInfo>('get_remote_credential', { path, name, push }),
  saveCredential: (path: string, name: string, push: boolean, username: string, password: string) => command<ActionResult>('save_remote_credential', { path, name, push, username, password }),
  removeCredential: (path: string, name: string, push: boolean) => command<ActionResult>('remove_remote_credential', { path, name, push }),
  chooseDirectory: async (title: string) => {
    if (!desktop) return null;
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === 'string' ? selected : null;
  },
  chooseExecutable: async (title: string) => {
    const selected = desktop ? await open({ multiple: false, title }) : null;
    return typeof selected === 'string' ? selected : null;
  },
  reveal: (path: string) => revealItemInDir(path),
};

export function asError(error: unknown): AppError {
  if (error && typeof error === 'object' && 'message' in error) {
    return { message: String(error.message), details: 'details' in error ? String(error.details ?? '') : '' };
  }
  return { message: typeof error === 'string' ? error : '操作失败', details: '' };
}
