use super::{explorer, AppError, AppResult, Path};

#[cfg(target_os = "windows")]
#[path = "open_with/windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "open_with/macos.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "open_with/linux.rs"]
mod platform;

#[derive(serde::Serialize)]
pub struct FileApplication {
    id: String,
    name: String,
    icon: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum OpenApplication {
    System { id: String },
    Custom { path: String },
}

fn unavailable(id: &str) -> AppError {
    AppError::new("应用已不可用，请重新选择打开方式", id)
}

enum Association<'a> {
    File(&'a Path),
    Extension(&'a str),
}

pub fn file_applications(root: &Path, file: &str) -> AppResult<Vec<FileApplication>> {
    let target = explorer::worktree_entry_path(root, file)?;
    applications(Association::File(&target))
}

pub fn extension_applications(extension: &str) -> AppResult<Vec<FileApplication>> {
    let suffix = extension.strip_prefix('.').unwrap_or_default();
    if suffix.is_empty() || suffix.contains(['/', '\\', '.', ':', '\0']) {
        return Err(AppError::new("文件后缀无效", extension));
    }
    applications(Association::Extension(&suffix.to_lowercase()))
}

fn applications(query: Association<'_>) -> AppResult<Vec<FileApplication>> {
    let mut apps = platform::list(query)?;
    let mut seen = std::collections::HashSet::new();
    apps.retain(|app| !app.name.is_empty() && !app.id.is_empty() && seen.insert(app.id.clone()));
    Ok(apps)
}

pub fn open_with_application(root: &Path, file: &str, app: OpenApplication) -> AppResult<()> {
    let target = explorer::worktree_entry_path(root, file)?;
    match app {
        OpenApplication::System { id } => platform::open(&target, &id),
        OpenApplication::Custom { path } => {
            let program = Path::new(&path);
            if !program.is_absolute() {
                return Err(unavailable(&path));
            }
            #[cfg(windows)]
            if !program
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            {
                return Err(AppError::new("请选择 .exe 应用程序", path));
            }
            #[cfg(target_os = "macos")]
            if program.is_dir() && program.extension().is_some_and(|ext| ext == "app") {
                return platform::launch_bundle(&target, &path);
            }
            if !program.is_file() {
                return Err(unavailable(&path));
            }
            explorer::launch_application(&path, &target)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_lookup_accepts_only_one_suffix() {
        for value in [
            "",
            ".",
            "txt",
            "../file",
            ".txt/other",
            ".tar.gz",
            ".a\\b",
            ".a\0b",
        ] {
            assert!(extension_applications(value).is_err());
        }
    }

    #[test]
    fn rejects_invalid_targets_and_programs() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        std::fs::write(root.join("test.txt"), b"ok").unwrap();
        assert!(file_applications(root, "../test.txt").is_err());
        assert!(file_applications(root, ".git/config").is_err());
        for path in [
            "editor.exe".into(),
            root.join("gone.exe").display().to_string(),
        ] {
            assert!(
                open_with_application(root, "test.txt", OpenApplication::Custom { path }).is_err()
            );
        }
    }
}
