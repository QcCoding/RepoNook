use super::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::process::Stdio;

fn linked(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(super) fn entry_path(root: &Path, file: &str) -> AppResult<PathBuf> {
    let target = changes::selected_path(root, file)?;
    let mut current = root.to_path_buf();
    for component in Path::new(file).components() {
        current.push(component);
        if let Ok(metadata) = fs::symlink_metadata(&current) {
            if linked(&metadata) {
                return Err(AppError::new("不支持读取或操作链接中的项目", file));
            }
        }
    }
    Ok(target)
}

pub(super) fn worktree_entry_path(root: &Path, file: &str) -> AppResult<PathBuf> {
    let target = entry_path(root, file)?;
    if !fs::symlink_metadata(&target).is_ok_and(|m| m.is_file() || m.is_dir()) {
        return Err(AppError::new("文件或文件夹不存在或不可访问", file));
    }
    Ok(target)
}

pub fn clipboard_paths(root: &Path, files: &[String]) -> AppResult<Vec<String>> {
    if files.is_empty() {
        return Err(AppError::new("请选择要复制的文件或文件夹", ""));
    }
    files
        .iter()
        .map(|file| worktree_entry_path(root, file).map(|target| display_path(&target)))
        .collect()
}

pub fn open_external_editor(path: &Path, file: &str) -> AppResult<()> {
    let mut settings = crate::settings::current();
    let editor = settings
        .project_editors
        .remove(&display_path(path))
        .unwrap_or(settings.editor_path);
    if editor.is_empty() {
        return Err(AppError::new("请先在设置中选择外部编辑器", ""));
    }
    launch_application(&editor, &worktree_file_path(path, file)?)
}

pub(super) fn worktree_file_path(path: &Path, file: &str) -> AppResult<PathBuf> {
    let target = entry_path(path, file)?;
    if !fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.is_file()) {
        return Err(AppError::new("此文件不存在或不是普通文件", file));
    }
    Ok(target)
}

pub(super) fn launch_application(editor: &str, target: &Path) -> AppResult<()> {
    let mut child = Command::new(editor)
        .arg(display_path(target))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| AppError::new("无法启动外部应用", error.to_string()))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn paths(bytes: &[u8]) -> AppResult<Vec<String>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|error| AppError::new("文件名不是有效的 UTF-8", error.to_string()))?;
    Ok(text.split_terminator('\0').map(str::to_owned).collect())
}

pub(super) fn has_head(path: &Path) -> bool {
    !optional(path, &["rev-parse", "--verify", "HEAD"]).is_empty()
}

fn include_parents<'a>(paths: &mut HashSet<&'a str>, file: &'a str) {
    paths.insert(file);
    for (slash, _) in file.match_indices('/') {
        paths.insert(&file[..slash]);
    }
}

pub fn directory_listing(path: &Path) -> AppResult<Vec<DirectoryEntry>> {
    // The directory panel already receives file statuses in the repository snapshot.
    read_directory(path, "", &[], true, true)
}

pub fn directory_entries(path: &Path, directory: &str) -> AppResult<Vec<DirectoryEntry>> {
    read_directory(path, directory, &changes::status(path)?, false, true)
}

pub fn directory_children(path: &Path, directory: &str) -> AppResult<Vec<DirectoryEntry>> {
    // Status is supplied by the primary repository snapshot; never scan descendants here.
    read_directory(path, directory, &[], false, true)
}

pub fn search_directory(path: &Path, search: &DirectorySearch) -> AppResult<DirectorySearchResult> {
    let pattern = if search.regex {
        search.query.clone()
    } else {
        regex::escape(&search.query)
    };
    let matcher = regex::RegexBuilder::new(&pattern)
        .case_insensitive(true)
        .build()
        .map_err(|error| AppError::new("正则表达式无效", error.to_string()))?;
    let entries = read_directory(path, "", &[], true, search.include_ignored)?;
    let mut matched = HashSet::new();
    let mut incomplete = entries.iter().any(|entry| entry.read_error.is_some());
    for entry in &entries {
        if entry.directory || (!search.include_ignored && entry.ignored) {
            continue;
        }
        let mut found = matcher.is_match(&entry.name);
        if !found && search.search_content {
            match read_worktree_file(path, &entry.path) {
                Ok(file) => {
                    incomplete |= file.truncated;
                    found = !file.binary && matcher.is_match(&file.content);
                }
                Err(_) => incomplete = true,
            }
        }
        if found {
            include_parents(&mut matched, &entry.path);
        }
    }
    let result = entries
        .iter()
        .filter(|entry| matched.contains(entry.path.as_str()))
        .cloned()
        .collect();
    Ok(DirectorySearchResult {
        entries: result,
        incomplete,
    })
}

fn committed_paths(path: &Path, scope: &str, recursive: bool) -> AppResult<Vec<String>> {
    let mut args = vec!["ls-tree", "--name-only", "-z"];
    if recursive {
        args.push("-r");
    }
    // A trailing slash lists the contents of the directory, not the tree itself.
    let output = raw(Some(path), args.into_iter().chain(["HEAD", "--", scope]))?;
    if !output.status.success() && !has_head(path) {
        return Ok(Vec::new());
    }
    paths(&checked(output, "无法读取已提交文件")?.stdout)
}

fn read_directory(
    path: &Path,
    directory: &str,
    status: &[FileStatus],
    recursive: bool,
    include_ignored: bool,
) -> AppResult<Vec<DirectoryEntry>> {
    let target = if directory.is_empty() {
        path.to_path_buf()
    } else {
        entry_path(path, directory)?
    };
    if !target.is_dir() || (!directory.is_empty() && target.join(".git").exists()) {
        return Err(AppError::new("只能浏览当前仓库内的普通目录", directory));
    }
    let prefix = if directory.is_empty() {
        String::new()
    } else {
        format!("{directory}/")
    };
    let scope = if prefix.is_empty() { "." } else { &prefix };
    let (index_output, head_files) = std::thread::scope(|threads| -> AppResult<_> {
        let committed = threads.spawn(|| committed_paths(path, scope, recursive));
        let index = run(
            path,
            ["ls-files", "--stage", "-z", "--", scope],
            "无法读取跟踪文件",
        )?;
        Ok((index, finish_read(committed)?))
    })?;
    let index_records = std::str::from_utf8(&index_output.stdout)
        .map_err(|error| AppError::new("文件名不是有效的 UTF-8", error.to_string()))?;
    let mut index = HashSet::new();
    let mut submodules = HashSet::new();
    for record in index_records.split_terminator('\0') {
        let (header, file) = record
            .split_once('\t')
            .ok_or_else(|| AppError::new("无法解析索引条目", record))?;
        if recursive {
            include_parents(&mut index, file);
        } else if let Some(slash) = file.strip_prefix(&prefix).and_then(|name| name.find('/')) {
            // ls-files emits descendants too. Retain just the direct child, borrowing the buffer.
            index.insert(&file[..prefix.len() + slash]);
            continue;
        } else {
            index.insert(file);
        }
        if header.starts_with("160000 ") {
            submodules.insert(file);
        }
    }
    let mut head = HashSet::new();
    for file in &head_files {
        if recursive {
            include_parents(&mut head, file);
        } else {
            head.insert(file.as_str());
        }
    }
    let status: HashMap<_, _> = status
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let children =
        |directory: &str| read_children(path, directory, &index, &head, &submodules, &status);
    let mut entries = children(directory)?;
    mark_ignored(path, &mut entries)?;
    if recursive {
        let mut next = 0;
        while next < entries.len() {
            // Check ignore rules in breadth-first batches before descending into folders.
            let end = entries.len();
            while next < end {
                if entries[next].expandable && (include_ignored || !entries[next].ignored) {
                    match children(&entries[next].path) {
                        Ok(items) => entries.extend(items),
                        Err(error) => {
                            entries[next].read_error =
                                Some(format!("{} {}", error.message, error.details))
                        }
                    }
                }
                next += 1;
            }
            mark_ignored(path, &mut entries[end..])?;
        }
    }
    Ok(entries)
}

fn read_children(
    path: &Path,
    directory: &str,
    index: &HashSet<&str>,
    head: &HashSet<&str>,
    submodules: &HashSet<&str>,
    status: &HashMap<&str, &FileStatus>,
) -> AppResult<Vec<DirectoryEntry>> {
    let mut entries = Vec::new();
    for item in fs::read_dir(path.join(directory))? {
        let item = item?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| AppError::new("文件名不是有效的 UTF-8", directory))?;
        if name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let relative = if directory.is_empty() {
            name.clone()
        } else {
            format!("{directory}/{name}")
        };
        let metadata = match item.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let special = linked(&metadata) || (!metadata.is_dir() && !metadata.is_file());
        let is_repository = submodules.contains(relative.as_str())
            || (metadata.is_dir() && !special && item.path().join(".git").exists());
        let tracked = index.contains(relative.as_str());
        let committed = head.contains(relative.as_str());
        let state = status.get(relative.as_str());
        let code = state
            .map(|file| {
                if file.conflicted {
                    "U"
                } else if file.index_status == "R" || file.worktree_status == "R" {
                    "R"
                } else if file.index_status == "D" || file.worktree_status == "D" {
                    "D"
                } else if file.untracked || file.index_status == "A" {
                    "A"
                } else if file.index_status == "M" || file.worktree_status == "M" {
                    "M"
                } else {
                    "T"
                }
            })
            .unwrap_or("")
            .to_owned();
        entries.push(DirectoryEntry {
            path: relative,
            name,
            directory: metadata.is_dir(),
            expandable: metadata.is_dir() && !special && !is_repository,
            ignored: false,
            tracked,
            committed,
            can_compare: metadata.is_file() && !special && matches!(code.as_str(), "A" | "M"),
            can_ignore: !special && !is_repository,
            status: code,
            read_error: None,
        });
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

fn mark_ignored(path: &Path, entries: &mut [DirectoryEntry]) -> AppResult<()> {
    let mut ignored = HashSet::new();
    if entries.iter().any(|entry| !entry.tracked) {
        // check-ignore treats input as literal paths and rejects pathspec magic.
        // NUL stdin preserves tabs/newlines and avoids Windows' argument limit.
        let input: Vec<_> = entries
            .iter()
            .filter(|entry| !entry.tracked)
            .flat_map(|entry| "./".bytes().chain(entry.path.bytes()).chain([0]))
            .collect();
        let mut child = git_command_with_pathspecs(Some(path), false)
            .args(["check-ignore", "--stdin", "-z"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::new("无法查询忽略状态", path.display().to_string()))?;
        let writer = std::thread::spawn(move || stdin.write_all(&input));
        let output = child.wait_with_output()?;
        writer
            .join()
            .map_err(|_| AppError::new("忽略状态查询被中断", path.display().to_string()))??;
        if !output.status.success() && output.status.code() != Some(1) {
            checked(output, "无法读取忽略状态")?;
        } else {
            ignored.extend(paths(&output.stdout)?);
        }
    }
    for entry in entries {
        entry.ignored = !entry.tracked && ignored.contains(&format!("./{}", entry.path));
        entry.can_compare &= !entry.ignored;
        entry.can_ignore &= !entry.ignored || entry.tracked;
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct HexPage {
    pub size: u64,
    pub offset: u64,
    pub bytes: Vec<u8>,
}

pub fn read_hex_page(path: &Path, file: &str, offset: u64) -> AppResult<HexPage> {
    use std::io::{Seek, SeekFrom};
    const PAGE_SIZE: u64 = 4096;
    let mut input = fs::File::open(worktree_file_path(path, file)?)?;
    let size = input.metadata()?.len();
    // Refreshing after truncation should land on the last remaining page.
    let offset = offset.min(size.saturating_sub(1)) / PAGE_SIZE * PAGE_SIZE;
    input.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    input.take(PAGE_SIZE).read_to_end(&mut bytes)?;
    Ok(HexPage {
        size,
        offset,
        bytes,
    })
}

pub fn read_worktree_file(path: &Path, file: &str) -> AppResult<FileDiff> {
    let target = worktree_file_path(path, file)?;
    let mut bytes = Vec::new();
    fs::File::open(target)?
        .take(MAX_DIFF_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > MAX_DIFF_BYTES;
    bytes.truncate(MAX_DIFF_BYTES);
    if truncated {
        if let Err(error) = std::str::from_utf8(&bytes) {
            if error.error_len().is_none() {
                bytes.truncate(error.valid_up_to());
            }
        }
    }
    let binary = bytes.contains(&0) || std::str::from_utf8(&bytes).is_err();
    Ok(FileDiff {
        path: file.into(),
        content: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        },
        binary,
        truncated,
        patch: None,
        worktree: None,
        history_source: None,
    })
}

pub fn save_worktree_file(
    path: &Path,
    file: &str,
    expected: &str,
    content: &str,
) -> AppResult<ActionResult> {
    if content.len() > MAX_DIFF_BYTES || content.contains('\0') {
        return Err(AppError::new("编辑器支持 1 MiB 以内的 UTF-8 文本", file));
    }
    let target = entry_path(path, file)?;
    let parent = target
        .parent()
        .ok_or_else(|| AppError::new("无法定位文件目录", file))?;
    if parent
        .ancestors()
        .take_while(|dir| *dir != path)
        .any(|dir| dir.join(".git").exists())
    {
        return Err(AppError::new("只能保存当前仓库中的普通文件", file));
    }
    let verify = || -> AppResult<()> {
        let current = read_worktree_file(path, file)?;
        if current.binary || current.truncated || current.content != expected {
            return Err(AppError::new(
                "磁盘内容已变化，请重新打开文件后再保存",
                file,
            ));
        }
        Ok(())
    };
    verify()?;
    if expected != content {
        let mut draft = tempfile::NamedTempFile::new_in(parent)?;
        draft.write_all(content.as_bytes())?;
        draft
            .as_file()
            .set_permissions(fs::symlink_metadata(&target)?.permissions())?;
        draft.as_file().sync_all()?;
        verify()?;
        draft.persist(&target).map_err(|error| error.error)?;
    }
    Ok(success("已保存工作区文件"))
}

pub fn read_file_preview(path: &Path, file: &str) -> AppResult<Vec<u8>> {
    const LIMIT: usize = 20 * 1024 * 1024;
    let target = entry_path(path, file)?;
    let extension = target
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif" | "ico" | "svg" | "pdf"
    ) || !fs::symlink_metadata(&target)?.is_file()
    {
        return Err(AppError::new("此文件格式不支持预览", file));
    }
    let mut bytes = Vec::new();
    fs::File::open(target)?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > LIMIT {
        return Err(AppError::new("预览支持 20 MiB 以内的图片和 PDF", file));
    }
    Ok(bytes)
}

pub fn compare_worktree_file(path: &Path, file: &str) -> AppResult<FileDiff> {
    let target = entry_path(path, file)?;
    let directory = file
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("");
    let entry = directory_entries(path, directory)?
        .into_iter()
        .find(|entry| entry.path == file)
        .filter(|entry| {
            entry.can_compare
                || (entry.tracked
                    && entry.status.is_empty()
                    && fs::symlink_metadata(&target)
                        .is_ok_and(|metadata| metadata.is_file() && !linked(&metadata)))
        })
        .ok_or_else(|| AppError::new("请选择可与 HEAD 比较的仓库文件", file))?;
    if !has_head(path) || (!entry.committed && !entry.tracked) {
        return added_file_diff(path, file);
    }
    complete_diff(
        path,
        file,
        vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-relative",
            "--no-renames",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "HEAD",
            "--",
            file,
        ],
    )
}

pub fn file_history(
    path: &Path,
    file: &str,
    directory: bool,
    skip: usize,
) -> AppResult<HistoryPage> {
    let Some(mut args) = file_history_args(path, file, directory)? else {
        return Ok(HistoryPage {
            commits: Vec::new(),
            has_more: false,
        });
    };
    args.insert(
        1,
        format!("--max-count={}", skip.saturating_add(PAGE_SIZE + 1)),
    );
    // --follow with --skip can count revisions before path simplification.
    history_search::read_page(path, args, skip, "", None)
}

pub(super) fn file_history_args(
    path: &Path,
    file: &str,
    directory: bool,
) -> AppResult<Option<Vec<String>>> {
    validate_file(file)?;
    if !has_head(path) {
        return Ok(None);
    }
    let mut args = vec![
        "log".to_owned(),
        "-z".into(),
        "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D".into(),
    ];
    if !directory {
        args.push("--follow".into());
    }
    args.extend(["HEAD".into(), "--".into(), file.into()]);
    Ok(Some(args))
}

pub fn blame_file(path: &Path, file: &str) -> AppResult<BlameResult> {
    let content = read_worktree_file(path, file)?;
    if content.binary || content.truncated {
        return Err(AppError::new("二进制或超过 1 MiB 的文件不支持批注", file));
    }
    let output = run(
        path,
        ["blame", "--line-porcelain", "--encoding=UTF-8", "--", file],
        "无法读取文件批注（文件须已有提交记录）",
    )?;
    let text = String::from_utf8_lossy(&output.stdout);
    let mut lines = Vec::new();
    let mut hash = String::new();
    let mut number = 0;
    let mut author = String::new();
    let mut time = 0;
    let mut summary = String::new();
    for line in text.lines() {
        if let Some(content) = line.strip_prefix('\t') {
            let uncommitted = hash.bytes().all(|byte| byte == b'0');
            lines.push(BlameLine {
                line: number,
                hash: hash.clone(),
                author: if uncommitted {
                    "未提交".into()
                } else {
                    author.clone()
                },
                time,
                summary: if uncommitted {
                    "本地未提交更改".into()
                } else {
                    summary.clone()
                },
                content: content.to_owned(),
            });
        } else if let Some(value) = line.strip_prefix("author ") {
            author = value.into();
        } else if let Some(value) = line.strip_prefix("author-time ") {
            time = value.parse().unwrap_or(0);
        } else if let Some(value) = line.strip_prefix("summary ") {
            summary = value.into();
        } else {
            let fields: Vec<_> = line.split_whitespace().collect();
            if fields.len() >= 3
                && (40..=64).contains(&fields[0].len())
                && fields[0].bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                hash = fields[0].into();
                number = fields[2].parse().unwrap_or(0);
                author.clear();
                time = 0;
                summary.clear();
            }
        }
    }
    Ok(BlameResult {
        path: file.into(),
        lines,
    })
}

fn ignore_bytes(path: &Path) -> AppResult<Option<Vec<u8>>> {
    let target = entry_path(path, ".gitignore")?;
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_DIFF_BYTES as u64 => {
            let bytes = fs::read(target)?;
            std::str::from_utf8(&bytes).map_err(|error| {
                AppError::new(".gitignore 必须是 UTF-8 文本", error.to_string())
            })?;
            Ok(Some(bytes))
        }
        Ok(_) => Err(AppError::new(
            ".gitignore 必须是普通文本文件且不超过 1 MiB",
            "",
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn preview_ignore(path: &Path, file: &str) -> AppResult<IgnorePreview> {
    let target = entry_path(path, file)?;
    let metadata = fs::symlink_metadata(&target)?;
    if (!metadata.is_dir() && !metadata.is_file())
        || (metadata.is_dir() && target.join(".git").exists())
        || file.contains(['\n', '\r'])
    {
        return Err(AppError::new("此项目不支持忽略和取消跟踪", file));
    }
    let index = run(
        path,
        ["ls-files", "--stage", "-z", "--", file],
        "无法检查跟踪文件",
    )?;
    let tracked_paths: Vec<_> = paths(&index.stdout)?
        .into_iter()
        .filter_map(|line| line.split_once('\t').map(|(_, name)| name.to_owned()))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut tracked_paths = tracked_paths;
    tracked_paths.sort();
    let mut digest = Sha256::new();
    digest.update(&index.stdout);
    digest.update([u8::from(metadata.is_dir())]);
    match ignore_bytes(path)? {
        Some(bytes) => {
            digest.update(b"exists\0");
            digest.update(bytes);
        }
        None => digest.update(b"missing\0"),
    }
    Ok(IgnorePreview {
        path: file.into(),
        directory: metadata.is_dir(),
        tracked_paths,
        fingerprint: format!("{:x}", digest.finalize()),
    })
}

pub fn ignore_and_untrack(path: &Path, expected: &IgnorePreview) -> AppResult<ActionResult> {
    let current = preview_ignore(path, &expected.path)?;
    if current.fingerprint != expected.fingerprint
        || current.tracked_paths != expected.tracked_paths
        || current.directory != expected.directory
    {
        return Err(AppError::new(
            "跟踪状态或 .gitignore 已变化，请重新确认",
            &expected.path,
        ));
    }
    if !current.tracked_paths.is_empty() {
        run(
            path,
            ["rm", "--cached", "-r", "--dry-run", "--", &current.path],
            "暂存内容与本地版本不一致，取消跟踪前请先处理暂存更改",
        )?;
    }
    let previous = ignore_bytes(path)?;
    let mut updated = previous.clone().unwrap_or_default();
    let newline = if updated.windows(2).any(|pair| pair == b"\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut rule = String::from("/");
    for character in current.path.chars() {
        if matches!(
            character,
            '\\' | '*' | '?' | '[' | ']' | '#' | '!' | ' ' | '\t'
        ) {
            rule.push('\\');
        }
        rule.push(character);
    }
    if current.directory {
        rule.push('/');
    }
    if !String::from_utf8_lossy(&updated)
        .lines()
        .any(|line| line == rule)
    {
        if !updated.is_empty() && !updated.ends_with(b"\n") {
            updated.extend_from_slice(newline.as_bytes());
        }
        updated.extend_from_slice(rule.as_bytes());
        updated.extend_from_slice(newline.as_bytes());
    }
    let ignore_path = entry_path(path, ".gitignore")?;
    fs::write(&ignore_path, &updated)?;
    if !current.tracked_paths.is_empty() {
        if let Err(error) = run(
            path,
            ["rm", "--cached", "-r", "--", &current.path],
            "取消跟踪失败，请刷新检查索引",
        ) {
            // Roll back only our own ignore edit; never overwrite an external edit.
            if fs::read(&ignore_path).ok().as_deref() == Some(updated.as_slice()) {
                match previous {
                    Some(bytes) => fs::write(&ignore_path, bytes)?,
                    None => fs::remove_file(&ignore_path)?,
                }
            }
            return Err(error);
        }
    }
    Ok(ActionResult {
        message: format!(
            "已忽略 {}，取消跟踪 {} 个文件，磁盘内容保留",
            current.path,
            current.tracked_paths.len()
        ),
        stdout: ".gitignore 已更新，请审查并提交这些更改。".into(),
        stderr: String::new(),
    })
}
