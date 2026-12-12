use super::*;
use std::collections::HashSet;
mod history_edit;
pub use history_edit::run_sequence_editor;

pub fn merged_branches(path: &Path) -> AppResult<std::collections::HashMap<String, String>> {
    let output = run(
        path,
        [
            "for-each-ref",
            "--merged=HEAD",
            "--format=%(refname:lstrip=2)%00%(objectname)",
            "refs/heads/",
        ],
        "无法读取已合并分支",
    )?;
    Ok(string(&output)
        .lines()
        .filter_map(|line| line.split_once('\0'))
        .map(|(name, hash)| (name.to_owned(), hash.to_owned()))
        .collect())
}

pub fn resolve_commit(path: &Path, revision: &str) -> AppResult<String> {
    if revision.is_empty() || revision.starts_with('-') || revision.contains('\0') {
        return Err(AppError::new("无效的提交或分支", revision));
    }
    Ok(string(&run(
        path,
        [
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ],
        "提交或分支已不存在，请刷新",
    )?))
}

fn commit_hash(path: &Path, hash: &str) -> AppResult<String> {
    validate_hash(hash)?;
    resolve_commit(path, hash)
}

pub(super) fn branch_ref(path: &Path, name: &str, remote: bool) -> AppResult<String> {
    if name.starts_with('-') {
        return Err(AppError::new("分支名称无效", name));
    }
    let reference = format!("refs/{}/{name}", if remote { "remotes" } else { "heads" });
    run(path, ["check-ref-format", &reference], "分支名称无效")?;
    run(
        path,
        ["show-ref", "--verify", &reference],
        "分支已不存在，请刷新",
    )?;
    Ok(reference)
}

pub(super) fn validate_branch(path: &Path, name: &str) -> AppResult<()> {
    if name.starts_with('-') {
        return Err(AppError::new("分支名称无效", name));
    }
    run(path, ["check-ref-format", "--branch", name], "分支名称无效")?;
    Ok(())
}

fn git_path_exists(path: &Path, name: &str) -> bool {
    let git_path = optional(path, &["rev-parse", "--git-path", name]);
    !git_path.is_empty() && path.join(git_path).exists()
}

pub fn operation_state(path: &Path) -> Option<String> {
    if git_path_exists(path, "rebase-merge") || git_path_exists(path, "rebase-apply") {
        return Some("rebase".into());
    }
    if git_path_exists(path, "CHERRY_PICK_HEAD") {
        return Some("cherry-pick".into());
    }
    if git_path_exists(path, "REVERT_HEAD") {
        return Some("revert".into());
    }
    if git_path_exists(path, "MERGE_HEAD") {
        return Some("merge".into());
    }
    if git_path_exists(path, "sequencer/todo") {
        let todo = optional(path, &["rev-parse", "--git-path", "sequencer/todo"]);
        if let Ok(todo) = fs::read_to_string(path.join(todo)) {
            return Some(
                if todo.trim_start().starts_with("revert ") {
                    "revert"
                } else {
                    "cherry-pick"
                }
                .into(),
            );
        }
    }
    None
}

pub(super) fn no_operation(path: &Path) -> AppResult<()> {
    if let Some(operation) = operation_state(path) {
        return Err(AppError::new("请先完成或中止当前 Git 操作", operation));
    }
    Ok(())
}

fn clean_worktree(path: &Path) -> AppResult<()> {
    no_operation(path)?;
    let status = run(
        path,
        ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        "无法检查工作区",
    )?;
    if !status.stdout.is_empty() {
        return Err(AppError::new(
            "请先提交或储藏本地更改",
            "此操作要求工作区和暂存区干净，包括未跟踪文件。",
        ));
    }
    Ok(())
}

fn check_branch_head(path: &Path, branch: &str, expected: &str) -> AppResult<String> {
    let reference = optional(path, &["symbolic-ref", "--quiet", "HEAD"]);
    if reference != format!("refs/heads/{branch}") {
        return Err(AppError::new("当前分支已变化，请刷新后重新确认", branch));
    }
    let expected = commit_hash(path, expected)?;
    let head = resolve_commit(path, "HEAD")?;
    if head != expected {
        return Err(AppError::new(
            "当前提交已变化，请刷新后重新确认",
            format!("预期 {expected}\n实际 {head}"),
        ));
    }
    Ok(head)
}

pub(super) fn is_ancestor(path: &Path, commit: &str, head: &str) -> AppResult<bool> {
    let output = raw(Some(path), ["merge-base", "--is-ancestor", commit, head])?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(AppError::new(
            "无法检查提交归属",
            String::from_utf8_lossy(&output.stderr).trim(),
        )),
    }
}

pub fn current_branch_contains_commit(
    path: &Path,
    branch: &str,
    expected_head: &str,
    commit: &str,
) -> AppResult<bool> {
    let hash = commit_hash(path, commit)?;
    let head = check_branch_head(path, branch, expected_head)?;
    is_ancestor(path, &hash, &head)
}

fn require_current_branch_commit(path: &Path, hash: &str, head: &str) -> AppResult<()> {
    if !is_ancestor(path, hash, head)? {
        return Err(AppError::new("所选提交不在当前分支的历史中", hash));
    }
    Ok(())
}

pub fn preview_branch_deletion(path: &Path, name: &str) -> AppResult<BranchDeletionPreview> {
    no_operation(path)?;
    let reference = branch_ref(path, name, false)?;
    let tip = resolve_commit(path, &reference)?;
    let head = optional(path, &["rev-parse", "--verify", "HEAD"]);
    let merged = !head.is_empty() && is_ancestor(path, &tip, &head)?;
    Ok(BranchDeletionPreview { tip, merged })
}

pub fn stashes(path: &Path) -> AppResult<Vec<Stash>> {
    let output = run(
        path,
        ["stash", "list", "-z", "--format=%gd%x00%H%x00%gs%x00%aI"],
        "无法读取储藏列表",
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|e| AppError::new("储藏信息不是有效的 UTF-8", e.to_string()))?;
    let fields: Vec<_> = text.split_terminator('\0').collect();
    if fields.len() % 4 != 0 {
        return Err(AppError::new("无法解析储藏列表", "字段数量不匹配"));
    }
    Ok(fields
        .chunks_exact(4)
        .map(|r| Stash {
            reference: r[0].into(),
            hash: r[1].into(),
            message: r[2].into(),
            date: r[3].into(),
        })
        .collect())
}

pub(super) fn stash_reference(path: &Path, hash: &str) -> AppResult<String> {
    validate_hash(hash)?;
    stashes(path)?
        .into_iter()
        .find(|stash| stash.hash == hash)
        .map(|stash| stash.reference)
        .ok_or_else(|| AppError::new("储藏已变化，请刷新后重新选择", hash))
}

pub fn stash_diff(path: &Path, hash: &str) -> AppResult<FileDiff> {
    stash_reference(path, hash)?;
    let output = run(
        path,
        ["rev-list", "--parents", "-n", "1", hash, "--"],
        "无法读取储藏版本",
    )?;
    let parents = string(&output);
    let parents: Vec<_> = parents.split_whitespace().skip(1).collect();
    let base = parents
        .first()
        .ok_or_else(|| AppError::new("储藏缺少基准版本", hash))?;
    let mut result = complete_diff(
        path,
        "储藏详情",
        vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-relative",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            base,
            hash,
            "--",
        ],
    )?;
    let mut history_files = std::collections::HashMap::new();
    if let Some(untracked) = parents.get(2) {
        let files = run(
            path,
            ["ls-tree", "-r", "--name-only", "-z", untracked, "--"],
            "无法读取储藏文件",
        )?;
        for file in files
            .stdout
            .split(|byte| *byte == 0)
            .filter(|file| !file.is_empty())
        {
            if let Ok(file) = std::str::from_utf8(file) {
                history_files.insert(file.to_owned(), (*untracked).to_owned());
            }
        }
        let extra = complete_diff(
            path,
            "储藏未跟踪文件",
            vec![
                "show",
                "--format=",
                "--root",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-relative",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                untracked,
                "--",
            ],
        )?;
        if result.content.len() + extra.content.len() <= MAX_DIFF_DISPLAY_BYTES
            && result.content.lines().count() + extra.content.lines().count()
                <= MAX_DIFF_DISPLAY_LINES
        {
            if !result.truncated && !extra.truncated {
                result
                    .patch
                    .get_or_insert_with(String::new)
                    .push_str(extra.patch.as_deref().unwrap_or(&extra.content));
            }
            result.content.push_str(&extra.content);
            result.truncated |= extra.truncated;
        } else {
            result.truncated = true;
        }
        if result.truncated {
            result.patch = None;
        }
        result.binary |= extra.binary;
    }
    result.history_source = Some(DiffHistorySource {
        revision: hash.to_owned(),
        files: history_files,
    });
    Ok(result)
}

pub fn compare_commits(path: &Path, from: &str, to: &str) -> AppResult<FileDiff> {
    let from = commit_hash(path, from)?;
    let to = commit_hash(path, to)?;
    compare_commit_paths(path, &from, &to, "提交比较", &[])
}

pub fn compare_file_commits(path: &Path, from: &str, to: &str, file: &str) -> AppResult<FileDiff> {
    validate_file(file)?;
    let from = commit_hash(path, from)?;
    let to = commit_hash(path, to)?;
    // File history follows renames from HEAD; resolve the same names for comparison.
    let output = run(
        path,
        [
            "log",
            "--follow",
            "--format=%H",
            "--name-status",
            "-z",
            "HEAD",
            "--",
            file,
        ],
        "无法读取文件历史路径",
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|error| AppError::new("提交包含非 UTF-8 文件名", error.to_string()))?;
    let mut fields = text.split_terminator('\0');
    let mut current = file;
    let mut from_file = None;
    let mut to_file = None;
    while let Some(field) = fields.next() {
        let field = field.trim_start_matches('\n');
        if field.is_empty() {
            continue;
        }
        if field == from {
            from_file = Some(current);
        }
        if field == to {
            to_file = Some(current);
        }
        if from_file.is_some() && to_file.is_some() {
            break;
        }
        if (40..=64).contains(&field.len()) && field.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            continue;
        }
        let first = fields
            .next()
            .ok_or_else(|| AppError::new("无法解析文件历史", file))?;
        if field.starts_with('R') || field.starts_with('C') {
            let destination = fields
                .next()
                .ok_or_else(|| AppError::new("无法解析重命名历史", file))?;
            if destination == current {
                current = first;
            }
        }
    }
    let from_file =
        from_file.ok_or_else(|| AppError::new("起始提交已不在文件历史中，请刷新", file))?;
    let to_file = to_file.ok_or_else(|| AppError::new("目标提交已不在文件历史中，请刷新", file))?;
    let from_blob = format!("{from}:{from_file}");
    let to_blob = format!("{to}:{to_file}");
    // Compare the file objects when both exist, so reused old names cannot include another file.
    let from_exists = raw(Some(path), ["cat-file", "-e", &from_blob])?
        .status
        .success();
    let to_exists = raw(Some(path), ["cat-file", "-e", &to_blob])?
        .status
        .success();
    if from_exists && to_exists {
        return compare_commit_paths(path, &from_blob, &to_blob, file, &[]);
    }
    if !from_exists && !to_exists {
        return Ok(text_diff(file, String::new()));
    }
    // Git recognizes the empty tree without writing an object; this also supports SHA-256 repos.
    let empty_tree = string(&run(
        path,
        ["hash-object", "-t", "tree", "--stdin"],
        "无法计算空树",
    )?);
    if from_exists {
        compare_commit_paths(path, &from, &empty_tree, file, &[from_file])
    } else {
        compare_commit_paths(path, &empty_tree, &to, file, &[to_file])
    }
}

fn compare_commit_paths(
    path: &Path,
    from: &str,
    to: &str,
    label: &str,
    files: &[&str],
) -> AppResult<FileDiff> {
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--find-renames",
        from,
        to,
        "--",
    ];
    args.extend_from_slice(files);
    let mut result = complete_diff(path, label, args)?;
    result.history_source = Some(DiffHistorySource {
        revision: to.to_owned(),
        files: Default::default(),
    });
    Ok(result)
}

fn read_commit(path: &Path, hash: &str) -> AppResult<Commit> {
    let output = run(
        path,
        [
            "log",
            "-1",
            "-z",
            "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D",
            hash,
            "--",
        ],
        "无法读取提交",
    )?;
    parse_history(&output.stdout)?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::new("提交不存在", hash))
}

pub fn related_commits(path: &Path, hash: &str) -> AppResult<RelatedCommits> {
    let hash = commit_hash(path, hash)?;
    let commit = read_commit(path, &hash)?;
    let output = run(
        path,
        [
            "rev-list",
            "--exclude=refs/stash",
            "--all",
            "HEAD",
            "--children",
        ],
        "无法读取提交关系",
    )?;
    let children = String::from_utf8_lossy(&output.stdout)
        .lines()
        .find_map(|line| {
            let mut fields = line.split_whitespace();
            (fields.next() == Some(hash.as_str()))
                .then(|| fields.map(str::to_owned).collect::<Vec<_>>())
        })
        .unwrap_or_default();
    Ok(RelatedCommits {
        parents: commit
            .parents
            .iter()
            .map(|h| read_commit(path, h))
            .collect::<AppResult<_>>()?,
        children: children
            .iter()
            .map(|h| read_commit(path, h))
            .collect::<AppResult<_>>()?,
    })
}

fn squash(
    path: &Path,
    commits: &[String],
    message: &str,
    branch: &str,
    expected: &str,
) -> AppResult<ActionResult> {
    clean_worktree(path)?;
    let original = check_branch_head(path, branch, expected)?;
    if message.trim().is_empty() || commits.len() < 2 {
        return Err(AppError::new(
            "请选择至少两项连续提交并填写合并后的提交信息",
            "",
        ));
    }
    let reference = format!("refs/heads/{branch}");
    let selected = commits
        .iter()
        .map(|h| commit_hash(path, h))
        .collect::<AppResult<HashSet<_>>>()?;
    if selected.len() != commits.len() {
        return Err(AppError::new("提交选择重复", ""));
    }
    let output = run(
        path,
        [
            "rev-list",
            "--first-parent",
            &format!("--max-count={}", commits.len()),
            &original,
            "--",
        ],
        "无法检查 Squash 范围",
    )?;
    let chain: Vec<_> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::to_owned)
        .collect();
    if chain.len() != commits.len() || chain.iter().any(|h| !selected.contains(h)) {
        return Err(AppError::new(
            "Squash 需要选择当前分支末尾连续的提交，且包含 HEAD",
            "使用 Ctrl 或 Shift 多选提交。",
        ));
    }
    for hash in &chain {
        if read_commit(path, hash)?.parents.len() > 1 {
            return Err(AppError::new(
                "所选范围包含合并提交",
                "请仅选择连续的普通提交。",
            ));
        }
    }
    let oldest = read_commit(path, chain.last().unwrap())?;
    let base = oldest.parents.first();
    // Move only the ref: the original HEAD tree remains staged. A normal commit runs all hooks.
    if let Some(base) = base {
        run(
            path,
            [
                "update-ref",
                "-m",
                "RepoNook: prepare squash",
                &reference,
                base,
                &original,
            ],
            "无法准备 Squash",
        )?;
    } else {
        run(
            path,
            ["update-ref", "-d", &reference, &original],
            "无法准备根提交 Squash",
        )?;
    }
    match commit(path, message, false) {
        Ok(mut result) => {
            result.message = format!("已将 {} 项提交合并为一项", chain.len());
            Ok(result)
        }
        Err(mut error) => {
            let missing = "0".repeat(original.len());
            let expected_base = base.map(String::as_str).unwrap_or(&missing);
            if let Err(restore) = run(
                path,
                [
                    "update-ref",
                    "-m",
                    "RepoNook: restore failed squash",
                    &reference,
                    &original,
                    expected_base,
                ],
                "恢复原分支失败",
            ) {
                error.details.push_str(&format!(
                    "\n{}\n{}\n原 HEAD: {original}",
                    restore.message, restore.details
                ));
            } else {
                error
                    .details
                    .push_str("\n已恢复原分支；提交信息和 Hooks 留下的文件修改予以保留。");
            }
            Err(error)
        }
    }
}

pub fn execute_operation(path: &Path, operation: GitOperation) -> AppResult<ActionResult> {
    execute_operation_task(path, operation, None)
}
pub fn execute_operation_task(
    path: &Path,
    operation: GitOperation,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    use GitOperation::*;
    let is_revert = matches!(&operation, Revert { .. });
    let is_continue = matches!(&operation, Continue { .. });
    match operation {
        Rebase {
            expected_branch,
            expected_head,
            target,
            expected_target,
            plan,
        } => history_edit::rebase(
            path,
            &expected_branch,
            &expected_head,
            &target,
            &expected_target,
            &plan,
        ),
        LeasePush {
            expected_branch,
            expected_head,
            remote,
            expected_url,
            expected_remote,
        } => {
            no_operation(path)?;
            let head = check_branch_head(path, &expected_branch, &expected_head)?;
            validate_hash(&expected_remote)?;
            let urls = remote_urls(path, &remote, true)?;
            if !matches!(expected_remote.len(), 40 | 64)
                || urls.len() != 1
                || remote_urls(path, &remote, false)? != urls
                || redact_url(&urls[0]) != expected_url
                || optional(
                    path,
                    &[
                        "config",
                        "--bool",
                        "--get",
                        &format!("remote.{remote}.mirror"),
                    ],
                ) == "true"
            {
                return Err(AppError::new("远程地址改变或不支持安全覆盖", remote));
            }
            let dest = format!("refs/heads/{expected_branch}");
            let lease = format!("--force-with-lease={dest}:{expected_remote}");
            let spec = format!("{head}:{dest}");
            action(
                network(
                    path,
                    &remote,
                    true,
                    [
                        "push",
                        "--progress",
                        "--no-follow-tags",
                        "--no-recurse-submodules",
                        &lease,
                        "--",
                        &remote,
                        &spec,
                    ],
                    task,
                )?,
                "受保护推送",
            )
        }
        Checkout { commit } => {
            no_operation(path)?;
            let hash = commit_hash(path, &commit)?;
            action(
                raw(Some(path), ["switch", "--detach", &hash])?,
                "签出提交（分离 HEAD）",
            )
        }
        CheckoutTracking { name, local_name } => {
            no_operation(path)?;
            let reference = branch_ref(path, &name, true)?;
            validate_branch(path, &local_name)?;
            action(
                raw(
                    Some(path),
                    ["switch", "--track", "-c", &local_name, &reference],
                )?,
                "创建并签出本地跟踪分支",
            )
        }
        CreateBranch {
            commit,
            name,
            checkout,
        } => {
            no_operation(path)?;
            validate_branch(path, &name)?;
            let hash = commit_hash(path, &commit)?;
            action(
                raw(
                    Some(path),
                    if checkout {
                        vec!["switch", "-c", &name, &hash]
                    } else {
                        vec!["branch", &name, &hash]
                    },
                )?,
                "创建本地分支",
            )
        }
        CreateTag {
            commit,
            name,
            annotation,
        } => {
            run(
                path,
                ["check-ref-format", &format!("refs/tags/{name}")],
                "标签名称无效",
            )?;
            if name.starts_with('-') {
                return Err(AppError::new("标签名称无效", name));
            }
            let hash = commit_hash(path, &commit)?;
            let mut cmd = with_default_identity(path, git_command(Some(path)));
            cmd.arg("tag");
            if let Some(note) = annotation {
                cmd.args(["-a", "-m", &note]);
            } else {
                cmd.arg("--no-sign");
            }
            action(cmd.args(["--", &name, &hash]).output()?, "创建本地标签")
        }
        DeleteTag { name, expected } => {
            let reference = checked_tag(path, &name, &expected)?;
            action(
                raw(Some(path), ["update-ref", "-d", &reference, &expected])?,
                "已删除本地标签",
            )
        }
        PushTag {
            name,
            expected,
            remote,
        } => {
            let reference = checked_tag(path, &name, &expected)?;
            let refspec = format!("{expected}:{reference}");
            // A mirror remote would publish every reference.
            if optional(
                path,
                &[
                    "config",
                    "--bool",
                    "--get",
                    &format!("remote.{remote}.mirror"),
                ],
            ) == "true"
            {
                return Err(AppError::new("镜像远程不支持单标签发布", remote));
            }
            action(
                network(
                    path,
                    &remote,
                    true,
                    [
                        "push",
                        "--no-follow-tags",
                        "--no-recurse-submodules",
                        "--",
                        &remote,
                        &refspec,
                    ],
                    None,
                )?,
                "已发布标签",
            )
        }
        RemoveWorktree { expected } => remove_worktree(path, &expected),
        PruneWorktrees { expected } => prune_worktrees(path, expected),
        StashFiles {
            message,
            include_untracked,
            files,
        } => stash_files(path, &files, &message, include_untracked),
        RenameBranch { name, new_name } => {
            no_operation(path)?;
            branch_ref(path, &name, false)?;
            validate_branch(path, &new_name)?;
            action(
                raw(Some(path), ["branch", "-m", &name, &new_name])?,
                "重命名本地分支",
            )
        }
        TrackBranch { name, upstream } => {
            branch_ref(path, &name, false)?;
            if let Some(upstream) = upstream {
                let reference = branch_ref(path, &upstream, true)?;
                action(
                    raw(
                        Some(path),
                        ["branch", &format!("--set-upstream-to={reference}"), &name],
                    )?,
                    "设置跟踪分支",
                )
            } else {
                action(
                    raw(Some(path), ["branch", "--unset-upstream", &name])?,
                    "取消跟踪分支",
                )
            }
        }
        DeleteTrackingBranch { name } => {
            branch_ref(path, &name, true)?;
            action(
                raw(Some(path), ["branch", "-d", "-r", "--", &name])?,
                "删除本地远程跟踪引用",
            )
        }
        DeleteRemoteBranch { name, remote } => {
            if remote.is_none() {
                branch_ref(path, &name, true)?;
            }
            let remotes = remotes(path)?;
            let remote = remotes
                .iter()
                .map(|item| item.name.as_str())
                .filter(|r| {
                    remote.as_deref().is_none_or(|selected| selected == *r)
                        && name.starts_with(&format!("{r}/"))
                })
                .max_by_key(|r| r.len())
                .ok_or_else(|| AppError::new("无法确定远程仓库", &name))?;
            let reference = format!("refs/heads/{}", &name[remote.len() + 1..]);
            run(path, ["check-ref-format", &reference], "远程分支名称无效")?;
            let refspec = format!(":{reference}");
            action(
                network(
                    path,
                    remote,
                    true,
                    [
                        "push",
                        "--no-follow-tags",
                        "--no-recurse-submodules",
                        "--",
                        remote,
                        &refspec,
                    ],
                    None,
                )?,
                "删除远程分支",
            )
        }
        DeleteLocalBranch {
            name,
            expected_tip,
            allow_unmerged,
        } => {
            let preview = preview_branch_deletion(path, &name)?;
            if preview.tip != expected_tip || (!allow_unmerged && !preview.merged) {
                return Err(AppError::new("分支状态已变化，请重新确认删除", name));
            }
            action(
                raw(Some(path), ["branch", "-D", "--", &name])?,
                "删除本地分支",
            )
        }
        Merge { commit } => {
            clean_worktree(path)?;
            let hash = commit_hash(path, &commit)?;
            commits::local_action(
                path,
                with_default_identity(path, git_command(Some(path))).args([
                    "merge",
                    "--no-edit",
                    &hash,
                ]),
                task,
                "合并到当前分支",
            )
        }
        Reset {
            commit,
            mode,
            expected_branch,
            expected_head,
        } => {
            no_operation(path)?;
            let hash = commit_hash(path, &commit)?;
            let head = check_branch_head(path, &expected_branch, &expected_head)?;
            require_current_branch_commit(path, &hash, &head)?;
            action(
                raw(
                    Some(path),
                    [
                        "reset",
                        match mode {
                            ResetMode::Mixed => "--mixed",
                            ResetMode::Hard => "--hard",
                        },
                        &hash,
                    ],
                )?,
                "重置到所选提交",
            )
        }
        Revert {
            commit,
            mainline,
            expected_branch,
            expected_head,
        }
        | CherryPick {
            commit,
            mainline,
            expected_branch,
            expected_head,
        } => {
            let kind = if is_revert { "revert" } else { "cherry-pick" };
            clean_worktree(path)?;
            let hash = commit_hash(path, &commit)?;
            let head = check_branch_head(path, &expected_branch, &expected_head)?;
            if is_revert {
                require_current_branch_commit(path, &hash, &head)?;
            }
            let parents = read_commit(path, &hash)?.parents;
            let mut args = vec![kind.to_owned(), "--no-edit".to_owned()];
            if parents.len() > 1 {
                let number = mainline
                    .filter(|n| *n > 0 && *n as usize <= parents.len())
                    .ok_or_else(|| AppError::new("合并提交需要选择主线父提交", ""))?;
                args.extend(["-m".to_owned(), number.to_string()]);
            }
            args.push(hash);
            commits::local_action(
                path,
                with_default_identity(path, git_command(Some(path))).args(args),
                task,
                if kind == "revert" {
                    "还原提交"
                } else {
                    "挑拣提交"
                },
            )
        }
        Squash {
            commits,
            message,
            expected_branch,
            expected_head,
        } => squash(path, &commits, &message, &expected_branch, &expected_head),
        CreateWorktree {
            commit,
            name,
            directory,
        } => {
            validate_branch(path, &name)?;
            if !Path::new(&directory).is_absolute() {
                return Err(AppError::new("工作树目录必须为绝对路径", directory));
            }
            let hash = commit_hash(path, &commit)?;
            action(
                raw(
                    Some(path),
                    ["worktree", "add", "-b", &name, "--", &directory, &hash],
                )?,
                "创建工作树及本地分支",
            )
        }
        StashCreate {
            message,
            include_untracked,
        } => {
            no_operation(path)?;
            let files = parse_status(
                &run(
                    path,
                    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
                    "无法检查可储藏更改",
                )?
                .stdout,
            )?;
            if files.iter().any(|f| f.conflicted) {
                return Err(AppError::new("请先解决冲突后再储藏", ""));
            }
            if !files
                .iter()
                .any(|file| !file.untracked || include_untracked)
            {
                return Err(AppError::new(
                    "没有符合选项的更改可储藏",
                    "若需要储藏新增文件，请勾选包含未跟踪文件。",
                ));
            }
            let mut args = vec!["stash", "push"];
            if include_untracked {
                args.push("--include-untracked");
            }
            if !message.trim().is_empty() {
                args.extend(["-m", &message]);
            }
            // No file pathspecs are accepted here. Git stash internally constructs literal
            // pathspecs for its clean subprocess; inheriting --literal-pathspecs would
            // treat those magic prefixes as filenames and leave untracked files behind.
            action(
                with_default_identity(path, git_command_with_pathspecs(Some(path), false))
                    .args(args)
                    .output()?,
                "创建储藏",
            )
        }
        StashApply { hash, pop } => {
            no_operation(path)?;
            stash_reference(path, &hash)?;
            let mut result = apply_stash(path, &hash)?;
            if pop {
                let reference = stash_reference(path, &hash)?;
                let dropped = action(raw(Some(path), ["stash", "drop", &reference])?, "弹出储藏")?;
                result.message = dropped.message;
                result.stdout.push_str(&format!("\n{}", dropped.stdout));
            }
            Ok(result)
        }
        StashDrop { hash } => {
            let reference = stash_reference(path, &hash)?;
            action(raw(Some(path), ["stash", "drop", &reference])?, "删除储藏")
        }
        SkipEmptyCherryPick => {
            if operation_state(path).as_deref() != Some("cherry-pick") {
                return Err(AppError::new("当前没有可跳过的 Cherry-pick", ""));
            }
            let status = run(
                path,
                ["status", "--porcelain=v1", "-z", "--untracked-files=no"],
                "无法检查 Cherry-pick 状态",
            )?;
            if !status.stdout.is_empty() {
                return Err(AppError::new("操作包含更改，无法按空 Cherry-pick 跳过", ""));
            }
            action(
                raw(Some(path), ["cherry-pick", "--skip"])?,
                "已跳过空 Cherry-pick",
            )
        }
        Continue { operation } | Abort { operation } => {
            let valid = matches!(
                operation.as_str(),
                "merge" | "cherry-pick" | "revert" | "rebase"
            );
            if !valid || operation_state(path).as_deref() != Some(operation.as_str()) {
                return Err(AppError::new("Git 操作状态已变化，请刷新", operation));
            }
            let mut command = with_default_identity(path, git_command(Some(path)));
            command.env("GIT_EDITOR", "true");
            if is_continue && operation == "merge" {
                command.args(["commit", "--no-edit"]);
            } else {
                command.args([
                    operation.as_str(),
                    if is_continue { "--continue" } else { "--abort" },
                ]);
            }
            action(
                command.output()?,
                if is_continue {
                    "继续 Git 操作"
                } else {
                    "中止 Git 操作"
                },
            )
        }
    }
}
