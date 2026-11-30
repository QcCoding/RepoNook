use super::*;

pub fn terminal_references(path: &Path) -> AppResult<TerminalReferences> {
    let current = optional(path, &["symbolic-ref", "--quiet", "HEAD"]);
    let output = run(
        path,
        [
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            "refs/heads/",
            "refs/remotes/",
            "refs/tags/",
        ],
        "无法读取命令补全引用",
    )?;
    let mut result = TerminalReferences::default();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((reference, hash)) = line.split_once('\0') else {
            continue;
        };
        if let Some(name) = reference.strip_prefix("refs/tags/") {
            result.tags.push(name.to_owned());
        } else {
            let (name, remote) = if let Some(name) = reference.strip_prefix("refs/heads/") {
                (name, false)
            } else if let Some(name) = reference.strip_prefix("refs/remotes/") {
                if name.ends_with("/HEAD") {
                    continue;
                }
                (name, true)
            } else {
                continue;
            };
            result.branches.push(Branch {
                name: name.to_owned(),
                current: reference == current,
                remote,
                upstream: String::new(),
                upstream_ref: String::new(),
                upstream_remote: String::new(),
                hash: hash.to_owned(),
                sync: None,
                checked_out: reference == current,
            });
        }
    }
    result.remotes = string(&run(path, ["remote"], "无法读取命令补全远程")?)
        .lines()
        .map(str::to_owned)
        .collect();
    Ok(result)
}
