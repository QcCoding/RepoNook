use super::{unavailable, AppError, AppResult, Association, FileApplication, Path};
use base64::{engine::general_purpose::STANDARD, Engine};
use objc2::rc::{autoreleasepool, Retained};
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{NSFileManager, NSSize, NSString, NSURL};
use objc2_uniform_type_identifiers::UTType;

fn handlers(query: Association<'_>) -> Vec<Retained<NSString>> {
    let workspace = NSWorkspace::sharedWorkspace();
    let urls = match query {
        Association::File(target) => {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&target.to_string_lossy()));
            workspace.URLsForApplicationsToOpenURL(&url)
        }
        Association::Extension(ext) => {
            let Some(kind) = UTType::typeWithFilenameExtension(&NSString::from_str(ext)) else {
                return Vec::new();
            };
            workspace.URLsForApplicationsToOpenContentType(&kind)
        }
    };
    urls.to_vec()
        .into_iter()
        .filter_map(|app| app.path())
        .collect()
}

pub(super) fn list(query: Association<'_>) -> AppResult<Vec<FileApplication>> {
    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let manager = NSFileManager::defaultManager();
        Ok(handlers(query)
            .into_iter()
            .map(|path| {
                let image = workspace.iconForFile(&path);
                image.setSize(NSSize::new(32., 32.));
                let icon = image.TIFFRepresentation().map(|data| {
                    format!("data:image/tiff;base64,{}", STANDARD.encode(data.to_vec()))
                });
                FileApplication {
                    id: path.to_string(),
                    name: manager.displayNameAtPath(&path).to_string(),
                    icon,
                }
            })
            .collect())
    })
}

pub(super) fn open(target: &Path, id: &str) -> AppResult<()> {
    if !autoreleasepool(|_| {
        handlers(Association::File(target))
            .iter()
            .any(|app| app.to_string() == id)
    }) {
        return Err(unavailable(id));
    }
    launch_bundle(target, id)
}

pub(super) fn launch_bundle(target: &Path, path: &str) -> AppResult<()> {
    let result = std::process::Command::new("/usr/bin/open")
        .arg("-a")
        .arg(path)
        .arg(target)
        .output()?;
    if !result.status.success() {
        return Err(AppError::new(
            "无法用所选应用打开文件",
            String::from_utf8_lossy(&result.stderr),
        ));
    }
    Ok(())
}
