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

// Secondary read-only snapshots must not hold the lock used by interactive Git operations.
// Files and remote configuration can change during a read; callers revalidate before writing.
async fn read_repository<T, F>(path: String, operation: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || operation(&git::root(&path)?))
        .await
        .map_err(|error| AppError::new("后台读取失败", error.to_string()))?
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
pub async fn get_commit_sync(path: String, revision: Option<String>) -> AppResult<CommitSync> {
    read_repository(path, move |root| {
        git::commit_sync(root, revision.as_deref())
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
pub async fn merged_branches(
    state: State<'_, BackendState>,
    path: String,
) -> AppResult<HashMap<String, String>> {
    with_repository(state.inner().clone(), path, git::merged_branches).await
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
        if commit.is_none() && !result.binary && !result.truncated {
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
pub async fn get_directory(path: String) -> AppResult<Vec<DirectoryEntry>> {
    read_repository(path, git::directory_listing).await
}

#[tauri::command]
pub async fn search_directory(
    path: String,
    search: DirectorySearch,
) -> AppResult<DirectorySearchResult> {
    read_repository(path, move |root| git::search_directory(root, &search)).await
}

#[tauri::command]
pub async fn get_directory_children(
    path: String,
    directory: String,
) -> AppResult<Vec<DirectoryEntry>> {
    read_repository(path, move |root| git::directory_children(root, &directory)).await
}

#[tauri::command]
pub async fn check_copy_files(path: String, files: Vec<String>) -> AppResult<()> {
    read_repository(path, move |root| {
        git::clipboard_paths(root, &files).map(drop)
    })
    .await
}

#[tauri::command]
pub async fn copy_files(window: tauri::Window, path: String, files: Vec<String>) -> AppResult<()> {
    read_repository(path, move |root| {
        let paths = git::clipboard_paths(root, &files)?;
        crate::clipboard::write_files(&window, paths)
    })
    .await
}

#[tauri::command]
pub async fn open_in_file_manager(path: String, file: String) -> AppResult<()> {
    read_repository(path, move |root| git::open_in_file_manager(root, &file)).await
}

#[tauri::command]
pub async fn rename_entry(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    directory: bool,
    name: String,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::rename_entry(root, &file, directory, &name)
    })
    .await
}

#[tauri::command]
pub async fn delete_entry(
    state: State<'_, BackendState>,
    path: String,
    file: String,
    directory: bool,
) -> AppResult<ActionResult> {
    with_repository(state.inner().clone(), path, move |root| {
        git::delete_entry(root, &file, directory)
    })
    .await
}

#[tauri::command]
pub async fn get_changed_files(
    state: State<'_, BackendState>,
    path: String,
) -> AppResult<Vec<FileStatus>> {
    with_repository(state.inner().clone(), path, git::changed_files).await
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
pub async fn read_hex_page(path: String, file: String, offset: u64) -> AppResult<git::HexPage> {
    read_repository(path, move |root| git::read_hex_page(root, &file, offset)).await
}

#[tauri::command]
pub async fn file_applications(path: String, file: String) -> AppResult<Vec<git::FileApplication>> {
    read_repository(path, move |root| git::file_applications(root, &file)).await
}

#[tauri::command]
pub async fn extension_applications(extension: String) -> AppResult<Vec<git::FileApplication>> {
    tauri::async_runtime::spawn_blocking(move || git::extension_applications(&extension))
        .await
        .map_err(|error| AppError::new("查询系统应用失败", error.to_string()))?
}

#[tauri::command]
pub async fn open_with_application(
    path: String,
    file: String,
    application: git::OpenApplication,
) -> AppResult<()> {
    read_repository(path, move |root| {
        git::open_with_application(root, &file, application)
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
pub async fn get_line_annotations(
    path: String,
    file: String,
    content: String,
    revision: Option<String>,
) -> AppResult<Vec<LineAttribution>> {
    read_repository(path, move |root| match revision {
        Some(revision) => git::revision_line_annotations(root, &file, &revision),
        None => git::line_annotations(root, &file, &content),
    })
    .await
}

#[tauri::command]
pub async fn get_line_history(
    path: String,
    file: String,
    revision: String,
    line: usize,
    skip: usize,
) -> AppResult<LineHistoryPage> {
    read_repository(path, move |root| {
        git::line_history(root, &file, &revision, line, skip)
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
    task_id: Option<String>,
    on_output: Channel<git::GitOutput>,
) -> AppResult<ActionResult> {
    let task = state.git_tasks.begin(task_id, Some(on_output))?;
    with_repository(state.inner().clone(), path, move |root| {
        git::stage_task(root, &files, unstage, Some(&task))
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
    file: Option<String>,
) -> AppResult<FileDiff> {
    with_repository(state.inner().clone(), path, move |root| match file {
        Some(file) => git::compare_file_commits(root, &from, &to, &file),
        None => git::compare_commits(root, &from, &to),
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
pub async fn get_remote_branches(path: String, remote: String) -> AppResult<Vec<RemoteBranch>> {
    read_repository(path, move |root| git::remote_branches(root, &remote)).await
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::mpsc,
        thread,
        time::{Duration, Instant},
    };

    fn repository() -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        assert!(git::git_command(Some(directory.path()))
            .args(["init", "-q"])
            .status()
            .unwrap()
            .success());
        directory
    }

    #[test]
    fn directory_read_does_not_wait_for_the_primary_repository_lock() {
        let directory = repository();
        let path = directory.path().to_string_lossy().into_owned();
        let state = BackendState::default();
        let (entered, started) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let locked_path = path.clone();
        let primary = thread::spawn(move || {
            tauri::async_runtime::block_on(with_repository(state, locked_path, move |_| {
                entered.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(10)).unwrap();
                Ok(())
            }))
        });
        started.recv_timeout(Duration::from_secs(5)).unwrap();
        let (finished, result) = mpsc::channel();
        let reader = thread::spawn(move || {
            finished
                .send(tauri::async_runtime::block_on(get_directory_children(
                    path,
                    String::new(),
                )))
                .unwrap();
        });
        let snapshot = result.recv_timeout(Duration::from_secs(3));
        release.send(()).unwrap();
        primary.join().unwrap().unwrap();
        reader.join().unwrap();
        assert!(
            snapshot.is_ok(),
            "directory query waited for the primary repository lock"
        );
        assert!(snapshot.unwrap().unwrap().is_empty());
    }

    #[test]
    fn slow_secondary_read_does_not_block_primary_git_operations() {
        let directory = repository();
        let path = directory.path().to_string_lossy().into_owned();
        let (entered, started) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let reading_path = path.clone();
        let reader = thread::spawn(move || {
            tauri::async_runtime::block_on(read_repository(reading_path, move |_| {
                entered.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(10)).unwrap();
                Ok(())
            }))
        });
        started.recv_timeout(Duration::from_secs(5)).unwrap();
        let (finished, result) = mpsc::channel();
        let primary = thread::spawn(move || {
            finished
                .send(tauri::async_runtime::block_on(with_repository(
                    BackendState::default(),
                    path,
                    git::changed_files,
                )))
                .unwrap();
        });
        let snapshot = result.recv_timeout(Duration::from_secs(3));
        release.send(()).unwrap();
        reader.join().unwrap().unwrap();
        primary.join().unwrap();
        assert!(
            snapshot.is_ok(),
            "secondary query blocked primary Git operations"
        );
        assert!(snapshot.unwrap().unwrap().is_empty());
    }

    #[test]
    fn directory_children_reads_one_level_including_ignored_folders() {
        let directory = repository();
        let root = directory.path();
        std::fs::create_dir_all(root.join("ignored/deep")).unwrap();
        std::fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
        std::fs::write(root.join("ignored/deep/file.txt"), "nested").unwrap();
        let path = root.to_string_lossy().into_owned();
        let entries =
            tauri::async_runtime::block_on(get_directory_children(path.clone(), String::new()))
                .unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|entry| !entry.path.contains('/')));
        assert!(entries
            .iter()
            .any(|entry| entry.path == "ignored" && entry.ignored && entry.expandable));
        let entries =
            tauri::async_runtime::block_on(get_directory_children(path, "ignored".into())).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "ignored/deep");
        assert!(entries[0].ignored);
    }

    #[test]
    #[ignore = "read-only timing on REPONOOK_PROFILE_REPOSITORY"]
    fn profile_secondary_directory_reads() {
        let path = std::env::var("REPONOOK_PROFILE_REPOSITORY").unwrap();
        let started = Instant::now();
        let snapshot = tauri::async_runtime::block_on(with_repository(
            BackendState::default(),
            path.clone(),
            git::repository,
        ))
        .unwrap();
        println!(
            "open repository: {} changed entries, {} ms",
            snapshot.files.len(),
            started.elapsed().as_millis()
        );
        let started = Instant::now();
        let root =
            tauri::async_runtime::block_on(get_directory_children(path.clone(), String::new()))
                .unwrap();
        println!(
            "root directory: {} entries, {} ms",
            root.len(),
            started.elapsed().as_millis()
        );
        assert!(root.iter().all(|entry| !entry.path.contains('/')));
        let selected = std::env::var("REPONOOK_PROFILE_DIRECTORY").ok();
        let child = selected.or_else(|| {
            root.iter()
                .find(|entry| entry.expandable && !entry.name.starts_with('.'))
                .map(|entry| entry.path.clone())
        });
        for (label, directory) in [
            ("expanded", child),
            ("wide", std::env::var("REPONOOK_PROFILE_FLAT").ok()),
        ] {
            let Some(directory) = directory else { continue };
            let started = Instant::now();
            let entries = tauri::async_runtime::block_on(get_directory_children(
                path.clone(),
                directory.clone(),
            ))
            .unwrap();
            println!(
                "{label}: {} entries, {} ms",
                entries.len(),
                started.elapsed().as_millis()
            );
            let prefix = format!("{directory}/");
            assert!(entries.iter().all(|entry| entry
                .path
                .strip_prefix(&prefix)
                .is_some_and(|name| !name.contains('/'))));
        }
        let started = Instant::now();
        let files = tauri::async_runtime::block_on(with_repository(
            BackendState::default(),
            path,
            git::changed_files,
        ))
        .unwrap();
        println!(
            "changed files: {} entries, {} ms",
            files.len(),
            started.elapsed().as_millis()
        );
    }
}
