export interface AppError { message: string; details: string }
export interface FileStatus {
  path: string; originalPath: string | null; indexStatus: string; worktreeStatus: string;
  staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean;
}
export interface Branch { name: string; current: boolean; remote: boolean; upstream: string; upstreamRef?: string; upstreamRemote?: string; hash: string; sync?: { ahead: number; behind: number } | null; checkedOut?: boolean }
export type SyncOperation = 'fetch' | 'pull' | 'push';
export interface BranchDeletionPreview { tip: string; merged: boolean }
export interface TerminalCompletionContext { branches: Branch[]; tags: string[]; remotes: string[]; scripts: { name: string; command: string }[]; warnings?: string[] }
export interface RemoteBranch { remote: string; name: string; hash: string }
export interface Commit { hash: string; parents: string[]; author: string; email: string; date: string; subject: string; refs: string[] }
export interface HistoryPage { commits: Commit[]; hasMore: boolean }
export interface CommitSync { outgoing: string[]; incoming: string[] }
export interface HistoryFilters { author: string; since: string; until: string; path: string }
export interface HistorySearch { query: string; skip: number; revision: string | null; divergence: boolean; file?: { path: string; directory: boolean }; filters?: HistoryFilters }
export interface Remote { name: string; url: string; pushUrl: string; fetchUrls: string[]; pushUrls: string[] }
export interface RemoteInput { originalName: string | null; name: string; url: string; pushUrl: string }
export interface CredentialInfo { supported: boolean; saved: boolean; username: string }
export interface Repository {
  path: string; name: string; branch: string; detached: boolean; hasHead: boolean; head: string;
  upstream: string; ahead: number; behind: number; files: FileStatus[]; branches: Branch[];
  remotes: Remote[]; merging: boolean;
  operation: string | null; headMessage: string; stashes: Stash[];
}
export interface Stash { reference: string; hash: string; message: string; date: string }
type BranchHead = { expectedBranch: string; expectedHead: string };
export type GitOperation =
  | ({ kind: 'rebase'; target: string; expectedTarget: string; plan: [string, string][] } & BranchHead)
  | ({ kind: 'leasePush'; remote: string; expectedUrl: string; expectedRemote: string } & BranchHead)
  | { kind: 'checkout'; commit: string }
  | { kind: 'checkoutTracking'; name: string; localName: string }
  | { kind: 'createBranch'; commit: string; name: string; checkout: boolean }
  | { kind: 'createTag'; commit: string; name: string; annotation?: string }
  | { kind: 'deleteTag'; name: string; expected: string }
  | { kind: 'pushTag'; name: string; expected: string; remote: string }
  | { kind: 'removeWorktree'; expected: WorktreeInfo }
  | { kind: 'pruneWorktrees'; expected: string[] }
  | { kind: 'stashFiles'; files: string[]; message: string; includeUntracked: boolean }
  | { kind: 'renameBranch'; name: string; newName: string }
  | { kind: 'trackBranch'; name: string; upstream: string | null }
  | { kind: 'deleteRemoteBranch'; name: string; remote?: string }
  | { kind: 'deleteLocalBranch'; name: string; expectedTip: string; allowUnmerged: boolean }
  | { kind: 'merge'; commit: string }
  | ({ kind: 'reset'; commit: string; mode: 'mixed' | 'hard' } & BranchHead)
  | ({ kind: 'revert' | 'cherryPick'; commit: string; mainline: number | null } & BranchHead)
  | ({ kind: 'squash'; commits: string[]; message: string } & BranchHead)
  | { kind: 'createWorktree'; commit: string; name: string; directory: string }
  | { kind: 'stashCreate'; message: string; includeUntracked: boolean }
  | { kind: 'stashApply'; hash: string; pop: boolean }
  | { kind: 'stashDrop'; hash: string }
  | { kind: 'skipEmptyCherryPick' }
  | { kind: 'continue' | 'abort'; operation: string };
export interface RelatedCommits { parents: Commit[]; children: Commit[] }
export interface FileDiff { path: string; content: string; patch?: string; worktree?: string; historySource?: { revision: string; files: Record<string, string> }; binary: boolean; truncated: boolean }
export interface ConflictFile { markerSize?: number; ancestorMerge?: string | null; base: string | null; ours: string | null; theirs: string | null; result: string | null; fingerprint: string }
export type ConflictLayout = 'mixed' | 'columns' | 'stacked';
export interface CommitFile { path: string; status: string; originalPath: string | null }
export interface ActionResult { message: string; stdout: string; stderr: string }
export type CheckoutStrategy = 'carry' | 'stash' | 'discard';
export interface BranchCheckout { name: string; upstream?: string; strategy?: CheckoutStrategy; fingerprint?: string }
export type CheckoutOutcome =
  | { kind: 'confirm'; fingerprint: string; files: string[]; overlaps: string[] }
  | { kind: 'complete'; result: ActionResult; retainedChanges?: boolean };
export type PerformAction = (label: string, operation: () => Promise<ActionResult>, options?: {
  after?: () => void | Promise<void>; refreshRepository?: boolean;
}) => Promise<void>;
export interface DiscardFile { path: string; untracked: boolean; fingerprint: string }
export interface FileSelection { path: string; staged: boolean; commit?: string; baseline?: 'head'; originalPath?: string; targetLine?: number; targetSide?: 'left' | 'right' }
export interface DirectoryEntry {
  path: string; name: string; directory: boolean; expandable: boolean;
  readError?: string;
  ignored: boolean; tracked: boolean; committed: boolean; status: string; canCompare: boolean; canIgnore: boolean;
}
export interface DirectorySearch { query: string; includeIgnored: boolean; searchContent: boolean; regex: boolean }
export interface DirectorySearchResult { entries: DirectoryEntry[]; incomplete: boolean }
export interface IgnorePreview { path: string; directory: boolean; trackedPaths: string[]; fingerprint: string }
export interface BlameLine { line: number; hash: string; author: string; time: number; summary: string; content: string }
export interface BlameResult { path: string; lines: BlameLine[] }
export interface LineAttribution extends BlameLine { originalLine: number; originalPath: string; email: string; previous?: { hash: string; line: number; path: string } | null }
export interface LineHistoryEntry { commit: Commit; message: string; path: string; originalPath: string | null; line: number; side: 'left' | 'right'; patch: string }
export interface LineHistoryPage { entries: LineHistoryEntry[]; hasMore: boolean; incomplete: boolean }
export interface RecentRepository { path: string; name: string; openedAt: string }
export interface GitSettings { gitPath: string; userName: string; userEmail: string; editorPath: string; projectEditors?: Record<string,string> }
export interface ReflogEntry { hash: string; date: string; action: string; subject: string }
export interface WorktreeInfo { path: string; head: string; branch: string | null; main: boolean; current: boolean; locked: boolean; prunable: boolean; dirty: boolean | null }
export interface GitTag { oid: string; annotation: string | null; name: string; hash: string; commit: boolean }
export interface Preferences {
  projects: Record<string, ProjectPreferences>;
  openDefaults: Record<string, import('./lib/file-preview').OpenMethod>;
  pinned: string[];
  shortcuts: import('./lib/shortcuts').Shortcuts;
  recent: RecentRepository[]; lastRepositoryPath: string | null; theme: 'dark' | 'light';
  fontSize: number;
  leftWidth: number; rightWidth: number; outputHeight: number; showOutput: boolean;
  conflictLayout: ConflictLayout;
  compactChanges: boolean; collapsedSections: Record<string, boolean>; collapsedBranches: Record<string, boolean>;
  collapsedFiles: Record<string, boolean>;
}
export interface ProjectPreferences {
  remote?: string;
  leftWidth?: number; rightWidth?: number; outputHeight?: number;
  hideLeft?: boolean; hideRight?: boolean; hideBottom?: boolean;
  favoriteBranches?: string[]; recentBranches?: string[];
}
export interface LogEntry { id: number; time: string; label: string; body: string; error: boolean }
export type TerminalEvent = { kind: 'data'; data: number[] } | { kind: 'ready'; cwd: string } | { kind: 'busy' } | { kind: 'exit'; code: number } | { kind: 'error'; message: string };
export interface PathCompletion { name: string; directory: boolean }
