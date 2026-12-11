use super::*;
use std::collections::BTreeSet;

struct IndexLock(PathBuf);

impl IndexLock {
    fn acquire(index: &Path) -> AppResult<Self> {
        let mut lock = index.as_os_str().to_os_string();
        lock.push(".lock");
        let lock = PathBuf::from(lock);
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .map_err(|error| AppError::new("无法锁定暂存区，请稍后重试", error.to_string()))?;
        Ok(Self(lock))
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) struct PrivateIndex {
    _lock: IndexLock,
    directory: tempfile::TempDir,
    real: PathBuf,
    pub(super) draft: PathBuf,
}

impl PrivateIndex {
    pub(super) fn new(path: &Path) -> AppResult<Self> {
        let real = PathBuf::from(string(&run(
            path,
            ["rev-parse", "--path-format=absolute", "--git-path", "index"],
            "无法定位暂存区",
        )?));
        let lock = IndexLock::acquire(&real)?;
        let directory = tempfile::tempdir_in(
            real.parent()
                .ok_or_else(|| AppError::new("无法定位暂存区目录", ""))?,
        )?;
        let draft = directory.path().join("index");
        match fs::copy(&real, &draft) {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        Ok(Self {
            _lock: lock,
            directory,
            real,
            draft,
        })
    }
    pub(super) fn command(&self, path: &Path) -> Command {
        let mut command = git_command(Some(path));
        command.env("GIT_INDEX_FILE", &self.draft);
        command
    }
    pub(super) fn publish(self) -> AppResult<()> {
        if self.draft.exists() {
            if let Err(error) = fs::rename(&self.draft, &self.real) {
                let saved = self.directory.keep().join("index");
                return Err(AppError::new(
                    "写回暂存区失败",
                    format!("{error}\n索引副本：{}", saved.display()),
                ));
            }
        }
        Ok(())
    }
}

pub(super) fn local_action(
    path: &Path,
    command: &mut Command,
    task: Option<&GitTask>,
    label: &str,
) -> AppResult<ActionResult> {
    if task.is_none() {
        return action(command.output()?, label);
    }
    let transaction = PrivateIndex::new(path)?;
    command.env("GIT_INDEX_FILE", &transaction.draft);
    let result = tasks::local(path, command, task, label);
    transaction.publish()?;
    result
}

pub fn commit(path: &Path, message: &str, amend: bool) -> AppResult<ActionResult> {
    commit_task(path, message, amend, None, None)
}

#[cfg(test)]
pub fn commit_with_worktree(
    path: &Path,
    message: &str,
    amend: bool,
    selected_paths: Option<&[String]>,
) -> AppResult<ActionResult> {
    commit_task(path, message, amend, selected_paths, None)
}

pub fn commit_task(
    path: &Path,
    message: &str,
    amend: bool,
    selected_paths: Option<&[String]>,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    if message.trim().is_empty() {
        return Err(AppError::new("提交信息不能为空", ""));
    }
    let mut command = with_default_identity(path, git_command(Some(path)));
    command.arg("commit");
    if amend {
        command.arg("--amend");
    }
    command.args(["-m", message]);
    let label = if amend {
        "修改最近一次提交"
    } else {
        "提交更改"
    };
    let Some(selected_paths) = selected_paths else {
        return local_action(path, &mut command, task, label);
    };
    if operation_state(path).is_some() {
        return Err(AppError::new(
            "请先完成当前 Git 操作",
            "冲突解决后请暂存文件并使用继续操作。",
        ));
    }
    if selected_paths.is_empty() {
        return Err(AppError::new("没有可提交的更改", ""));
    }
    for file in selected_paths {
        validate_file(file)?;
    }
    let selected: BTreeSet<&str> = selected_paths.iter().map(String::as_str).collect();
    let transaction = PrivateIndex::new(path)?;
    let status = checked(
        git_command(Some(path))
            .env("GIT_OPTIONAL_LOCKS", "0")
            .args(["status", "--porcelain=v1", "-z", "--untracked-files=all"])
            .output()?,
        "无法检查待提交内容",
    )?;
    let files = file_changes(parse_status(&status.stdout)?);
    if files.iter().any(|f| f.conflicted) {
        return Err(AppError::new("请先解决冲突", ""));
    }
    if files.iter().any(|f| f.staged) {
        return Err(AppError::new(
            "暂存区已变化，请刷新后确认提交范围",
            "已有暂存内容时只提交暂存区。",
        ));
    }
    let current: BTreeSet<_> = files
        .iter()
        .flat_map(|file| std::iter::once(file.path.as_str()).chain(file.original_path.as_deref()))
        .collect();
    let scope_changed = || AppError::new("待提交文件已变化，请重新确认提交范围", "");
    if selected != current {
        return Err(scope_changed());
    }

    let mut path_list = tempfile::NamedTempFile::new_in(transaction.directory.path())?;
    for file in &selected {
        path_list.write_all(file.as_bytes())?;
        path_list.write_all(&[0])?;
    }
    path_list.flush()?;
    let mut file_arg = std::ffi::OsString::from("--pathspec-from-file=");
    file_arg.push(path_list.path());
    tasks::local(
        path,
        transaction
            .command(path)
            .arg("add")
            .arg(file_arg)
            .arg("--pathspec-file-nul"),
        task,
        "暂存待提交文件",
    )?;
    let staged = checked(
        transaction
            .command(path)
            .args([
                "diff",
                "--cached",
                "--name-only",
                "--no-renames",
                "-z",
                "--",
            ])
            .output()?,
        "无法检查待提交的暂存区",
    )?;
    let staged = std::str::from_utf8(&staged.stdout)
        .map_err(|error| AppError::new("暂存区包含非 UTF-8 文件名", error.to_string()))?;
    if staged
        .split_terminator('\0')
        .any(|file| !selected.contains(file))
    {
        return Err(scope_changed());
    }

    let head = optional(path, &["rev-parse", "--verify", "HEAD"]);
    command.env("GIT_INDEX_FILE", &transaction.draft);
    let result = tasks::local(path, &mut command, task, label);
    if result.is_err() && head == optional(path, &["rev-parse", "--verify", "HEAD"]) {
        return result;
    }
    transaction.publish()?;
    result
}
