use crate::model::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, RwLock},
};
use tauri::{AppHandle, Manager};

static SETTINGS: LazyLock<RwLock<GitSettings>> = LazyLock::new(RwLock::default);

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GitSettings {
    pub git_path: String,
    pub user_name: String,
    pub user_email: String,
    pub editor_path: String,
    pub project_editors: std::collections::HashMap<String, String>,
}

pub fn current() -> GitSettings {
    SETTINGS
        .read()
        .unwrap_or_else(|error| error.into_inner())
        .clone()
}

fn settings_path(app: &AppHandle) -> AppResult<PathBuf> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("settings.json"))
        .map_err(|error| AppError::new("无法定位 RepoNook 设置", error.to_string()))
}

pub fn load(app: &AppHandle) {
    let Some(settings) = settings_path(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    else {
        return;
    };
    *SETTINGS.write().unwrap_or_else(|error| error.into_inner()) = settings;
}

#[tauri::command]
pub fn get_settings() -> GitSettings {
    current()
}

#[tauri::command]
pub fn save_settings(app: AppHandle, mut settings: GitSettings) -> AppResult<GitSettings> {
    for value in [
        &mut settings.git_path,
        &mut settings.user_name,
        &mut settings.user_email,
        &mut settings.editor_path,
    ] {
        *value = value.trim().to_owned();
        if value.contains(['\r', '\n', '\0']) {
            return Err(AppError::new("设置需要单行值", ""));
        }
    }
    for (label, value) in [
        ("Git 路径", &settings.git_path),
        ("外部编辑器路径", &settings.editor_path),
    ] {
        if !value.is_empty() && (!Path::new(value).is_absolute() || !Path::new(value).is_file()) {
            return Err(AppError::new(format!("请选择有效的{label}"), value));
        }
    }
    let mut current = SETTINGS
        .write()
        .map_err(|_| AppError::new("无法锁定 RepoNook 设置", ""))?;
    settings
        .project_editors
        .retain(|_, editor| !editor.is_empty());
    for (repo, editor) in &settings.project_editors {
        if current.project_editors.get(repo) != Some(editor)
            && (!Path::new(editor).is_absolute() || !Path::new(editor).is_file())
        {
            return Err(AppError::new("请选择有效的仓库编辑器路径", editor));
        }
    }
    let path = settings_path(&app)?;
    let directory = path
        .parent()
        .ok_or_else(|| AppError::new("无法定位 RepoNook 设置目录", ""))?;
    fs::create_dir_all(directory)?;
    let draft = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer_pretty(draft.as_file(), &settings)
        .map_err(|error| AppError::new("无法保存 RepoNook 设置", error.to_string()))?;
    draft.persist(path).map_err(|error| error.error)?;
    *current = settings.clone();
    Ok(settings)
}
