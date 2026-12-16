use super::{unavailable, AppError, AppResult, Association, FileApplication, Path};
use crate::git::display_path;
use base64::{engine::general_purpose::STANDARD, Engine};
use windows::{
    core::{Error, Owned, HSTRING, PWSTR},
    Win32::{
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
            WICConvertBitmapSource,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IDataObject,
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{
            BHID_DataObject, IAssocHandler, IShellItem, SHAssocEnumHandlers,
            SHCreateItemFromParsingName, SHDefExtractIconW, ASSOC_FILTER_NONE,
        },
    },
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

// IAssocHandler returns strings allocated by the COM task allocator.
unsafe fn take_string(value: PWSTR) -> Option<String> {
    if value.is_null() {
        return None;
    }
    let text = value.to_string().ok();
    CoTaskMemFree(Some(value.0.cast()));
    text.filter(|s| !s.is_empty())
}

fn query_error(error: Error) -> AppError {
    AppError::new("无法查询 Windows 的可用应用", error.to_string())
}

// Keep the enumeration, invocation and release of Shell objects on the same thread.
fn with_handlers<T>(
    query: Association<'_>,
    action: impl FnOnce(Vec<(String, IAssocHandler)>) -> AppResult<T>,
) -> AppResult<T> {
    let ext = match query {
        Association::Extension(ext) => ext,
        Association::File(path) if path.is_dir() => return action(Vec::new()),
        Association::File(path) => match path.extension().and_then(|s| s.to_str()) {
            Some(ext) if !ext.is_empty() => ext,
            _ => return action(Vec::new()),
        },
    };
    let extension = HSTRING::from(format!(".{}", ext.to_lowercase()));
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(query_error)?;
        let _apartment = Apartment;
        let handlers = SHAssocEnumHandlers(&extension, ASSOC_FILTER_NONE).map_err(query_error)?;
        let mut apps = Vec::new();
        loop {
            let mut item = [None];
            handlers.Next(&mut item, None).map_err(query_error)?;
            let Some(handler) = item[0].take() else { break };
            if let Some(id) = handler.GetName().ok().and_then(|s| take_string(s)) {
                apps.push((id, handler));
            }
        }
        action(apps)
    }
}

pub(super) fn list(query: Association<'_>) -> AppResult<Vec<FileApplication>> {
    with_handlers(query, |handlers| unsafe {
        let factory: Option<IWICImagingFactory> =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok();
        Ok(handlers
            .into_iter()
            .filter_map(|(id, handler)| {
                let name = take_string(handler.GetUIName().ok()?)?;
                let icon = factory
                    .as_ref()
                    .and_then(|factory| application_icon(factory, &handler));
                Some(FileApplication { id, name, icon })
            })
            .collect())
    })
}

fn shell_data(target: &Path) -> windows::core::Result<IDataObject> {
    unsafe {
        let file: IShellItem =
            SHCreateItemFromParsingName(&HSTRING::from(display_path(target)), None)?;
        file.BindToHandler(None, &BHID_DataObject)
    }
}

pub(super) fn open(target: &Path, id: &str) -> AppResult<()> {
    with_handlers(Association::File(target), |handlers| {
        let (_, handler) = handlers
            .into_iter()
            .find(|(name, _)| name == id)
            .ok_or_else(|| unavailable(id))?;
        shell_data(target)
            .and_then(|data| unsafe { handler.Invoke(&data) })
            .map_err(|error| AppError::new("无法用所选应用打开文件", error.to_string()))
    })
}

unsafe fn application_icon(
    factory: &IWICImagingFactory,
    handler: &IAssocHandler,
) -> Option<String> {
    let mut path = PWSTR::null();
    let mut index = 0;
    handler.GetIconLocation(&mut path, &mut index).ok()?;
    let location = HSTRING::from(take_string(path)?);
    let mut handle = Default::default();
    SHDefExtractIconW(&location, index, 0, Some(&mut handle), None, 32)
        .ok()
        .ok()?;
    let icon = Owned::new(handle);
    if icon.is_invalid() {
        return None;
    }
    let bitmap = factory.CreateBitmapFromHICON(*icon).ok()?;
    let source = WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &bitmap).ok()?;
    let (mut width, mut height) = (0, 0);
    source.GetSize(&mut width, &mut height).ok()?;
    if width > 256 || height > 256 {
        return None;
    }
    let mut pixels = vec![0; (width * height * 4) as usize];
    source
        .CopyPixels(std::ptr::null(), width * 4, &mut pixels)
        .ok()?;
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .ok()?
        .write_image_data(&pixels)
        .ok()?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

#[test]
fn enumerates_shell_handlers_and_rejects_unknown_ones() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("nested")).unwrap();
    let target = dir
        .path()
        .canonicalize()
        .unwrap()
        .join("nested/测试 document.TXT");
    std::fs::write(&target, b"ok").unwrap();
    let apps = super::file_applications(dir.path(), "nested/测试 document.TXT").unwrap();
    let by_extension = super::extension_applications(".TxT").unwrap();
    let ids = |items: &[FileApplication]| {
        items
            .iter()
            .map(|a| a.id.clone())
            .collect::<std::collections::BTreeSet<_>>()
    };
    assert_eq!(ids(&apps), ids(&by_extension));
    with_handlers(Association::File(&target), |_| {
        let _data = shell_data(&target).unwrap();
        Ok(())
    })
    .unwrap();
    assert!(apps
        .iter()
        .all(|app| !app.id.is_empty() && !app.name.is_empty()));
    assert!(open(&target, "reponook.invalid-handler").is_err());
}
