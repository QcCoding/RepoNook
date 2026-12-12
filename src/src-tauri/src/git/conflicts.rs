use super::*;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

struct ConflictSnapshot {
    path: PathBuf,
    entries: Vec<ConflictEntry>,
    result: Option<String>,
    permissions: Option<fs::Permissions>,
    fingerprint: String,
}

struct ConflictEntry {
    stage: usize,
    oid: String,
    #[cfg(unix)]
    executable: bool,
}

fn conflict_text(bytes: Vec<u8>, file: &str) -> AppResult<String> {
    if bytes.len() > MAX_DIFF_BYTES || bytes.contains(&0) {
        return Err(AppError::new("冲突编辑支持 1 MiB 以内的文本", file));
    }
    String::from_utf8(bytes).map_err(|_| AppError::new("冲突编辑需要 UTF-8 文本", file))
}

fn snapshot(path: &Path, file: &str) -> AppResult<ConflictSnapshot> {
    let target = explorer::entry_path(path, file)?;
    let output = run(
        path,
        ["ls-files", "--unmerged", "-z", "--", file],
        "无法读取冲突阶段",
    )?;
    let parse_error = || AppError::new("无法解析冲突阶段", file);
    let raw = std::str::from_utf8(&output.stdout).map_err(|_| parse_error())?;
    let mut entries = Vec::new();
    for record in raw.split_terminator('\0') {
        let (header, name) = record.split_once('\t').ok_or_else(parse_error)?;
        let fields: Vec<_> = header.split_whitespace().collect();
        let [mode, oid, stage] = fields.as_slice() else {
            return Err(parse_error());
        };
        let stage = stage.parse::<usize>().map_err(|_| parse_error())?;
        if name != file || !(1..=3).contains(&stage) {
            return Err(parse_error());
        }
        if !matches!(*mode, "100644" | "100755") {
            return Err(AppError::new("冲突编辑仅支持普通文本文件", file));
        }
        validate_hash(oid)?;
        entries.push(ConflictEntry {
            stage,
            oid: (*oid).into(),
            #[cfg(unix)]
            executable: *mode == "100755",
        });
    }
    if entries.is_empty() {
        return Err(AppError::new("此文件已无未解决的冲突", file));
    }
    let (result, permissions) = match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.is_file() => {
            let mut bytes = Vec::new();
            fs::File::open(&target)?
                .take((MAX_DIFF_BYTES + 1) as u64)
                .read_to_end(&mut bytes)?;
            (
                Some(conflict_text(bytes, file)?),
                Some(metadata.permissions()),
            )
        }
        Ok(_) => return Err(AppError::new("冲突编辑仅支持普通文本文件", file)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, None),
        Err(error) => return Err(error.into()),
    };
    let mut digest = Sha256::new();
    digest.update(file.as_bytes());
    digest.update([0]);
    digest.update(&output.stdout);
    if let Some(result) = &result {
        digest.update([1]);
        digest.update(result.as_bytes());
    }
    Ok(ConflictSnapshot {
        path: target,
        entries,
        result,
        permissions,
        fingerprint: format!("{:x}", digest.finalize()),
    })
}

// Recreate the marker blocks with ancestor sections, without touching the
// working tree or index. Labels are fixed so refreshes return identical text.
fn ancestor_merge(
    result: Option<&str>,
    ours: Option<&str>,
    base: Option<&str>,
    theirs: Option<&str>,
    width: usize,
) -> AppResult<Option<String>> {
    let (Some(result), Some(ours), Some(base), Some(theirs)) = (result, ours, base, theirs) else {
        return Ok(None);
    };
    let marker = "<".repeat(width);
    if base.is_empty() || !result.lines().any(|line| line.starts_with(&marker)) {
        return Ok(None);
    }
    let mut directory = tempfile::Builder::new();
    directory.prefix("reponook-merge-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        directory.permissions(fs::Permissions::from_mode(0o700));
    }
    let temp = directory.tempdir()?;
    for (name, version) in [("ours", ours), ("base", base), ("theirs", theirs)] {
        fs::write(temp.path().join(name), version)?;
    }
    let width = width.to_string();
    let merge = |style| {
        raw(
            Some(temp.path()),
            [
                "merge-file",
                "-p",
                style,
                "--marker-size",
                &width,
                "ours",
                "base",
                "theirs",
            ],
        )
    };
    let mut output = merge("--zdiff3")?;
    if output.status.code() == Some(129) {
        output = merge("--diff3")?;
    }
    // Positive exit codes up to 127 are conflict counts from merge-file.
    if !matches!(output.status.code(), Some(1..=127)) {
        return Ok(None);
    }
    Ok(String::from_utf8(output.stdout).ok())
}

fn read_versions(path: &Path, file: &str, state: ConflictSnapshot) -> AppResult<ConflictFile> {
    let mut versions = [None, None, None];
    for entry in state.entries {
        let size = string(&run(
            path,
            ["cat-file", "-s", &entry.oid],
            "无法读取冲突版本",
        )?)
        .parse::<usize>()
        .map_err(|error| AppError::new("无法读取冲突版本大小", error.to_string()))?;
        if size > MAX_DIFF_BYTES {
            return Err(AppError::new("冲突编辑支持 1 MiB 以内的文本", file));
        }
        let blob = run(path, ["cat-file", "blob", &entry.oid], "无法读取冲突版本")?;
        versions[entry.stage - 1] = Some(conflict_text(blob.stdout, file)?);
    }
    let [base, ours, theirs] = versions;
    let attributes = run(
        path,
        ["check-attr", "-z", "conflict-marker-size", "--", file],
        "无法读取冲突标记长度",
    )?;
    let marker_size = attributes
        .stdout
        .split(|b| *b == 0)
        .nth(2)
        .and_then(|value| std::str::from_utf8(value).ok()?.parse().ok())
        .filter(|size| (1..=MAX_DIFF_BYTES).contains(size))
        .unwrap_or(7);
    Ok(ConflictFile {
        ancestor_merge: ancestor_merge(
            state.result.as_deref(),
            ours.as_deref(),
            base.as_deref(),
            theirs.as_deref(),
            marker_size,
        )?,
        marker_size,
        base,
        ours,
        theirs,
        result: state.result,
        fingerprint: state.fingerprint,
    })
}

pub fn read_conflict(path: &Path, file: &str) -> AppResult<ConflictFile> {
    read_versions(path, file, snapshot(path, file)?)
}

fn verify_snapshot(path: &Path, file: &str, expected: &str) -> AppResult<ConflictSnapshot> {
    let state = snapshot(path, file)?;
    if state.fingerprint != expected {
        return Err(AppError::new("冲突内容或暂存区已变化，请重新读取", file));
    }
    Ok(state)
}

pub fn save_conflict(
    path: &Path,
    file: &str,
    expected: &str,
    content: Option<String>,
) -> AppResult<ConflictFile> {
    let state = verify_snapshot(path, file, expected)?;
    if content == state.result {
        return read_versions(path, file, state);
    }
    if let Some(mut content) = content {
        if let Some(previous) = &state.result {
            if previous.contains("\r\n") && !previous.replace("\r\n", "").contains('\n') {
                content = content.replace("\r\n", "\n").replace('\n', "\r\n");
            }
        }
        let content = conflict_text(content.into_bytes(), file)?;
        let parent = state
            .path
            .parent()
            .ok_or_else(|| AppError::new("无法定位冲突文件目录", file))?;
        let mut draft = tempfile::NamedTempFile::new_in(parent)?;
        draft.write_all(content.as_bytes())?;
        if let Some(permissions) = state.permissions {
            draft.as_file().set_permissions(permissions)?;
        } else {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let executable = state.entries.iter().any(|entry| entry.executable);
                draft
                    .as_file()
                    .set_permissions(fs::Permissions::from_mode(if executable {
                        0o755
                    } else {
                        0o644
                    }))?;
            }
        }
        verify_snapshot(path, file, expected)?;
        draft.persist(&state.path).map_err(|error| error.error)?;
    } else {
        fs::remove_file(&state.path)?;
    }
    read_conflict(path, file)
}

pub fn stage_conflict(path: &Path, file: &str, expected: &str) -> AppResult<ActionResult> {
    verify_snapshot(path, file, expected)?;
    stage(path, &[file.to_owned()], false)
}

pub(super) fn check_stage_markers(path: &Path, files: &[String]) -> AppResult<()> {
    let unmerged = run(path, ["ls-files", "--unmerged", "-z"], "无法检查冲突文件")?;
    if unmerged.stdout.is_empty() {
        return Ok(());
    }
    let paths: std::collections::HashSet<_> = unmerged
        .stdout
        .split(|&b| b == 0)
        .filter_map(|record| {
            record
                .iter()
                .position(|&b| b == b'\t')
                .map(|i| &record[i + 1..])
        })
        .collect();
    for file in files.iter().filter(|file| paths.contains(file.as_bytes())) {
        let output = raw(Some(path), ["diff", "--no-ext-diff", "--check", "--", file])?;
        if String::from_utf8_lossy(&output.stdout)
            .lines()
            .any(|line| line.ends_with(": leftover conflict marker"))
        {
            return Err(AppError::new("请先处理剩余的冲突标记", file));
        }
        if !matches!(output.status.code(), Some(0 | 2)) {
            checked(output, "无法检查冲突标记")?;
        }
    }
    Ok(())
}
