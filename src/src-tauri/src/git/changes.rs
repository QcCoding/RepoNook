use super::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::process::Stdio;

pub(super) fn status(path: &Path) -> AppResult<Vec<FileStatus>> {
    parse_status(
        &run(
            path,
            ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
            "无法读取文件状态",
        )?
        .stdout,
    )
}

// Never follow a directory symlink/junction when reading or removing selected files.
pub(super) fn selected_path(root: &Path, file: &str) -> AppResult<PathBuf> {
    validate_file(file)?;
    let target = root.join(file);
    let canonical_root = fs::canonicalize(root)?;
    let mut parent = target.parent();
    while let Some(folder) = parent {
        if folder == root {
            break;
        }
        if let Ok(metadata) = fs::symlink_metadata(folder) {
            if metadata.file_type().is_symlink()
                || !fs::canonicalize(folder)?.starts_with(&canonical_root)
            {
                return Err(AppError::new("不能操作链接目录中的文件", file));
            }
        }
        parent = folder.parent();
    }
    Ok(target)
}

fn discard_snapshot(root: &Path, entry: &FileStatus, index: &[u8]) -> AppResult<DiscardFile> {
    let file = &entry.path;
    let target = selected_path(root, file)?;
    if index.starts_with(b"160000 ") {
        return Err(AppError::new("子模块不支持文件级撤销", file));
    }
    let mut digest = Sha256::new();
    digest.update(entry.index_status.as_bytes());
    digest.update(entry.worktree_status.as_bytes());
    digest.update(index);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            digest.update(b"symlink\0");
            digest.update(fs::read_link(&target)?.as_os_str().as_encoded_bytes());
        }
        Ok(metadata) if metadata.is_file() => {
            digest.update(b"file\0");
            digest.update([u8::from(metadata.permissions().readonly())]);
            let mut input = fs::File::open(&target)?;
            let mut buffer = [0; 65536];
            loop {
                let size = input.read(&mut buffer)?;
                if size == 0 {
                    break;
                }
                digest.update(&buffer[..size]);
            }
        }
        Ok(_) => return Err(AppError::new("只能撤销所选文件，不支持目录或子模块", file)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            digest.update(b"missing\0");
        }
        Err(error) => return Err(error.into()),
    }
    Ok(DiscardFile {
        path: file.clone(),
        untracked: entry.untracked,
        fingerprint: format!("{:x}", digest.finalize()),
    })
}

fn discard_snapshots(path: &Path, files: &[&str]) -> AppResult<Vec<DiscardFile>> {
    if files.is_empty() {
        return Err(AppError::new("请选择要撤销的文件", ""));
    }
    let changes = status(path)?;
    let entries: HashMap<_, _> = changes
        .iter()
        .filter(|entry| !entry.conflicted && (entry.unstaged || entry.untracked))
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut args = vec!["ls-files", "--stage", "-z", "--"];
    if let [file] = files {
        validate_file(file)?;
        args.push(file);
    }
    let index = run(path, args, "无法读取暂存版本")?;
    let records: HashMap<_, _> = index
        .stdout
        .split(|&byte| byte == 0)
        .filter_map(|record| {
            let tab = record.iter().position(|&byte| byte == b'\t')?;
            Some((&record[tab + 1..], record))
        })
        .collect();
    files
        .iter()
        .map(|&file| {
            let entry = entries.get(file).ok_or_else(|| {
                AppError::new("文件状态已变化，或包含未解决冲突，请重新选择", file)
            })?;
            discard_snapshot(
                path,
                entry,
                records.get(file.as_bytes()).copied().unwrap_or_default(),
            )
        })
        .collect()
}

pub fn preview_discard(path: &Path, files: &[String]) -> AppResult<Vec<DiscardFile>> {
    let mut seen = HashSet::new();
    let paths: Vec<_> = files
        .iter()
        .map(String::as_str)
        .filter(|file| seen.insert(*file))
        .collect();
    discard_snapshots(path, &paths)
}

pub fn discard_files(path: &Path, files: &[DiscardFile]) -> AppResult<ActionResult> {
    let paths: Vec<_> = files.iter().map(|file| file.path.as_str()).collect();
    for (file, current) in files.iter().zip(discard_snapshots(path, &paths)?) {
        if current.untracked != file.untracked || current.fingerprint != file.fingerprint {
            return Err(AppError::new(
                "文件或暂存版本已变化，请重新确认撤销",
                &file.path,
            ));
        }
    }
    let tracked: Vec<_> = files
        .iter()
        .filter(|file| !file.untracked)
        .map(|file| file.path.as_str())
        .collect();
    if !tracked.is_empty() {
        let restored = output_with_paths(
            git_command(Some(path)).args(["restore", "--worktree"]),
            tracked,
        )?;
        checked(restored, "撤销失败，请刷新检查文件状态")?;
    }
    let mut removed = std::collections::HashSet::new();
    for file in files.iter().filter(|file| file.untracked) {
        if removed.insert(&file.path) {
            fs::remove_file(selected_path(path, &file.path)?).map_err(|error| {
                AppError::new(
                    "部分撤销未完成，请刷新检查文件状态",
                    format!("{}: {error}", file.path),
                )
            })?;
        }
    }
    Ok(ActionResult {
        message: format!("已撤销 {} 个文件的未暂存更改", files.len()),
        stdout: String::new(),
        stderr: String::new(),
    })
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HunkAction {
    Stage,
    Unstage,
    Discard,
}

pub fn apply_diff_hunk(
    path: &Path,
    file: &str,
    expected: &str,
    hunk: usize,
    operation: HunkAction,
) -> AppResult<ActionResult> {
    let target = selected_path(path, file)?;
    let staged = matches!(operation, HunkAction::Unstage);
    let valid = status(path)?.into_iter().any(|entry| {
        entry.path == file
            && !entry.conflicted
            && if staged {
                entry.staged
            } else {
                entry.unstaged || entry.untracked
            }
    });
    if !valid || !staged && fs::symlink_metadata(target).is_ok_and(|meta| !meta.is_file()) {
        return Err(AppError::new("文件状态已变化或不支持按块操作", file));
    }
    let diff = diff(path, file, staged, None)?;
    if diff.truncated || diff.binary || diff.content != expected {
        return Err(AppError::new(
            "差异已变化或无法完整读取，请重新打开差异",
            file,
        ));
    }
    let patch = diff
        .patch
        .as_deref()
        .and_then(|patch| selected_hunk(patch, hunk, !matches!(operation, HunkAction::Stage)))
        .ok_or_else(|| AppError::new("无法定位所选差异块", file))?;
    let mut command = git_command(Some(path));
    command.arg("apply");
    if !matches!(operation, HunkAction::Discard) {
        command.arg("--cached");
    }
    if !matches!(operation, HunkAction::Stage) {
        command.arg("--reverse");
    }
    let mut child = command
        .args(["--unidiff-zero", "--whitespace=nowarn", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let write = child
        .stdin
        .take()
        .ok_or_else(|| AppError::new("无法写入差异块", file))?
        .write_all(patch.as_bytes());
    let output = child.wait_with_output()?;
    if output.status.success() {
        write?;
    }
    action(
        output,
        match operation {
            HunkAction::Stage => "已暂存差异块",
            HunkAction::Unstage => "已取消暂存差异块",
            HunkAction::Discard => "已撤销差异块",
        },
    )
}

// Split only at unchanged lines, retaining Git's alignment, metadata and newline markers.
pub(super) fn operation_patch(content: &str) -> Option<String> {
    let mut result = String::new();
    let mut lines = content.split_inclusive('\n').peekable();
    let (mut old, mut new) = (0usize, 0usize);
    let mut in_hunk = false;
    while let Some(line) = lines.next() {
        if line.starts_with("@@ ") {
            let mut ranges = line.split_whitespace().skip(1);
            let position = |range: &str| -> Option<usize> {
                let (start, length) = range
                    .get(1..)?
                    .split_once(',')
                    .unwrap_or((&range[1..], "1"));
                start
                    .parse::<usize>()
                    .ok()?
                    .checked_add(usize::from(length == "0"))
            };
            old = position(ranges.next()?)?;
            new = position(ranges.next()?)?;
            in_hunk = true;
        } else if in_hunk && (line.starts_with('-') || line.starts_with('+')) {
            let (old_start, new_start) = (old, new);
            let mut block = String::new();
            let mut current = line;
            loop {
                if current.starts_with('-') {
                    old += 1;
                }
                if current.starts_with('+') {
                    new += 1;
                }
                block.push_str(current);
                match lines.peek() {
                    Some(next)
                        if next.starts_with('-')
                            || next.starts_with('+')
                            || next.starts_with("\\ No newline") =>
                    {
                        current = lines.next()?;
                    }
                    _ => break,
                }
            }
            let (old_length, new_length) = (old - old_start, new - new_start);
            let old_start = old_start.checked_sub(usize::from(old_length == 0))?;
            let new_start = new_start.checked_sub(usize::from(new_length == 0))?;
            result.push_str(&format!(
                "@@ -{old_start},{old_length} +{new_start},{new_length} @@\n"
            ));
            result.push_str(&block);
        } else if in_hunk && line.starts_with(' ') {
            old += 1;
            new += 1;
        } else if !in_hunk || !line.starts_with("\\ No newline") {
            in_hunk = false;
            result.push_str(line);
        }
    }
    Some(result)
}

fn selected_hunk(patch: &str, index: usize, reverse: bool) -> Option<String> {
    let mut result = String::new();
    let mut count = 0;
    for line in patch.split_inclusive('\n') {
        if line.starts_with("@@ ") {
            count += 1;
        }
        if count == 0 {
            // Content hunks on an existing path are independent of mode changes.
            if line.starts_with("old mode ") || line.starts_with("new mode ") {
                continue;
            }
            if (line.starts_with("index ") || line.contains("file mode "))
                && line
                    .split_whitespace()
                    .last()
                    .is_some_and(|mode| matches!(mode, "120000" | "160000"))
            {
                return None;
            }
            result.push_str(line);
        } else if count - 1 == index {
            if line.starts_with("@@ ") {
                let mut ranges = line.split_whitespace().skip(1);
                let parse = |range: &str| -> Option<(usize, usize)> {
                    let (start, length) = range
                        .get(1..)?
                        .split_once(',')
                        .unwrap_or((&range[1..], "1"));
                    Some((start.parse().ok()?, length.parse().ok()?))
                };
                let (mut old_start, old_length) = parse(ranges.next()?)?;
                let (mut new_start, new_length) = parse(ranges.next()?)?;
                // Other blocks have not been applied. Locate this block in the source
                // being edited, without offsets contributed by preceding changes.
                // An empty range points to the line before the insertion position.
                if reverse {
                    old_start = new_start
                        .checked_add(usize::from(new_length == 0))?
                        .checked_sub(usize::from(old_length == 0))?;
                } else {
                    new_start = old_start
                        .checked_add(usize::from(old_length == 0))?
                        .checked_sub(usize::from(new_length == 0))?;
                }
                result.push_str(&format!(
                    "@@ -{old_start},{old_length} +{new_start},{new_length} @@\n"
                ));
            } else {
                result.push_str(line);
            }
        }
    }
    (index < count).then_some(result)
}
