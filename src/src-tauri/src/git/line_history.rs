use super::*;

// Both blame and patch headers use Git's C-quoted paths for tabs, quotes, etc.
fn unquote_path(value: &str) -> AppResult<String> {
    if !value.starts_with('"') {
        return Ok(value.trim_end_matches('\t').into());
    }
    let mut bytes = Vec::new();
    let quoted = value.trim_end_matches('\t');
    let inner = quoted
        .strip_prefix('"')
        .and_then(|text| text.strip_suffix('"'))
        .ok_or_else(|| AppError::new("无法解析历史文件名", value))?;
    let mut input = inner.bytes().peekable();
    while let Some(byte) = input.next() {
        if byte != b'\\' {
            bytes.push(byte);
            continue;
        }
        let escaped = input
            .next()
            .ok_or_else(|| AppError::new("无法解析历史文件名", value))?;
        if (b'0'..=b'7').contains(&escaped) {
            let mut number = (escaped - b'0') as u16;
            for _ in 0..2 {
                if input
                    .peek()
                    .is_some_and(|byte| (b'0'..=b'7').contains(byte))
                {
                    number = number * 8 + (input.next().unwrap() - b'0') as u16;
                }
            }
            bytes.push(number as u8);
        } else {
            bytes.push(match escaped {
                b'n' => b'\n',
                b'r' => b'\r',
                b't' => b'\t',
                b'a' => 7,
                b'b' => 8,
                b'v' => 11,
                b'f' => 12,
                other => other,
            });
        }
    }
    String::from_utf8(bytes)
        .map_err(|error| AppError::new("历史文件名不是 UTF-8", error.to_string()))
}

pub fn revision_line_annotations(
    path: &Path,
    file: &str,
    revision: &str,
) -> AppResult<Vec<LineAttribution>> {
    validate_file(file)?;
    let revision = resolve_commit(path, revision)?;
    let blob = format!("{revision}:{file}");
    let size = string(&run(
        path,
        ["cat-file", "-s", &blob],
        "无法读取历史文件大小",
    )?)
    .parse::<usize>()
    .unwrap_or(usize::MAX);
    if size > MAX_DIFF_BYTES {
        return Err(AppError::new("行历史仅支持不超过 1 MiB 的文本文件", file));
    }
    let content = run(path, ["cat-file", "blob", &blob], "无法读取历史文件")?;
    let text = std::str::from_utf8(&content.stdout)
        .map_err(|error| AppError::new("历史文件不是 UTF-8 文本", error.to_string()))?;
    if text.contains('\0') || text.lines().count() > MAX_DIFF_DISPLAY_LINES {
        return Err(AppError::new("行历史仅支持不超过 60000 行的文本文件", file));
    }
    if text.is_empty() {
        return Ok(Vec::new());
    }
    parse_annotations(
        &run(
            path,
            [
                "blame",
                "--line-porcelain",
                "--encoding=UTF-8",
                &revision,
                "--",
                file,
            ],
            "无法读取历史行来源",
        )?
        .stdout,
        file,
    )
}

pub fn line_annotations(path: &Path, file: &str, content: &str) -> AppResult<Vec<LineAttribution>> {
    validate_file(file)?;
    if content.len() > MAX_DIFF_BYTES || content.contains('\0') {
        return Err(AppError::new("行历史仅支持不超过 1 MiB 的文本文件", file));
    }
    if content.lines().count() > MAX_DIFF_DISPLAY_LINES {
        return Err(AppError::new(
            "文件行数较多，行历史预览最多支持 60000 行",
            file,
        ));
    }
    if content.is_empty() || !has_head(path) {
        return Ok(Vec::new());
    }
    let head = resolve_commit(path, "HEAD")?;
    // Untracked / newly added files have no committed line origins.
    let exists = run(
        path,
        ["ls-tree", "-z", &head, "--", file],
        "无法检查历史文件",
    )?;
    if exists.stdout.is_empty() {
        return Ok(Vec::new());
    }
    let mut child = git_command(Some(path))
        .args([
            "blame",
            "--line-porcelain",
            "--encoding=UTF-8",
            "--contents",
            "-",
            "--",
            file,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let input = content.as_bytes().to_vec();
    let writer = std::thread::spawn(move || stdin.write_all(&input));
    let output = child.wait_with_output()?;
    let sent = writer
        .join()
        .map_err(|_| AppError::new("无法读取行提交来源", "发送文件内容失败"))?;
    let output = checked(output, "无法读取行提交来源")?;
    sent?;
    if resolve_commit(path, "HEAD")? != head {
        return Err(AppError::new("仓库提交已变化，请刷新后重试", file));
    }
    let mut entries = parse_annotations(&output.stdout, file)?;
    if entries
        .iter()
        .any(|entry| entry.hash.bytes().all(|byte| byte == b'0'))
    {
        previous_origins(path, file, &head, content, &mut entries)?;
    }
    Ok(entries)
}

fn parse_annotations(output: &[u8], file: &str) -> AppResult<Vec<LineAttribution>> {
    let mut entries = Vec::new();
    let mut entry = LineAttribution {
        line: 0,
        original_line: 0,
        original_path: file.into(),
        hash: String::new(),
        author: String::new(),
        email: String::new(),
        time: 0,
        summary: String::new(),
        content: String::new(),
        previous: None,
    };
    for line in String::from_utf8_lossy(output).lines() {
        if let Some(text) = line.strip_prefix('\t') {
            entry.content = text.trim_end_matches('\r').into();
            entries.push(entry.clone());
        } else if let Some(value) = line.strip_prefix("author ") {
            entry.author = value.into();
        } else if let Some(value) = line.strip_prefix("author-mail ") {
            entry.email = value.trim_matches(['<', '>']).into();
        } else if let Some(value) = line.strip_prefix("author-time ") {
            entry.time = value.parse().unwrap_or(0);
        } else if let Some(value) = line.strip_prefix("summary ") {
            entry.summary = value.into();
        } else if let Some(value) = line.strip_prefix("filename ") {
            entry.original_path = unquote_path(value)?;
        } else {
            let fields: Vec<_> = line.split_whitespace().collect();
            if fields.len() >= 3
                && (40..=64).contains(&fields[0].len())
                && fields[0].bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                entry.hash = fields[0].into();
                entry.original_line = fields[1].parse().unwrap_or(0);
                entry.line = fields[2].parse().unwrap_or(0);
            }
        }
    }
    Ok(entries)
}

// Resolve saved/staged local replacements against HEAD without changing either
// the index or worktree. Pure inserted lines deliberately keep no predecessor.
fn previous_origins(
    path: &Path,
    file: &str,
    head: &str,
    content: &str,
    entries: &mut [LineAttribution],
) -> AppResult<()> {
    let blob = format!("{head}:{file}");
    let size = string(&run(
        path,
        ["cat-file", "-s", &blob],
        "无法读取修改前文件大小",
    )?)
    .parse::<usize>()
    .unwrap_or(usize::MAX);
    if size > MAX_DIFF_BYTES {
        return Ok(());
    }
    let output = run(path, ["cat-file", "blob", &blob], "无法读取修改前文件")?;
    let Ok(before) = std::str::from_utf8(&output.stdout) else {
        return Ok(());
    };
    if before.contains('\0') {
        return Ok(());
    }
    let normalize = |text: &str| text.replace("\r\n", "\n").replace('\r', "\n");
    let directory = tempfile::tempdir()?;
    let old_file = directory.path().join("before");
    let new_file = directory.path().join("after");
    fs::write(&old_file, normalize(before))?;
    fs::write(&new_file, normalize(content))?;
    let (patch, incomplete) = limited_diff(
        path,
        vec![
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--unified=0",
            "--inter-hunk-context=0",
            "--",
            &display_path(&old_file),
            &display_path(&new_file),
        ],
    )?;
    if incomplete {
        return Ok(());
    }
    let previous = parse_annotations(
        &run(
            path,
            [
                "blame",
                "--line-porcelain",
                "--encoding=UTF-8",
                head,
                "--",
                file,
            ],
            "无法读取修改前行来源",
        )?
        .stdout,
        file,
    )?;
    for header in patch.lines().filter(|line| line.starts_with("@@ ")) {
        let fields: Vec<_> = header.split_whitespace().collect();
        let range = |field: &str| {
            let mut parts = field[1..].split(',');
            let start = parts
                .next()
                .and_then(|part| part.parse::<usize>().ok())
                .unwrap_or(0);
            let count = parts
                .next()
                .and_then(|part| part.parse::<usize>().ok())
                .unwrap_or(1);
            (start, count)
        };
        let (old_start, old_count) = range(fields[1]);
        let (new_start, new_count) = range(fields[2]);
        for offset in 0..old_count.min(new_count) {
            let Some(origin) = previous.get(old_start + offset - 1) else {
                continue;
            };
            let Some(entry) = entries.get_mut(new_start + offset - 1) else {
                continue;
            };
            if entry.hash.bytes().all(|byte| byte == b'0') {
                entry.previous = Some(PreviousLineOrigin {
                    hash: origin.hash.clone(),
                    line: origin.original_line,
                    path: origin.original_path.clone(),
                });
            }
        }
    }
    Ok(())
}

pub fn line_history(
    path: &Path,
    file: &str,
    revision: &str,
    line: usize,
    skip: usize,
) -> AppResult<LineHistoryPage> {
    validate_file(file)?;
    validate_hash(revision)?;
    if line == 0 || line > MAX_DIFF_BYTES || skip > 10000 {
        return Err(AppError::new("无效的行历史范围", file));
    }
    let range = format!("{line},{line}:{file}");
    let count = format!("--max-count={}", skip + 21);
    let (text, incomplete) = limited_diff(
        path,
        vec![
            "log",
            "--first-parent",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--format=%x00%H%x00%P%x00%an%x00%ae%x00%aI%x00%B%x00",
            &count,
            "-L",
            &range,
            revision,
        ],
    )?;
    let fields: Vec<_> = text.split('\0').skip(1).collect();
    let mut entries = Vec::new();
    for record in fields.chunks_exact(7).skip(skip) {
        let patch = record[6];
        let header = |prefix: &str| -> AppResult<Option<String>> {
            patch
                .lines()
                .find_map(|line| line.strip_prefix(prefix))
                .map(unquote_path)
                .transpose()
        };
        let Some(new_path) = header("+++ ")? else {
            continue;
        };
        let old_path = header("--- ")?;
        let mut old = 0;
        let mut new = 0;
        let mut target = None;
        let mut fallback = None;
        for line in patch.lines() {
            if line.starts_with("@@ ") {
                let parts: Vec<_> = line.split_whitespace().collect();
                let number = |value: &str| {
                    value[1..]
                        .split(',')
                        .next()
                        .and_then(|part| part.parse::<usize>().ok())
                        .unwrap_or(0)
                };
                old = number(parts[1]);
                new = number(parts[2]);
            } else if old > 0 || new > 0 {
                if line.starts_with('+') {
                    target.get_or_insert((new, "right"));
                    new += 1;
                } else if line.starts_with('-') {
                    fallback.get_or_insert((old, "left"));
                    old += 1;
                } else if line.starts_with(' ') {
                    old += 1;
                    new += 1;
                }
            }
        }
        let Some((line, side)) = target.or(fallback) else {
            continue;
        };
        let file = new_path
            .strip_prefix("b/")
            .or_else(|| old_path.as_deref()?.strip_prefix("a/"))
            .ok_or_else(|| AppError::new("无法定位行历史文件", &new_path))?
            .to_owned();
        let original_path = old_path
            .and_then(|value| value.strip_prefix("a/").map(str::to_owned))
            .filter(|value| value != &file);
        let message = record[5].trim_end().to_owned();
        entries.push(LineHistoryEntry {
            commit: Commit {
                hash: record[0].into(),
                parents: record[1].split_whitespace().map(str::to_owned).collect(),
                author: record[2].into(),
                email: record[3].into(),
                date: record[4].into(),
                subject: message.lines().next().unwrap_or("").into(),
                refs: Vec::new(),
            },
            message,
            path: file,
            original_path,
            line,
            side: side.into(),
            patch: patch.trim().into(),
        });
    }
    let has_more = entries.len() > 20 && !incomplete;
    entries.truncate(20);
    Ok(LineHistoryPage {
        entries,
        has_more,
        incomplete,
    })
}

#[cfg(test)]
mod tests {
    use super::unquote_path;

    #[test]
    fn decodes_git_paths_without_dropping_a_trailing_literal_quote() {
        assert_eq!(unquote_path(r#""b/quoted\"""#).unwrap(), "b/quoted\"");
        assert_eq!(
            unquote_path(r#""b/\344\270\255\346\226\207\tfile""#).unwrap(),
            "b/中文\tfile"
        );
        assert_eq!(
            unquote_path("b/name with spaces\t").unwrap(),
            "b/name with spaces"
        );
    }
}
