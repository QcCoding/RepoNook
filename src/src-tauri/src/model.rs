use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub message: String,
    pub details: String,
}

impl AppError {
    pub fn new(message: impl Into<String>, details: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            details: details.into(),
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::new("无法执行文件或 Git 操作", error.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscardFile {
    pub path: String,
    pub untracked: bool,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    pub original_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: String,
    pub upstream_ref: String,
    pub upstream_remote: String,
    pub hash: String,
    pub sync: Option<BranchSync>,
    pub checked_out: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct BranchSync {
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Default, Serialize)]
pub struct CommitSync {
    pub outgoing: Vec<String>,
    pub incoming: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct BranchDeletionPreview {
    pub tip: String,
    pub merged: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckoutStrategy {
    Carry,
    Stash,
    Discard,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchCheckout {
    pub name: String,
    pub upstream: Option<String>,
    pub strategy: Option<CheckoutStrategy>,
    pub fingerprint: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum CheckoutOutcome {
    Confirm {
        fingerprint: String,
        files: Vec<String>,
        overlaps: Vec<String>,
    },
    Complete {
        result: ActionResult,
        retained_changes: bool,
    },
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalReferences {
    pub branches: Vec<Branch>,
    pub tags: Vec<String>,
    pub remotes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBranch {
    pub remote: String,
    pub name: String,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub date: String,
    pub subject: String,
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    pub commits: Vec<Commit>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub url: String,
    pub push_url: String,
    pub fetch_urls: Vec<String>,
    pub push_urls: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInput {
    pub original_name: Option<String>,
    pub name: String,
    pub url: String,
    pub push_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInfo {
    pub supported: bool,
    pub saved: bool,
    pub username: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub path: String,
    pub name: String,
    pub branch: String,
    pub detached: bool,
    pub has_head: bool,
    pub head: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileStatus>,
    pub branches: Vec<Branch>,
    pub remotes: Vec<Remote>,
    pub merging: bool,
    pub operation: Option<String>,
    pub head_message: String,
    pub stashes: Vec<Stash>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub reference: String,
    pub hash: String,
    pub message: String,
    pub date: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatedCommits {
    pub parents: Vec<Commit>,
    pub children: Vec<Commit>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GitOperation {
    Rebase {
        expected_branch: String,
        expected_head: String,
        target: String,
        expected_target: String,
        plan: Vec<(String, String)>,
    },
    LeasePush {
        expected_branch: String,
        expected_head: String,
        remote: String,
        expected_url: String,
        expected_remote: String,
    },
    Checkout {
        commit: String,
    },
    CheckoutTracking {
        name: String,
        local_name: String,
    },
    CreateBranch {
        commit: String,
        name: String,
        checkout: bool,
    },
    CreateTag {
        annotation: Option<String>,
        commit: String,
        name: String,
    },
    DeleteTag {
        name: String,
        expected: String,
    },
    PushTag {
        name: String,
        expected: String,
        remote: String,
    },
    RemoveWorktree {
        expected: WorktreeInfo,
    },
    PruneWorktrees {
        expected: Vec<String>,
    },
    StashFiles {
        message: String,
        include_untracked: bool,
        files: Vec<String>,
    },
    RenameBranch {
        name: String,
        new_name: String,
    },
    TrackBranch {
        name: String,
        upstream: Option<String>,
    },
    DeleteRemoteBranch {
        name: String,
        remote: Option<String>,
    },
    DeleteTrackingBranch {
        name: String,
    },
    DeleteLocalBranch {
        name: String,
        expected_tip: String,
        allow_unmerged: bool,
    },
    Merge {
        commit: String,
    },
    Reset {
        commit: String,
        mode: ResetMode,
        expected_branch: String,
        expected_head: String,
    },
    Revert {
        commit: String,
        mainline: Option<u32>,
        expected_branch: String,
        expected_head: String,
    },
    CherryPick {
        commit: String,
        mainline: Option<u32>,
        expected_branch: String,
        expected_head: String,
    },
    Squash {
        commits: Vec<String>,
        message: String,
        expected_branch: String,
        expected_head: String,
    },
    CreateWorktree {
        commit: String,
        name: String,
        directory: String,
    },
    StashCreate {
        message: String,
        include_untracked: bool,
    },
    StashApply {
        hash: String,
        pop: bool,
    },
    StashDrop {
        hash: String,
    },
    Continue {
        operation: String,
    },
    Abort {
        operation: String,
    },
    SkipEmptyCherryPick,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResetMode {
    Mixed,
    Hard,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_source: Option<DiffHistorySource>,
    pub binary: bool,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHistorySource {
    pub revision: String,
    pub files: std::collections::HashMap<String, String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub marker_size: usize,
    pub ancestor_merge: Option<String>,
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
    pub result: Option<String>,
    pub fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTag {
    pub oid: String,
    pub annotation: Option<String>,
    pub name: String,
    pub hash: String,
    pub commit: bool,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub head: String,
    pub branch: Option<String>,
    pub main: bool,
    pub current: bool,
    pub locked: bool,
    pub prunable: bool,
    pub dirty: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct ReflogEntry {
    pub hash: String,
    pub date: String,
    pub action: String,
    pub subject: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearch {
    pub filters: Option<HistoryFilters>,
    pub query: String,
    pub skip: usize,
    pub revision: Option<String>,
    pub divergence: bool,
    pub file: Option<HistoryPath>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct HistoryFilters {
    pub author: String,
    pub since: String,
    pub until: String,
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct HistoryPath {
    pub path: String,
    pub directory: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub path: String,
    pub name: String,
    pub directory: bool,
    pub expandable: bool,
    pub ignored: bool,
    pub tracked: bool,
    pub committed: bool,
    pub status: String,
    pub can_compare: bool,
    pub can_ignore: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorySearch {
    pub query: String,
    pub include_ignored: bool,
    pub search_content: bool,
    pub regex: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorySearchResult {
    pub entries: Vec<DirectoryEntry>,
    pub incomplete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnorePreview {
    pub path: String,
    pub directory: bool,
    pub tracked_paths: Vec<String>,
    pub fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line: usize,
    pub hash: String,
    pub author: String,
    pub time: i64,
    pub summary: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameResult {
    pub path: String,
    pub lines: Vec<BlameLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineAttribution {
    pub line: usize,
    pub original_line: usize,
    pub original_path: String,
    pub hash: String,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub summary: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous: Option<PreviousLineOrigin>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PreviousLineOrigin {
    pub hash: String,
    pub line: usize,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineHistoryEntry {
    pub commit: Commit,
    pub message: String,
    pub path: String,
    pub original_path: Option<String>,
    pub line: usize,
    pub side: String,
    pub patch: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineHistoryPage {
    pub entries: Vec<LineHistoryEntry>,
    pub has_more: bool,
    pub incomplete: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    pub path: String,
    pub status: String,
    pub original_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub message: String,
    pub stdout: String,
    pub stderr: String,
}
