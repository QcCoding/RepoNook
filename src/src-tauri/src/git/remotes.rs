use super::*;
use crate::credentials;

const ORDER_KEY: &str = "reponook.remoteOrder";

fn names(path: &Path) -> Vec<String> {
    optional(path, &["remote"])
        .lines()
        .map(str::to_owned)
        .collect()
}

pub fn remote_urls(path: &Path, name: &str, push: bool) -> AppResult<Vec<String>> {
    if !names(path).iter().any(|item| item == name) {
        return Err(AppError::new("远程库已不存在", name));
    }
    let mut args = vec!["remote", "get-url", "--all"];
    if push {
        args.push("--push");
    }
    args.extend(["--", name]);
    urls_for_known_remote(path, args)
}

fn urls_for_known_remote(path: &Path, args: Vec<&str>) -> AppResult<Vec<String>> {
    Ok(string(&run(path, args, "无法读取远程地址")?)
        .lines()
        .map(str::to_owned)
        .collect())
}

pub fn remotes(path: &Path) -> AppResult<Vec<Remote>> {
    let existing = names(path);
    let saved = optional(path, &["config", "--local", "--get", ORDER_KEY]);
    let mut order = Vec::new();
    for name in serde_json::from_str::<Vec<String>>(&saved).unwrap_or_default() {
        if existing.contains(&name) && !order.contains(&name) {
            order.push(name);
        }
    }
    for name in existing {
        if !order.contains(&name) {
            order.push(name);
        }
    }
    order
        .into_iter()
        .map(|name| {
            let fetch_urls: Vec<_> =
                urls_for_known_remote(path, vec!["remote", "get-url", "--all", "--", &name])?
                    .into_iter()
                    .map(|url| redact_url(&url))
                    .collect();
            let push_urls: Vec<_> = urls_for_known_remote(
                path,
                vec!["remote", "get-url", "--all", "--push", "--", &name],
            )?
            .into_iter()
            .map(|url| redact_url(&url))
            .collect();
            Ok(Remote {
                name,
                url: fetch_urls.first().cloned().unwrap_or_default(),
                push_url: push_urls.first().cloned().unwrap_or_default(),
                fetch_urls,
                push_urls,
            })
        })
        .collect()
}

fn save_order(path: &Path, order: &[String]) -> AppResult<()> {
    let value = serde_json::to_string(order)
        .map_err(|error| AppError::new("无法保存远程顺序", error.to_string()))?;
    run(
        path,
        ["config", "--local", "--replace-all", ORDER_KEY, &value],
        "无法保存远程顺序",
    )?;
    Ok(())
}

fn validate_remote_name(path: &Path, name: &str) -> AppResult<()> {
    if name.is_empty()
        || name.starts_with('-')
        || name.chars().any(char::is_control)
        || !raw(
            Some(path),
            [
                "check-ref-format",
                &format!("refs/remotes/{name}/reponook-check"),
            ],
        )?
        .status
        .success()
    {
        return Err(AppError::new(
            "请输入有效且唯一的远程名称",
            "名称不能包含空白、控制字符或无效的 Git 引用字符",
        ));
    }
    Ok(())
}

fn validate_remote_url(value: &str) -> AppResult<()> {
    if value.trim().is_empty()
        || value.starts_with('-')
        || value.chars().any(char::is_control)
        || (value.contains("::") && !value.contains("://"))
    {
        return Err(AppError::new(
            "请输入有效的远程地址",
            "支持 HTTPS、SSH、Git 协议和本地仓库路径",
        ));
    }
    if value.contains("://") {
        let url = url::Url::parse(value)
            .map_err(|_| AppError::new("远程地址格式无效", "请检查协议和路径"))?;
        if !matches!(url.scheme(), "https" | "http" | "ssh" | "git" | "file") {
            return Err(AppError::new(
                "不支持此远程协议",
                "支持 HTTPS、SSH、Git 协议和本地仓库路径",
            ));
        }
        if url.password().is_some()
            || (matches!(url.scheme(), "http" | "https") && !url.username().is_empty())
        {
            return Err(AppError::new(
                "远程地址中不能嵌入凭据",
                "请使用远程凭据管理保存用户名和密码或令牌",
            ));
        }
    }
    Ok(())
}

fn cleanup_credentials(path: &Path, old_urls: Vec<String>) -> AppResult<String> {
    let mut remaining = Vec::new();
    for name in names(path) {
        remaining.extend(remote_urls(path, &name, false)?);
        remaining.extend(remote_urls(path, &name, true)?);
    }
    let common = lock_root(path)?;
    let mut warnings = Vec::new();
    for url in old_urls {
        if !remaining.contains(&url) {
            if let Err(error) = credentials::remove(&common, &url) {
                warnings.push(format!(
                    "远程配置已保存，但旧凭据清理失败：{}",
                    error.message
                ));
            }
        }
    }
    Ok(warnings.join("\n"))
}

pub fn save_remote(path: &Path, input: RemoteInput) -> AppResult<ActionResult> {
    validate_remote_name(path, &input.name)?;
    validate_remote_url(&input.url)?;
    if !input.push_url.is_empty() {
        validate_remote_url(&input.push_url)?;
    }
    let mut order: Vec<_> = remotes(path)?.into_iter().map(|item| item.name).collect();
    if order.contains(&input.name) && input.original_name.as_deref() != Some(&input.name) {
        return Err(AppError::new("远程名称已存在", &input.name));
    }
    let mut old_urls = Vec::new();
    if let Some(original) = &input.original_name {
        old_urls.extend(remote_urls(path, original, false)?);
        old_urls.extend(remote_urls(path, original, true)?);
        if original != &input.name {
            run(
                path,
                ["remote", "rename", "--", original, &input.name],
                "重命名远程库失败",
            )?;
            for name in &mut order {
                if name == original {
                    *name = input.name.clone();
                }
            }
        }
        run(
            path,
            [
                "config",
                "--local",
                "--replace-all",
                &format!("remote.{}.url", input.name),
                &input.url,
            ],
            "保存提取地址失败",
        )?;
    } else {
        run(
            path,
            ["remote", "add", "--", &input.name, &input.url],
            "添加远程库失败",
        )?;
        order.push(input.name.clone());
    }
    let key = format!("remote.{}.pushurl", input.name);
    if input.push_url.is_empty() {
        let output = raw(Some(path), ["config", "--local", "--unset-all", &key])?;
        if !output.status.success() && output.status.code() != Some(5) {
            checked(output, "清除独立推送地址失败")?;
        }
    } else {
        run(
            path,
            ["config", "--local", "--replace-all", &key, &input.push_url],
            "保存推送地址失败",
        )?;
    }
    save_order(path, &order)?;
    let mut result = success("远程库配置已保存");
    result.stderr = cleanup_credentials(path, old_urls)?;
    Ok(result)
}

pub fn remove_remote(path: &Path, name: &str) -> AppResult<ActionResult> {
    let mut urls = remote_urls(path, name, false)?;
    urls.extend(remote_urls(path, name, true)?);
    let order: Vec<_> = remotes(path)?
        .into_iter()
        .map(|item| item.name)
        .filter(|item| item != name)
        .collect();
    run(path, ["remote", "remove", "--", name], "移除远程库失败")?;
    save_order(path, &order)?;
    let mut result = success("远程库已移除");
    result.stderr = cleanup_credentials(path, urls)?;
    Ok(result)
}

fn credential_url(path: &Path, name: &str, push: bool) -> AppResult<String> {
    let urls = remote_urls(path, name, push)?;
    if urls.len() != 1 {
        return Err(AppError::new(
            "此远程包含多个地址",
            "请编辑为单个提取地址和推送地址，其他目标可添加为独立远程库",
        ));
    }
    Ok(urls[0].clone())
}

pub fn remote_credential(path: &Path, name: &str, push: bool) -> AppResult<CredentialInfo> {
    credentials::info(&lock_root(path)?, &credential_url(path, name, push)?)
}

pub fn save_credential(
    path: &Path,
    name: &str,
    push: bool,
    username: String,
    password: String,
) -> AppResult<ActionResult> {
    credentials::save(
        &lock_root(path)?,
        &credential_url(path, name, push)?,
        username,
        password,
    )?;
    Ok(success("凭据已保存到系统凭据库"))
}

pub fn remove_credential(path: &Path, name: &str, push: bool) -> AppResult<ActionResult> {
    credentials::remove(&lock_root(path)?, &credential_url(path, name, push)?)?;
    Ok(success("已移除 RepoNook 保存的此地址凭据"))
}

pub fn network<I, S>(
    path: &Path,
    name: &str,
    push: bool,
    args: I,
    task: Option<&GitTask>,
) -> AppResult<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let url = credential_url(path, name, push)?;
    let mut command = git_command(Some(path));
    crate::network_proxy::configure(&mut command, &url);
    let redaction = credentials::configure(&mut command, &lock_root(path)?, &url)?;
    tasks::run(command.args(args), task, |bytes| {
        tasks::redact(bytes, &url, redaction.as_ref())
    })
}

pub fn remote_branches(path: &Path, name: &str) -> AppResult<Vec<RemoteBranch>> {
    let output = checked(
        network(
            path,
            name,
            false,
            ["ls-remote", "--heads", "--refs", "--", name],
            None,
        )?,
        &format!("无法查询远程 {name} 的分支"),
    )?;
    let mut branches = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if let Some((hash, reference)) = line.split_once('\t') {
            if let Some(branch) = reference.strip_prefix("refs/heads/") {
                validate_hash(hash)?;
                branches.push(RemoteBranch {
                    remote: name.to_owned(),
                    name: branch.to_owned(),
                    hash: hash.to_owned(),
                });
            }
        }
    }
    branches.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(branches)
}

pub fn fetch_remote_branch(
    path: &Path,
    remote: &str,
    branch: &str,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    if task.is_some_and(GitTask::cancelled) {
        return Err(AppError::new("已取消 Git 任务", "目标分支尚未签出。"));
    }
    if !remotes(path)?.iter().any(|item| item.name == remote) {
        return Err(AppError::new("远程库不存在", remote));
    }
    let source = format!("refs/heads/{branch}");
    run(path, ["check-ref-format", &source], "远程分支名称无效")?;
    let target = format!("refs/remotes/{remote}/{branch}");
    run(path, ["check-ref-format", &target], "远程跟踪引用无效")?;
    if raw(Some(path), ["show-ref", "--verify", "--quiet", &target])?
        .status
        .success()
    {
        ensure_fetch_mapping(path, remote, &source, &target)?;
        return Ok(success("目标远程分支已获取"));
    }
    let refspec = format!("+{source}:{target}");
    let fetched = action(
        network(
            path,
            remote,
            false,
            [
                "fetch",
                "--progress",
                "--no-tags",
                "--no-prune",
                "--no-recurse-submodules",
                "--no-write-fetch-head",
                "--",
                remote,
                &refspec,
            ],
            task,
        )?,
        "获取目标远程分支",
    )?;
    ensure_fetch_mapping(path, remote, &source, &target)?;
    Ok(fetched)
}

fn ensure_fetch_mapping(path: &Path, remote: &str, source: &str, target: &str) -> AppResult<()> {
    let key = format!("remote.{remote}.fetch");
    let output = raw(Some(path), ["config", "--get-all", &key])?;
    if !output.status.success() && output.status.code() != Some(1) {
        checked(output, "无法读取远程分支获取规则")?;
        return Ok(());
    }
    let mapped = String::from_utf8_lossy(&output.stdout).lines().any(|line| {
        let Some((from, to)) = line.trim_start_matches('+').split_once(':') else {
            return false;
        };
        if let Some((prefix, suffix)) = from.split_once('*') {
            let Some(middle) = source
                .strip_prefix(prefix)
                .and_then(|value| value.strip_suffix(suffix))
            else {
                return false;
            };
            to.replace('*', middle) == target
        } else {
            from == source && to == target
        }
    });
    if !mapped {
        // Single-branch clones need this exact mapping for Git to resolve the new upstream.
        // Keep every existing rule; only the explicitly selected branch is added.
        let refspec = format!("+{source}:{target}");
        run(
            path,
            ["config", "--local", "--add", &key, &refspec],
            "无法保存目标分支获取规则",
        )?;
    }
    Ok(())
}

fn prune_lock_conflict(stderr: &[u8]) -> bool {
    String::from_utf8_lossy(stderr).lines().any(|line| {
        // Git versions report either a failed deletion transaction or one failed ref.
        let reason = line
            .strip_prefix("error: could not delete references: ")
            .or_else(|| line.strip_prefix("error: could not delete reference "));
        reason.is_some_and(|reason| {
            reason.contains("cannot lock ref 'refs/remotes/")
                && reason.contains(".lock': File exists.")
        })
    })
}

fn append_output(destination: &mut String, output: &str) {
    if !output.is_empty() {
        if !destination.is_empty() {
            destination.push('\n');
        }
        destination.push_str(output);
    }
}

fn fetch_remote(
    path: &Path,
    name: &str,
    task: Option<&GitTask>,
) -> AppResult<(ActionResult, bool)> {
    let message = format!("获取远程 {name}");
    let output = network(
        path,
        name,
        false,
        ["fetch", "--progress", "--prune", "--", name],
        task,
    )?;
    if output.status.success() || !prune_lock_conflict(&output.stderr) {
        return Ok((action(output, &message)?, false));
    }

    let initial_stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let initial_stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    // Override repository/global prune settings for this attempt only. Keep all locks intact.
    let retry = network(path, name, false, ["fetch", "--progress", "--no-prune", "--", name], task)
        .and_then(|output| action(output, &message))
        .map_err(|error| {
            AppError::new(
                &message,
                format!(
                    "首次获取的输出：\n{initial_stdout}\n{initial_stderr}\n\n跳过清理后的获取仍失败：\n{}\n{}",
                    error.message, error.details
                ),
            )
        })?;
    let mut result = success(&message);
    append_output(&mut result.stdout, &initial_stdout);
    append_output(&mut result.stdout, &retry.stdout);
    result.stderr = format!(
        "警告：远程 {name} 获取完成，部分失效引用因锁冲突未清理；已跳过清理重新获取成功。\n首次清理错误：\n{initial_stderr}"
    );
    append_output(&mut result.stderr, &retry.stderr);
    Ok((result, true))
}

pub fn sync_to(
    path: &Path,
    operation: &str,
    selected: Option<&str>,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    let remotes = remotes(path)?;
    let remote = selected
        .or_else(|| remotes.first().map(|item| item.name.as_str()))
        .ok_or_else(|| AppError::new("尚未配置远程库", "请先添加远程地址"))?;
    if !remotes.iter().any(|item| item.name == remote) {
        return Err(AppError::new(
            "所选远程已不存在",
            "请刷新后重新选择推送目标",
        ));
    }
    match operation {
        "fetch" => {
            let mut result = success("获取远程更新完成");
            for item in &remotes {
                let (part, prune_skipped) = fetch_remote(path, &item.name, task)?;
                if prune_skipped {
                    result.message = "获取远程更新完成，部分失效引用未清理".into();
                }
                append_output(&mut result.stdout, &part.stdout);
                append_output(&mut result.stderr, &part.stderr);
            }
            Ok(result)
        }
        "pull" => {
            let branch = optional(path, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
            let upstream = optional(
                path,
                &["config", "--get", &format!("branch.{branch}.remote")],
            );
            if upstream.is_empty() {
                return Err(AppError::new(
                    "当前分支尚未设置上游",
                    "请先推送当前分支或设置跟踪分支",
                ));
            }
            let output = if upstream == "." {
                tasks::run(
                    git_command(Some(path)).args(["pull", "--progress", "--ff-only"]),
                    task,
                    |bytes| bytes.to_vec(),
                )?
            } else {
                network(
                    path,
                    &upstream,
                    false,
                    ["pull", "--progress", "--ff-only"],
                    task,
                )?
            };
            action(output, "拉取（仅快进）")
        }
        "push" => {
            let branch = optional(path, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
            if branch.is_empty() {
                return Err(AppError::new(
                    "分离 HEAD 无法推送",
                    "请先创建或切换到本地分支",
                ));
            }
            push_branch(path, &branch, "HEAD", remote, task)
        }
        _ => Err(AppError::new("不支持的同步操作", operation)),
    }
}

fn push_branch(
    path: &Path,
    branch: &str,
    source: &str,
    remote: &str,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    let upstream = optional(
        path,
        &["config", "--get", &format!("branch.{branch}.remote")],
    );
    let merge = optional(
        path,
        &["config", "--get", &format!("branch.{branch}.merge")],
    );
    let has_upstream = !upstream.is_empty() && !merge.is_empty();
    let mut args = vec!["push", "--progress"];
    if source != "HEAD" {
        args.extend(["--no-follow-tags", "--no-recurse-submodules"]);
    }
    if !has_upstream {
        args.push("--set-upstream");
    }
    let default_target = format!("refs/heads/{branch}");
    let target = if upstream == remote && merge.starts_with("refs/heads/") {
        &merge
    } else {
        &default_target
    };
    run(path, ["check-ref-format", target], "推送目标分支名称无效")?;
    let refspec = format!("{source}:{target}");
    args.extend(["--", remote, &refspec]);
    action(
        network(path, remote, true, args, task)?,
        &format!("推送到 {remote}"),
    )
}

pub fn sync_branch(
    path: &Path,
    operation: &str,
    push_remote: Option<&str>,
    branch: &str,
    task: Option<&GitTask>,
) -> AppResult<ActionResult> {
    if !matches!(operation, "push" | "fetch" | "pull") {
        return Err(AppError::new("不支持的同步操作", operation));
    }
    operations::no_operation(path)?;
    let reference = operations::branch_ref(path, branch, false)?;
    let output = run(
        path,
        ["for-each-ref", "--count=1", "--format=%(symref)%00%(objectname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(worktreepath)", &reference],
        "无法读取目标分支",
    )?;
    let record = string(&output);
    let fields: Vec<_> = record.split('\0').collect();
    let ["", tip, tracking, remote, source, worktree] = fields.as_slice() else {
        return Err(AppError::new("目标必须是实际的本地分支", branch));
    };
    if operation == "push" {
        let remote = push_remote.ok_or_else(|| AppError::new("请选择推送目标", branch))?;
        return push_branch(path, branch, &reference, remote, task);
    }
    let current = optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == reference;
    if operation == "pull" && !current && !worktree.is_empty() {
        return Err(AppError::new("此分支正在其他工作树中使用", branch));
    }
    let mut fetched =
        if *remote == "." && operation == "pull" && tracking.starts_with("refs/heads/") {
            success("读取本地上游")
        } else {
            if remote.is_empty()
                || *remote == "."
                || !source.starts_with("refs/heads/")
                || !tracking.starts_with("refs/remotes/")
            {
                return Err(AppError::new("所选分支没有可用的上游", branch));
            }
            run(path, ["check-ref-format", source], "上游分支名称无效")?;
            run(path, ["check-ref-format", tracking], "远程跟踪引用无效")?;
            if !optional(path, &["symbolic-ref", "--quiet", tracking]).is_empty() {
                return Err(AppError::new("无法提取到符号引用", *tracking));
            }
            let refspec = format!("+{source}:{tracking}");
            action(
                network(
                    path,
                    remote,
                    false,
                    [
                        "fetch",
                        "--progress",
                        "--no-tags",
                        "--no-prune",
                        "--no-prune-tags",
                        "--no-recurse-submodules",
                        "--no-write-fetch-head",
                        "--refmap=",
                        "--",
                        remote,
                        &refspec,
                    ],
                    task,
                )?,
                &format!("提取 {remote}/{}", source.trim_start_matches("refs/heads/")),
            )?
        };
    if operation == "fetch" {
        return Ok(fetched);
    }
    operations::no_operation(path)?;
    let incoming = resolve_commit(path, tracking)?;
    // Recheck after fetching. An external Git client may have moved or checked out the branch.
    let is_current = optional(path, &["symbolic-ref", "--quiet", "HEAD"]) == reference;
    let checked_out = optional(
        path,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(worktreepath)",
            &reference,
        ],
    );
    if resolve_commit(path, &reference)? != *tip
        || current != is_current
        || (!current && !checked_out.is_empty())
    {
        return Err(AppError::new("所选分支状态已变化，请刷新后再试", branch));
    }
    let label = "拉取（仅快进）";
    let result = if current {
        action(
            raw(
                Some(path),
                ["merge", "--ff-only", "--no-autostash", &incoming],
            )?,
            label,
        )?
    } else if operations::is_ancestor(path, &incoming, tip)? {
        success(label)
    } else if operations::is_ancestor(path, tip, &incoming)? {
        action(
            raw(
                Some(path),
                [
                    "update-ref",
                    "--no-deref",
                    "-m",
                    "pull: fast-forward",
                    &reference,
                    &incoming,
                    tip,
                ],
            )?,
            label,
        )?
    } else {
        return Err(AppError::new("所选分支已分叉，无法快进", branch));
    };
    fetched.message = format!("{} · {branch}", result.message);
    append_output(&mut fetched.stdout, &result.stdout);
    append_output(&mut fetched.stderr, &result.stderr);
    Ok(fetched)
}

#[cfg(test)]
mod tests {
    use super::prune_lock_conflict;

    #[test]
    fn prune_lock_detection_requires_a_failed_remote_ref_deletion_and_an_existing_lock() {
        let conflict = "cannot lock ref 'refs/remotes/origin/temp/huyu/bijieHis': Unable to create 'C:/中文 repo/.git/refs/remotes/origin/temp/huyu/bijieHis.lock': File exists.";
        for prefix in [
            "error: could not delete references: ",
            "error: could not delete reference refs/remotes/origin/temp/huyu/bijieHis: ",
        ] {
            let message = format!("{prefix}{conflict}\n\nAnother git process seems to be running");
            assert!(prune_lock_conflict(message.as_bytes()));
            assert!(!prune_lock_conflict(
                message
                    .replace("File exists.", "Permission denied.")
                    .as_bytes()
            ));
            assert!(!prune_lock_conflict(
                message.replace("refs/remotes/", "refs/tags/").as_bytes()
            ));
        }
        for message in [
            conflict,
            "fatal: Authentication failed",
            "fatal: Could not read from remote repository.",
            "error: cannot lock ref 'refs/remotes/origin/main': is at 111 but expected 222",
            "error: could not delete references: reference does not exist",
        ] {
            assert!(!prune_lock_conflict(message.as_bytes()));
        }
    }
}
