use super::*;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};

const LIMIT: usize = 16 * 1024 * 1024;

struct Backup {
    path: String,
    data: Vec<u8>,
    permissions: fs::Permissions,
    after: Option<[u8; 32]>,
}

pub struct Recovery {
    root: PathBuf,
    state: [u8; 32],
    entries: Vec<Backup>,
}

pub type RecoverySlot = Arc<Mutex<Option<Recovery>>>;

fn identity(root: &Path) -> AppResult<[u8; 32]> {
    let mut hash = Sha256::new();
    hash.update(optional(root, &["symbolic-ref", "-q", "HEAD"]));
    hash.update([0]);
    hash.update(optional(root, &["rev-parse", "--verify", "HEAD"]));
    hash.update(run(root, ["ls-files", "--stage", "-z"], "无法读取暂存区")?.stdout);
    Ok(hash.finalize().into())
}

fn fingerprint(target: &Path) -> AppResult<Option<[u8; 32]>> {
    match fs::symlink_metadata(target) {
        Ok(m) if m.is_file() => {
            let mut digest = Sha256::new();
            let mut file = fs::File::open(target)?;
            std::io::copy(&mut file, &mut digest)?;
            Ok(Some(digest.finalize().into()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(AppError::new(
            "快照只支持普通文件",
            target.display().to_string(),
        )),
    }
}

pub fn backup_discard(
    root: &Path,
    files: &[DiscardFile],
    slot: &RecoverySlot,
) -> AppResult<ActionResult> {
    let mut guard = slot.lock().map_err(|_| AppError::new("快照不可用", ""))?;
    let state = identity(root)?;
    let mut entries = Vec::new();
    let mut available = LIMIT;
    for file in files {
        let target = changes::selected_path(root, &file.path)?;
        let meta = fs::symlink_metadata(&target)
            .map_err(|_| AppError::new("快照只支持仍存在的普通文件", &file.path))?;
        if !meta.is_file() || meta.len() > available as u64 {
            return Err(AppError::new(
                "仅支持总计 16 MiB 内的普通文件，未执行撤销",
                &file.path,
            ));
        }
        let mut data = Vec::new();
        fs::File::open(&target)?
            .take(available as u64 + 1)
            .read_to_end(&mut data)?;
        available = available
            .checked_sub(data.len())
            .ok_or_else(|| AppError::new("快照超出 16 MiB", ""))?;
        entries.push(Backup {
            path: file.path.clone(),
            data,
            permissions: meta.permissions(),
            after: None,
        });
    }
    let mut result = discard_files(root, files)?;
    for entry in &mut entries {
        entry.after = fingerprint(&changes::selected_path(root, &entry.path)?)?;
    }
    *guard = Some(Recovery {
        root: root.into(),
        state,
        entries,
    });
    result.stdout = "已保留本次撤销前的文件快照，关闭应用或创建下一份快照后失效。".into();
    Ok(result)
}

pub fn recover_discard(root: &Path, slot: &RecoverySlot) -> AppResult<ActionResult> {
    let mut guard = slot.lock().map_err(|_| AppError::new("快照不可用", ""))?;
    let snapshot = guard
        .as_mut()
        .filter(|s| s.root == root)
        .ok_or_else(|| AppError::new("当前仓库没有可用快照", ""))?;
    if identity(root)? != snapshot.state {
        return Err(AppError::new("分支、HEAD 或暂存区已变化，未恢复", ""));
    }
    let verify = |entry: &Backup| -> AppResult<PathBuf> {
        let target = changes::selected_path(root, &entry.path)?;
        if fingerprint(&target)? != entry.after {
            return Err(AppError::new("撤销后文件已变化，拒绝覆盖", &entry.path));
        }
        Ok(target)
    };
    for entry in &snapshot.entries {
        verify(entry)?;
    }
    while let Some(entry) = snapshot.entries.last() {
        let target = verify(entry)?;
        let mut draft = tempfile::NamedTempFile::new_in(target.parent().unwrap_or(root))?;
        draft.write_all(&entry.data)?;
        draft.as_file().set_permissions(entry.permissions.clone())?;
        verify(entry)?;
        if entry.after.is_none() {
            draft.persist_noclobber(target).map_err(|e| e.error)?;
        } else {
            draft.persist(target).map_err(|e| e.error)?;
        }
        snapshot.entries.pop();
    }
    *guard = None;
    Ok(success("已恢复撤销前的文件"))
}
