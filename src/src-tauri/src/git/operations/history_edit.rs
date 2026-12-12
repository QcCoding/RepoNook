use super::*;

type Plan = Vec<(String, String)>;

fn valid_plan(plan: &[(String, String)]) -> bool {
    let mut hashes = HashSet::new();
    let mut picked = false;
    if plan.is_empty() || plan.len() > 50 {
        return false;
    }
    for (kind, hash) in plan {
        if !matches!(hash.len(), 40 | 64) || validate_hash(hash).is_err() || !hashes.insert(hash) {
            return false;
        }
        match kind.as_str() {
            "pick" => picked = true,
            "fixup" if picked => (),
            "drop" => (),
            _ => return false,
        }
    }
    picked
}

// Git supplies the todo file. Only allow reordering its original linear picks.
fn edit_todo(path: &Path, plan: &[(String, String)]) -> Option<()> {
    if !valid_plan(plan)
        || path.file_name()? != "git-rebase-todo"
        || path.parent()?.file_name()? != "rebase-merge"
        || !fs::symlink_metadata(path).ok()?.is_file()
    {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let mut seen = HashSet::new();
    for line in text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('#'))
    {
        let mut fields = line.split_whitespace();
        if fields.next()? != "pick" {
            return None;
        }
        let short = fields.next()?;
        let mut matching = plan.iter().filter(|(_, id)| id.starts_with(short));
        if !seen.insert(&matching.next()?.1) || matching.next().is_some() {
            return None;
        }
    }
    if seen.len() != plan.len() {
        return None;
    }
    let mut output = String::new();
    for (kind, hash) in plan {
        output.push_str(&format!("{kind} {hash}\n"));
    }
    fs::write(path, output).ok()
}

pub fn run_sequence_editor() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.to_str()? != "--reponook-sequence" {
        return None;
    }
    let mut run = || {
        let path = PathBuf::from(args.next()?);
        let plan: Plan = serde_json::from_str(&std::env::var("REPONOOK_PLAN").ok()?).ok()?;
        edit_todo(&path, &plan)
    };
    Some(if run().is_some() { 0 } else { 1 })
}

pub(super) fn rebase(
    path: &Path,
    branch: &str,
    expected: &str,
    target: &str,
    expected_target: &str,
    plan: &[(String, String)],
) -> AppResult<ActionResult> {
    clean_worktree(path)?;
    let head = check_branch_head(path, branch, expected)?;
    let mut command = with_default_identity(path, git_command(Some(path)));
    command.env("GIT_EDITOR", "true").args([
        "-c",
        "rebase.abbreviateCommands=false",
        "-c",
        "core.commentChar=#",
        "rebase",
        "--no-autostash",
        "--no-update-refs",
        "--no-autosquash",
    ]);
    let base = if plan.is_empty() {
        let reference = branch_ref(path, target, false)?;
        let tip = resolve_commit(path, &reference)?;
        if target == branch || commit_hash(path, expected_target)? != tip {
            return Err(AppError::new("目标分支已变化，请重新选择", target));
        }
        command.arg("--rebase-merges");
        tip
    } else {
        let base = commit_hash(path, expected_target)?;
        require_current_branch_commit(path, &base, &head)?;
        let range = format!("{base}..{head}");
        let out = run(
            path,
            ["rev-list", "--max-count=51", "--parents", &range],
            "无法检查整理范围",
        )?;
        let entries = string(&out);
        if !valid_plan(plan)
            || entries.lines().count() != plan.len()
            || entries.lines().any(|line| {
                let parts: Vec<_> = line.split_whitespace().collect();
                parts.len() != 2 || !plan.iter().any(|(_, id)| id == parts[0])
            })
        {
            return Err(AppError::new("只能整理 HEAD 末尾连续的非合并提交", ""));
        }
        let executable = std::env::current_exe()?;
        command
            .args([
                "--interactive",
                "--no-rebase-merges",
                "--reapply-cherry-picks",
            ])
            .env(
                "GIT_SEQUENCE_EDITOR",
                "\"$REPONOOK_SEQUENCE_APP\" --reponook-sequence",
            )
            .env("REPONOOK_SEQUENCE_APP", executable)
            .env(
                "REPONOOK_PLAN",
                serde_json::to_string(plan)
                    .map_err(|e| AppError::new("整理计划无效", e.to_string()))?,
            );
        base
    };
    action(command.arg(base).output()?, "变基当前分支")
}
