use super::{display_path, explorer, success, ActionResult, AppError, AppResult};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub fn open_in_file_manager(root: &Path, file: &str) -> AppResult<()> {
    let target = explorer::worktree_entry_path(root, file)?;
    if target.is_dir() {
        tauri_plugin_opener::open_path(display_path(&target), None::<&str>)
    } else {
        tauri_plugin_opener::reveal_item_in_dir(target)
    }
    .map_err(|error| AppError::new("无法打开文件管理器", error.to_string()))
}

// Check the entry again after the dialog. A file may have become a directory.
fn mutable_entry(root: &Path, file: &str, directory: bool) -> AppResult<PathBuf> {
    let target = explorer::worktree_entry_path(root, file)?;
    let canonical = fs::canonicalize(&target)?;
    let base = fs::canonicalize(root)?;
    // The Windows Shell uses ordinary paths. Reject components it could
    // reinterpret as a device, stream, or a name without a trailing dot.
    #[cfg(windows)]
    if file.split('/').any(|part| !valid_name(part)) {
        return Err(AppError::new("无法安全操作此路径", file));
    }
    if canonical.strip_prefix(&base).ok() != Some(Path::new(file))
        || directory != target.is_dir()
        || file.split('/').any(|part| part.is_empty() || part == ".")
    {
        return Err(AppError::new("项目路径或类型已变化，请刷新后重试", file));
    }
    let folder = if directory {
        &canonical
    } else {
        canonical
            .parent()
            .ok_or_else(|| AppError::new("无法定位文件目录", file))?
    };
    if folder
        .ancestors()
        .take_while(|dir| *dir != base)
        .any(|dir| dir.join(".git").exists())
    {
        return Err(AppError::new("不能修改独立仓库或其内容", file));
    }
    Ok(canonical)
}

fn valid_name(name: &str) -> bool {
    if name.trim().is_empty()
        || matches!(name, "." | "..")
        || name.eq_ignore_ascii_case(".git")
        || name.contains(['/', '\\', '\0'])
    {
        return false;
    }
    #[cfg(windows)]
    {
        let stem = name
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if name.ends_with([' ', '.'])
            || name.contains(['<', '>', ':', '"', '|', '?', '*'])
            || name.chars().any(|ch| ch < ' ')
            || matches!(
                stem.as_str(),
                "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || stem
                .strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|n| n.chars().count() == 1 && "123456789¹²³".contains(n))
        {
            return false;
        }
    }
    true
}

pub fn rename_entry(
    root: &Path,
    file: &str,
    directory: bool,
    name: &str,
) -> AppResult<ActionResult> {
    if !valid_name(name) {
        return Err(AppError::new("请使用有效的文件或文件夹名称", name));
    }
    let target = mutable_entry(root, file, directory)?;
    if target.file_name().is_some_and(|old| old == name) {
        return Err(AppError::new("新名称与原名称相同", name));
    }
    rename_exclusive(&target, &target.with_file_name(name)).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            AppError::new("已存在同名文件或文件夹", name)
        } else {
            AppError::new("无法重命名", error.to_string())
        }
    })?;
    Ok(success("已重命名"))
}

// std::fs::rename can overwrite a destination created while the dialog is open.
#[cfg(windows)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (from, to) = (wide(from), wide(to));
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(unix)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)?;
    Ok(())
}

pub fn delete_entry(root: &Path, file: &str, directory: bool) -> AppResult<ActionResult> {
    let target = mutable_entry(root, file, directory)?;
    recycle(&target).map_err(|error| AppError::new("无法移入回收站", error.to_string()))?;
    Ok(success("已移入回收站"))
}

#[cfg(windows)]
fn recycle(target: &Path) -> windows::core::Result<()> {
    use windows::{
        core::HSTRING,
        Win32::{
            System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            UI::Shell::{
                BHID_Transfer, FOLDERID_RecycleBinFolder, IShellItem, ITransferSource,
                SHCreateItemFromParsingName, SHGetKnownFolderItem, KF_FLAG_DEFAULT, TSF_NORMAL,
            },
        },
    };
    // RecycleItem fails if the volume cannot recycle. DeleteItem can permanently
    // delete the selection in that case, even with the undo flag set.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| {
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(display_path(target)), None)?;
            let bin: IShellItem =
                SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)?;
            let source: ITransferSource = item.GetParent()?.BindToHandler(None, &BHID_Transfer)?;
            source.RecycleItem(&item, &bin, TSF_NORMAL.0 as u32)?;
            Ok(())
        })();
        CoUninitialize();
        result
    }
}

#[cfg(target_os = "linux")]
fn recycle(target: &Path) -> Result<(), gtk::glib::Error> {
    use gtk::gio::{self, prelude::FileExt};
    gio::File::for_path(target).trash(gio::Cancellable::NONE)
}

#[cfg(target_os = "macos")]
fn recycle(target: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    objc2::rc::autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&display_path(target)));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|error| error.localizedDescription().to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renames_only_the_selected_entry_in_its_parent() {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        fs::create_dir(root.join("docs.v1")).unwrap();
        fs::write(root.join("docs.v1/notes.txt"), "original").unwrap();
        rename_entry(&root, "docs.v1/notes.txt", false, "笔记 #1.txt").unwrap();
        rename_entry(&root, "docs.v1", true, "文档").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("文档/笔记 #1.txt")).unwrap(),
            "original"
        );
        assert!(!root.join("docs.v1").exists());
    }

    #[test]
    fn rename_never_replaces_an_existing_file_or_empty_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join("a"), "first").unwrap();
        fs::write(root.join("b"), "second").unwrap();
        assert!(rename_entry(root, "a", false, "b").is_err());
        assert_eq!(fs::read_to_string(root.join("a")).unwrap(), "first");
        assert_eq!(fs::read_to_string(root.join("b")).unwrap(), "second");
        fs::create_dir(root.join("one")).unwrap();
        fs::create_dir(root.join("two")).unwrap();
        assert!(rename_entry(root, "one", true, "two").is_err());
        assert!(root.join("one").exists() && root.join("two").exists());
    }

    #[test]
    fn rejects_invalid_names_and_protected_or_changed_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join("file"), "contents").unwrap();
        fs::create_dir_all(root.join("nested/.git")).unwrap();
        fs::write(root.join("nested/file"), "nested").unwrap();
        for name in [
            "",
            " ",
            ".",
            "..",
            ".Git",
            "a/b",
            r"a\b",
            "../escape",
            "file",
            "a\0b",
        ] {
            assert!(rename_entry(root, "file", false, name).is_err(), "{name:?}");
        }
        #[cfg(windows)]
        for name in ["COM1.txt", "aux", "LPT9", "a:", "b*", "end.", "a ", ".git."] {
            assert!(!valid_name(name));
        }
        for (file, directory) in [
            ("", true),
            (".", true),
            ("../file", false),
            (".git", true),
            ("nested", true),
            ("nested/file", false),
            ("file", true),
            ("missing", false),
        ] {
            assert!(mutable_entry(root, file, directory).is_err(), "{file:?}");
        }
        assert!(delete_entry(root, "file", true).is_err());
        assert!(delete_entry(root, "nested", false).is_err());
        assert_eq!(fs::read_to_string(root.join("file")).unwrap(), "contents");
        assert!(root.join("nested/file").exists());
    }

    #[test]
    fn ignores_extensions_on_directory_names() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("example.md")).unwrap();
        let path = explorer::worktree_entry_path(temp.path(), "example.md").unwrap();
        assert!(path.is_dir());
        #[cfg(windows)]
        assert!(super::super::file_applications(temp.path(), "example.md")
            .unwrap()
            .is_empty());
    }
}
