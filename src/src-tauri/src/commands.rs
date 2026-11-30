use crate::{git, model::*};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, State};

type RepositoryLocks = Arc<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>>;

#[derive(Clone, Default)]
pub struct BackendState {
    locks: RepositoryLocks,
    pub git_tasks: git::GitTasks,
}

pub(crate) async fn with_repository<T, F>(
    state: BackendState,
    path: String,
    operation: F,
) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let root = git::root(&path)?;
        let lock_root = git::lock_root(&root)?;
        let lock = state
            .locks
            .lock()
            .map_err(|error| AppError::new("仓库锁不可用", error.to_string()))?
            .entry(lock_root)
            .or_default()
            .clone();
        let _guard = lock
            .lock()
            .map_err(|error| AppError::new("仓库操作被中断", error.to_string()))?;
        operation(&root)
    })
    .await
    .map_err(|error| AppError::new("后台任务失败", error.to_string()))?
}

#[tauri::command]
pub async fn detect_git() -> AppResult<String> {
    tauri::async_runtime::spawn_blocking(git::detect_git)
        .await
        .map_err(|error| AppError::new("Git 检测失败", error.to_string()))?
}

#[tauri::command]
pub async fn get_repository(state: State<'_, BackendState>, path: String) -> AppResult<Repository> {
    with_repository(state.inner().clone(), path, git::repository).await
}

#[tauri::command]
pub async fn get_history(
    state: State<'_, BackendState>,
    path: String,
    skip: usize,
    revision: Option<String>,
    divergence: Option<bool>,
) -> AppResult<HistoryPage> {
    with_repository(state.inner().clone(), path, move |root| {
        git::scoped_history(root, skip, revision.as_deref(), divergence.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn get_worktrees(
    state: State<'_, BackendState>,
    path: String,
) -> AppResult<Vec<WorktreeInfo>> {
    with_repository(state.inner().clone(), path, git::worktrees).await
}

#[tauri::command]
pub async fn get_reflog(
    state: State<'_, BackendState>,
    path: String,
    branch: Option<String>,
    skip: usize,
) -> AppResult<Vec<ReflogEntry>> {
    with_repository(state.inner().clone(), path, move |root| {
        git::reflog(root, branch.as_deref(), skip)
    })
    .await
}

#[tauri::command]
pub async fn get_tags(state: State<'_, BackendState>, path: String) -> AppResult<Vec<GitTag>> {
    with_repository(state.inner().clone(), path, git::list_tags).await
}

#[tauri::command]
pub async fn search_history(
    state: State<'_, BackendState>,
    path: String,
    search: HistorySearch,
) -> AppResult<HistoryPage> {
    with_repository(state.inner().clone(), path, move |root| {
        git::search_history(root, &search)
    })
    .await
}

#[tauri::command]
pub async fn get_diff(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    staged: bool,
    commit: Option<String>,
    baseline: Option<String>,
    original: Option<String>,
) -> AppResult<FileDiff> {
    with_repository(state.inner().clone(), path, move |root| {
        let mut result = if baseline.as_deref() == Some("head") {
            git::compare_worktree_file(root, &file)
        } else {
            git::diff_with_original(root, &file, staged, commit.as_deref(), original.as_deref())
        }?;
        if !staged && commit.is_none() && !result.binary && !result.truncated {
            result.worktree = git::read_worktree_file(root, &file)
                .ok()
                .filter(|value| !value.binary && !value.truncated)
                .map(|value| value.content);
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
pub async fn get_commit_files(
    state: State<'_, BackendState>,
    path: String,
    hash: String,
) -> AppResult<Vec<CommitFile>> {
    with_repository(state.inner().clone(), path, move |root| {
        git::commit_files(root, &hash)
    })
    .await
}

#[tauri::command]
pub async fn get_conflict(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<ConflictFile> {
    with_repository(state.inner().clone(), path, move |root| {
        git::read_conflict(root, &file)
    })
    .await
}

#[tauri::command]
pub async fn save_conflict(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    expected: String,
    content: Option<String>,
) -> AppResult<ConflictFile> {
    with_repository(state.inner().clone(), path, move |root| {
        git::save_conflict(root, &file, &expected, content)
    })
    .await
}

#[tauri::command]
pub async fn stage_conflict(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    expected: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::stage_conflict(root, &file, &expected)
    })
    .await
}

#[tauri::command]
pub async fn get_directory(
    state: State<'_, BackendState>,
    path: String,
) -> AppResult<Vec<DirectoryEntry>> {
    with_repository(state.inner().clone(), path, git::directory_listing).await
}

#[tauri::command]
pub async fn read_file(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<FileDiff> {
    with_repository(state.inner().clone(), path, move |root| {
        git::read_worktree_file(root, &file)
    })
    .await
}

#[tauri::command]
pub async fn save_worktree_file(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    expected: String,
    content: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::save_worktree_file(root, &file, &expected, &content)
    })
    .await
}

#[tauri::command]
pub async fn read_file_preview(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<tauri::ipc::Response> {
    with_repository(state.inner().clone(), path, move |root| {
        git::read_file_preview(root, &file)
    })
    .await
    .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn open_external_editor(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<()> {
    with_repository(state.inner().clone(), path, move |root| {
        git::open_external_editor(root, &file)
    })
    .await
}

#[tauri::command]
pub async fn get_file_history(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    directory: bool,
    skip: usize,
) -> AppResult<HistoryPage> {
    with_repository(state.inner().clone(), path, move |root| {
        git::file_history(root, &file, directory, skip)
    })
    .await
}

#[tauri::command]
pub async fn get_blame(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<BlameResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::blame_file(root, &file)
    })
    .await
}

#[tauri::command]
pub async fn preview_ignore(
    state: State<'_, BackendState>,
    path: String,
    file: String,
) -> AppResult<IgnorePreview> {
    with_repository(state.inner().clone(), path, move |root| {
        git::preview_ignore(root, &file)
    })
    .await
}

#[tauri::command]
pub async fn ignore_item(
    state: State<'_, BackendState>,
    path: String,
    expected: IgnorePreview,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::ignore_and_untrack(root, &expected)
    })
    .await
}

#[tauri::command]
pub async fn init_repository(path: String) -> AppResult<ActionResult> {
    tauri::async_runtime::spawn_blocking(move || git::init(&path))
        .await
        .map_err(|error| AppError::new("初始化失败", error.to_string()))?
}

#[tauri::command]
pub async fn clone_repository(
    state: State<'_, BackendState>,
    url: String,
    path: String,
    task_id: String,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = state.git_tasks.begin(Some(task_id), Some(on_output))?;
    tauri::async_runtime::spawn_blocking(move || git::clone_repository(&url, &path, Some(&task)))
        .await
        .map_err(|error| AppError::new("克隆失败", error.to_string()))?
}

#[tauri::command]
pub async fn stage_files(
    state: State<'_, BackendState>,
    path: String,
    files: Vec<String>,
    unstage: bool,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::stage(root, &files, unstage)
    })
    .await
}

#[tauri::command]
pub async fn preview_discard(
    state: State<'_, BackendState>,
    path: String,
    files: Vec<String>,
) -> AppResult<Vec<DiscardFile>> {
    with_repository(state.inner().clone(), path, move |root| {
        git::preview_discard(root, &files)
    })
    .await
}

#[tauri::command]
pub async fn discard_files(
    state: State<'_, BackendState>,
    path: String,
    files: Vec<DiscardFile>,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::discard_files(root, &files)
    })
    .await
}

#[tauri::command]
pub async fn apply_diff_hunk(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    expected: String,
    hunk: usize,
    operation: git::HunkAction,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::apply_diff_hunk(root, &file, &expected, hunk, operation)
    })
    .await
}

#[tauri::command]
pub async fn commit_changes(
    state: State<'_, BackendState>,
    path: String,
    message: String,
    amend: bool,
    paths: Option<Vec<String>>,
    task_id: String,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = state.git_tasks.begin(Some(task_id), Some(on_output))?;
    with_repository(state.inner().clone(), path, move |root| {
        git::commit_task(root, &message, amend, paths.as_deref(), Some(&task))
    })
    .await
}

#[tauri::command]
pub async fn git_operation(
    state: State<'_, BackendState>,
    path: String,
    operation: GitOperation,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::execute_operation(root, operation)
    })
    .await
}

#[tauri::command]
pub async fn git_task_operation(
    state: State<'_, BackendState>,
    path: String,
    operation: GitOperation,
    task_id: String,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = state.git_tasks.begin(Some(task_id), Some(on_output))?;
    with_repository(state.inner().clone(), path, move |root| {
        git::execute_operation_task(root, operation, Some(&task))
    })
    .await
}

#[tauri::command]
pub async fn compare_commits(
    state: State<'_, BackendState>,
    path: String,
    from: String,
    to: String,
) -> AppResult<FileDiff> {
    with_repository(state.inner().clone(), path, move |root| {
        git::compare_commits(root, &from, &to)
    })
    .await
}

#[tauri::command]
pub async fn get_stash_diff(
    state: State<'_, BackendState>,
    path: String,
    hash: String,
) -> AppResult<FileDiff> {
    with_repository(state.inner().clone(), path, move |root| {
        git::stash_diff(root, &hash)
    })
    .await
}

#[tauri::command]
pub async fn get_related_commits(
    state: State<'_, BackendState>,
    path: String,
    hash: String,
) -> AppResult<RelatedCommits> {
    with_repository(state.inner().clone(), path, move |root| {
        git::related_commits(root, &hash)
    })
    .await
}

#[tauri::command]
pub async fn branch_operation(
    state: State<'_, BackendState>,
    path: String,
    name: String,
    operation: String,
    remote: bool,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::branch_action(root, &name, &operation, remote)
    })
    .await
}

#[tauri::command]
pub async fn preview_branch_deletion(
    state: State<'_, BackendState>,
    path: String,
    name: String,
) -> AppResult<BranchDeletionPreview> {
    with_repository(state.inner().clone(), path, move |root| {
        git::preview_branch_deletion(root, &name)
    })
    .await
}

#[tauri::command]
pub async fn current_branch_contains_commit(
    state: State<'_, BackendState>,
    path: String,
    branch: String,
    expected_head: String,
    commit: String,
) -> AppResult<bool> {
    with_repository(state.inner().clone(), path, move |root| {
        git::current_branch_contains_commit(root, &branch, &expected_head, &commit)
    })
    .await
}

#[tauri::command]
pub async fn sync_repository(
    state: State<'_, BackendState>,
    path: String,
    operation: String,
    remote: Option<String>,
    branch: Option<String>,
    task_id: String,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = state.git_tasks.begin(Some(task_id), Some(on_output))?;
    with_repository(state.inner().clone(), path, move |root| {
        match branch.as_deref() {
            Some(name) => git::sync_branch(root, &operation, remote.as_deref(), name, Some(&task)),
            None => git::sync_to(root, &operation, remote.as_deref(), Some(&task)),
        }
    })
    .await
}

#[tauri::command]
pub fn cancel_git_task(state: State<'_, BackendState>, task_id: String) -> AppResult<()> {
    state.git_tasks.cancel(&task_id)
}

#[tauri::command]
pub async fn save_remote(
    state: State<'_, BackendState>,
    path: String,
    remote: RemoteInput,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::save_remote(root, remote)
    })
    .await
}

#[tauri::command]
pub async fn get_remote_branches(
    state: State<'_, BackendState>,
    path: String,
    remote: String,
) -> AppResult<Vec<RemoteBranch>> {
    with_repository(state.inner().clone(), path, move |root| {
        git::remote_branches(root, &remote)
    })
    .await
}

#[tauri::command]
pub async fn fetch_remote_branch(
    state: State<'_, BackendState>,
    path: String,
    remote: String,
    branch: String,
    task_id: Option<String>,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = if task_id.is_some() {
        Some(state.git_tasks.begin(task_id, Some(on_output))?)
    } else {
        None
    };
    with_repository(state.inner().clone(), path, move |root| {
        git::fetch_remote_branch(root, &remote, &branch, task.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn checkout_branch(
    state: State<'_, BackendState>,
    path: String,
    request: BranchCheckout,
) -> AppResult<CheckoutOutcome> {
    with_repository(state.inner().clone(), path, move |root| {
        git::checkout_branch(root, &request)
    })
    .await
}

#[tauri::command]
pub async fn create_tracking_branch(
    state: State<'_, BackendState>,
    path: String,
    name: String,
    upstream: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::create_tracking_branch(root, &name, &upstream)
    })
    .await
}

#[tauri::command]
pub async fn remove_remote(
    state: State<'_, BackendState>,
    path: String,
    name: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::remove_remote(root, &name)
    })
    .await
}

#[tauri::command]
pub async fn get_remote_credential(
    state: State<'_, BackendState>,
    path: String,
    name: String,
    push: bool,
) -> AppResult<CredentialInfo> {
    with_repository(state.inner().clone(), path, move |root| {
        git::remote_credential(root, &name, push)
    })
    .await
}

#[tauri::command]
pub async fn save_remote_credential(
    state: State<'_, BackendState>,
    path: String,
    name: String,
    push: bool,
    username: String,
    password: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::save_credential(root, &name, push, username, password)
    })
    .await
}

#[tauri::command]
pub async fn remove_remote_credential(
    state: State<'_, BackendState>,
    path: String,
    name: String,
    push: bool,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::remove_credential(root, &name, push)
    })
    .await
}
