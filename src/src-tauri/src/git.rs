use crate::model::*;
use std::{
    ffi::OsStr,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Output, Stdio},
};

const PAGE_SIZE: usize = 100;
const MAX_DIFF_BYTES: usize = 1024 * 1024;
const MAX_DIFF_DISPLAY_BYTES: usize = 8 * 1024 * 1024;
const MAX_DIFF_DISPLAY_LINES: usize = 60000;

mod management;
pub use management::*;
mod operations;
pub use operations::*;
mod checkout;
pub use checkout::*;
mod remotes;
pub use remotes::*;
mod changes;
pub use changes::*;
mod explorer;
mod file_operations;
pub use file_operations::*;
mod open_with;
pub use open_with::*;
mod staging;
pub use explorer::*;
mod completion;
pub use completion::*;
mod commits;
pub use commits::*;
mod conflicts;
pub use conflicts::*;
mod history_search;
pub use history_search::*;
mod line_history;
pub use line_history::*;
mod tasks;
pub use tasks::{GitOutput, GitTask, GitTasks};

pub fn git_command(path: Option<&Path>) -> Command {
    git_command_with_pathspecs(path, true)
}

fn git_command_with_pathspecs(path: Option<&Path>, literal: bool) -> Command {
    let settings = crate::settings::current();
    let mut command = Command::new(if settings.git_path.is_empty() {
        "git"
    } else {
        &settings.git_path
    });
    if literal {
        command.arg("--literal-pathspecs");
    }
    command.args([
        "-c",
        "color.ui=false",
        "-c",
        "core.quotepath=false",
        "-c",
        "protocol.ext.allow=never",
    ]);
    if let Some(path) = path {
        command.arg("-C").arg(path);
    }
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("LC_ALL", "C");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn with_default_identity(path: &Path, mut command: Command) -> Command {
    let settings = crate::settings::current();
    for (key, value) in [
        ("user.name", settings.user_name),
        ("user.email", settings.user_email),
    ] {
        if !value.is_empty()
            && raw(Some(path), ["config", "--get", key])
                .is_ok_and(|output| output.status.code() == Some(1))
        {
            command.arg("-c").arg(format!("{key}={value}"));
        }
    }
    command
}

fn raw<I, S>(path: Option<&Path>, args: I) -> AppResult<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_command(path).args(args).output().map_err(|error| {
        AppError::new(
            "无法启动 Git，请检查系统 Git 安装和 PATH",
            error.to_string(),
        )
    })
}

fn checked(output: Output, message: &str) -> AppResult<Output> {
    if output.status.success() {
        Ok(output)
    } else {
        Err(AppError::new(
            message,
            format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .trim(),
        ))
    }
}

fn run<I, S>(path: &Path, args: I, message: &str) -> AppResult<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    checked(raw(Some(path), args)?, message)
}

fn string(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn optional(path: &Path, args: &[&str]) -> String {
    raw(Some(path), args)
        .ok()
        .filter(|out| out.status.success())
        .map(|out| string(&out))
        .unwrap_or_default()
}

pub fn detect_git() -> AppResult<String> {
    Ok(string(&checked(
        raw(None, ["--version"])?,
        "无法读取 Git 版本",
    )?))
}

pub fn root(path: &str) -> AppResult<PathBuf> {
    if path.trim().is_empty() {
        return Err(AppError::new("请选择仓库目录", ""));
    }
    let output = run(
        Path::new(path),
        ["rev-parse", "--show-toplevel"],
        "该目录不是可用的 Git 工作区",
    )?;
    let root = PathBuf::from(string(&output));
    fs::canonicalize(root).map_err(Into::into)
}

pub fn lock_root(path: &Path) -> AppResult<PathBuf> {
    let common = string(&run(
        path,
        ["rev-parse", "--git-common-dir"],
        "无法定位仓库锁",
    )?);
    fs::canonicalize(path.join(common)).map_err(Into::into)
}

pub(crate) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
    }
    #[cfg(not(windows))]
    {
        text.into_owned()
    }
}

pub fn validate_file(path: &str) -> AppResult<()> {
    let candidate = Path::new(path);
    if path.is_empty()
        || path.contains('\0')
        || candidate.is_absolute()
        || candidate
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || candidate
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(AppError::new("文件路径必须位于仓库内", path));
    }
    Ok(())
}

fn output_with_paths<'a>(
    command: &mut Command,
    paths: impl IntoIterator<Item = &'a str>,
) -> AppResult<Output> {
    let input: Vec<u8> = paths
        .into_iter()
        .flat_map(|file| file.bytes().chain([0]))
        .collect();
    let mut child = command
        .args(["--pathspec-from-file=-", "--pathspec-file-nul"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let send = std::thread::spawn(move || stdin.write_all(&input));
    let output = child.wait_with_output()?;
    let sent = send
        .join()
        .map_err(|_| AppError::new("发送 Git 文件清单失败", ""))?;
    if output.status.success() {
        sent?;
    }
    Ok(output)
}

pub fn validate_hash(hash: &str) -> AppResult<()> {
    if !(7..=64).contains(&hash.len()) || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::new("无效的提交编号", hash));
    }
    Ok(())
}

pub fn parse_status(bytes: &[u8]) -> AppResult<Vec<FileStatus>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|error| AppError::new("仓库包含无法以 UTF-8 表示的文件名", error.to_string()))?;
    let mut entries = text.split('\0').filter(|item| !item.is_empty());
    let mut files = Vec::new();
    while let Some(item) = entries.next() {
        if item.len() < 4 || !item.is_char_boundary(3) {
            return Err(AppError::new("无法解析 Git 状态", item));
        }
        let x = item.as_bytes()[0] as char;
        let y = item.as_bytes()[1] as char;
        let code = &item[..2];
        let original_path = if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
            Some(
                entries
                    .next()
                    .ok_or_else(|| AppError::new("重命名状态缺少原始路径", item))?
                    .to_owned(),
            )
        } else {
            None
        };
        let untracked = code == "??";
        let conflicted = ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].contains(&code);
        files.push(FileStatus {
            path: item[3..].to_owned(),
            original_path,
            index_status: x.to_string(),
            worktree_status: y.to_string(),
            staged: x != ' ' && x != '?' && x != '!' && !conflicted,
            unstaged: y != ' ' && !untracked && !conflicted,
            untracked,
            conflicted,
        });
    }
    Ok(files)
}

pub fn parse_history(bytes: &[u8]) -> AppResult<Vec<Commit>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|error| AppError::new("提交记录不是有效的 UTF-8", error.to_string()))?;
    let fields: Vec<&str> = text.split_terminator('\0').collect();
    if !fields.len().is_multiple_of(7) {
        return Err(AppError::new("无法解析 Git 提交记录", "记录字段数量不匹配"));
    }
    Ok(fields
        .chunks_exact(7)
        .map(|record| Commit {
            hash: record[0].to_owned(),
            parents: record[1].split_whitespace().map(str::to_owned).collect(),
            author: record[2].to_owned(),
            email: record[3].to_owned(),
            date: record[4].to_owned(),
            subject: record[5].to_owned(),
            refs: record[6]
                .split(", ")
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect(),
        })
        .collect())
}

#[cfg(test)]
fn history(path: &Path, skip: usize) -> AppResult<HistoryPage> {
    scoped_history(path, skip, None, false)
}

pub fn list_tags(path: &Path) -> AppResult<Vec<GitTag>> {
    let output = run(path, ["for-each-ref", "--sort=refname",
        "--format=%(refname:strip=2)%00%(objecttype)%00%(objectname)%00%(objectname:short)%00%(*objecttype)%00%(*objectname:short)%00%(if:equals=tag)%(objecttype)%(then)%(contents)%(end)%00",
        "refs/tags/"], "无法读取本地标签")?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|e| AppError::new("标签包含非 UTF-8 文本", e.to_string()))?;
    Ok(text
        .split('\0')
        .collect::<Vec<_>>()
        .chunks_exact(7)
        .map(|fields| {
            let [name, kind, oid, short, target_kind, target, annotation] = fields else {
                unreachable!()
            };
            let hash = if target.is_empty() { short } else { target };
            GitTag {
                name: name.trim_start_matches('\n').to_string(),
                oid: oid.to_string(),
                hash: (*hash).to_owned(),
                commit: *kind == "commit" || *target_kind == "commit",
                annotation: (*kind == "tag").then(|| annotation.trim_end().to_string()),
            }
        })
        .collect())
}

pub fn scoped_history(
    path: &Path,
    skip: usize,
    revision: Option<&str>,
    divergence: bool,
) -> AppResult<HistoryPage> {
    let Some(mut args) = history_args(path, revision, divergence)? else {
        return Ok(HistoryPage {
            commits: Vec::new(),
            has_more: false,
        });
    };
    args.splice(
        1..1,
        [
            format!("--max-count={}", PAGE_SIZE + 1),
            format!("--skip={skip}"),
        ],
    );
    let output = run(path, args, "无法读取提交历史")?;
    let mut commits = parse_history(&output.stdout)?;
    let has_more = commits.len() > PAGE_SIZE;
    commits.truncate(PAGE_SIZE);
    Ok(HistoryPage { commits, has_more })
}

struct HistoryBranch {
    reference: String,
    tip: String,
    upstream_ref: String,
}

fn history_branch(path: &Path, revision: Option<&str>) -> AppResult<Option<HistoryBranch>> {
    let revision = revision.unwrap_or("HEAD");
    let reference = if revision == "HEAD" {
        optional(path, &["symbolic-ref", "--quiet", "HEAD"])
    } else {
        revision.to_owned()
    };
    if !reference.starts_with("refs/heads/") {
        return Ok(None);
    }
    // Keep a configured but missing upstream distinct from a newly created branch.
    let output = run(
        path,
        [
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream)",
            &reference,
        ],
        "无法读取分支跟踪信息",
    )?;
    Ok(string(&output).lines().find_map(|line| {
        let (name, tips) = line.split_once('\0')?;
        let (tip, upstream_ref) = tips.split_once('\0')?;
        (name == reference).then(|| HistoryBranch {
            reference: name.to_owned(),
            tip: tip.to_owned(),
            upstream_ref: upstream_ref.to_owned(),
        })
    }))
}

impl HistoryBranch {
    fn upstream_tip(&self, path: &Path) -> Option<String> {
        if self.upstream_ref.is_empty() {
            return None;
        }
        resolve_commit(path, &self.upstream_ref).ok()
    }

    fn creation_tip(&self, path: &Path) -> Option<String> {
        // Only an explicit creation entry is a reliable baseline. The oldest
        // remaining reflog entry may be a merge after earlier entries expired.
        let base = optional(
            path,
            &[
                "reflog",
                "show",
                "--grep-reflog=^branch: Created from ",
                "-1",
                "--format=%H",
                &self.reference,
                "--",
            ],
        );
        if base.is_empty() || base == self.tip {
            return None;
        }
        let check = raw(
            Some(path),
            ["merge-base", "--is-ancestor", &base, &self.tip],
        )
        .ok()?;
        check.status.success().then_some(base)
    }
}

pub fn commit_sync(path: &Path, revision: Option<&str>) -> AppResult<CommitSync> {
    let Some(branch) = history_branch(path, revision)? else {
        return Ok(CommitSync::default());
    };
    let comparison = if branch.upstream_ref.is_empty() {
        branch.creation_tip(path)
    } else {
        branch.upstream_tip(path)
    };
    let Some(other) = comparison.filter(|tip| *tip != branch.tip) else {
        return Ok(CommitSync::default());
    };
    // Compare reachability on this branch, even for commits already published
    // on a different remote branch and subsequently merged here.
    let range = format!("{}...{other}", branch.tip);
    let output = run(
        path,
        ["rev-list", "--left-right", &range, "--"],
        "无法读取传入和传出提交",
    )?;
    let mut sync = CommitSync::default();
    for line in string(&output).lines() {
        if let Some(hash) = line.strip_prefix('<') {
            sync.outgoing.push(hash.to_owned());
        } else if let Some(hash) = line.strip_prefix('>') {
            sync.incoming.push(hash.to_owned());
        }
    }
    Ok(sync)
}

fn history_args(
    path: &Path,
    revision: Option<&str>,
    divergence: bool,
) -> AppResult<Option<Vec<String>>> {
    let mut args = vec![
        "log".to_owned(),
        "--topo-order".to_owned(),
        "-z".to_owned(),
        "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D".to_owned(),
    ];
    if let Some(branch) = history_branch(path, revision)? {
        let upstream = branch.upstream_tip(path);
        if divergence {
            let upstream =
                upstream.ok_or_else(|| AppError::new("分支没有可用的上游", &branch.reference))?;
            args.push(format!("{}...{upstream}", branch.tip));
        } else {
            // Git walks both tips together, so common ancestors appear only
            // once and pagination and search use the same topological order.
            args.push(branch.tip);
            args.extend(upstream);
        }
    } else {
        let revision = revision.unwrap_or("HEAD");
        match resolve_commit(path, revision) {
            Ok(hash) => args.push(hash),
            Err(_)
                if (revision == "HEAD"
                    || revision == optional(path, &["symbolic-ref", "--quiet", "HEAD"]))
                    && !explorer::has_head(path) =>
            {
                return Ok(None)
            }
            Err(error) => return Err(error),
        }
    }
    args.push("--".to_owned());
    Ok(Some(args))
}

fn upstream_counts(track: &str) -> Option<BranchSync> {
    let mut sync = BranchSync::default();
    for item in track.split(", ").filter(|item| !item.is_empty()) {
        let (direction, count) = item.split_once(' ')?;
        let count = count.parse().ok()?;
        match direction {
            "ahead" => sync.ahead = count,
            "behind" => sync.behind = count,
            _ => return None,
        }
    }
    Some(sync)
}

fn file_changes(mut entries: Vec<FileStatus>) -> Vec<FileStatus> {
    // With --untracked-files=all, Git still reports embedded repositories as "?? dir/".
    entries.retain(|entry| !(entry.untracked && entry.path.ends_with('/')));
    entries
}

pub fn changed_files(path: &Path) -> AppResult<Vec<FileStatus>> {
    Ok(file_changes(changes::status(path)?))
}

fn repository_branches(path: &Path) -> AppResult<Vec<Branch>> {
    let branch_output = run(
        path,
        [
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(objectname:short)%00%(symref)%00%(upstream)%00%(upstream:track,nobracket)%00%(if)%(worktreepath)%(then)1%(end)%00%(upstream:remotename)",
            "refs/heads",
            "refs/remotes",
        ],
        "无法读取分支",
    )?;
    let branches = String::from_utf8_lossy(&branch_output.stdout)
        .lines()
        .filter_map(|line| {
            let fields: Vec<_> = line.split('\0').collect();
            if fields.len() != 9 || !fields[4].is_empty() {
                return None;
            }
            let remote = fields[0].starts_with("refs/remotes/");
            Some(Branch {
                name: fields[0]
                    .trim_start_matches(if remote {
                        "refs/remotes/"
                    } else {
                        "refs/heads/"
                    })
                    .to_owned(),
                current: fields[1] == "*",
                upstream: fields[2].to_owned(),
                upstream_ref: fields[5].to_owned(),
                upstream_remote: fields[8].to_owned(),
                hash: fields[3].to_owned(),
                remote,
                sync: (!remote && !fields[5].is_empty())
                    .then(|| upstream_counts(fields[6]))
                    .flatten(),
                checked_out: fields[7] == "1",
            })
        })
        .collect();
    Ok(branches)
}

fn finish_read<T>(task: std::thread::ScopedJoinHandle<'_, AppResult<T>>) -> AppResult<T> {
    task.join()
        .map_err(|_| AppError::new("后台读取失败", "Git 查询被中断"))?
}

pub fn repository(path: &Path) -> AppResult<Repository> {
    std::thread::scope(|scope| {
        // Keep all reads inside the repository lock, with at most three Git processes at once.
        let worktree = scope.spawn(|| {
            let files = changed_files(path)?;
            let merging = !optional(path, &["rev-parse", "--verify", "MERGE_HEAD"]).is_empty();
            Ok((files, merging, operation_state(path)))
        });
        let references = scope.spawn(|| Ok((remotes(path)?, stashes(path)?)));
        let head = optional(path, &["rev-parse", "--verify", "HEAD"]);
        let has_head = !head.is_empty();
        let symbolic = optional(path, &["symbolic-ref", "--quiet", "HEAD"]);
        let detached = symbolic.is_empty() && has_head;
        let branch = if detached {
            format!(
                "HEAD @ {}",
                optional(path, &["rev-parse", "--short", "HEAD"])
            )
        } else {
            symbolic
                .strip_prefix("refs/heads/")
                .unwrap_or(&symbolic)
                .to_owned()
        };
        let branches = repository_branches(path)?;
        let current = branches.iter().find(|branch| branch.current);
        let sync = current.and_then(|branch| branch.sync.as_ref());
        let upstream = current
            .filter(|_| sync.is_some())
            .map(|branch| branch.upstream.clone())
            .unwrap_or_default();
        let head_message = optional(path, &["log", "-1", "--format=%B", "HEAD", "--"]);
        let (files, merging, operation) = finish_read(worktree)?;
        let (remotes, stashes) = finish_read(references)?;
        Ok(Repository {
            path: display_path(path),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            branch,
            detached,
            has_head,
            head,
            upstream,
            ahead: sync.map_or(0, |value| value.ahead),
            behind: sync.map_or(0, |value| value.behind),
            files,
            branches,
            remotes,
            merging,
            operation,
            head_message,
            stashes,
        })
    })
}

fn redact_url(url: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(url) {
        if parsed.password().is_some()
            || (matches!(parsed.scheme(), "http" | "https") && !parsed.username().is_empty())
        {
            let _ = parsed.set_password(None);
            let _ = parsed.set_username("***");
            return parsed.to_string();
        }
    }
    url.to_owned()
}

fn text_diff(path: &str, content: String) -> FileDiff {
    let binary = content.contains('\0')
        || content
            .lines()
            .any(|line| line.starts_with("Binary files ") || line == "GIT binary patch");
    FileDiff {
        path: path.to_owned(),
        content,
        patch: None,
        worktree: None,
        history_source: None,
        binary,
        truncated: false,
    }
}

fn limited_diff(path: &Path, args: Vec<&str>) -> AppResult<(String, bool)> {
    let no_index = args.contains(&"--no-index");
    let mut child = git_command(Some(path))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = child.stderr.take().expect("piped stderr");
    let stderr = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr.take(65536).read_to_end(&mut bytes)?;
        Ok::<_, std::io::Error>(bytes)
    });
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .expect("piped stdout")
        .take((MAX_DIFF_DISPLAY_BYTES + 1) as u64)
        .read_to_end(&mut bytes);
    let over_bytes = bytes.len() > MAX_DIFF_DISPLAY_BYTES;
    if over_bytes || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let stderr = stderr.join().expect("Git stderr reader")?;
    read?;
    if !over_bytes && !(status.success() || no_index && status.code() == Some(1)) {
        checked(
            Output {
                status,
                stdout: Vec::new(),
                stderr,
            },
            "无法读取完整文件差异",
        )?;
    }
    if over_bytes {
        let prefix = &bytes[..MAX_DIFF_DISPLAY_BYTES];
        bytes.truncate(
            prefix
                .iter()
                .rposition(|byte| *byte == b'\n')
                .map_or(0, |end| end + 1),
        );
    }
    let limit = bytes
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'\n')
        .nth(MAX_DIFF_DISPLAY_LINES);
    let truncated = over_bytes || limit.is_some();
    if let Some((end, _)) = limit {
        bytes.truncate(
            bytes[..end]
                .iter()
                .rposition(|byte| *byte == b'\n')
                .map_or(0, |line| line + 1),
        );
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => (text, truncated),
        Err(error) => (String::from_utf8_lossy(error.as_bytes()).into_owned(), true),
    })
}

fn complete_diff(path: &Path, file: &str, args: Vec<&str>) -> AppResult<FileDiff> {
    let read = |context| {
        let mut arguments = args.clone();
        let separator = arguments
            .iter()
            .position(|arg| *arg == "--")
            .unwrap_or(arguments.len());
        arguments.splice(
            separator..separator,
            [context, "--inter-hunk-context=0", "--full-index"],
        );
        limited_diff(path, arguments)
    };
    // Read one snapshot: Git can align the same changes differently at different
    // context sizes. Derive operation blocks from the exact displayed lines.
    let (content, content_truncated) = read("--unified=2147483647")?;
    if content_truncated {
        let mut result = text_diff(file, read("--unified=3")?.0);
        result.truncated = true;
        return Ok(result);
    }
    if content.is_empty() {
        return Ok(text_diff(file, content));
    }
    let patch =
        changes::operation_patch(&content).ok_or_else(|| AppError::new("无法解析差异块", file))?;
    let mut result = text_diff(file, content);
    result.patch = Some(patch);
    Ok(result)
}

pub fn diff(path: &Path, file: &str, staged: bool, commit: Option<&str>) -> AppResult<FileDiff> {
    diff_with_original(path, file, staged, commit, None)
}

pub fn diff_with_original(
    path: &Path,
    file: &str,
    staged: bool,
    commit: Option<&str>,
    original: Option<&str>,
) -> AppResult<FileDiff> {
    validate_file(file)?;
    let original = original.filter(|original| *original != file);
    if let Some(original) = original {
        validate_file(original)?;
    }
    let renames = if original.is_some() {
        "--find-copies-harder"
    } else {
        "--no-renames"
    };
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        renames,
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];
    if let Some(hash) = commit {
        validate_hash(hash)?;
        args = vec![
            "show",
            "--format=",
            "--first-parent",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-relative",
            renames,
            "--src-prefix=a/",
            "--dst-prefix=b/",
            hash,
        ];
    } else if staged {
        args.push("--cached");
    }
    args.push("--");
    args.extend(original);
    args.push(file);
    let result = complete_diff(path, file, args)?;
    if !result.content.is_empty() || staged || commit.is_some() {
        return Ok(result);
    }
    let files = parse_status(
        &run(
            path,
            ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
            "无法读取工作区状态",
        )?
        .stdout,
    )?;
    if !files
        .iter()
        .any(|entry| entry.path == file && entry.untracked)
    {
        return Ok(result);
    }
    added_file_diff(path, file)
}

fn added_file_diff(path: &Path, file: &str) -> AppResult<FileDiff> {
    let full_path = selected_path(path, file)?;
    let metadata = fs::symlink_metadata(&full_path)?;
    if metadata.file_type().is_symlink() {
        return Ok(text_diff(
            file,
            format!("符号链接 → {}", fs::read_link(&full_path)?.display()),
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(full_path)?
        .take((MAX_DIFF_DISPLAY_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    let non_utf8 = std::str::from_utf8(&bytes)
        .is_err_and(|error| error.error_len().is_some() || bytes.len() <= MAX_DIFF_DISPLAY_BYTES);
    if bytes.contains(&0) || non_utf8 {
        return Ok(FileDiff {
            path: file.to_owned(),
            content: "二进制或非 UTF-8 文件".to_owned(),
            patch: None,
            worktree: None,
            history_source: None,
            binary: true,
            truncated: false,
        });
    }
    complete_diff(
        path,
        file,
        vec![
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--",
            "/dev/null",
            file,
        ],
    )
}

pub fn commit_files(path: &Path, hash: &str) -> AppResult<Vec<CommitFile>> {
    validate_hash(hash)?;
    let output = run(
        path,
        [
            "show",
            "--format=",
            "--first-parent",
            "--name-status",
            "-z",
            "--find-renames",
            hash,
        ],
        "无法读取提交文件",
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|error| AppError::new("提交包含非 UTF-8 文件名", error.to_string()))?;
    let mut fields = text.split_terminator('\0');
    let mut files = Vec::new();
    while let Some(status) = fields.next() {
        let first = fields
            .next()
            .ok_or_else(|| AppError::new("无法解析提交文件", status))?;
        let renamed = status.starts_with('R') || status.starts_with('C');
        let destination = if renamed {
            fields
                .next()
                .ok_or_else(|| AppError::new("无法解析重命名文件", first))?
        } else {
            first
        };
        files.push(CommitFile {
            path: destination.to_owned(),
            status: status[..1].to_owned(),
            original_path: if renamed {
                Some(first.to_owned())
            } else {
                None
            },
        });
    }
    Ok(files)
}

fn success(message: &str) -> ActionResult {
    ActionResult {
        message: message.into(),
        stdout: String::new(),
        stderr: String::new(),
    }
}

fn action(output: Output, message: &str) -> AppResult<ActionResult> {
    let output = checked(output, message)?;
    Ok(ActionResult {
        message: message.to_owned(),
        stdout: String::from_utf8_lossy(&output.stdout).trim().to_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

pub fn init(path: &str) -> AppResult<ActionResult> {
    if path.trim().is_empty() {
        return Err(AppError::new("请选择初始化目录", ""));
    }
    let target = Path::new(path);
    fs::create_dir_all(target)?;
    action(raw(Some(target), ["init"])?, "初始化仓库")
}

pub fn clone_repository(url: &str, path: &str, task: Option<&GitTask>) -> AppResult<ActionResult> {
    if url.trim().is_empty() || path.trim().is_empty() || url.contains("::") {
        return Err(AppError::new(
            "请输入有效的远程地址和目标目录",
            "不支持外部命令协议",
        ));
    }
    let mut command = git_command(None);
    crate::network_proxy::configure(&mut command, url);
    let output = tasks::run(
        command.args(["clone", "--progress", "--", url, path]),
        task,
        |bytes| tasks::redact(bytes, url, None),
    )?;
    action(output, "克隆仓库")
}

pub fn stage(path: &Path, files: &[String], unstage: bool) -> AppResult<ActionResult> {
    stage_task(path, files, unstage, None)
}

pub fn stage_task(
    path: &Path,
    files: &[String],
    unstage: bool,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    if files.is_empty() {
        return Err(AppError::new("请选择文件", ""));
    }
    for file in files {
        validate_file(file)?;
    }
    if !unstage {
        conflicts::check_stage_markers(path, files)?;
        return staging::add(
            path,
            files.iter().map(String::as_str),
            None,
            task,
            "暂存文件",
        );
    }
    let has_head = !optional(path, &["rev-parse", "--verify", "HEAD"]).is_empty();
    let args: &[&str] = if has_head {
        &["reset", "--quiet", "HEAD"]
    } else {
        &["rm", "--cached", "-r", "-f", "--ignore-unmatch"]
    };
    action(
        output_with_paths(
            git_command(Some(path)).args(args),
            files.iter().map(String::as_str),
        )?,
        "取消暂存",
    )
}

pub fn branch_action(
    path: &Path,
    name: &str,
    operation: &str,
    remote: bool,
) -> AppResult<ActionResult> {
    if let Some(operation) = operation_state(path) {
        return Err(AppError::new("请先完成或中止当前 Git 操作", operation));
    }
    run(path, ["check-ref-format", "--branch", name], "分支名称无效")?;
    let (args, label) = match operation {
        "switch" if remote => (vec!["switch", "--track", name], "切换远程分支"),
        "switch" => (vec!["switch", "--no-guess", name], "切换分支"),
        "create" => (vec!["switch", "-c", name], "创建并切换分支"),
        "delete" => (vec!["branch", "-d", "--", name], "删除已合并分支"),
        _ => return Err(AppError::new("不支持的分支操作", operation)),
    };
    action(raw(Some(path), args)?, label)
}

#[cfg(test)]
fn sync(path: &Path, operation: &str) -> AppResult<ActionResult> {
    sync_to(path, operation, None, None)
}

#[cfg(test)]
mod tests;
