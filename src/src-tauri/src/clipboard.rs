use crate::model::{AppError, AppResult};

fn clipboard_error(error: impl ToString) -> AppError {
    AppError::new("无法将文件复制到系统剪贴板", error.to_string())
}

#[cfg(windows)]
pub fn write_files(window: &tauri::Window, paths: Vec<String>) -> AppResult<()> {
    use clipboard_win::{raw, register_format, Clipboard};

    let owner = window.hwnd().map_err(clipboard_error)?;
    let effect = register_format("Preferred DropEffect")
        .ok_or_else(|| clipboard_error("无法注册复制操作"))?;
    let _clipboard = Clipboard::new_attempts_for(owner.0, 10).map_err(clipboard_error)?;
    // Replace all prior formats, including any pending Explorer cut operation.
    raw::empty().map_err(clipboard_error)?;
    raw::set_file_list(&paths).map_err(clipboard_error)?;
    const DROPEFFECT_COPY: u32 = 1;
    raw::set_without_clear(effect.get(), &DROPEFFECT_COPY.to_le_bytes()).map_err(clipboard_error)
}

#[cfg(target_os = "macos")]
pub fn write_files(_window: &tauri::Window, paths: Vec<String>) -> AppResult<()> {
    use objc2::{rc::autoreleasepool, runtime::ProtocolObject};
    use objc2_app_kit::NSPasteboard;
    use objc2_foundation::{NSArray, NSString, NSURL};

    autoreleasepool(|_| {
        let files: Vec<_> = paths
            .iter()
            .map(|path| {
                ProtocolObject::from_retained(NSURL::fileURLWithPath(&NSString::from_str(path)))
            })
            .collect();
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        if !pasteboard.writeObjects(&NSArray::from_retained_slice(&files)) {
            return Err(clipboard_error("NSPasteboard.writeObjects"));
        }
        Ok(())
    })
}

#[cfg(target_os = "linux")]
pub fn write_files(window: &tauri::Window, paths: Vec<String>) -> AppResult<()> {
    use gtk::{gdk, Clipboard, TargetEntry, TargetFlags};

    let uris = paths
        .iter()
        .map(|path| {
            url::Url::from_file_path(path)
                .map(String::from)
                .map_err(|_| clipboard_error(path))
        })
        .collect::<AppResult<Vec<_>>>()?;
    // GTK owns the selection and serves the requested format when the user pastes.
    let (sender, receiver) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let targets = [
                TargetEntry::new("text/uri-list", TargetFlags::empty(), 0),
                TargetEntry::new("x-special/gnome-copied-files", TargetFlags::empty(), 1),
            ];
            let clipboard = Clipboard::get(&gdk::SELECTION_CLIPBOARD);
            let copied = clipboard.set_with_data(&targets, move |_, data, info| {
                let content = if info == 1 {
                    format!("copy\n{}", uris.join("\n"))
                } else {
                    format!("{}\r\n", uris.join("\r\n"))
                };
                data.set(&data.target(), 8, content.as_bytes());
            });
            let _ = sender.send(copied);
        })
        .map_err(clipboard_error)?;
    if !receiver.recv().map_err(clipboard_error)? {
        return Err(clipboard_error("GTK Clipboard.set_with_data"));
    }
    Ok(())
}
