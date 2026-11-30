use super::*;
use sha2::{Digest, Sha256};

fn checkout_fingerprint(
    path: &Path,
    source: &str,
    head: &str,
    target: (&str, &str, &str),
    files: &[FileStatus],
) -> AppResult<String> {
    let mut digest = Sha256::new();
    digest.update(
        serde_json::to_vec(&(source, head, target, files))
            .map_err(|error| AppError::new("无法记录签出状态", error.to_string()))?,
    );
    digest.update(run(path, ["ls-files", "--stage", "-z"], "无法读取暂存区")?.stdout);
    for file in files {
        let target = changes::selected_path(path, &file.path)?;
        if let Ok(metadata) = fs::symlink_metadata(&target) {
            if metadata.file_type().is_symlink() {
                digest.update(fs::read_link(&target)?.as_os_str().as_encoded_bytes());
            } else if metadata.is_file() {
                let mut input = fs::File::open(target)?;
                let mut buffer = [0; 65536];
                loop {
                    let size = input.read(&mut buffer)?;
                    if size == 0 {
                        break;
                    }
                    digest.update(&buffer[..size]);
                }
            }
        }
        digest.update([0]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn overlapping_files(
    path: &Path,
    head: &str,
    target: &str,
    files: &[FileStatus],
) -> AppResult<Vec<String>> {
    let args = if head.is_empty() {
        vec!["ls-tree", "-r", "--name-only", "-z", target]
    } else {
        vec![
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            head,
            target,
            "--",
        ]
    };
    let output = run(path, args, "无法检查目标分支中的文件变更")?;
    let changed = std::str::from_utf8(&output.stdout)
        .map_err(|error| AppError::new("无法读取目标分支中的文件名", error.to_string()))?;
    let changed: std::collections::HashSet<_> = changed.split_terminator('\0').collect();
    let has_parent = |file: &str| {
        file.match_indices('/')
            .any(|(at, _)| changed.contains(&file[..at]))
    };
    let mut sorted: Vec<_> = changed.iter().copied().collect();
    sorted.sort_unstable();
    let overlaps = |file: &str| {
        if changed.contains(file) || has_parent(file) {
            return true;
        }
        let prefix = format!("{file}/");
        sorted
            .get(sorted.partition_point(|name| *name < prefix.as_str()))
            .is_some_and(|name| name.starts_with(&prefix))
    };
    Ok(files
        .iter()
        .filter(|file| overlaps(&file.path) || file.original_path.as_deref().is_some_and(overlaps))
        .map(|file| file.path.clone())
        .collect())
}

fn drop_checkout_stash(path: &Path, hash: &str, result: &mut ActionResult) {
    if let Err(error) = operations::stash_reference(path, hash).and_then(|reference| {
        run(
            path,
            ["stash", "drop", &reference],
            "未能清理签出时创建的储藏",
        )
    }) {
        result
            .stderr
            .push_str(&format!("\n{}\n{}", error.message, error.details));
    }
}

fn carry_checkout_stash(path: &Path, stash: &str) -> AppResult<ActionResult> {
    let output = raw(Some(path), ["stash", "apply", "--index", stash])?;
    if output.status.success() || !changes::status(path)?.is_empty() {
        return action(output, "带入储藏的更改");
    }
    action(
        raw(Some(path), ["stash", "apply", "--no-index", stash])?,
        "带入储藏的更改",
    )
}

fn discard_and_checkout(
    path: &Path,
    name: &str,
    upstream: Option<&str>,
    files: &[FileStatus],
    destination: &str,
) -> AppResult<CheckoutOutcome> {
    let untracked: Vec<_> = files
        .iter()
        .filter(|file| file.untracked)
        .map(|file| file.path.clone())
        .collect();
    let cleanup = if untracked.is_empty() {
        Ok(Vec::new())
    } else {
        preview_discard(path, &untracked)
    };
    let mut args = vec!["checkout", "--force", "--no-guess"];
    if let Some(upstream) = upstream {
        args.extend(["--track", "-b", name, upstream]);
    } else {
        args.push(name);
    }
    args.push("--");
    let mut result = match action(raw(Some(path), args)?, "强制签出分支") {
        Ok(mut result) => {
            result.message = "已签出分支并放弃更改".into();
            result
        }
        Err(error)
            if optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == destination
                && !optional(path, &["rev-parse", "--verify", "HEAD"]).is_empty() =>
        {
            ActionResult {
                message: "已签出分支，签出 Hook 执行失败".into(),
                stdout: String::new(),
                stderr: error.details,
            }
        }
        Err(error) => return Err(error),
    };
    let cleanup = cleanup.and_then(|mut expected| {
        if !expected.is_empty() {
            let remaining = changes::status(path)?;
            expected.retain(|file| {
                remaining
                    .iter()
                    .any(|item| item.untracked && item.path == file.path)
            });
            if !expected.is_empty() {
                discard_files(path, &expected)?;
            }
        }
        Ok(())
    });
    let retained_changes = cleanup.is_err();
    if let Err(error) = cleanup {
        result.message = "已签出分支，部分未跟踪文件仍保留".into();
        result
            .stderr
            .push_str(&format!("\n{}\n{}", error.message, error.details));
    }
    Ok(CheckoutOutcome::Complete {
        result,
        retained_changes,
    })
}

pub fn checkout_branch(path: &Path, request: &BranchCheckout) -> AppResult<CheckoutOutcome> {
    use CheckoutStrategy::*;
    operations::no_operation(path)?;
    operations::validate_branch(path, &request.name)?;
    let name = request.name.as_str();
    let destination = format!("refs/heads/{name}");
    let source = optional(path, &["symbolic-ref", "--quiet", "HEAD"]);
    let reference = match &request.upstream {
        Some(upstream) => operations::branch_ref(path, upstream, true)?,
        None => operations::branch_ref(path, name, false)?,
    };
    let mut args = vec!["switch", "--no-guess"];
    if request.upstream.is_some() {
        args.extend(["--track", "-c", name, &reference]);
    } else {
        if source == destination {
            return Ok(CheckoutOutcome::Complete {
                result: success("已在目标分支"),
                retained_changes: false,
            });
        }
        args.push(name);
    }
    let files = changes::status(path)?;
    if files.is_empty() {
        return Ok(CheckoutOutcome::Complete {
            result: action(raw(Some(path), args)?, "签出分支")?,
            retained_changes: false,
        });
    }
    let head = optional(path, &["rev-parse", "--verify", "HEAD"]);
    let target = string(&run(
        path,
        ["rev-parse", "--verify", &reference],
        "无法读取目标分支",
    )?);
    let fingerprint = checkout_fingerprint(
        path,
        &source,
        &head,
        (&destination, &reference, &target),
        &files,
    )?;
    let Some(strategy) = request
        .strategy
        .as_ref()
        .filter(|_| request.fingerprint.as_deref() == Some(&fingerprint))
    else {
        return Ok(CheckoutOutcome::Confirm {
            fingerprint,
            overlaps: overlapping_files(path, &head, &target, &files)?,
            files: files.into_iter().map(|file| file.path).collect(),
        });
    };
    if matches!(strategy, Discard) {
        return discard_and_checkout(
            path,
            name,
            request.upstream.as_ref().map(|_| reference.as_str()),
            &files,
            &destination,
        );
    }

    if matches!(strategy, Carry) {
        let output = raw(Some(path), args.clone())?;
        if output.status.success() {
            return Ok(CheckoutOutcome::Complete {
                result: action(output, "签出分支并带入更改")?,
                retained_changes: false,
            });
        }
        if optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == destination {
            return action(output, "分支已切换，签出 Hook 执行失败").map(|result| {
                CheckoutOutcome::Complete {
                    result,
                    retained_changes: false,
                }
            });
        }
    }
    let previous = optional(path, &["rev-parse", "--verify", "refs/stash"]);
    let mut result = execute_operation(
        path,
        GitOperation::StashCreate {
            message: format!("RepoNook 签出 {name}"),
            include_untracked: true,
        },
    )?;
    let stash = optional(path, &["rev-parse", "--verify", "refs/stash"]);
    if stash.is_empty() || stash == previous {
        return Err(AppError::new(
            "无法储藏这些更改，请检查工作区或子模块",
            name,
        ));
    }
    let switched = raw(Some(path), args).and_then(|output| action(output, "签出分支"));
    let checked_out = optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == destination;
    if !checked_out {
        let mut error = switched
            .err()
            .unwrap_or_else(|| AppError::new("签出未切换到目标分支", name));
        let same_source = optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == source
            && optional(path, &["rev-parse", "--verify", "HEAD"]) == head;
        if !same_source {
            error.details.push_str(&format!(
                "\n当前分支或 HEAD 已变化，更改保存在储藏 {stash}。"
            ));
            return Err(error);
        }
        match run(
            path,
            ["stash", "apply", "--index", &stash],
            "无法恢复签出前的更改",
        ) {
            Ok(_) => {
                drop_checkout_stash(path, &stash, &mut result);
                error.details.push_str(&result.stderr);
            }
            Err(restore) => error.details.push_str(&format!(
                "\n{}，更改保存在储藏 {stash}。\n{}",
                restore.message, restore.details
            )),
        }
        return Err(error);
    }
    result.message = "已签出分支".into();
    match switched {
        Ok(switched) => {
            result.stdout.push_str(&switched.stdout);
            result.stderr.push_str(&switched.stderr);
        }
        Err(hook) => result
            .stderr
            .push_str(&format!("\n{}\n{}", hook.message, hook.details)),
    }
    let mut retained_changes = false;
    if matches!(strategy, Stash) {
        result.message = "已储藏更改并签出分支".into();
    } else {
        match carry_checkout_stash(path, &stash) {
            Ok(applied) => {
                result.message = "已签出分支并带入更改".into();
                result.stdout.push_str(&applied.stdout);
                drop_checkout_stash(path, &stash, &mut result);
            }
            Err(error) => {
                retained_changes = true;
                result.message = "已签出分支，带入更改时发生冲突，原始储藏已保留".into();
                result.stderr.push_str(&format!(
                    "\n{}\n{}\n储藏 {stash}",
                    error.message, error.details
                ));
            }
        }
    }
    Ok(CheckoutOutcome::Complete {
        result,
        retained_changes,
    })
}

pub fn create_tracking_branch(path: &Path, name: &str, upstream: &str) -> AppResult<ActionResult> {
    operations::no_operation(path)?;
    operations::validate_branch(path, name)?;
    let reference = operations::branch_ref(path, upstream, true)?;
    action(
        raw(Some(path), ["branch", "--track", name, &reference])?,
        "新建本地跟踪分支",
    )
}
