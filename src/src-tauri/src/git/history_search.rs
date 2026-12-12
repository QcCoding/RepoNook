use super::*;
use std::{
    io::{BufRead, BufReader, Read},
    process::Stdio,
    thread,
};

pub fn search_history(path: &Path, search: &HistorySearch) -> AppResult<HistoryPage> {
    let args = if let Some(file) = &search.file {
        explorer::file_history_args(path, &file.path, file.directory)?
    } else {
        history_args(path, search.revision.as_deref(), search.divergence)?
    };
    match args {
        Some(mut args) => {
            if let Some(filters) = &search.filters {
                if search.file.is_none() && !filters.path.is_empty() {
                    validate_file(&filters.path)?;
                    args.push(filters.path.clone());
                }
            }
            read_page(
                path,
                args,
                search.skip,
                search.query.trim(),
                search.filters.as_ref(),
            )
        }
        None => Ok(HistoryPage {
            commits: Vec::new(),
            has_more: false,
        }),
    }
}

pub(super) fn read_page(
    path: &Path,
    args: Vec<String>,
    skip: usize,
    query: &str,
    filters: Option<&crate::model::HistoryFilters>,
) -> AppResult<HistoryPage> {
    let mut child = git_command(Some(path))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
    let stderr = child.stderr.take().expect("piped stderr");
    let stderr = thread::spawn(move || {
        let mut details = String::new();
        let _ = stderr.take(65536).read_to_string(&mut details);
        details
    });
    let query = query.to_lowercase();
    let author = filters.map(|f| f.author.to_lowercase()).unwrap_or_default();
    let page = (|| -> AppResult<HistoryPage> {
        let mut commits = Vec::new();
        let mut record = Vec::new();
        let mut remaining = skip;
        loop {
            record.clear();
            if stdout.read_until(0, &mut record)? == 0 {
                break;
            }
            for _ in 1..7 {
                if stdout.read_until(0, &mut record)? == 0 {
                    return Err(AppError::new("提交历史记录不完整", ""));
                }
            }
            let Some(commit) = parse_history(&record)?.pop() else {
                continue;
            };
            if let Some(f) = filters {
                let date = commit.date.get(..10).unwrap_or_default();
                if (!f.since.is_empty() && date < f.since.as_str())
                    || (!f.until.is_empty() && date > f.until.as_str())
                    || (!author.is_empty()
                        && !commit.author.to_lowercase().contains(&author)
                        && !commit.email.to_lowercase().contains(&author))
                {
                    continue;
                }
            }
            if !query.is_empty()
                && !commit.subject.to_lowercase().contains(&query)
                && !commit.author.to_lowercase().contains(&query)
                && !commit.hash.contains(&query)
            {
                continue;
            }
            if remaining > 0 {
                remaining -= 1;
            } else if commits.len() == PAGE_SIZE {
                return Ok(HistoryPage {
                    commits,
                    has_more: true,
                });
            } else {
                commits.push(commit);
            }
        }
        Ok(HistoryPage {
            commits,
            has_more: false,
        })
    })();
    drop(stdout);
    if page.as_ref().map_or(true, |page| page.has_more) {
        let _ = child.kill();
    }
    let exit = child.wait()?;
    let details = stderr.join().unwrap_or_default();
    let page = page?;
    if !page.has_more && !exit.success() {
        return Err(AppError::new("无法读取提交历史", details.trim()));
    }
    Ok(page)
}
