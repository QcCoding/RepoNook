use super::*;

pub fn reflog(path: &Path, branch: Option<&str>, skip: usize) -> AppResult<Vec<ReflogEntry>> {
    let reference = match branch {
        Some(name) => branch_ref(path, name, false)?,
        None => "HEAD".into(),
    };
    if reference == "HEAD" && optional(path, &["rev-parse", "--verify", "HEAD"]).is_empty() {
        return Ok(vec![]);
    }
    let output = run(
        path,
        [
            "reflog",
            "show",
            "-z",
            "--date=iso-strict",
            "--format=%H%x00%gD%x00%gs%x00%s",
            "-n",
            "100",
            &format!("--skip={skip}"),
            &reference,
            "--",
        ],
        "无法读取 Reflog",
    )?;
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(text
        .split_terminator('\0')
        .collect::<Vec<_>>()
        .chunks_exact(4)
        .map(|entry| ReflogEntry {
            hash: entry[0].into(),
            date: entry[1]
                .rsplit_once("@{")
                .map_or(entry[1], |(_, date)| date.trim_end_matches('}'))
                .into(),
            action: entry[2].into(),
            subject: entry[3].into(),
        })
        .collect())
}

pub fn worktrees(path: &Path) -> AppResult<Vec<WorktreeInfo>> {
    let mut output = raw(
        Some(path),
        ["worktree", "list", "--porcelain", "-z", "--expire", "now"],
    )?;
    if output.status.code() == Some(129) {
        // Git 2.31–2.35 only supports line-delimited porcelain.
        output = run(
            path,
            ["worktree", "list", "--porcelain", "--expire", "now"],
            "无法读取工作树",
        )?;
        for byte in &mut output.stdout {
            if *byte == b'\n' {
                *byte = 0;
            }
        }
    }
    let output = checked(output, "无法读取工作树")?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|e| AppError::new("工作树路径包含非 UTF-8 字符", e.to_string()))?;
    let current = fs::canonicalize(path)?;
    let mut items = Vec::new();
    for record in text.split("\0\0").filter(|r| !r.is_empty()) {
        let mut fields = record.split('\0');
        let directory = fields
            .next()
            .and_then(|f| f.strip_prefix("worktree "))
            .ok_or_else(|| AppError::new("无法解析工作树路径", record))?;
        let target = Path::new(directory);
        let mut item = WorktreeInfo {
            path: directory.into(),
            head: String::new(),
            branch: None,
            main: items.is_empty(),
            current: fs::canonicalize(target).is_ok_and(|root| root == current),
            locked: false,
            prunable: false,
            dirty: None,
        };
        let mut bare = false;
        for field in fields {
            if let Some(hash) = field.strip_prefix("HEAD ") {
                item.head = hash.into();
            } else if let Some(branch) = field.strip_prefix("branch refs/heads/") {
                item.branch = Some(branch.into());
            } else {
                match field.split(' ').next() {
                    Some("locked") => item.locked = true,
                    Some("prunable") => item.prunable = true,
                    Some("bare") => bare = true,
                    Some("detached") => {}
                    _ => return Err(AppError::new("无法识别工作树记录", field)),
                }
            }
        }
        if !bare && !item.prunable && target.is_dir() {
            item.dirty = run(
                target,
                [
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=normal",
                    "--ignore-submodules=none",
                ],
                "无法读取工作树状态",
            )
            .ok()
            .map(|output| !output.stdout.is_empty());
        }
        items.push(item);
    }
    Ok(items)
}

pub(super) fn remove_worktree(path: &Path, expected: &WorktreeInfo) -> AppResult<ActionResult> {
    let item = worktrees(path)?
        .into_iter()
        .find(|item| item == expected)
        .ok_or_else(|| AppError::new("工作树状态已变化，请重新确认", &expected.path))?;
    if item.main || item.current || item.locked || item.prunable || item.dirty != Some(false) {
        return Err(AppError::new(
            "只能移除干净且未锁定的其他附加工作树",
            item.path,
        ));
    }
    action(
        raw(Some(path), ["worktree", "remove", "--", &item.path])?,
        "已移除工作树",
    )
}

pub(super) fn prune_worktrees(path: &Path, mut expected: Vec<String>) -> AppResult<ActionResult> {
    let mut stale: Vec<_> = worktrees(path)?
        .into_iter()
        .filter(|item| item.prunable && !item.locked)
        .map(|item| item.path)
        .collect();
    stale.sort();
    expected.sort();
    if stale.is_empty() || stale != expected {
        return Err(AppError::new("失效工作树列表已变化，请重新预览", ""));
    }
    action(
        raw(
            Some(path),
            ["worktree", "prune", "--expire", "now", "--verbose"],
        )?,
        "已清理失效记录",
    )
}

pub(super) fn checked_tag(path: &Path, name: &str, expected: &str) -> AppResult<String> {
    let reference = format!("refs/tags/{name}");
    run(path, ["check-ref-format", &reference], "标签名称无效")?;
    validate_hash(expected)?;
    if optional(path, &["show-ref", "--verify", "--hash", &reference]) != expected {
        return Err(AppError::new("本地标签已变化，请刷新", name));
    }
    Ok(reference)
}

fn path_names(output: Output) -> AppResult<Vec<String>> {
    let text = String::from_utf8(output.stdout)
        .map_err(|e| AppError::new("路径不是有效 UTF-8", e.to_string()))?;
    Ok(text.split_terminator('\0').map(String::from).collect())
}

fn stash_parent(path: &Path, tree: &str, parents: &[&str], message: &str) -> AppResult<String> {
    let mut command = with_default_identity(path, git_command(Some(path)));
    command.args(["commit-tree", tree]);
    for parent in parents {
        command.args(["-p", parent]);
    }
    Ok(string(&checked(
        command.args(["-m", message]).output()?,
        "无法创建储藏快照",
    )?))
}

pub(super) fn stash_files(
    path: &Path,
    files: &[String],
    message: &str,
    include_untracked: bool,
) -> AppResult<ActionResult> {
    use std::collections::BTreeSet;
    no_operation(path)?;
    let head = resolve_commit(path, "HEAD")?;
    let transaction = commits::PrivateIndex::new(path)?;
    let entries = status(path)?;
    if entries.iter().any(|e| e.conflicted) {
        return Err(AppError::new("请先解决冲突后再储藏", ""));
    }
    let wanted: BTreeSet<_> = files.iter().map(String::as_str).collect();
    let available: BTreeSet<_> = entries.iter().map(|e| e.path.as_str()).collect();
    if !wanted.is_subset(&available) {
        return Err(AppError::new("所选路径已变化，请重新选择", ""));
    }
    let mut selected = BTreeSet::new();
    let mut untracked: BTreeSet<_> = entries
        .iter()
        .filter(|e| e.untracked)
        .map(|e| e.path.as_str())
        .collect();
    for entry in entries.iter().filter(|e| wanted.contains(e.path.as_str())) {
        if entry.untracked && !include_untracked {
            continue;
        }
        selected.insert(entry.path.as_str());
        if entry.index_status == "R" || entry.worktree_status == "R" {
            selected.extend(entry.original_path.as_deref());
        }
    }
    if selected.is_empty() {
        return Err(AppError::new("没有符合选项的更改可储藏", ""));
    }
    // A path can have both a staged deletion and a new untracked file. Cleaning the
    // deletion would overwrite that untracked file. Capture it together with its path.
    if !include_untracked && !selected.is_disjoint(&untracked) {
        return Err(AppError::new(
            "所选删除或重命名路径已出现新文件，请包含未跟踪文件",
            "",
        ));
    }
    let tracked: BTreeSet<_> = entries
        .iter()
        .filter(|e| !e.untracked)
        .flat_map(|e| std::iter::once(e.path.as_str()).chain(e.original_path.as_deref()))
        .collect();
    // A re-created tracked path belongs in the working tree snapshot. The third
    // stash parent is reserved for paths which can be restored as untracked.
    untracked.retain(|f| selected.contains(f) && !tracked.contains(f));
    let scoped = transaction.draft.with_file_name("scoped-index");
    fs::copy(&transaction.draft, &scoped)?;
    let reset = |index_file: &Path, tree: &str, paths: Vec<&str>| -> AppResult<()> {
        if !paths.is_empty() {
            checked(
                output_with_paths(
                    git_command(Some(path))
                        .env("GIT_INDEX_FILE", index_file)
                        .args(["reset", "-q", tree]),
                    paths,
                )?,
                "无法准备储藏索引",
            )?;
        }
        Ok(())
    };
    let tree = |index: &Path| -> AppResult<String> {
        Ok(string(&checked(
            git_command(Some(path))
                .env("GIT_INDEX_FILE", index)
                .arg("write-tree")
                .output()?,
            "无法保存储藏树",
        )?))
    };
    let unrelated = entries
        .iter()
        .filter(|e| e.staged)
        .flat_map(|e| std::iter::once(e.path.as_str()).chain(e.original_path.as_deref()))
        .filter(|f| !selected.contains(f))
        .collect();
    reset(&scoped, &head, unrelated)?;
    let index_commit = stash_parent(path, &tree(&scoped)?, &[&head], "index on selected paths")?;

    // Stage only the selected disk versions into the private copy of the real index.
    // An already staged deletion can be absent from both disk and index.
    let indexed: BTreeSet<_> = path_names(run(path, ["ls-files", "-z"], "无法读取索引路径")?)?
        .into_iter()
        .collect();
    let mut add = Vec::new();
    for &file in &selected {
        match fs::symlink_metadata(selected_path(path, file)?) {
            Ok(meta) if meta.is_dir() => {
                return Err(AppError::new(
                    "请在子仓库内储藏更改，或选择目录中的具体文件",
                    file,
                ))
            }
            Ok(_) => add.push(file),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if indexed.contains(file) {
                    add.push(file);
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    if !add.is_empty() {
        staging::add(
            path,
            add,
            Some(&transaction),
            None,
            "无法读取所选工作区内容",
        )?;
    }
    let disk_tree = tree(&transaction.draft)?;
    reset(
        &scoped,
        &disk_tree,
        selected.difference(&untracked).copied().collect(),
    )?;
    let mut parents = vec![head.as_str(), &index_commit];
    let untracked_commit;
    if !untracked.is_empty() {
        let extra = transaction.draft.with_file_name("untracked-index");
        checked(
            git_command(Some(path))
                .env("GIT_INDEX_FILE", &extra)
                .args(["read-tree", "--empty"])
                .output()?,
            "无法准备未跟踪文件",
        )?;
        reset(&extra, &disk_tree, untracked.iter().copied().collect())?;
        untracked_commit = stash_parent(
            path,
            &tree(&extra)?,
            &[],
            "untracked files on selected paths",
        )?;
        parents.push(&untracked_commit);
    }
    let branch = optional(path, &["symbolic-ref", "--short", "-q", "HEAD"]);
    let branch = if branch.is_empty() { "HEAD" } else { &branch };
    let note = format!(
        "On {branch}: {}",
        if message.trim().is_empty() {
            "所选文件"
        } else {
            message.trim()
        }
    );
    let hash = stash_parent(path, &tree(&scoped)?, &parents, &note)?;

    let changed = parse_status(
        &checked(
            transaction
                .command(path)
                .args([
                    "status",
                    "--porcelain=v1",
                    "--no-renames",
                    "-z",
                    "--untracked-files=all",
                ])
                .output()?,
            "无法复核储藏范围",
        )?
        .stdout,
    )?;
    if resolve_commit(path, "HEAD")? != head
        || changed
            .iter()
            .any(|e| selected.contains(e.path.as_str()) && (e.unstaged || e.untracked))
    {
        return Err(AppError::new(
            "准备储藏期间文件或 HEAD 已变化，请刷新重试",
            "",
        ));
    }
    let result = action(
        raw(Some(path), ["stash", "store", "-m", &note, &hash])?,
        "已储藏所选文件",
    )?;
    let cleanup: Vec<_> = changed
        .iter()
        .filter(|e| e.staged && selected.contains(e.path.as_str()))
        .map(|e| e.path.as_str())
        .collect();
    if !cleanup.is_empty() {
        checked(
            output_with_paths(
                transaction.command(path).args([
                    "restore",
                    "--staged",
                    "--worktree",
                    &format!("--source={head}"),
                ]),
                cleanup,
            )?,
            "储藏已创建，清理所选工作区内容失败",
        )?;
    }
    transaction.publish()?;
    Ok(result)
}

pub(super) fn apply_stash(path: &Path, hash: &str) -> AppResult<ActionResult> {
    use std::collections::BTreeSet;
    let transaction = commits::PrivateIndex::new(path)?;
    let command = || transaction.command(path);
    let base = format!("{hash}^1");
    let mut affected = BTreeSet::new();
    for target in [hash, &format!("{hash}^2")] {
        affected.extend(path_names(run(
            path,
            [
                "diff",
                "--name-only",
                "--no-renames",
                "-z",
                &base,
                target,
                "--",
            ],
            "无法读取储藏路径",
        )?)?);
    }
    let untracked = optional(path, &["rev-parse", "--verify", &format!("{hash}^3")]);
    if !untracked.is_empty() {
        affected.extend(path_names(run(
            path,
            ["ls-tree", "-r", "--name-only", "-z", &untracked],
            "无法读取未跟踪路径",
        )?)?);
    }
    let staged = path_names(checked(
        command()
            .args(["diff", "--cached", "--no-renames", "--name-only", "-z"])
            .output()?,
        "无法检查暂存区",
    )?)?;
    let unrelated: Vec<_> = staged
        .iter()
        .filter(|p| !affected.contains(*p))
        .map(String::as_str)
        .collect();
    // stash apply --index may reset unrelated entries before discovering a worktree conflict.
    // Keep those entries out of the merge, then put them back from the original index tree.
    let mut original = String::new();
    let reset = |tree: &str| -> AppResult<()> {
        checked(
            output_with_paths(
                command().args(["reset", "-q", tree]),
                unrelated.iter().copied(),
            )?,
            "无法准备暂存区",
        )?;
        Ok(())
    };
    if !unrelated.is_empty() {
        original = string(&checked(
            command().arg("write-tree").output()?,
            "无法读取原暂存版本",
        )?);
        reset("HEAD")?;
    }
    let result = action(
        command()
            .args(["stash", "apply", "--index", hash])
            .output()?,
        "应用储藏（恢复暂存状态）",
    );
    if !unrelated.is_empty() {
        reset(&original)?;
    }
    transaction.publish()?;
    result
}
