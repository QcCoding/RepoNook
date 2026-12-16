use super::{unavailable, AppError, AppResult, Association, FileApplication, Path};
use base64::{engine::general_purpose::STANDARD, Engine};
use gtk::{
    gio::{self, prelude::*},
    glib,
    prelude::IconThemeExt,
    IconLookupFlags, IconTheme,
};

fn handlers(file: &gio::File) -> AppResult<Vec<gio::AppInfo>> {
    let info = file
        .query_info(
            "standard::content-type",
            gio::FileQueryInfoFlags::NONE,
            gio::Cancellable::NONE,
        )
        .map_err(|e| AppError::new("无法查询文件类型", e.to_string()))?;
    Ok(info
        .content_type()
        .map(|mime| gio::AppInfo::all_for_type(&mime))
        .unwrap_or_default())
}

fn application_icon(icon: &str) -> Option<String> {
    let icon = gio::Icon::for_string(icon).ok()?;
    let info = IconTheme::default()?.lookup_by_gicon(&icon, 32, IconLookupFlags::FORCE_SIZE)?;
    let bytes = info.load_icon().ok()?.save_to_bufferv("png", &[]).ok()?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

pub(super) fn list(query: Association<'_>) -> AppResult<Vec<FileApplication>> {
    let handlers = match query {
        Association::File(target) => handlers(&gio::File::for_path(target))?,
        Association::Extension(ext) => {
            let (mime, _) = gio::content_type_guess(Some(format!("file.{ext}")), &[]);
            gio::AppInfo::all_for_type(&mime)
        }
    };
    let mut apps = Vec::new();
    let mut icons = Vec::new();
    for app in handlers {
        let Some(id) = app.id() else { continue };
        apps.push(FileApplication {
            id: id.to_string(),
            name: app.display_name().to_string(),
            icon: None,
        });
        icons.push(app.icon().and_then(|icon| IconExt::to_string(&icon)));
    }
    // The command runs on a blocking worker, but only the GTK thread can access the icon theme.
    let (sender, receiver) = std::sync::mpsc::channel();
    glib::idle_add_once(move || {
        let images: Vec<_> = icons
            .iter()
            .map(|icon| icon.as_deref().and_then(application_icon))
            .collect();
        let _ = sender.send(images);
    });
    if let Ok(images) = receiver.recv_timeout(std::time::Duration::from_secs(2)) {
        for (app, icon) in apps.iter_mut().zip(images) {
            app.icon = icon;
        }
    }
    Ok(apps)
}

pub(super) fn open(target: &Path, id: &str) -> AppResult<()> {
    let file = gio::File::for_path(target);
    let handler = handlers(&file)?
        .into_iter()
        .find(|app| app.id().as_deref() == Some(id))
        .ok_or_else(|| unavailable(id))?;
    handler
        .launch(&[file], gio::AppLaunchContext::NONE)
        .map_err(|e| AppError::new("无法用所选应用打开文件", e.to_string()))
}
