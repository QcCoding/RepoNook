use super::*;
use tempfile::{tempdir, TempDir};

fn fixture() -> TempDir {
    let folder = tempdir().unwrap();
    run(folder.path(), ["init", "-b", "main"], "init").unwrap();
    run(
        folder.path(),
        ["config", "user.name", "RepoNook Test"],
        "config",
    )
    .unwrap();
    run(
        folder.path(),
        ["config", "user.email", "reponook-test@example.invalid"],
        "config",
    )
    .unwrap();
    run(
        folder.path(),
        ["config", "core.autocrlf", "false"],
        "config",
    )
    .unwrap();
    run(
        folder.path(),
        ["config", "commit.gpgsign", "false"],
        "config",
    )
    .unwrap();
    run(
        folder.path(),
        ["config", "core.hooksPath", ".git/hooks"],
        "config",
    )
    .unwrap();
    folder
}

fn add_commit(path: &Path, file: &str, contents: &str) {
    fs::write(path.join(file), contents).unwrap();
    stage(path, &[file.to_owned()], false).unwrap();
    commit(path, "test: fixture commit", false).unwrap();
}

#[test]
fn rebase_validates_snapshot_and_history_filters_match_before_paging() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "base", "base");
    run(path, ["branch", "topic"], "branch").unwrap();
    add_commit(path, "other", "new");
    let base = resolve_commit(path, "HEAD").unwrap();
    run(path, ["switch", "topic"], "switch").unwrap();
    add_commit(path, "topic", "change");
    let head = resolve_commit(path, "HEAD").unwrap();
    let op = |tip: &str| GitOperation::Rebase {
        expected_branch: "topic".into(),
        expected_head: head.clone(),
        target: "main".into(),
        expected_target: tip.into(),
        plan: vec![],
    };
    assert!(execute_operation(path, op(&head)).is_err());
    execute_operation(path, op(&base)).unwrap();
    assert_eq!(resolve_commit(path, "HEAD^").unwrap(), base);
    assert_eq!(merged_branches(path).unwrap()["main"], base);
    let mut search = HistorySearch {
        filters: Some(HistoryFilters {
            path: "topic".into(),
            author: "REPONOOK".into(),
            ..Default::default()
        }),
        query: String::new(),
        skip: 0,
        revision: None,
        divergence: false,
        file: None,
    };
    assert_eq!(search_history(path, &search).unwrap().commits.len(), 1);
    search.filters.as_mut().unwrap().until = "2000-01-01".into();
    assert!(search_history(path, &search).unwrap().commits.is_empty());
}

#[test]
fn lease_push_requires_exact_remote_tip_and_address() {
    let repo = fixture();
    let path = repo.path();
    let remote = tempdir().unwrap();
    run(remote.path(), ["init", "--bare", "-b", "main"], "init").unwrap();
    let url = remote.path().to_str().unwrap();
    run(path, ["remote", "add", "origin", url], "remote").unwrap();
    add_commit(path, "one", "1");
    let head = resolve_commit(path, "HEAD").unwrap();
    run(path, ["push", "origin", "main"], "push").unwrap();
    add_commit(path, "two", "2");
    run(path, ["push", "origin", "main"], "push").unwrap();
    let next = resolve_commit(path, "HEAD").unwrap();
    run(path, ["reset", "--mixed", &head], "rewind fixture").unwrap();
    let request = |tip: &str, address: &str| GitOperation::LeasePush {
        expected_branch: "main".into(),
        expected_head: head.clone(),
        remote: "origin".into(),
        expected_url: address.into(),
        expected_remote: tip.into(),
    };
    assert!(execute_operation(path, request(&next, "different")).is_err());
    assert!(execute_operation(path, request(&head, url)).is_err());
    assert_eq!(resolve_commit(remote.path(), "HEAD").unwrap(), next);
    execute_operation(path, request(&next, url)).unwrap();
    assert_eq!(resolve_commit(remote.path(), "HEAD").unwrap(), head);
}

#[test]
fn line_history_tracks_multiple_authors_shifted_lines_and_renames() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "旧 [1].txt", "first\nold\nlast\n");
    let initial = resolve_commit(path, "HEAD").unwrap();
    run(path, ["config", "user.name", "第二位作者"], "author").unwrap();
    fs::write(path.join("旧 [1].txt"), "inserted\nfirst\nchanged\nlast\n").unwrap();
    stage(path, &["旧 [1].txt".into()], false).unwrap();
    commit(path, "修改第二行\n\n完整说明", false).unwrap();
    let edited = resolve_commit(path, "HEAD").unwrap();
    run(path, ["mv", "旧 [1].txt", "new name.txt"], "rename").unwrap();
    commit(path, "重命名", false).unwrap();
    let text = "inserted\nfirst\nlatest\nlast\n";
    add_commit(path, "new name.txt", text);
    let latest = resolve_commit(path, "HEAD").unwrap();
    let annotations = line_annotations(path, "new name.txt", text).unwrap();
    let line = &annotations[2];
    assert_eq!(line.hash, latest);
    assert_eq!(line.original_line, 3);
    let history = line_history(path, &line.original_path, &line.hash, line.original_line, 0).unwrap();
    assert_eq!(history.entries.len(), 3);
    assert!(!history.has_more);
    assert!(!history.incomplete);
    assert_eq!(history.entries[1].commit.hash, edited);
    assert_eq!(history.entries[1].commit.author, "第二位作者");
    assert_eq!(history.entries[1].message, "修改第二行\n\n完整说明");
    assert_eq!(history.entries[1].path, "旧 [1].txt");
    assert_eq!(history.entries[1].line, 3);
    assert!(history.entries[1].patch.contains("-old\n+changed"));
    assert_eq!(history.entries[2].commit.hash, initial);
    assert_eq!(history.entries[2].line, 2);
    assert_eq!(history.entries[2].side, "right");
    assert!(history.entries[2].commit.parents.is_empty());
    let page = line_history(path, "new name.txt", &latest, 3, 1).unwrap();
    assert_eq!(page.entries[0].commit.hash, edited);
}

#[test]
fn line_annotations_use_the_editor_snapshot_without_writing_it_to_disk() {
    let repo = fixture();
    let path = repo.path();
    assert!(line_annotations(path, "new.txt", "untracked").unwrap().is_empty());
    add_commit(path, "file.txt", "first\nsecond\nthird\n");
    let committed = resolve_commit(path, "HEAD").unwrap();
    let draft = "inserted\nfirst\nedited\nthird\n";
    let annotations = line_annotations(path, "file.txt", draft).unwrap();
    assert_eq!(annotations.len(), 4);
    assert!(annotations[0].hash.bytes().all(|byte| byte == b'0'));
    assert!(annotations[0].previous.is_none());
    assert_eq!(annotations[1].hash, committed);
    assert_eq!(annotations[1].original_line, 1);
    assert!(annotations[2].hash.bytes().all(|byte| byte == b'0'));
    let previous = annotations[2].previous.as_ref().unwrap();
    assert_eq!(previous.hash, committed);
    assert_eq!(previous.line, 2);
    assert_eq!(previous.path, "file.txt");
    assert_eq!(annotations[3].original_line, 3);
    assert_eq!(fs::read_to_string(path.join("file.txt")).unwrap(), "first\nsecond\nthird\n");
    assert!(line_annotations(path, "not-tracked.txt", "new").unwrap().is_empty());
    assert!(line_history(path, "../outside", &committed, 1, 0).is_err());
    assert!(line_history(path, "file.txt", &committed, 0, 0).is_err());
    fs::write(path.join("file.txt"), draft).unwrap();
    stage(path, &["file.txt".into()], false).unwrap();
    let staged = run(path, ["diff", "--cached"], "staged").unwrap().stdout;
    let saved = line_annotations(path, "file.txt", draft).unwrap();
    assert_eq!(saved[2].previous.as_ref().unwrap().line, 2);
    assert!(saved[0].previous.is_none());
    assert_eq!(run(path, ["diff", "--cached"], "staged").unwrap().stdout, staged);
    assert_eq!(fs::read_to_string(path.join("file.txt")).unwrap(), draft);
}

#[test]
fn revision_line_history_uses_the_displayed_commit_even_after_rename_and_later_edits() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "before.txt", "first\nold\nlast\n");
    let initial = resolve_commit(path, "HEAD").unwrap();
    add_commit(path, "before.txt", "first\nchanged\nlast\n");
    let changed = resolve_commit(path, "HEAD").unwrap();
    run(path, ["mv", "before.txt", "after.txt"], "rename").unwrap();
    commit(path, "rename", false).unwrap();
    fs::write(path.join("after.txt"), "completely different worktree\n").unwrap();
    let status = run(path, ["status", "--porcelain=v1"], "status").unwrap().stdout;
    let old = revision_line_annotations(path, "before.txt", &initial).unwrap();
    let newer = revision_line_annotations(path, "before.txt", &changed).unwrap();
    assert_eq!(old[1].hash, initial);
    assert_eq!(old[1].content, "old");
    assert_eq!(newer[1].hash, changed);
    assert_eq!(newer[1].content, "changed");
    let history = line_history(path, &newer[1].original_path, &newer[1].hash, newer[1].original_line, 0).unwrap();
    assert_eq!(history.entries.len(), 2);
    let comparison = compare_commits(path, &initial, &changed).unwrap();
    assert_eq!(comparison.history_source.unwrap().revision, changed);
    assert!(revision_line_annotations(path, "../outside", &initial).is_err());
    assert_eq!(run(path, ["status", "--porcelain=v1"], "status").unwrap().stdout, status);
    assert_eq!(fs::read_to_string(path.join("after.txt")).unwrap(), "completely different worktree\n");
}

#[test]
fn stash_line_history_carries_separate_tracked_and_untracked_versions() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "file.txt", "original\n");
    fs::write(path.join("file.txt"), "stored\n").unwrap();
    fs::write(path.join("new.txt"), "untracked snapshot\n").unwrap();
    run(path, ["stash", "push", "--include-untracked"], "stash").unwrap();
    let stash = resolve_commit(path, "stash@{0}").unwrap();
    let untracked_before = fs::read(path.join("new.txt")).ok();
    let source = stash_diff(path, &stash).unwrap().history_source.unwrap();
    assert_eq!(source.revision, stash);
    let tracked = revision_line_annotations(path, "file.txt", &source.revision).unwrap();
    let untracked = revision_line_annotations(path, "new.txt", &source.files["new.txt"]).unwrap();
    assert_eq!(tracked[0].content, "stored");
    assert_eq!(untracked[0].content, "untracked snapshot");
    let history = line_history(path, &tracked[0].original_path, &tracked[0].hash, tracked[0].original_line, 0).unwrap();
    assert!(!history.entries.is_empty());
    assert_eq!(fs::read(path.join("new.txt")).ok(), untracked_before);
    assert_eq!(fs::read_to_string(path.join("file.txt")).unwrap(), "original\n");
}

#[test]
fn commit_sync_and_history_follow_the_selected_branch_not_the_checkout() {
    let repo = fixture();
    let path = repo.path();
    let assert_synced = |revision| {
        let markers = commit_sync(path, revision).unwrap();
        assert!(markers.incoming.is_empty() && markers.outgoing.is_empty());
    };
    assert_synced(None);
    add_commit(path, "base.txt", "base");
    let base = head(path);
    run(path, ["branch", "incoming"], "branch").unwrap();
    run(path, ["branch", "no-upstream"], "branch").unwrap();
    add_commit(path, "local.txt", "local");
    let local = resolve_commit(path, "HEAD").unwrap();
    run(path, ["checkout", "incoming"], "checkout").unwrap();
    add_commit(path, "remote.txt", "remote");
    let incoming = resolve_commit(path, "HEAD").unwrap();
    run(
        path,
        ["remote", "add", "origin", "https://example.invalid/repo"],
        "remote",
    )
    .unwrap();
    run(
        path,
        ["update-ref", "refs/remotes/origin/main", &incoming],
        "ref",
    )
    .unwrap();
    run(path, ["config", "branch.main.remote", "origin"], "config").unwrap();
    run(
        path,
        ["config", "branch.main.merge", "refs/heads/main"],
        "config",
    )
    .unwrap();
    let selected = Some("refs/heads/main");
    let markers = commit_sync(path, selected).unwrap();
    assert_eq!(markers.outgoing, [local.clone()]);
    assert_eq!(markers.incoming, [incoming.clone()]);
    let history = scoped_history(path, 0, selected, false).unwrap().commits;
    assert_eq!(history.len(), 3);
    assert_eq!(history[2].hash, base);
    assert!(history.iter().any(|commit| commit.hash == incoming));
    assert!(history.iter().any(|commit| commit.hash == local));
    let more = scoped_history(path, 1, selected, false).unwrap().commits;
    assert_eq!(more[0].hash, history[1].hash);
    assert_eq!(more[1].hash, base);
    let different = scoped_history(path, 0, selected, true).unwrap().commits;
    assert_eq!(different.len(), 2);
    assert!(different.iter().all(|commit| commit.hash != base));
    assert_eq!(head(path), incoming);
    assert_eq!(commit_sync(path, None).unwrap().outgoing, [incoming]);
    assert_synced(Some("refs/heads/no-upstream"));
    assert_synced(Some("refs/remotes/origin/main"));
    run(path, ["checkout", "main"], "checkout").unwrap();
    assert_eq!(commit_sync(path, None).unwrap().outgoing, [local.clone()]);
    run(path, ["tag", "v1"], "tag").unwrap();
    assert_synced(Some("refs/tags/v1"));
    run(
        path,
        ["update-ref", "refs/remotes/origin/main", &local],
        "push snapshot",
    )
    .unwrap();
    assert_synced(None);
    let synced = scoped_history(path, 0, selected, false).unwrap();
    assert_eq!(synced.commits.len(), 2);
    run(path, ["checkout", "--detach", &local], "checkout").unwrap();
    assert_synced(None);
}

#[test]
fn commit_sync_includes_fetched_history_and_clears_after_pull() {
    let repo = fixture();
    let path = repo.path();
    let remote = tempdir().unwrap();
    run(remote.path(), ["init", "--bare", "-b", "main"], "init").unwrap();
    let url = remote.path().to_str().unwrap();
    run(path, ["remote", "add", "origin", url], "remote").unwrap();
    add_commit(path, "base", "one");
    sync(path, "push").unwrap();
    let base = head(path);
    branch_action(path, "other", "create", false).unwrap();
    add_commit(path, "second", "two");
    let incoming = head(path);
    run(path, ["push", url, "HEAD:refs/heads/main"], "publish").unwrap();
    branch_action(path, "main", "switch", false).unwrap();
    assert!(commit_sync(path, None).unwrap().incoming.is_empty());
    sync(path, "fetch").unwrap();
    let markers = commit_sync(path, None).unwrap();
    assert_eq!(markers.incoming, [incoming.clone()]);
    assert!(markers.outgoing.is_empty());
    let commits = history(path, 0).unwrap().commits;
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].hash, incoming);
    assert_eq!(commits[1].hash, base);
    assert_eq!(head(path), base);
    let search = HistorySearch {
        query: incoming.clone(),
        revision: Some("refs/heads/main".into()),
        skip: 0,
        divergence: false,
        filters: None,
        file: None,
    };
    assert_eq!(
        search_history(path, &search).unwrap().commits[0].hash,
        incoming
    );
    sync(path, "pull").unwrap();
    assert_eq!(head(path), incoming);
    assert!(commit_sync(path, None).unwrap().incoming.is_empty());
    assert_eq!(history(path, 0).unwrap().commits.len(), 2);
}

#[test]
fn commit_sync_marks_new_branch_merges_until_first_push() {
    let repo = fixture();
    let path = repo.path();
    let remote = tempdir().unwrap();
    run(remote.path(), ["init", "--bare", "-b", "main"], "init").unwrap();
    let url = remote.path().to_str().unwrap();
    run(path, ["remote", "add", "origin", url], "remote").unwrap();
    add_commit(path, "base", "one");
    let base = head(path);
    run(path, ["branch", "feature/ff"], "branch").unwrap();
    run(path, ["branch", "feature/merge", &base], "branch").unwrap();
    add_commit(path, "second", "two");
    let second = head(path);
    add_commit(path, "third", "three");
    let third = head(path);
    sync(path, "push").unwrap();

    branch_action(path, "feature/ff", "switch", false).unwrap();
    assert!(commit_sync(path, None).unwrap().outgoing.is_empty());
    run(path, ["merge", "--ff-only", "main"], "merge").unwrap();
    let ff = commit_sync(path, None).unwrap();
    assert_eq!(ff.outgoing, [third.clone(), second.clone()]);
    assert!(ff.incoming.is_empty());

    branch_action(path, "feature/merge", "switch", false).unwrap();
    add_commit(path, "own", "own");
    let own = head(path);
    run(path, ["merge", "--no-edit", "main"], "merge").unwrap();
    let merge = head(path);
    let markers = commit_sync(path, None).unwrap();
    assert!(markers.incoming.is_empty());
    assert_eq!(markers.outgoing.len(), 4);
    for hash in [merge, own, third, second] {
        assert!(markers.outgoing.contains(&hash));
    }
    sync(path, "push").unwrap();
    let pushed = commit_sync(path, None).unwrap();
    assert!(pushed.incoming.is_empty() && pushed.outgoing.is_empty());
    assert_eq!(
        commit_sync(path, Some("refs/heads/feature/ff"))
            .unwrap()
            .outgoing,
        ff.outgoing
    );
}

#[test]
fn commit_sync_does_not_guess_after_creation_record_expires_or_upstream_disappears() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "base", "one");
    run(path, ["remote", "add", "origin", "."], "remote").unwrap();
    let upstream = "refs/remotes/origin/topic";
    run(path, ["update-ref", upstream, "HEAD"], "ref").unwrap();
    run(
        path,
        ["switch", "-c", "topic", "--track", "origin/topic"],
        "switch",
    )
    .unwrap();
    add_commit(path, "local", "two");
    assert_eq!(commit_sync(path, None).unwrap().outgoing, [head(path)]);
    run(path, ["update-ref", "-d", upstream], "remove upstream").unwrap();
    assert!(commit_sync(path, None).unwrap().outgoing.is_empty());
    assert_eq!(history(path, 0).unwrap().commits.len(), 2);
    run(path, ["branch", "--unset-upstream"], "untrack").unwrap();
    run(
        path,
        ["reflog", "expire", "--expire=all", "refs/heads/topic"],
        "expire",
    )
    .unwrap();
    add_commit(path, "later", "three");
    add_commit(path, "last", "four");
    assert!(commit_sync(path, None).unwrap().outgoing.is_empty());
}

#[test]
fn search_directory_matches_names_content_regex_and_ignore_rules() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir_all(path.join("folder/deep")).unwrap();
    fs::create_dir(path.join("ignored")).unwrap();
    fs::write(path.join(".gitignore"), "ignored/\n").unwrap();
    fs::write(path.join("folder/deep/中文.txt"), "Needle content\n").unwrap();
    fs::write(path.join("a.b.txt"), "ordinary\n").unwrap();
    fs::write(path.join("axb.txt"), "ordinary\n").unwrap();
    fs::write(path.join("binary.dat"), b"\0Needle").unwrap();
    fs::write(path.join("ignored/hidden.txt"), "Needle hidden\n").unwrap();
    fs::write(path.join("ignored/tracked.txt"), "Needle tracked\n").unwrap();
    run(
        path,
        ["add", "-f", "ignored/tracked.txt"],
        "track ignored file",
    )
    .unwrap();
    let mut search = DirectorySearch {
        query: "a.b".into(),
        include_ignored: false,
        search_content: false,
        regex: false,
    };
    let names = |result: DirectorySearchResult| {
        result
            .entries
            .into_iter()
            .filter(|entry| !entry.directory)
            .map(|entry| entry.path)
            .collect::<Vec<_>>()
    };
    assert_eq!(names(search_directory(path, &search).unwrap()), ["a.b.txt"]);
    search.regex = true;
    assert_eq!(
        names(search_directory(path, &search).unwrap()),
        ["a.b.txt", "axb.txt"]
    );
    search.query = "[".into();
    assert!(search_directory(path, &search)
        .unwrap_err()
        .message
        .contains("正则表达式无效"));
    search.regex = false;
    search.query = "folder".into();
    assert!(search_directory(path, &search).unwrap().entries.is_empty());
    search.query = "中文".into();
    let result = search_directory(path, &search).unwrap();
    assert_eq!(
        result
            .entries
            .iter()
            .map(|entry| entry.path.as_str())
            .collect::<Vec<_>>(),
        ["folder", "folder/deep", "folder/deep/中文.txt"]
    );
    search.query = "needle".into();
    assert!(search_directory(path, &search).unwrap().entries.is_empty());
    search.search_content = true;
    let result = search_directory(path, &search).unwrap();
    assert!(!result.incomplete);
    let files = names(result);
    assert!(files.contains(&"folder/deep/中文.txt".into()));
    assert!(files.contains(&"ignored/tracked.txt".into()));
    assert!(!files.contains(&"ignored/hidden.txt".into()));
    assert!(!files.contains(&"binary.dat".into()));
    search.include_ignored = true;
    assert!(names(search_directory(path, &search).unwrap()).contains(&"ignored/hidden.txt".into()));
}

#[test]
fn completion_reads_all_reference_types_without_mutating_the_repository() {
    let repo = fixture();
    add_commit(repo.path(), "hello.cs", "public class App {}\n");
    run(repo.path(), ["branch", "feature/example"], "branch").unwrap();
    run(repo.path(), ["tag", "v1.0"], "tag").unwrap();
    run(
        repo.path(),
        ["remote", "add", "origin", "https://example.invalid/repo"],
        "remote",
    )
    .unwrap();
    run(
        repo.path(),
        ["update-ref", "refs/remotes/origin/main", "HEAD"],
        "remote ref",
    )
    .unwrap();
    let before = fs::read(repo.path().join(".git/index")).unwrap();
    let result = terminal_references(repo.path()).unwrap();
    assert!(result
        .branches
        .iter()
        .any(|branch| branch.name == "main" && branch.current));
    assert!(result
        .branches
        .iter()
        .any(|branch| branch.name == "feature/example" && !branch.remote));
    assert!(result
        .branches
        .iter()
        .any(|branch| branch.name == "origin/main" && branch.remote));
    assert_eq!(result.tags, ["v1.0"]);
    assert_eq!(result.remotes, ["origin"]);
    assert_eq!(before, fs::read(repo.path().join(".git/index")).unwrap());
    assert!(repository(repo.path()).unwrap().files.is_empty());
    assert!(terminal_references(fixture().path())
        .unwrap()
        .branches
        .is_empty());
}

#[test]
fn remote_search_lists_unfetched_branches_and_checkout_fetches_only_the_target() {
    let remote = fixture();
    add_commit(remote.path(), "readme.txt", "base\n");
    run(remote.path(), ["branch", "feature/中文"], "branch").unwrap();
    run(remote.path(), ["branch", "unrelated"], "branch").unwrap();
    let local = fixture();
    run(
        local.path(),
        ["remote", "add", "origin", remote.path().to_str().unwrap()],
        "remote",
    )
    .unwrap();
    run(
        local.path(),
        [
            "config",
            "--local",
            "remote.origin.fetch",
            "+refs/heads/main:refs/remotes/origin/main",
        ],
        "single branch fetch rule",
    )
    .unwrap();
    assert!(repository(local.path())
        .unwrap()
        .branches
        .iter()
        .all(|branch| !branch.remote));
    let branches = remote_branches(local.path(), "origin").unwrap();
    assert_eq!(branches.len(), 3);
    assert!(branches.iter().any(|branch| branch.name == "feature/中文"));
    assert!(!repository(local.path()).unwrap().has_head);
    fetch_remote_branch(local.path(), "origin", "feature/中文", None).unwrap();
    assert!(!repository(local.path()).unwrap().has_head);
    create_tracking_branch(local.path(), "review", "origin/feature/中文").unwrap();
    assert!(!repository(local.path()).unwrap().has_head);
    let mut checkout = BranchCheckout {
        name: "work".into(),
        upstream: Some("origin/feature/中文".into()),
        strategy: None,
        fingerprint: None,
    };
    assert!(matches!(
        checkout_branch(local.path(), &checkout).unwrap(),
        CheckoutOutcome::Complete { .. }
    ));
    let snapshot = repository(local.path()).unwrap();
    assert_eq!(snapshot.branch, "work");
    assert!(snapshot
        .branches
        .iter()
        .any(|branch| branch.name == "work"
            && branch.upstream_ref == "refs/remotes/origin/feature/中文"));
    assert!(!snapshot
        .branches
        .iter()
        .any(|branch| branch.name == "origin/unrelated"));
    branch_action(local.path(), "other", "create", false).unwrap();
    checkout.upstream = None;
    assert!(matches!(
        checkout_branch(local.path(), &checkout).unwrap(),
        CheckoutOutcome::Complete { .. }
    ));
    assert_eq!(repository(local.path()).unwrap().branch, "work");
    assert!(!repository(local.path())
        .unwrap()
        .branches
        .iter()
        .any(|branch| branch.name == "unused-name"));
    assert!(create_tracking_branch(local.path(), "other", "origin/feature/中文").is_err());
    assert!(fetch_remote_branch(local.path(), "origin", "../invalid", None).is_err());
    assert_eq!(repository(local.path()).unwrap().branch, "work");
}

#[test]
fn checkout_carries_conflicting_changes_and_retains_the_original_stash() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "tracked.txt", "base\n");
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "tracked.txt", "target change\n");
    branch_action(path, "main", "switch", false).unwrap();
    fs::write(path.join("tracked.txt"), "local change\n").unwrap();
    stage(path, &["tracked.txt".into()], false).unwrap();
    let mut request = BranchCheckout {
        name: "topic".into(),
        upstream: None,
        strategy: None,
        fingerprint: None,
    };
    let CheckoutOutcome::Confirm {
        fingerprint,
        files,
        overlaps,
    } = checkout_branch(path, &request).unwrap()
    else {
        panic!("dirty checkout requires confirmation")
    };
    assert_eq!(files, ["tracked.txt"]);
    assert_eq!(overlaps, files);
    request.strategy = Some(CheckoutStrategy::Carry);
    request.fingerprint = Some(fingerprint);
    assert!(matches!(
        checkout_branch(path, &request).unwrap(),
        CheckoutOutcome::Complete { .. }
    ));
    let state = repository(path).unwrap();
    assert_eq!(state.branch, "topic");
    assert!(state.files[0].conflicted);
    assert_eq!(state.stashes.len(), 1);
    let content = fs::read_to_string(path.join("tracked.txt")).unwrap();
    assert!(content.contains("local change") && content.contains("target change"));
}

#[test]
fn checkout_stash_and_discard_handle_untracked_files_and_recheck_the_confirmation() {
    for strategy in [CheckoutStrategy::Stash, CheckoutStrategy::Discard] {
        let retain = matches!(strategy, CheckoutStrategy::Stash);
        let repo = fixture();
        let path = repo.path();
        add_commit(path, "tracked.txt", "base\n");
        branch_action(path, "topic", "create", false).unwrap();
        add_commit(path, "collision.txt", "target\n");
        branch_action(path, "main", "switch", false).unwrap();
        fs::write(path.join("untracked.txt"), "previous draft").unwrap();
        fs::write(path.join("collision.txt"), "local draft\n").unwrap();
        let mut request = BranchCheckout {
            name: "topic".into(),
            upstream: None,
            strategy: None,
            fingerprint: None,
        };
        let CheckoutOutcome::Confirm { fingerprint, .. } = checkout_branch(path, &request).unwrap()
        else {
            panic!("dirty checkout requires confirmation")
        };
        request.strategy = Some(strategy);
        request.fingerprint = Some(fingerprint);
        fs::write(path.join("untracked.txt"), "newer draft").unwrap();
        let CheckoutOutcome::Confirm { fingerprint, .. } = checkout_branch(path, &request).unwrap()
        else {
            panic!("stale confirmation must be replaced")
        };
        assert_eq!(
            fs::read_to_string(path.join("untracked.txt")).unwrap(),
            "newer draft"
        );
        request.fingerprint = Some(fingerprint);
        assert!(matches!(
            checkout_branch(path, &request).unwrap(),
            CheckoutOutcome::Complete { .. }
        ));
        let state = repository(path).unwrap();
        assert_eq!(state.branch, "topic");
        assert!(state.files.is_empty());
        assert_eq!(
            fs::read_to_string(path.join("collision.txt")).unwrap(),
            "target\n"
        );
        assert_eq!(state.stashes.len(), usize::from(retain));
    }
}

#[test]
fn hex_reads_are_bounded_and_keep_raw_bytes_and_offsets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut data = vec![0u8; 4096];
    data.extend([255, 128, 0]);
    fs::write(root.join("file.bin"), &data).unwrap();
    let first = read_hex_page(root, "file.bin", 0).unwrap();
    assert_eq!(
        (first.size, first.offset, first.bytes.len()),
        (4099, 0, 4096)
    );
    let last = read_hex_page(root, "file.bin", 4096).unwrap();
    assert_eq!((last.offset, last.bytes), (4096, vec![255, 128, 0]));
    fs::write(root.join("file.bin"), []).unwrap();
    let empty = read_hex_page(root, "file.bin", 4096).unwrap();
    assert_eq!((empty.offset, empty.size, empty.bytes.len()), (0, 0, 0));
    assert!(read_hex_page(root, "../file.bin", 0).is_err());
    assert!(read_hex_page(root, ".git/config", 0).is_err());
}

#[test]
fn save_file_only_writes_worktree_and_rejects_stale_or_binary_content() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "script.ts", "const answer = 1;\r\n");
    fs::write(path.join("script.ts"), "const answer = 2;\r\n").unwrap();
    stage(path, &["script.ts".into()], false).unwrap();
    save_worktree_file(
        path,
        "script.ts",
        "const answer = 2;\r\n",
        "const answer = 3;\r\n",
    )
    .unwrap();
    assert_eq!(
        fs::read(path.join("script.ts")).unwrap(),
        b"const answer = 3;\r\n"
    );
    assert_eq!(
        run(path, ["show", ":script.ts"], "index").unwrap().stdout,
        b"const answer = 2;\r\n"
    );
    assert!(save_worktree_file(path, "script.ts", "const answer = 2;\r\n", "stale").is_err());
    fs::write(path.join("icon.ICO"), b"\0\0\x01\0").unwrap();
    assert!(save_worktree_file(path, "icon.ICO", "", "invalid").is_err());
    assert_eq!(read_file_preview(path, "icon.ICO").unwrap(), b"\0\0\x01\0");
    assert!(read_file_preview(path, "script.ts").is_err());
}

#[test]
fn directory_browsing_includes_ignored_files_and_only_new_or_modified_files_compare() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir_all(path.join("src/中文 目录")).unwrap();
    add_commit(path, "src/中文 目录/clean.txt", "base\n");
    add_commit(path, "modified.txt", "head\n");
    add_commit(path, "before.txt", "rename\n");
    add_commit(path, "deleted.txt", "deleted\n");
    fs::write(path.join(".gitignore"), "ignored/\n").unwrap();
    fs::create_dir(path.join("ignored")).unwrap();
    fs::write(path.join("ignored/cache.txt"), "cache\n").unwrap();
    fs::write(path.join("new [1].txt"), "new\n").unwrap();
    fs::write(path.join("staged.txt"), "staged\n").unwrap();
    stage(path, &["staged.txt".into()], false).unwrap();
    fs::write(path.join("modified.txt"), "index\n").unwrap();
    stage(path, &["modified.txt".into()], false).unwrap();
    fs::write(path.join("modified.txt"), "working\n").unwrap();
    run(path, ["mv", "--", "before.txt", "renamed.txt"], "rename").unwrap();
    fs::remove_file(path.join("deleted.txt")).unwrap();
    let entries = directory_entries(path, "").unwrap();
    assert!(!entries
        .iter()
        .any(|entry| entry.name == ".git" || entry.path.contains("cache.txt")));
    assert!(
        entries
            .iter()
            .find(|entry| entry.name == "src")
            .unwrap()
            .expandable
    );
    for file in ["modified.txt", "staged.txt", "new [1].txt"] {
        assert!(
            entries
                .iter()
                .find(|entry| entry.path == file)
                .unwrap()
                .can_compare
        );
    }
    assert!(
        !entries
            .iter()
            .find(|entry| entry.path == "renamed.txt")
            .unwrap()
            .can_compare
    );
    let ignored = &directory_entries(path, "ignored").unwrap()[0];
    assert!(ignored.ignored);
    assert!(!ignored.can_compare);
    let clean = &directory_entries(path, "src/中文 目录").unwrap()[0];
    assert!(clean.tracked && clean.committed && !clean.can_compare);
    assert!(compare_worktree_file(path, "src/中文 目录/clean.txt")
        .unwrap()
        .content
        .is_empty());
    let comparison = compare_worktree_file(path, "modified.txt").unwrap();
    assert!(comparison.content.contains("-head") && comparison.content.contains("+working"));
    assert!(!comparison.content.contains("-index"));
    for file in [
        "src",
        "ignored/cache.txt",
        "renamed.txt",
        "deleted.txt",
        "../outside",
        ".git/config",
    ] {
        assert!(compare_worktree_file(path, file).is_err(), "{file}");
    }
    fs::write(path.join("fresh.txt"), "fresh\n").unwrap();
    assert!(compare_worktree_file(path, "fresh.txt")
        .unwrap()
        .content
        .contains("+fresh"));
    stage(path, &["fresh.txt".into()], false).unwrap();
    commit(path, "fresh", false).unwrap();
    assert!(compare_worktree_file(path, "fresh.txt")
        .unwrap()
        .content
        .is_empty());
}

#[test]
fn single_level_reads_agree_with_a_full_listing_on_index_and_head_boundaries() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir_all(path.join("src [1]/nested")).unwrap();
    add_commit(path, "src [1]/nested/base.txt", "base");
    add_commit(path, "src [1]/removed.txt", "base");
    run(
        path,
        ["rm", "--cached", "--", "src [1]/removed.txt"],
        "untrack",
    )
    .unwrap();
    fs::write(path.join("src [1]/nested/staged.txt"), "new").unwrap();
    stage(path, &["src [1]/nested/staged.txt".into()], false).unwrap();
    fs::write(path.join(".gitignore"), "src*/\n").unwrap();
    fs::write(path.join("src [1]/nested/ignored.txt"), "ignored").unwrap();

    let listing = directory_listing(path).unwrap();
    for directory in ["", "src [1]", "src [1]/nested"] {
        let direct = directory_children(path, directory).unwrap();
        let expected: Vec<_> = listing
            .iter()
            .filter(|entry| {
                entry.path.rsplit_once('/').map_or("", |(parent, _)| parent) == directory
            })
            .collect();
        assert_eq!(
            serde_json::to_value(&direct).unwrap(),
            serde_json::to_value(&expected).unwrap()
        );
    }
    let entry = |name: &str| listing.iter().find(|entry| entry.name == name).unwrap();
    assert!(entry("nested").tracked && entry("nested").committed && !entry("nested").ignored);
    assert!(entry("staged.txt").tracked && !entry("staged.txt").committed);
    assert!(!entry("removed.txt").tracked && entry("removed.txt").committed);
    assert!(entry("ignored.txt").ignored);
}

#[test]
fn repository_reads_operation_markers_from_the_selected_worktree() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "base", "base");
    let linked = tempdir().unwrap();
    let other = linked.path();
    run(
        path,
        ["worktree", "add", "--detach", other.to_str().unwrap()],
        "worktree",
    )
    .unwrap();
    let todo = optional(other, &["rev-parse", "--git-path", "sequencer/todo"]);
    let todo = other.join(todo);
    fs::create_dir_all(todo.parent().unwrap()).unwrap();
    fs::write(todo, "revert abc1234 subject\n").unwrap();
    assert_eq!(
        repository(other).unwrap().operation.as_deref(),
        Some("revert")
    );
    assert!(repository(path).unwrap().operation.is_none());
}

#[test]
fn directory_listing_preloads_nested_and_ignored_entries_with_repository_boundaries() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir_all(path.join("src/deep")).unwrap();
    add_commit(path, "src/deep/tracked.txt", "base\n");
    fs::create_dir_all(path.join("cache/nested")).unwrap();
    fs::write(path.join("cache/nested/item.txt"), "ignored").unwrap();
    fs::write(path.join(".gitignore"), "/cache/\n").unwrap();
    fs::create_dir(path.join("empty")).unwrap();
    fs::create_dir(path.join("embedded")).unwrap();
    fs::write(path.join("embedded/.git"), "gitdir: elsewhere").unwrap();
    fs::write(path.join("embedded/private.txt"), "nested repo").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(path, path.join("link")).unwrap();

    let entries = directory_listing(path).unwrap();
    let entry = |name: &str| entries.iter().find(|entry| entry.path == name).unwrap();
    for name in ["src", "src/deep", "src/deep/tracked.txt"] {
        assert!(entry(name).tracked && entry(name).committed);
    }
    for name in ["cache", "cache/nested", "cache/nested/item.txt"] {
        assert!(entry(name).ignored && !entry(name).can_ignore);
    }
    assert!(entry("empty").expandable);
    assert!(!entry("embedded").expandable);
    assert!(!entries.iter().any(|entry| entry.name == ".git"
        || entry.path.starts_with("embedded/")
        || entry.path.starts_with("link/")));
    assert!(entries.iter().all(|entry| entry.read_error.is_none()));
}

#[test]
fn head_comparison_supports_an_unborn_repository_and_keeps_index_and_disk() {
    let repo = fixture();
    let path = repo.path();
    fs::write(path.join("new.txt"), "index\n").unwrap();
    stage(path, &["new.txt".into()], false).unwrap();
    fs::write(path.join("new.txt"), "working\n").unwrap();
    let before = run(path, ["ls-files", "--stage", "-z"], "index")
        .unwrap()
        .stdout;
    assert!(compare_worktree_file(path, "new.txt")
        .unwrap()
        .content
        .contains("+working"));
    assert_eq!(
        before,
        run(path, ["ls-files", "--stage", "-z"], "index")
            .unwrap()
            .stdout
    );
    assert_eq!(
        fs::read_to_string(path.join("new.txt")).unwrap(),
        "working\n"
    );
    assert!(file_history(path, "new.txt", false, 0)
        .unwrap()
        .commits
        .is_empty());
}

#[test]
fn file_preview_limits_large_utf8_without_misclassifying_a_split_character() {
    let repo = fixture();
    let path = repo.path();
    let mut bytes = vec![b'a'; MAX_DIFF_BYTES - 1];
    bytes.extend_from_slice("中文内容".as_bytes());
    fs::write(path.join("large.txt"), bytes).unwrap();
    let preview = read_worktree_file(path, "large.txt").unwrap();
    assert!(preview.truncated && !preview.binary);
    assert_eq!(preview.content.len(), MAX_DIFF_BYTES - 1);
    assert!(blame_file(path, "large.txt").is_err());
}

#[test]
fn path_history_follows_renames_and_blame_maps_committed_and_local_lines() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "old [1].txt", "one\ntwo\n");
    let initial = head(path);
    run(path, ["mv", "--", "old [1].txt", "中文 [1].txt"], "rename").unwrap();
    commit(path, "rename", false).unwrap();
    add_commit(path, "other.txt", "unrelated\n");
    fs::write(path.join("中文 [1].txt"), "one\nlocal\n").unwrap();
    let page = file_history(path, "中文 [1].txt", false, 0).unwrap();
    assert_eq!(page.commits.len(), 2);
    assert_eq!(page.commits[1].hash, initial);
    assert_eq!(
        file_history(path, "中文 [1].txt", false, 1)
            .unwrap()
            .commits
            .len(),
        1
    );
    let blame = blame_file(path, "中文 [1].txt").unwrap();
    assert_eq!(blame.lines.len(), 2);
    assert_eq!(blame.lines[0].hash, initial);
    assert_eq!(blame.lines[0].author, "RepoNook Test");
    assert_eq!(blame.lines[1].author, "未提交");
    assert_eq!(blame.lines[1].line, 2);
    assert_eq!(blame.lines[1].content, "local");
    assert_eq!(
        read_worktree_file(path, "中文 [1].txt").unwrap().content,
        "one\nlocal\n"
    );
    fs::write(path.join("binary.bin"), [1, 0, 2]).unwrap();
    assert!(read_worktree_file(path, "binary.bin").unwrap().binary);
    assert!(blame_file(path, "binary.bin").is_err());
    assert!(read_worktree_file(path, "../outside").is_err());
}

#[test]
fn ignore_untracks_only_literal_selection_and_preserves_disk_and_other_index_entries() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir(path.join("folder [1]")).unwrap();
    add_commit(path, "folder [1]/tracked.txt", "tracked\n");
    add_commit(path, "keep.txt", "keep\n");
    fs::write(path.join("keep.txt"), "staged keep\n").unwrap();
    stage(path, &["keep.txt".into()], false).unwrap();
    let keep_index = run(
        path,
        ["ls-files", "--stage", "-z", "--", "keep.txt"],
        "index",
    )
    .unwrap()
    .stdout;
    fs::write(path.join("folder [1]/new.txt"), "new\n").unwrap();
    fs::write(path.join(".gitignore"), "# existing\r\n").unwrap();
    let preview = preview_ignore(path, "folder [1]").unwrap();
    assert_eq!(preview.tracked_paths, ["folder [1]/tracked.txt"]);
    ignore_and_untrack(path, &preview).unwrap();
    assert_eq!(
        fs::read_to_string(path.join("folder [1]/tracked.txt")).unwrap(),
        "tracked\n"
    );
    assert_eq!(
        fs::read_to_string(path.join("folder [1]/new.txt")).unwrap(),
        "new\n"
    );
    assert_eq!(
        keep_index,
        run(
            path,
            ["ls-files", "--stage", "-z", "--", "keep.txt"],
            "index"
        )
        .unwrap()
        .stdout
    );
    assert!(run(path, ["ls-files", "--", "folder [1]"], "index")
        .unwrap()
        .stdout
        .is_empty());
    assert!(fs::read_to_string(path.join(".gitignore"))
        .unwrap()
        .contains("/folder\\ \\[1\\]/\r\n"));
    assert!(directory_entries(path, "folder [1]")
        .unwrap()
        .iter()
        .all(|entry| entry.ignored));
    assert!(run(path, ["diff", "--cached", "--name-status"], "diff")
        .unwrap()
        .stdout
        .starts_with(b"D\tfolder [1]/tracked.txt"));
}

#[test]
fn ignore_rejects_stale_previews_and_unsafe_staged_versions_without_editing_ignore() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "file.txt", "head\n");
    let preview = preview_ignore(path, "file.txt").unwrap();
    fs::write(path.join(".gitignore"), "external\n").unwrap();
    assert!(ignore_and_untrack(path, &preview).is_err());
    let preview = preview_ignore(path, "file.txt").unwrap();
    fs::write(path.join("file.txt"), "index\n").unwrap();
    stage(path, &["file.txt".into()], false).unwrap();
    assert!(ignore_and_untrack(path, &preview).is_err());
    fs::write(path.join("file.txt"), "working\n").unwrap();
    let preview = preview_ignore(path, "file.txt").unwrap();
    assert!(ignore_and_untrack(path, &preview).is_err());
    assert_eq!(
        fs::read_to_string(path.join(".gitignore")).unwrap(),
        "external\n"
    );
    assert!(!run(path, ["ls-files", "--", "file.txt"], "index")
        .unwrap()
        .stdout
        .is_empty());
    assert!(preview_ignore(path, ".git/config").is_err());
}

#[test]
fn hunk_actions_separate_changes_across_one_unchanged_line() {
    for operation in [HunkAction::Stage, HunkAction::Discard] {
        for block in 0..2 {
            let folder = fixture();
            let path = folder.path();
            let file = "nearby.txt";
            add_commit(path, file, "a\nb\nmiddle\nc\nd\nbase\n");
            let index = "a\nb\nmiddle\nc\nd\nalready staged\n";
            fs::write(path.join(file), index).unwrap();
            stage(path, &[file.into()], false).unwrap();
            let working = "one\ntwo\nmiddle\nthree\nfour\nalready staged\n";
            fs::write(path.join(file), working).unwrap();
            let current = diff(path, file, false, None).unwrap();
            assert_eq!(
                current
                    .content
                    .lines()
                    .filter(|line| line.starts_with("@@ "))
                    .count(),
                1
            );
            assert_eq!(
                current
                    .patch
                    .as_ref()
                    .unwrap()
                    .lines()
                    .filter(|line| line.starts_with("@@ "))
                    .count(),
                2
            );
            apply_diff_hunk(path, file, &current.content, block, operation).unwrap();
            let first = "one\ntwo\nmiddle\nc\nd\nalready staged\n";
            let second = "a\nb\nmiddle\nthree\nfour\nalready staged\n";
            let (expected_index, expected_worktree) = match operation {
                HunkAction::Stage => (if block == 0 { first } else { second }, working),
                HunkAction::Discard => (index, if block == 0 { second } else { first }),
                _ => unreachable!(),
            };
            assert_eq!(
                run(path, ["show", ":nearby.txt"], "index").unwrap().stdout,
                expected_index.as_bytes()
            );
            assert_eq!(
                fs::read_to_string(path.join(file)).unwrap(),
                expected_worktree
            );
        }
    }
}

#[test]
fn hunk_actions_keep_three_added_lines_together_and_use_correct_delete_offsets() {
    for operation in [HunkAction::Stage, HunkAction::Discard] {
        let folder = fixture();
        let path = folder.path();
        let file = "offsets.txt";
        let base = "anchor\nseparator\nremove1\nremove2\nend\n";
        let working = "anchor\nadd1\nadd2\nadd3\nseparator\nend\n";
        add_commit(path, file, base);
        fs::write(path.join(file), working).unwrap();
        let current = diff(path, file, false, None).unwrap();
        assert_eq!(
            current
                .patch
                .as_ref()
                .unwrap()
                .lines()
                .filter(|line| line.starts_with("@@ "))
                .count(),
            2
        );
        apply_diff_hunk(path, file, &current.content, 1, operation).unwrap();
        let (expected_index, expected_worktree) = match operation {
            HunkAction::Stage => ("anchor\nseparator\nend\n", working),
            HunkAction::Discard => (
                base,
                "anchor\nadd1\nadd2\nadd3\nseparator\nremove1\nremove2\nend\n",
            ),
            _ => unreachable!(),
        };
        assert_eq!(
            run(path, ["show", ":offsets.txt"], "index").unwrap().stdout,
            expected_index.as_bytes()
        );
        assert_eq!(
            fs::read_to_string(path.join(file)).unwrap(),
            expected_worktree
        );
        let remaining = diff(path, file, false, None).unwrap();
        apply_diff_hunk(path, file, &remaining.content, 0, operation).unwrap();
        assert!(diff(path, file, false, None).unwrap().content.is_empty());
    }
}

#[test]
fn hunk_staging_keeps_existing_index_and_other_worktree_hunks() {
    let folder = fixture();
    let path = folder.path();
    let file = "中文 [literal] file.txt";
    let mut lines: Vec<_> = (1..=40).map(|n| format!("line {n}\n")).collect();
    add_commit(path, file, &lines.concat());
    lines[20] = "already staged\n".into();
    fs::write(path.join(file), lines.concat()).unwrap();
    stage(path, &[file.into()], false).unwrap();
    lines[2] = "early change\ninserted line\n".into();
    lines[35] = "late change\n".into();
    let worktree = lines.concat();
    fs::write(path.join(file), &worktree).unwrap();
    run(path, ["config", "diff.noprefix", "true"], "config").unwrap();
    let before = diff(path, file, false, None).unwrap();
    assert_eq!(
        before
            .patch
            .as_ref()
            .unwrap()
            .lines()
            .filter(|line| line.starts_with("@@ "))
            .count(),
        2
    );
    apply_diff_hunk(path, file, &before.content, 1, HunkAction::Stage).unwrap();
    let index = string(&run(path, ["show", &format!(":{file}")], "index").unwrap());
    assert!(index.contains("already staged"));
    assert!(index.contains("late change"));
    assert!(!index.contains("early change"));
    assert!(!index.contains("inserted line"));
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), worktree);
    let remaining = diff(path, file, false, None).unwrap();
    assert!(remaining.content.contains("+early change"));
    assert!(remaining.content.contains("\n late change\n"));
    assert!(remaining.content.contains("-line 3"));
    let staged = diff(path, file, true, None).unwrap();
    assert!(staged.content.contains("\n-line 36\n"));
    assert!(staged.content.contains("+late change"));
    assert!(!staged.content.contains("+early change"));
    let flags = status(path)
        .unwrap()
        .into_iter()
        .find(|entry| entry.path == file)
        .unwrap();
    assert!(flags.staged && flags.unstaged);
    assert!(apply_diff_hunk(path, file, &before.content, 0, HunkAction::Stage).is_err());
    apply_diff_hunk(path, file, &remaining.content, 0, HunkAction::Stage).unwrap();
    assert!(diff(path, file, false, None).unwrap().content.is_empty());
}

#[test]
fn hunk_unstage_leaves_worktree_and_other_index_hunks_intact() {
    let folder = fixture();
    let path = folder.path();
    let base: String = (0..40).map(|i| format!("line {i}\n")).collect();
    add_commit(path, "file", &base);
    let first = base.replace("line 3\n", "first\n");
    let both = first.replace("line 30\n", "second\n");
    fs::write(path.join("file"), &both).unwrap();
    stage(path, &["file".into()], false).unwrap();
    let diff = diff(path, "file", true, None).unwrap();
    apply_diff_hunk(path, "file", &diff.content, 1, HunkAction::Unstage).unwrap();
    assert_eq!(
        run(path, ["show", ":file"], "index").unwrap().stdout,
        first.as_bytes()
    );
    assert_eq!(fs::read_to_string(path.join("file")).unwrap(), both);
}

#[test]
fn hunk_staging_handles_crlf_missing_final_newline_new_files_and_deletion() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "tracked.txt", "before\nlast");
    fs::write(path.join("tracked.txt"), "after\nlast").unwrap();
    let current = diff(path, "tracked.txt", false, None).unwrap();
    apply_diff_hunk(path, "tracked.txt", &current.content, 0, HunkAction::Stage).unwrap();
    assert_eq!(
        run(path, ["show", ":tracked.txt"], "index").unwrap().stdout,
        b"after\nlast"
    );
    run(path, ["config", "core.autocrlf", "true"], "config").unwrap();
    fs::write(path.join("new [x].txt"), "中文\r\nlast").unwrap();
    let current = diff(path, "new [x].txt", false, None).unwrap();
    apply_diff_hunk(path, "new [x].txt", &current.content, 0, HunkAction::Stage).unwrap();
    assert_eq!(
        run(path, ["show", ":new [x].txt"], "index").unwrap().stdout,
        "中文\nlast".as_bytes()
    );
    fs::remove_file(path.join("tracked.txt")).unwrap();
    let current = diff(path, "tracked.txt", false, None).unwrap();
    apply_diff_hunk(path, "tracked.txt", &current.content, 0, HunkAction::Stage).unwrap();
    assert!(run(path, ["ls-files", "--", "tracked.txt"], "index")
        .unwrap()
        .stdout
        .is_empty());
}

#[test]
fn hunk_staging_rejects_stale_invalid_and_binary_selections_without_writes() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "file.txt", "base\n");
    fs::write(path.join("file.txt"), "one\n").unwrap();
    let before = diff(path, "file.txt", false, None).unwrap();
    fs::write(path.join("file.txt"), "two\n").unwrap();
    assert!(apply_diff_hunk(path, "file.txt", &before.content, 0, HunkAction::Stage).is_err());
    let current = diff(path, "file.txt", false, None).unwrap();
    assert!(apply_diff_hunk(path, "file.txt", &current.content, 100, HunkAction::Stage).is_err());
    fs::write(path.join("binary.bin"), [0, 1, 2]).unwrap();
    let binary = diff(path, "binary.bin", false, None).unwrap();
    assert!(apply_diff_hunk(path, "binary.bin", &binary.content, 0, HunkAction::Stage).is_err());
    assert!(apply_diff_hunk(path, "../outside.txt", "", 0, HunkAction::Stage).is_err());
    assert_eq!(
        string(&run(path, ["show", ":file.txt"], "index").unwrap()),
        "base"
    );
    assert!(diff(path, "file.txt", true, None)
        .unwrap()
        .content
        .is_empty());
}

#[test]
fn batch_discard_restores_index_and_deletes_only_selected_untracked_files() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "tracked [x].txt", "base\n");
    fs::write(path.join("tracked [x].txt"), "staged\n").unwrap();
    stage(path, &["tracked [x].txt".into()], false).unwrap();
    fs::write(path.join("tracked [x].txt"), "unstaged\n").unwrap();
    fs::write(path.join("new [x].txt"), "remove\n").unwrap();
    fs::write(path.join("new x.txt"), "keep\n").unwrap();
    let preview = preview_discard(path, &["tracked [x].txt".into(), "new [x].txt".into()]).unwrap();
    discard_files(path, &preview).unwrap();
    assert_eq!(
        fs::read_to_string(path.join("tracked [x].txt")).unwrap(),
        "staged\n"
    );
    assert!(!path.join("new [x].txt").exists());
    assert_eq!(
        fs::read_to_string(path.join("new x.txt")).unwrap(),
        "keep\n"
    );
    assert_eq!(
        string(&run(path, ["show", ":tracked [x].txt"], "index").unwrap()),
        "staged"
    );
    fs::remove_file(path.join("tracked [x].txt")).unwrap();
    let preview = preview_discard(path, &["tracked [x].txt".into()]).unwrap();
    discard_files(path, &preview).unwrap();
    assert_eq!(
        fs::read_to_string(path.join("tracked [x].txt")).unwrap(),
        "staged\n"
    );
}

#[test]
fn discard_accepts_a_directory_worth_of_paths_past_the_windows_command_line_limit() {
    let repo = fixture();
    let path = repo.path();
    fs::create_dir_all(path.join("bulk/deep")).unwrap();
    let prefix = "a".repeat(80);
    let paths: Vec<_> = (0..360)
        .map(|n| format!("bulk/deep/{prefix}-{n}.txt"))
        .collect();
    assert!(paths.iter().map(String::len).sum::<usize>() > 32767);
    for file in &paths {
        fs::write(path.join(file), "original").unwrap();
    }
    stage(path, &paths, false).unwrap();
    for file in &paths {
        fs::remove_file(path.join(file)).unwrap();
    }
    let preview = preview_discard(path, &paths).unwrap();
    discard_files(path, &preview).unwrap();
    assert!(paths
        .iter()
        .all(|file| fs::read_to_string(path.join(file)).unwrap() == "original"));
}

#[test]
fn batch_discard_rechecks_all_files_and_index_before_mutating_any_file() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "tracked.txt", "base\n");
    fs::write(path.join("tracked.txt"), "working\n").unwrap();
    fs::write(path.join("new.txt"), "first\n").unwrap();
    let preview = preview_discard(path, &["tracked.txt".into(), "new.txt".into()]).unwrap();
    fs::write(path.join("new.txt"), "external edit\n").unwrap();
    assert!(discard_files(path, &preview).is_err());
    assert_eq!(
        fs::read_to_string(path.join("tracked.txt")).unwrap(),
        "working\n"
    );
    assert!(path.join("new.txt").exists());
    let preview = preview_discard(path, &["tracked.txt".into()]).unwrap();
    stage(path, &["tracked.txt".into()], false).unwrap();
    fs::write(path.join("tracked.txt"), "working again\n").unwrap();
    assert!(discard_files(path, &preview).is_err());
    assert_eq!(
        fs::read_to_string(path.join("tracked.txt")).unwrap(),
        "working again\n"
    );
    assert!(preview_discard(path, &[".git/config".into()]).is_err());
    assert!(preview_discard(path, &["../outside.txt".into()]).is_err());
}

#[test]
fn stash_lists_and_mutations_belong_to_the_selected_repository() {
    let first = fixture();
    let second = fixture();
    add_commit(first.path(), "file.txt", "first\n");
    add_commit(second.path(), "file.txt", "second\n");
    fs::write(first.path().join("file.txt"), "first stash\n").unwrap();
    op(
        first.path(),
        GitOperation::StashCreate {
            message: "first only".into(),
            include_untracked: true,
        },
    );
    let hash = stashes(first.path()).unwrap()[0].hash.clone();
    assert!(stashes(second.path()).unwrap().is_empty());
    assert!(stash_diff(second.path(), &hash).is_err());
    assert!(execute_operation(
        second.path(),
        GitOperation::StashDrop { hash: hash.clone() }
    )
    .is_err());
    assert_eq!(stashes(first.path()).unwrap()[0].hash, hash);
}

fn remote_input(name: &str, url: &Path, push_url: Option<&Path>) -> RemoteInput {
    RemoteInput {
        original_name: None,
        name: name.into(),
        url: display_path(url),
        push_url: push_url.map(display_path).unwrap_or_default(),
    }
}

#[test]
fn remote_management_preserves_order_renames_and_rejects_invalid_edits() {
    assert_eq!(
        redact_url("https://alice:synthetic@example.invalid/team@repo.git"),
        "https://***@example.invalid/team@repo.git"
    );
    assert_eq!(
        redact_url("https://example.invalid/team@repo.git"),
        "https://example.invalid/team@repo.git"
    );
    assert_eq!(
        redact_url("ssh://git@example.invalid/repo.git"),
        "ssh://git@example.invalid/repo.git"
    );
    let source = fixture();
    let first = tempdir().unwrap();
    let second = tempdir().unwrap();
    let path = source.path();
    save_remote(path, remote_input("z-first", first.path(), None)).unwrap();
    save_remote(path, remote_input("origin", second.path(), None)).unwrap();
    assert_eq!(
        remotes(path)
            .unwrap()
            .iter()
            .map(|item| item.name.as_str())
            .collect::<Vec<_>>(),
        ["z-first", "origin"]
    );
    let list = remotes(path).unwrap();
    assert_eq!(list[0].url, list[0].push_url);
    let mut edit = remote_input("renamed", first.path(), Some(second.path()));
    edit.original_name = Some("z-first".into());
    save_remote(path, edit).unwrap();
    let list = repository(path).unwrap().remotes;
    assert_eq!(list[0].name, "renamed");
    assert_eq!(list[0].url, display_path(first.path()));
    assert_eq!(list[0].push_url, display_path(second.path()));
    let config = fs::read(path.join(".git/config")).unwrap();
    for (name, url) in [
        ("--bad", "https://example.invalid/repo.git"),
        ("bad name", "x"),
        ("new", "ext::bad"),
        ("new", "https://alice:token@example.invalid/repo.git"),
        ("origin", "local-path"),
    ] {
        assert!(save_remote(
            path,
            RemoteInput {
                original_name: None,
                name: name.into(),
                url: url.into(),
                push_url: String::new()
            }
        )
        .is_err());
        assert_eq!(fs::read(path.join(".git/config")).unwrap(), config);
    }
    remove_remote(path, "renamed").unwrap();
    assert_eq!(remotes(path).unwrap()[0].name, "origin");
    remove_remote(path, "origin").unwrap();
    assert!(remotes(path).unwrap().is_empty());
}

#[test]
fn selected_push_uses_first_remote_and_separate_push_address_and_keeps_existing_upstream() {
    let source = fixture();
    let fetch = tempdir().unwrap();
    let push = tempdir().unwrap();
    let other = tempdir().unwrap();
    for directory in [&fetch, &push, &other] {
        run(
            directory.path(),
            ["init", "--bare", "-b", "main"],
            "init bare",
        )
        .unwrap();
    }
    let path = source.path();
    add_commit(path, "中文 [文件].txt", "one");
    save_remote(
        path,
        remote_input("z-first", fetch.path(), Some(push.path())),
    )
    .unwrap();
    save_remote(path, remote_input("origin", other.path(), None)).unwrap();
    sync(path, "push").unwrap();
    let initial = optional(path, &["rev-parse", "HEAD"]);
    assert_eq!(
        optional(push.path(), &["rev-parse", "refs/heads/main"]),
        initial
    );
    assert!(optional(fetch.path(), &["show-ref"]).is_empty());
    assert!(optional(other.path(), &["show-ref"]).is_empty());
    assert_eq!(optional(path, &["config", "branch.main.remote"]), "z-first");
    run(
        path,
        ["update-ref", "-d", "refs/remotes/z-first/main"],
        "drop local upstream ref",
    )
    .unwrap();
    assert!(optional(path, &["rev-parse", "--abbrev-ref", "@{upstream}"]).is_empty());
    sync_to(path, "push", Some("origin"), None).unwrap();
    assert_eq!(
        optional(other.path(), &["rev-parse", "refs/heads/main"]),
        initial
    );
    assert_eq!(optional(path, &["config", "branch.main.remote"]), "z-first");
    assert_eq!(
        optional(path, &["config", "branch.main.merge"]),
        "refs/heads/main"
    );
    add_commit(path, "中文 [文件].txt", "two");
    sync(path, "push").unwrap();
    assert_eq!(
        optional(other.path(), &["rev-parse", "refs/heads/main"]),
        initial
    );
    assert_eq!(
        optional(push.path(), &["rev-parse", "refs/heads/main"]),
        optional(path, &["rev-parse", "HEAD"])
    );
    assert!(sync_to(path, "push", Some("deleted"), None).is_err());
    remove_remote(path, "z-first").unwrap();
    sync(path, "push").unwrap();
    assert_eq!(
        optional(other.path(), &["rev-parse", "refs/heads/main"]),
        optional(path, &["rev-parse", "HEAD"])
    );
}

#[test]
fn branch_menu_sync_targets_only_the_selected_branch_and_its_upstream() {
    let remote = fixture();
    add_commit(remote.path(), "readme.txt", "base\n");
    let base = head(remote.path());
    branch_action(remote.path(), "feature/shared", "create", false).unwrap();
    run(remote.path(), ["branch", "feature/other"], "branch").unwrap();

    let local = fixture();
    let path = local.path();
    save_remote(path, remote_input("origin", remote.path(), None)).unwrap();
    sync(path, "fetch").unwrap();
    run(
        path,
        ["switch", "--track", "-C", "main", "origin/main"],
        "switch",
    )
    .unwrap();
    run(
        path,
        ["branch", "--track", "local/topic", "origin/feature/shared"],
        "track",
    )
    .unwrap();
    let before = fs::read(path.join(".git/FETCH_HEAD")).unwrap();
    add_commit(remote.path(), "upstream.txt", "incoming\n");
    let incoming = head(remote.path());
    run(
        remote.path(),
        ["branch", "-f", "feature/other", &incoming],
        "branch",
    )
    .unwrap();

    sync_branch(path, "fetch", None, "local/topic", None).unwrap();
    assert_eq!(
        resolve_commit(path, "refs/remotes/origin/feature/shared").unwrap(),
        incoming
    );
    assert_eq!(
        resolve_commit(path, "refs/remotes/origin/feature/other").unwrap(),
        base
    );
    assert_eq!(
        resolve_commit(path, "refs/heads/local/topic").unwrap(),
        base
    );
    assert_eq!(fs::read(path.join(".git/FETCH_HEAD")).unwrap(), before);

    sync_branch(path, "pull", None, "local/topic", None).unwrap();
    assert_eq!(
        resolve_commit(path, "refs/heads/local/topic").unwrap(),
        incoming
    );
    assert_eq!(head(path), base);
    assert!(!path.join("upstream.txt").exists());
    let linked = tempdir().unwrap();
    run(
        path,
        [
            "worktree",
            "add",
            linked.path().to_str().unwrap(),
            "local/topic",
        ],
        "worktree",
    )
    .unwrap();
    assert!(sync_branch(path, "pull", None, "local/topic", None)
        .unwrap_err()
        .message
        .contains("其他工作树"));
    run(
        path,
        ["worktree", "remove", linked.path().to_str().unwrap()],
        "worktree",
    )
    .unwrap();

    add_commit(path, "local.txt", "local\n");
    let local_head = head(path);
    run(path, ["branch", "local/publish", &incoming], "branch").unwrap();
    sync_branch(path, "push", Some("origin"), "local/publish", None).unwrap();
    assert_eq!(
        resolve_commit(remote.path(), "refs/heads/local/publish").unwrap(),
        incoming
    );
    assert_eq!(
        resolve_commit(remote.path(), "refs/heads/main").unwrap(),
        base
    );
    assert_eq!(head(path), local_head);
    assert_eq!(
        optional(path, &["config", "branch.local/publish.merge"]),
        "refs/heads/local/publish"
    );

    run(path, ["branch", "-f", "local/topic", &local_head], "branch").unwrap();
    assert!(sync_branch(path, "pull", None, "local/topic", None)
        .unwrap_err()
        .message
        .contains("无法快进"));
    assert_eq!(
        resolve_commit(path, "refs/heads/local/topic").unwrap(),
        local_head
    );
    assert!(sync_branch(path, "push", Some("origin"), "local", None).is_err());
    branch_action(path, "local/topic", "switch", false).unwrap();
    run(path, ["reset", "--hard", &base], "reset").unwrap();
    sync_branch(path, "pull", None, "local/topic", None).unwrap();
    assert_eq!(head(path), incoming);
    assert_eq!(
        fs::read_to_string(path.join("upstream.txt")).unwrap(),
        "incoming\n"
    );
    assert_eq!(resolve_commit(path, "refs/heads/main").unwrap(), local_head);
}

#[test]
fn selected_push_runs_hooks_and_refuses_multiple_push_urls() {
    let source = fixture();
    let target = tempdir().unwrap();
    let extra = tempdir().unwrap();
    run(target.path(), ["init", "--bare", "-b", "main"], "init").unwrap();
    let path = source.path();
    add_commit(path, "one.txt", "one");
    save_remote(path, remote_input("local", target.path(), None)).unwrap();
    fs::write(
        path.join(".git/hooks/pre-push"),
        "#!/bin/sh\necho reponook-push-hook-rejected >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            path.join(".git/hooks/pre-push"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    assert!(sync(path, "push")
        .unwrap_err()
        .details
        .contains("reponook-push-hook-rejected"));
    assert!(optional(target.path(), &["show-ref"]).is_empty());
    run(
        path,
        [
            "config",
            "--add",
            "remote.local.pushurl",
            &display_path(target.path()),
        ],
        "add",
    )
    .unwrap();
    run(
        path,
        [
            "config",
            "--add",
            "remote.local.pushurl",
            &display_path(extra.path()),
        ],
        "add",
    )
    .unwrap();
    assert!(sync(path, "push").unwrap_err().message.contains("多个地址"));
}

#[cfg(windows)]
#[test]
fn credentials_are_shared_only_by_the_same_repository_and_url_and_cleaned_on_remote_edit() {
    let source = fixture();
    let path = source.path();
    let url = "https://example.invalid/reponook-vault-test.git";
    for name in ["one", "two"] {
        save_remote(
            path,
            RemoteInput {
                original_name: None,
                name: name.into(),
                url: url.into(),
                push_url: String::new(),
            },
        )
        .unwrap();
    }
    save_credential(
        path,
        "one",
        false,
        "alice@example.invalid".into(),
        "synthetic-test-only".into(),
    )
    .unwrap();
    let result = std::panic::catch_unwind(|| {
        assert!(remote_credential(path, "one", true).unwrap().saved);
        assert!(remote_credential(path, "two", false).unwrap().saved);
        assert!(!fs::read_to_string(path.join(".git/config"))
            .unwrap()
            .contains("synthetic-test-only"));
        remove_remote(path, "one").unwrap();
        assert!(remote_credential(path, "two", true).unwrap().saved);
        save_remote(
            path,
            RemoteInput {
                original_name: Some("two".into()),
                name: "two".into(),
                url: "https://example.invalid/changed.git".into(),
                push_url: String::new(),
            },
        )
        .unwrap();
        assert!(!remote_credential(path, "two", false).unwrap().saved);
        assert!(
            !crate::credentials::info(&lock_root(path).unwrap(), url)
                .unwrap()
                .saved
        );
    });
    crate::credentials::remove(&lock_root(path).unwrap(), url).unwrap();
    result.unwrap();
}

#[test]
fn file_changes_and_commit_all_exclude_untracked_directory_records() {
    let repo = fixture();
    let path = repo.path();
    add_commit(path, "tracked.txt", "base\n");
    let directory = "Program/PublishModules";
    let nested = path.join(directory);
    fs::create_dir_all(&nested).unwrap();
    run(&nested, ["init"], "init embedded repo").unwrap();
    assert!(changes::status(path)
        .unwrap()
        .iter()
        .any(|entry| entry.untracked && entry.path == "Program/PublishModules/"));
    assert!(repository(path).unwrap().files.is_empty());
    assert!(changed_files(path).unwrap().is_empty());

    fs::write(path.join("tracked.txt"), "modified\n").unwrap();
    fs::write(path.join("Program/new.txt"), "new\n").unwrap();
    let files = changed_files(path).unwrap();
    assert_eq!(files.len(), 2);
    assert!(files
        .iter()
        .any(|entry| entry.path == "tracked.txt" && entry.unstaged));
    assert!(files
        .iter()
        .any(|entry| entry.path == "Program/new.txt" && entry.untracked));
    let paths: Vec<_> = files.into_iter().map(|entry| entry.path).collect();
    commit_with_worktree(path, "commit visible files", false, Some(&paths)).unwrap();
    assert_eq!(
        optional(path, &["ls-tree", "-r", "--name-only", "HEAD"]),
        "Program/new.txt\ntracked.txt"
    );
    assert!(changed_files(path).unwrap().is_empty());
}

#[test]
fn porcelain_preserves_spaces_newlines_and_rename_paths() {
    let files = parse_status(" M 中文 space.txt\0R  new name.txt\0old name.txt\0?? line\nbreak.txt\0MM both.txt\0UU conflict.txt\0".as_bytes()).unwrap();
    assert_eq!(files[0].path, "中文 space.txt");
    assert!(files[0].unstaged);
    assert_eq!(files[1].original_path.as_deref(), Some("old name.txt"));
    assert!(files[1].staged);
    assert_eq!(files[2].path, "line\nbreak.txt");
    assert!(files[2].untracked);
    assert!(files[3].staged && files[3].unstaged);
    assert!(files[4].conflicted && !files[4].staged);
}

#[test]
fn clipboard_paths_require_the_entire_selection_and_keep_native_paths_in_order() {
    let repo = tempdir().unwrap();
    let root = fs::canonicalize(repo.path()).unwrap();
    let folder = root.join("空 目录");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(root.join("src")).unwrap();
    let file = root.join("src").join("你好 #1%.txt");
    fs::write(&file, "text").unwrap();
    let selected = ["src/你好 #1%.txt".into(), "空 目录".into()];
    assert_eq!(
        clipboard_paths(&root, &selected).unwrap(),
        [display_path(&file), display_path(&folder)]
    );
    fs::remove_dir(&folder).unwrap();
    assert!(clipboard_paths(&root, &selected).is_err());
    assert!(clipboard_paths(&root, &[]).is_err());
    for invalid in ["..", "../file", ".git", ".git/config", ""] {
        assert!(clipboard_paths(&root, &[invalid.into()]).is_err());
    }
    assert!(clipboard_paths(&root, &[display_path(&file)]).is_err());
}

#[test]
fn invalid_or_external_paths_are_rejected() {
    for path in ["", "../secret", ".git/config", "a/../../secret"] {
        assert!(validate_file(path).is_err(), "{path}");
    }
    for hash in ["HEAD", "--help", "aa;bb", "abc"] {
        assert!(validate_hash(hash).is_err());
    }
    assert!(validate_file("中文 空格.txt").is_ok());
}

#[test]
fn empty_repository_stages_and_unstages_without_head() {
    let folder = fixture();
    let path = folder.path();
    let snapshot = repository(path).unwrap();
    assert!(!snapshot.has_head);
    assert_eq!(snapshot.branch, "main");
    assert!(history(path, 0).unwrap().commits.is_empty());
    fs::write(path.join("新文件 space.txt"), "hello\n").unwrap();
    stage(path, &["新文件 space.txt".to_owned()], false).unwrap();
    assert!(repository(path).unwrap().files[0].staged);
    stage(path, &["新文件 space.txt".to_owned()], true).unwrap();
    assert!(repository(path).unwrap().files[0].untracked);
    assert!(path.join("新文件 space.txt").exists());
}

#[test]
fn large_binary_staging_preserves_literal_paths_and_normal_text_conversion() {
    let repo = fixture();
    let path = repo.path();
    run(path, ["config", "core.autocrlf", "true"], "config").unwrap();
    let name = "large [1].bin";
    let mut binary = fs::File::create(path.join(name)).unwrap();
    binary.write_all(b"bin\0\r\n").unwrap();
    binary.set_len(staging::LARGE_FILE).unwrap();
    drop(binary);
    fs::write(path.join("large 1.bin"), "unselected").unwrap();
    fs::write(path.join("note.txt"), "text\r\n").unwrap();
    let expected = optional(path, &["hash-object", "--no-filters", "--", name]);
    assert!(!expected.is_empty());
    let files = [name.to_owned(), "note.txt".into()];
    stage_task(path, &files, false, Some(&GitTask::default())).unwrap();
    assert_eq!(
        optional(path, &["rev-parse", &format!(":0:{name}")]),
        expected
    );
    assert_eq!(
        run(path, ["show", ":note.txt"], "text").unwrap().stdout,
        b"text\n"
    );
    assert_eq!(optional(path, &["ls-files"]), "large [1].bin\nnote.txt");
    assert_eq!(optional(path, &["config", "core.autocrlf"]), "true");
    assert!(!path.join(".git/index.lock").exists());
    stage(path, &files, true).unwrap();
    assert!(optional(path, &["ls-files"]).is_empty());
}

#[test]
fn large_file_filter_failure_leaves_existing_index_and_mixed_selection_intact() {
    let repo = fixture();
    let path = repo.path();
    fs::write(path.join("existing"), "staged").unwrap();
    stage(path, &["existing".into()], false).unwrap();
    let before = fs::read(path.join(".git/index")).unwrap();
    fs::write(path.join("existing"), "working copy").unwrap();
    fs::write(path.join("new"), "new").unwrap();
    fs::write(path.join(".gitattributes"), "*.dat filter=lfs -text\n").unwrap();
    // Simulate a failing filter without requiring git-lfs on test hosts.
    run(
        path,
        ["config", "filter.lfs.process", "echo lfs-failure >&2; exit 1"],
        "config",
    )
    .unwrap();
    fs::File::create(path.join("large.dat"))
        .unwrap()
        .set_len(staging::LARGE_FILE)
        .unwrap();
    let err = stage(
        path,
        &["new".into(), "existing".into(), "large.dat".into()],
        false,
    )
    .unwrap_err();
    assert!(err.details.contains("lfs-failure"), "{err:?}");
    assert_eq!(fs::read(path.join(".git/index")).unwrap(), before);
    assert!(!path.join(".git/index.lock").exists());
    assert_eq!(
        fs::read_to_string(path.join("existing")).unwrap(),
        "working copy"
    );
}

#[test]
fn cancelling_large_file_add_does_not_publish_a_partially_staged_batch() {
    use std::{
        thread,
        time::{Duration, Instant},
    };
    let repo = fixture();
    let path = repo.path();
    fs::write(path.join(".gitattributes"), "*.dat filter=slow\n").unwrap();
    run(
        path,
        [
            "config",
            "filter.slow.clean",
            "echo started > .git/started && sleep 30 && cat",
        ],
        "config",
    )
    .unwrap();
    fs::write(path.join("small"), "small").unwrap();
    fs::File::create(path.join("large.dat"))
        .unwrap()
        .set_len(staging::LARGE_FILE)
        .unwrap();
    let tasks = GitTasks::default();
    let task = tasks.begin(Some("stage".into()), None).unwrap();
    thread::scope(|scope| {
        let job = scope.spawn(|| {
            stage_task(
                path,
                &["small".into(), "large.dat".into()],
                false,
                Some(&task),
            )
        });
        let started = Instant::now();
        while !path.join(".git/started").exists() {
            assert!(!job.is_finished() && started.elapsed() < Duration::from_secs(15));
            thread::sleep(Duration::from_millis(20));
        }
        tasks.cancel("stage").unwrap();
        assert!(job.join().unwrap().unwrap_err().message.contains("取消"));
    });
    assert!(!path.join(".git/index").exists());
    assert!(!path.join(".git/index.lock").exists());
    assert_eq!(
        fs::metadata(path.join("large.dat")).unwrap().len(),
        staging::LARGE_FILE
    );
}

#[test]
fn commit_diff_and_history_use_real_git() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "中文 space.txt", "first\n");
    fs::write(path.join("中文 space.txt"), "first\nsecond\n").unwrap();
    let working = diff(path, "中文 space.txt", false, None).unwrap();
    assert!(working.content.contains("+second"));
    stage(path, &["中文 space.txt".to_owned()], false).unwrap();
    assert!(diff(path, "中文 space.txt", true, None)
        .unwrap()
        .content
        .contains("+second"));
    commit(path, "feat: 中文提交 with separator \u{1e}", false).unwrap();
    let snapshot = repository(path).unwrap();
    assert!(snapshot.files.is_empty());
    let page = history(path, 0).unwrap();
    assert_eq!(page.commits.len(), 2);
    assert!(page.commits[0].subject.contains("中文提交"));
    let hash = &page.commits[0].hash;
    assert_eq!(commit_files(path, hash).unwrap()[0].path, "中文 space.txt");
    assert!(diff(path, "中文 space.txt", false, Some(hash))
        .unwrap()
        .content
        .contains("+second"));
}

#[test]
fn literal_pathspec_does_not_stage_other_files() {
    let folder = fixture();
    let path = folder.path();
    fs::write(path.join("[test].txt"), "selected").unwrap();
    fs::write(path.join("t.txt"), "other").unwrap();
    stage(path, &["[test].txt".to_owned()], false).unwrap();
    let snapshot = repository(path).unwrap();
    assert!(
        snapshot
            .files
            .iter()
            .find(|file| file.path == "[test].txt")
            .unwrap()
            .staged
    );
    assert!(
        snapshot
            .files
            .iter()
            .find(|file| file.path == "t.txt")
            .unwrap()
            .untracked
    );
}

#[test]
fn untracked_binary_is_not_rendered_as_text() {
    let folder = fixture();
    fs::write(folder.path().join("binary.bin"), [1, 0, 2, 3]).unwrap();
    assert!(
        diff(folder.path(), "binary.bin", false, None)
            .unwrap()
            .binary
    );
}

#[test]
fn new_branch_switch_and_safe_delete() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "readme.txt", "base\n");
    branch_action(path, "feature/test", "create", false).unwrap();
    assert_eq!(repository(path).unwrap().branch, "feature/test");
    add_commit(path, "feature.txt", "unmerged\n");
    branch_action(path, "main", "switch", false).unwrap();
    assert!(branch_action(path, "feature/test", "delete", false).is_err());
    assert!(branch_action(path, "--force", "create", false).is_err());
}

#[test]
fn confirmed_branch_deletion_checks_merge_status_tip_and_worktree_use() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "readme.txt", "base\n");
    run(path, ["branch", "merged"], "branch").unwrap();
    let merged = preview_branch_deletion(path, "merged").unwrap();
    assert!(merged.merged);
    op(
        path,
        GitOperation::DeleteLocalBranch {
            name: "merged".into(),
            expected_tip: merged.tip,
            allow_unmerged: false,
        },
    );
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "topic.txt", "unmerged\n");
    branch_action(path, "main", "switch", false).unwrap();
    let preview = preview_branch_deletion(path, "topic").unwrap();
    assert!(!preview.merged);
    let delete = |tip: &str, allow_unmerged| GitOperation::DeleteLocalBranch {
        name: "topic".into(),
        expected_tip: tip.into(),
        allow_unmerged,
    };
    assert!(execute_operation(path, delete(&preview.tip, false)).is_err());
    assert!(execute_operation(path, delete(&head(path), true)).is_err());
    let worktree = tempdir().unwrap();
    run(
        path,
        [
            OsStr::new("worktree"),
            OsStr::new("add"),
            worktree.path().as_os_str(),
            OsStr::new("topic"),
        ],
        "worktree",
    )
    .unwrap();
    assert!(repository(path)
        .unwrap()
        .branches
        .iter()
        .any(|branch| branch.name == "topic" && branch.checked_out && !branch.current));
    assert!(execute_operation(path, delete(&preview.tip, true)).is_err());
    run(
        path,
        [
            OsStr::new("worktree"),
            OsStr::new("remove"),
            worktree.path().as_os_str(),
        ],
        "worktree",
    )
    .unwrap();
    op(path, delete(&preview.tip, true));
    assert!(preview_branch_deletion(path, "topic").is_err());
    assert_eq!(repository(path).unwrap().branch, "main");
}

#[test]
fn detached_head_is_reported() {
    let folder = fixture();
    add_commit(folder.path(), "readme.txt", "base\n");
    run(folder.path(), ["checkout", "--detach", "HEAD"], "detach").unwrap();
    let snapshot = repository(folder.path()).unwrap();
    assert!(snapshot.detached);
    assert!(snapshot.branch.starts_with("HEAD @ "));
}

#[test]
fn local_clone_fetch_pull_and_first_push() {
    let origin = tempdir().unwrap();
    let bare = origin.path().join("remote.git");
    checked(
        raw(
            None,
            [OsStr::new("init"), OsStr::new("--bare"), bare.as_os_str()],
        )
        .unwrap(),
        "init",
    )
    .unwrap();
    let source = fixture();
    add_commit(source.path(), "readme.txt", "base\n");
    run(
        source.path(),
        [
            OsStr::new("remote"),
            OsStr::new("add"),
            OsStr::new("origin"),
            bare.as_os_str(),
        ],
        "remote",
    )
    .unwrap();
    sync(source.path(), "push").unwrap();
    run(&bare, ["symbolic-ref", "HEAD", "refs/heads/main"], "head").unwrap();
    let target = origin.path().join("克隆 space");
    clone_repository(bare.to_str().unwrap(), target.to_str().unwrap(), None).unwrap();
    add_commit(source.path(), "another.txt", "new\n");
    sync(source.path(), "push").unwrap();
    sync(&target, "fetch").unwrap();
    assert_eq!(repository(&target).unwrap().behind, 1);
    sync(&target, "pull").unwrap();
    assert!(target.join("another.txt").exists());
}

fn fetch_fixture() -> (TempDir, TempDir) {
    let source = fixture();
    add_commit(source.path(), "readme.txt", "base\n");
    run(source.path(), ["branch", "temp/huyu/bijieHis"], "branch").unwrap();
    let target = tempdir().unwrap();
    clone_repository(
        source.path().to_str().unwrap(),
        target.path().to_str().unwrap(),
        None,
    )
    .unwrap();
    (source, target)
}

fn assert_active_ref_lock(details: &str) {
    // Git 2.52 reports a failed ref transaction differently from older versions.
    assert!(
        details.contains("cannot lock ref 'refs/remotes/origin/main'")
            || details
                .contains("fetching ref refs/remotes/origin/main failed: reference already exists"),
        "{details}"
    );
}

fn lock_reference(path: &Path, reference: &str) -> PathBuf {
    let lock = lock_root(path).unwrap().join(format!("{reference}.lock"));
    fs::create_dir_all(lock.parent().unwrap()).unwrap();
    fs::write(&lock, b"synthetic lock; do not delete\n").unwrap();
    lock
}

#[test]
fn fetch_recovers_from_stale_ref_locks_and_updates_all_remotes() {
    let (source, target) = fetch_fixture();
    let other = fixture();
    add_commit(other.path(), "other.txt", "before\n");
    let path = target.path();
    save_remote(path, remote_input("backup", other.path(), None)).unwrap();
    sync(path, "fetch").unwrap();
    run(path, ["config", "fetch.prune", "true"], "config").unwrap();
    run(path, ["config", "remote.origin.prune", "true"], "config").unwrap();
    let config = fs::read(path.join(".git/config")).unwrap();
    let before = optional(path, &["rev-parse", "HEAD"]);
    let stale = "refs/remotes/origin/temp/huyu/bijieHis";
    let lock = lock_reference(path, stale);
    run(
        source.path(),
        ["branch", "-D", "temp/huyu/bijieHis"],
        "delete stale branch",
    )
    .unwrap();
    add_commit(source.path(), "new.txt", "new remote content\n");
    add_commit(other.path(), "other.txt", "after\n");

    let result = sync(path, "fetch").unwrap();
    assert_eq!(result.message, "获取远程更新完成，部分失效引用未清理");
    assert!(result.stderr.contains("警告：远程 origin"));
    assert!(result.stderr.contains("could not delete reference"));
    assert!(result.stderr.contains(stale));
    assert_eq!(
        optional(path, &["rev-parse", "refs/remotes/origin/main"]),
        optional(source.path(), &["rev-parse", "HEAD"])
    );
    assert_eq!(
        optional(path, &["show", "refs/remotes/origin/main:new.txt"]),
        "new remote content"
    );
    assert_eq!(
        optional(path, &["rev-parse", "refs/remotes/backup/main"]),
        optional(other.path(), &["rev-parse", "HEAD"])
    );
    assert_eq!(optional(path, &["rev-parse", stale]), before);
    assert_eq!(optional(path, &["rev-parse", "HEAD"]), before);
    assert!(!path.join("new.txt").exists());
    assert_eq!(fs::read(lock).unwrap(), b"synthetic lock; do not delete\n");
    assert_eq!(fs::read(path.join(".git/config")).unwrap(), config);
}

#[test]
fn fetch_still_prunes_unlocked_stale_refs_without_a_warning() {
    let (source, target) = fetch_fixture();
    run(
        source.path(),
        ["branch", "-D", "temp/huyu/bijieHis"],
        "delete stale branch",
    )
    .unwrap();
    add_commit(source.path(), "new.txt", "new content\n");

    let result = sync(target.path(), "fetch").unwrap();
    assert_eq!(result.message, "获取远程更新完成");
    assert!(!result.stderr.contains("警告"));
    assert!(resolve_commit(target.path(), "refs/remotes/origin/temp/huyu/bijieHis").is_err());
    assert_eq!(
        optional(target.path(), &["rev-parse", "refs/remotes/origin/main"]),
        optional(source.path(), &["rev-parse", "HEAD"])
    );
}

#[test]
fn fetch_reports_a_failed_retry_when_a_valid_ref_is_also_locked() {
    let (source, target) = fetch_fixture();
    let path = target.path();
    let before = optional(path, &["rev-parse", "refs/remotes/origin/main"]);
    let stale_lock = lock_reference(path, "refs/remotes/origin/temp/huyu/bijieHis");
    let active_lock = lock_reference(path, "refs/remotes/origin/main");
    run(
        source.path(),
        ["branch", "-D", "temp/huyu/bijieHis"],
        "delete stale branch",
    )
    .unwrap();
    add_commit(source.path(), "new.txt", "new content\n");

    let error = sync(path, "fetch").unwrap_err();
    assert!(error.message.contains("获取远程 origin"));
    assert!(error.details.contains("could not delete reference"));
    assert!(error.details.contains("跳过清理后的获取仍失败"));
    assert_active_ref_lock(&error.details);
    assert_eq!(
        optional(path, &["rev-parse", "refs/remotes/origin/main"]),
        before
    );
    for lock in [stale_lock, active_lock] {
        assert_eq!(fs::read(lock).unwrap(), b"synthetic lock; do not delete\n");
    }
}

#[test]
fn fetch_does_not_reclassify_a_valid_ref_lock_as_a_cleanup_warning() {
    let (source, target) = fetch_fixture();
    let path = target.path();
    let before = optional(path, &["rev-parse", "refs/remotes/origin/main"]);
    let lock = lock_reference(path, "refs/remotes/origin/main");
    add_commit(source.path(), "new.txt", "new content\n");

    let error = sync(path, "fetch").unwrap_err();
    assert_active_ref_lock(&error.details);
    assert!(!error.details.contains("跳过清理"));
    assert_eq!(
        optional(path, &["rev-parse", "refs/remotes/origin/main"]),
        before
    );
    assert_eq!(fs::read(lock).unwrap(), b"synthetic lock; do not delete\n");
}

#[test]
fn failed_hook_preserves_index_and_working_files() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "readme.txt", "base\n");
    fs::write(path.join("readme.txt"), "updated\n").unwrap();
    stage(path, &["readme.txt".to_owned()], false).unwrap();
    let hook = path.join(".git/hooks/pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\necho 'RepoNook hook rejected' >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let error = commit(path, "should fail", false).unwrap_err();
    assert!(error.details.contains("RepoNook hook rejected"));
    assert!(repository(path).unwrap().files[0].staged);
    assert_eq!(
        fs::read_to_string(path.join("readme.txt")).unwrap(),
        "updated\n"
    );
}

fn head(path: &Path) -> String {
    resolve_commit(path, "HEAD").unwrap()
}

#[cfg(windows)]
#[test]
fn windows_display_paths_keep_unc_paths_absolute() {
    assert_eq!(
        display_path(Path::new(r"\\?\UNC\server\share\repo")),
        r"\\server\share\repo"
    );
    assert_eq!(display_path(Path::new(r"\\?\D:\repo")), r"D:\repo");
}

#[test]
fn direct_commit_rejects_new_paths_and_preserves_the_index_when_a_hook_fails() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "tracked.txt", "base\n");
    fs::write(path.join("tracked.txt"), "worktree\n").unwrap();
    fs::write(path.join("new.txt"), "appeared after refresh\n").unwrap();
    let before_head = head(path);
    let before_index = fs::read(path.join(".git/index")).unwrap();
    let error = commit_with_worktree(path, "stale scope", false, Some(&["tracked.txt".into()]))
        .unwrap_err();
    assert!(error.message.contains("待提交文件已变化"));
    let hook = path.join(".git/hooks/pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\ngit diff --cached --name-only >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let paths = ["tracked.txt".into(), "new.txt".into()];
    let error = commit_with_worktree(path, "rejected", false, Some(&paths)).unwrap_err();
    assert!(error.details.contains("new.txt") && error.details.contains("tracked.txt"));
    assert_eq!(before_head, head(path));
    assert_eq!(before_index, fs::read(path.join(".git/index")).unwrap());
    assert!(!path.join(".git/index.lock").exists());
    assert_eq!(
        fs::read_to_string(path.join("tracked.txt")).unwrap(),
        "worktree\n"
    );
    assert!(path.join("new.txt").exists());
}

#[test]
fn rename_diff_reads_both_paths_in_the_index_and_in_history() {
    let folder = fixture();
    let path = folder.path();
    let old = "before [x].txt";
    let new = "after [x].txt";
    add_commit(path, old, "one\ntwo\nthree\nfour\nfive\n");
    run(path, ["mv", "--", old, new], "rename").unwrap();
    let staged = diff_with_original(path, new, true, None, Some(old)).unwrap();
    assert!(staged.content.contains("rename from before [x].txt"));
    assert!(!staged.content.contains("new file mode"));
    fs::write(path.join(new), "one\nchanged\nthree\nfour\nfive\n").unwrap();
    stage(path, &[new.into()], false).unwrap();
    commit(path, "rename and edit", false).unwrap();
    let historical = diff_with_original(path, new, false, Some(&head(path)), Some(old)).unwrap();
    assert!(historical.content.contains("rename to after [x].txt"));
    assert!(historical.content.contains("-two\n+changed\n"));
    assert!(!historical.content.contains("new file mode"));
}
fn op(path: &Path, operation: GitOperation) {
    execute_operation(path, operation).unwrap();
}

#[test]
fn direct_commit_includes_untracked_deleted_and_literal_paths() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "delete.txt", "old\n");
    fs::remove_file(path.join("delete.txt")).unwrap();
    fs::write(path.join("[中文] space.txt"), "new\n").unwrap();
    let paths = ["delete.txt".into(), "[中文] space.txt".into()];
    commit_with_worktree(path, "direct commit", false, Some(&paths)).unwrap();
    assert!(repository(path).unwrap().files.is_empty());
    let files = commit_files(path, &head(path)).unwrap();
    assert!(files
        .iter()
        .any(|f| f.path == "delete.txt" && f.status == "D"));
    assert!(files
        .iter()
        .any(|f| f.path == "[中文] space.txt" && f.status == "A"));
}

#[test]
fn direct_commit_handles_an_unborn_repo_long_path_lists_and_a_split_index() {
    let folder = fixture();
    let path = folder.path();
    let files: Vec<String> = (0..330)
        .map(|num| format!("file-{num}-[{}].txt", "d".repeat(98)))
        .collect();
    assert!(files.iter().map(String::len).sum::<usize>() > 32767);
    for name in &files {
        fs::write(path.join(name), "first\n").unwrap();
    }
    commit_with_worktree(path, "initial commit", false, Some(&files)).unwrap();
    assert!(repository(path).unwrap().files.is_empty());
    run(
        path,
        ["update-index", "--split-index"],
        "enable split index",
    )
    .unwrap();
    fs::write(path.join(&files[0]), "second\n").unwrap();
    commit_with_worktree(path, "commit with split index", false, Some(&files[..1])).unwrap();
    assert!(repository(path).unwrap().files.is_empty());
    assert_eq!(
        optional(path, &["show", &format!("HEAD:{}", files[0])]),
        "second"
    );
}

#[test]
fn direct_commit_rejects_changed_index_and_staged_commit_keeps_unstaged_edits() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "tracked.txt", "base\n");
    fs::write(path.join("tracked.txt"), "staged\n").unwrap();
    stage(path, &["tracked.txt".into()], false).unwrap();
    fs::write(path.join("tracked.txt"), "unstaged\n").unwrap();
    fs::write(path.join("new.txt"), "untracked").unwrap();
    let before = head(path);
    let paths = ["tracked.txt".into(), "new.txt".into()];
    assert!(commit_with_worktree(path, "must refuse", false, Some(&paths)).is_err());
    assert_eq!(head(path), before);
    commit_with_worktree(path, "index only", false, None).unwrap();
    assert_eq!(optional(path, &["show", "HEAD:tracked.txt"]), "staged");
    assert_eq!(
        fs::read_to_string(path.join("tracked.txt")).unwrap(),
        "unstaged\n"
    );
    assert!(repository(path)
        .unwrap()
        .files
        .iter()
        .any(|f| f.path == "new.txt" && f.untracked));
}

#[test]
fn file_comparison_is_scoped_follows_renames_and_preserves_direction() {
    let folder = fixture();
    let path = folder.path();
    let old = "旧 [1].txt";
    let new = "新 [1].txt";
    add_commit(path, "other.txt", "unrelated before\n");
    add_commit(path, old, "one\ntwo\nold value\nfour\nfive\n");
    let base = head(path);
    fs::write(path.join(old), "one\ntwo\nnew value\nfour\nfive\n").unwrap();
    fs::write(path.join("other.txt"), "unrelated after\n").unwrap();
    stage(path, &[old.into(), "other.txt".into()], false).unwrap();
    commit(path, "change both files", false).unwrap();
    let changed = head(path);
    run(path, ["mv", "--", old, new], "rename").unwrap();
    fs::write(path.join(old), "unrelated reused name\n").unwrap();
    stage(path, &[old.into()], false).unwrap();
    commit(path, "rename file", false).unwrap();
    let renamed = head(path);

    for target in [&changed, &renamed] {
        let diff = compare_file_commits(path, &base, target, new).unwrap();
        assert_eq!(diff.path, new);
        assert!(diff.content.contains("-old value"));
        assert!(diff.content.contains("+new value"));
        assert!(!diff.content.contains("other.txt"));
        assert!(!diff.content.contains("unrelated"));
        assert!(diff.patch.as_ref().unwrap().contains("+new value"));
        let reverse = compare_file_commits(path, target, &base, new).unwrap();
        assert!(reverse.content.contains("+old value"));
        assert!(reverse.content.contains("-new value"));
    }
    assert!(compare_commits(path, &base, &changed)
        .unwrap()
        .content
        .contains("other.txt"));
    assert!(compare_file_commits(path, &changed, &changed, new)
        .unwrap()
        .content
        .is_empty());
    run(path, ["rm", "--", new], "delete").unwrap();
    commit(path, "delete file", false).unwrap();
    let deleted = compare_file_commits(path, &renamed, &head(path), new).unwrap();
    assert!(deleted.content.contains("-new value"));
    assert!(!deleted.content.contains("other.txt"));
    let deleted_from_base = compare_file_commits(path, &base, &head(path), new).unwrap();
    assert!(deleted_from_base.content.contains("-old value"));
    assert!(!deleted_from_base.content.contains("unrelated"));
    let restored = compare_file_commits(path, &head(path), &base, new).unwrap();
    assert!(restored.content.contains("+old value"));
    assert!(!restored.content.contains("unrelated"));
    assert!(compare_file_commits(path, &base, &changed, "../outside").is_err());
    assert!(compare_file_commits(path, &base, &changed, "missing.txt").is_err());
    assert_eq!(repository(path).unwrap().branch, "main");
    assert!(repository(path).unwrap().files.is_empty());
}

#[test]
fn browsing_scoped_history_never_checks_out_and_comparison_has_direction() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    let base = head(path);
    branch_action(path, "feature/auth/login", "create", false).unwrap();
    add_commit(path, "a.txt", "changed\n");
    let changed = head(path);
    branch_action(path, "main", "switch", false).unwrap();
    let scoped = scoped_history(path, 0, Some("refs/heads/feature/auth/login"), false).unwrap();
    assert_eq!(scoped.commits[0].hash, changed);
    assert_eq!(repository(path).unwrap().branch, "main");
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "base\n");
    let diff = compare_commits(path, &base, &changed).unwrap();
    assert!(diff.content.contains("+changed"));
    assert!(diff.content.contains("-base"));
    assert!(compare_commits(path, &changed, &base)
        .unwrap()
        .content
        .contains("+base"));
    let related = related_commits(path, &base).unwrap();
    assert!(related.children.iter().any(|c| c.hash == changed));
    assert_eq!(
        related_commits(path, &changed).unwrap().parents[0].hash,
        base
    );
    fs::write(path.join("a.txt"), "stashed\n").unwrap();
    op(
        path,
        GitOperation::StashCreate {
            message: "hidden stash children".into(),
            include_untracked: false,
        },
    );
    let children = related_commits(path, &base).unwrap().children;
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].hash, changed);
    let current = history(path, 0).unwrap();
    assert_eq!(current.commits.len(), 1);
    assert_eq!(current.commits[0].hash, base);
    let search = HistorySearch {
        filters: None,
        query: scoped.commits[0].hash.clone(),
        skip: 0,
        revision: None,
        divergence: false,
        file: None,
    };
    assert!(search_history(path, &search).unwrap().commits.is_empty());
    assert_eq!(
        search_history(
            path,
            &HistorySearch {
                revision: Some("refs/heads/feature/auth/login".into()),
                ..search
            }
        )
        .unwrap()
        .commits[0]
            .hash,
        changed
    );
    assert!(scoped_history(path, 0, Some("--all"), false).is_err());
}

#[test]
fn mixed_and_hard_reset_have_distinct_worktree_effects_and_guard_head() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    let base = head(path);
    add_commit(path, "a.txt", "second\n");
    let second = head(path);
    fs::write(path.join("a.txt"), "local\n").unwrap();
    stage(path, &["a.txt".into()], false).unwrap();
    op(
        path,
        GitOperation::Reset {
            commit: base.clone(),
            mode: ResetMode::Mixed,
            expected_branch: "main".into(),
            expected_head: second.clone(),
        },
    );
    assert_eq!(head(path), base);
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "local\n");
    let snapshot = repository(path).unwrap();
    assert!(snapshot.files[0].unstaged && !snapshot.files[0].staged);
    assert!(execute_operation(
        path,
        GitOperation::Reset {
            commit: base.clone(),
            mode: ResetMode::Hard,
            expected_branch: "main".into(),
            expected_head: second.clone()
        }
    )
    .is_err());
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "local\n");
    op(
        path,
        GitOperation::Reset {
            commit: base.clone(),
            mode: ResetMode::Hard,
            expected_branch: "main".into(),
            expected_head: base,
        },
    );
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "base\n");
    assert!(repository(path).unwrap().files.is_empty());
}

#[test]
fn reset_and_revert_reject_commits_outside_current_history_and_same_tip_branch_switches() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "base.txt", "base\n");
    let base = head(path);
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "topic.txt", "topic\n");
    let topic = head(path);
    branch_action(path, "main", "switch", false).unwrap();
    add_commit(path, "main.txt", "main\n");
    let main = head(path);
    assert!(current_branch_contains_commit(path, "main", &main, &base).unwrap());
    assert!(!current_branch_contains_commit(path, "main", &main, &topic).unwrap());
    let reset = |commit: &str| GitOperation::Reset {
        commit: commit.into(),
        mode: ResetMode::Hard,
        expected_branch: "main".into(),
        expected_head: main.clone(),
    };
    let revert = |commit: &str| GitOperation::Revert {
        commit: commit.into(),
        mainline: None,
        expected_branch: "main".into(),
        expected_head: main.clone(),
    };
    for operation in [reset(&topic), revert(&topic)] {
        assert!(execute_operation(path, operation)
            .unwrap_err()
            .message
            .contains("不在当前分支"));
    }
    branch_action(path, "same-tip", "create", false).unwrap();
    for operation in [reset(&base), revert(&main)] {
        assert!(execute_operation(path, operation)
            .unwrap_err()
            .message
            .contains("当前分支已变化"));
    }
    assert_eq!(head(path), main);
    assert_eq!(resolve_commit(path, "refs/heads/main").unwrap(), main);
    assert_eq!(resolve_commit(path, "refs/heads/topic").unwrap(), topic);
    assert!(repository(path).unwrap().files.is_empty());
}

#[test]
fn stash_preserves_index_and_untracked_and_uses_stable_hash_after_reordering() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "index.txt", "base\n");
    add_commit(path, "work.txt", "base\n");
    fs::write(path.join("index.txt"), "staged\n").unwrap();
    stage(path, &["index.txt".into()], false).unwrap();
    fs::write(path.join("work.txt"), "working\n").unwrap();
    fs::write(path.join("新 [x].txt"), "untracked\n").unwrap();
    op(
        path,
        GitOperation::StashCreate {
            message: "中文 stash".into(),
            include_untracked: true,
        },
    );
    let first = stashes(path).unwrap()[0].hash.clone();
    let remaining = repository(path).unwrap().files;
    assert!(
        remaining.is_empty(),
        "stash left files: {remaining:?}; stash content: {}",
        stash_diff(path, &first).unwrap().content
    );
    let diff = stash_diff(path, &first).unwrap();
    assert!(diff.content.contains("+staged"));
    assert!(diff.content.contains("+working"));
    assert!(diff.content.contains("+untracked"));
    op(
        path,
        GitOperation::StashApply {
            hash: first.clone(),
            pop: false,
        },
    );
    let snapshot = repository(path).unwrap();
    assert!(snapshot
        .files
        .iter()
        .any(|f| f.path == "index.txt" && f.staged));
    assert!(snapshot
        .files
        .iter()
        .any(|f| f.path == "work.txt" && f.unstaged));
    assert!(snapshot.files.iter().any(|f| f.untracked));
    fs::write(path.join("newer.txt"), "second stash\n").unwrap();
    op(
        path,
        GitOperation::StashCreate {
            message: "second".into(),
            include_untracked: true,
        },
    );
    assert_eq!(stashes(path).unwrap().len(), 2);
    op(
        path,
        GitOperation::StashDrop {
            hash: first.clone(),
        },
    );
    let remaining = stashes(path).unwrap();
    assert_eq!(remaining.len(), 1);
    assert!(remaining[0].message.contains("second"));
    assert!(execute_operation(path, GitOperation::StashDrop { hash: first }).is_err());
    op(
        path,
        GitOperation::StashApply {
            hash: remaining[0].hash.clone(),
            pop: true,
        },
    );
    assert!(stashes(path).unwrap().is_empty());
    assert_eq!(
        fs::read_to_string(path.join("newer.txt")).unwrap(),
        "second stash\n"
    );
}

#[test]
fn failed_stash_pop_keeps_the_stash_and_reports_conflicts() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    fs::write(path.join("a.txt"), "stash version\n").unwrap();
    op(
        path,
        GitOperation::StashCreate {
            message: "conflict".into(),
            include_untracked: false,
        },
    );
    let hash = stashes(path).unwrap()[0].hash.clone();
    add_commit(path, "a.txt", "branch version\n");
    assert!(execute_operation(
        path,
        GitOperation::StashApply {
            hash: hash.clone(),
            pop: true
        }
    )
    .is_err());
    assert_eq!(stashes(path).unwrap()[0].hash, hash);
    assert!(repository(path).unwrap().files.iter().any(|f| f.conflicted));
}

#[test]
fn squash_preserves_tree_and_runs_hooks_with_rollback_on_failure() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "base.txt", "base\n");
    let base = head(path);
    add_commit(path, "first.txt", "one\n");
    let first = head(path);
    add_commit(path, "second.txt", "two\n");
    let second = head(path);
    let tree = optional(path, &["rev-parse", "HEAD^{tree}"]);
    let hook = path.join(".git/hooks/pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\necho 'squash hook rejected' >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let error = execute_operation(
        path,
        GitOperation::Squash {
            commits: vec![first.clone(), second.clone()],
            message: "squash".into(),
            expected_branch: "main".into(),
            expected_head: second.clone(),
        },
    )
    .unwrap_err();
    assert!(error.details.contains("squash hook rejected"));
    assert_eq!(head(path), second);
    assert!(repository(path).unwrap().files.is_empty());
    fs::remove_file(hook).unwrap();
    op(
        path,
        GitOperation::Squash {
            commits: vec![second.clone(), first],
            message: "combined\n\nbody".into(),
            expected_branch: "main".into(),
            expected_head: second,
        },
    );
    assert_eq!(optional(path, &["rev-parse", "HEAD^{tree}"]), tree);
    let history = history(path, 0).unwrap();
    assert_eq!(history.commits.len(), 2);
    assert_eq!(history.commits[0].parents, vec![base]);
    assert_eq!(repository(path).unwrap().head_message, "combined\n\nbody");
}

#[test]
fn squash_supports_root_commits_and_rejects_noncontiguous_or_dirty_ranges() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "one.txt", "one\n");
    let one = head(path);
    add_commit(path, "two.txt", "two\n");
    let two = head(path);
    add_commit(path, "three.txt", "three\n");
    let three = head(path);
    assert!(execute_operation(
        path,
        GitOperation::Squash {
            commits: vec![one.clone(), three.clone()],
            message: "invalid".into(),
            expected_branch: "main".into(),
            expected_head: three.clone()
        }
    )
    .is_err());
    fs::write(path.join("untracked.txt"), "keep").unwrap();
    assert!(execute_operation(
        path,
        GitOperation::Squash {
            commits: vec![two.clone(), three.clone()],
            message: "dirty".into(),
            expected_branch: "main".into(),
            expected_head: three.clone()
        }
    )
    .is_err());
    fs::remove_file(path.join("untracked.txt")).unwrap();
    op(
        path,
        GitOperation::Squash {
            commits: vec![one, two, three.clone()],
            message: "all root".into(),
            expected_branch: "main".into(),
            expected_head: three,
        },
    );
    let history = history(path, 0).unwrap();
    assert_eq!(history.commits.len(), 1);
    assert!(history.commits[0].parents.is_empty());
    assert!(
        path.join("one.txt").exists()
            && path.join("two.txt").exists()
            && path.join("three.txt").exists()
    );
}

#[test]
fn cherry_pick_and_revert_conflicts_can_abort_and_continue() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "a.txt", "topic\n");
    let topic = head(path);
    branch_action(path, "main", "switch", false).unwrap();
    add_commit(path, "a.txt", "main\n");
    let main = head(path);
    assert!(execute_operation(
        path,
        GitOperation::CherryPick {
            commit: topic.clone(),
            mainline: None,
            expected_branch: "main".into(),
            expected_head: main.clone(),
        }
    )
    .is_err());
    assert_eq!(operation_state(path).as_deref(), Some("cherry-pick"));
    assert!(execute_operation(
        path,
        GitOperation::Reset {
            commit: topic.clone(),
            mode: ResetMode::Hard,
            expected_branch: "main".into(),
            expected_head: main.clone()
        }
    )
    .is_err());
    op(
        path,
        GitOperation::Abort {
            operation: "cherry-pick".into(),
        },
    );
    assert_eq!(head(path), main);
    assert!(repository(path).unwrap().files.is_empty());
    assert!(execute_operation(
        path,
        GitOperation::CherryPick {
            commit: topic,
            mainline: None,
            expected_branch: "main".into(),
            expected_head: main.clone(),
        }
    )
    .is_err());
    fs::write(path.join("a.txt"), "resolved\n").unwrap();
    stage(path, &["a.txt".into()], false).unwrap();
    op(
        path,
        GitOperation::Continue {
            operation: "cherry-pick".into(),
        },
    );
    assert!(operation_state(path).is_none());
    let picked = head(path);
    add_commit(path, "a.txt", "later\n");
    assert!(execute_operation(
        path,
        GitOperation::Revert {
            commit: picked.clone(),
            mainline: None,
            expected_branch: "main".into(),
            expected_head: head(path),
        }
    )
    .is_err());
    assert_eq!(operation_state(path).as_deref(), Some("revert"));
    op(
        path,
        GitOperation::Abort {
            operation: "revert".into(),
        },
    );
    assert!(execute_operation(
        path,
        GitOperation::Revert {
            commit: picked,
            mainline: None,
            expected_branch: "main".into(),
            expected_head: head(path),
        }
    )
    .is_err());
    fs::write(path.join("a.txt"), "reverted resolution\n").unwrap();
    stage(path, &["a.txt".into()], false).unwrap();
    op(
        path,
        GitOperation::Continue {
            operation: "revert".into(),
        },
    );
    assert!(operation_state(path).is_none());
    assert!(repository(path).unwrap().files.is_empty());
}

#[test]
fn merge_conflicts_can_abort_and_continue() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "a.txt", "topic\n");
    let topic = head(path);
    branch_action(path, "main", "switch", false).unwrap();
    add_commit(path, "a.txt", "main\n");
    assert!(execute_operation(
        path,
        GitOperation::Merge {
            commit: topic.clone()
        }
    )
    .is_err());
    assert_eq!(operation_state(path).as_deref(), Some("merge"));
    op(
        path,
        GitOperation::Abort {
            operation: "merge".into(),
        },
    );
    assert!(execute_operation_task(
        path,
        GitOperation::Merge { commit: topic },
        Some(&GitTask::default())
    )
    .is_err());
    let conflict = read_conflict(path, "a.txt").unwrap();
    assert!(stage_conflict(path, "a.txt", &conflict.fingerprint).is_err());
    assert_eq!(conflict.base.as_deref(), Some("base\n"));
    assert_eq!(conflict.ours.as_deref(), Some("main\n"));
    assert_eq!(conflict.theirs.as_deref(), Some("topic\n"));
    let reference = conflict.ancestor_merge.as_deref().unwrap();
    assert!(reference.replace("\r\n", "\n").contains("||||||| base\nbase\n======="));
    fs::write(path.join("a.txt"), "external edit\n").unwrap();
    assert!(save_conflict(path, "a.txt", &conflict.fingerprint, Some("stale\n".into())).is_err());
    assert!(stage_conflict(path, "a.txt", &conflict.fingerprint).is_err());
    let conflict = read_conflict(path, "a.txt").unwrap();
    assert!(conflict.ancestor_merge.is_none());
    let saved = save_conflict(
        path,
        "a.txt",
        &conflict.fingerprint,
        Some("resolved\n".into()),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(path.join("a.txt")).unwrap(),
        "resolved\n"
    );
    assert!(repository(path).unwrap().files[0].conflicted);
    stage_conflict(path, "a.txt", &saved.fingerprint).unwrap();
    op(
        path,
        GitOperation::Continue {
            operation: "merge".into(),
        },
    );
    assert_eq!(history(path, 0).unwrap().commits[0].parents.len(), 2);
    assert_eq!(optional(path, &["show", "HEAD:a.txt"]), "resolved");
}

#[test]
fn empty_cherry_pick_can_skip_without_changing_head_or_an_untracked_file() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a.txt", "base\n");
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "a.txt", "same change\n");
    let topic = head(path);
    branch_action(path, "main", "switch", false).unwrap();
    fs::write(path.join("a.txt"), "same change\n").unwrap();
    stage(path, &["a.txt".into()], false).unwrap();
    commit(path, "different message", false).unwrap();
    let before = head(path);
    assert!(execute_operation(
        path,
        GitOperation::CherryPick {
            commit: topic,
            mainline: None,
            expected_branch: "main".into(),
            expected_head: head(path),
        }
    )
    .is_err());
    assert_eq!(operation_state(path).as_deref(), Some("cherry-pick"));
    fs::write(path.join("new.txt"), "keep me\n").unwrap();
    fs::write(path.join("a.txt"), "new edit\n").unwrap();
    assert!(execute_operation(path, GitOperation::SkipEmptyCherryPick).is_err());
    fs::write(path.join("a.txt"), "same change\n").unwrap();
    op(path, GitOperation::SkipEmptyCherryPick);
    assert_eq!(head(path), before);
    assert_eq!(operation_state(path), None);
    assert_eq!(
        fs::read_to_string(path.join("new.txt")).unwrap(),
        "keep me\n"
    );
}

#[test]
fn branch_tag_detached_checkout_and_worktree_use_selected_commit() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "base.txt", "base\n");
    let base = head(path);
    add_commit(path, "new.txt", "new\n");
    op(
        path,
        GitOperation::CreateBranch {
            commit: base.clone(),
            name: "feature/old".into(),
            checkout: false,
        },
    );
    assert_eq!(repository(path).unwrap().branch, "main");
    assert_eq!(
        resolve_commit(path, "refs/heads/feature/old").unwrap(),
        base
    );
    op(
        path,
        GitOperation::RenameBranch {
            name: "feature/old".into(),
            new_name: "feature/renamed".into(),
        },
    );
    op(
        path,
        GitOperation::CreateTag {
            annotation: None,
            commit: base.clone(),
            name: "v-test".into(),
        },
    );
    assert_eq!(resolve_commit(path, "refs/tags/v-test").unwrap(), base);
    let tags = list_tags(path).unwrap();
    assert_eq!(tags.len(), 1);
    assert_eq!(tags[0].name, "v-test");
    assert!(tags[0].commit && base.starts_with(&tags[0].hash));
    let target_parent = tempdir().unwrap();
    let worktree = target_parent.path().join("中文 worktree");
    op(
        path,
        GitOperation::CreateWorktree {
            commit: base.clone(),
            name: "worktree/test".into(),
            directory: worktree.to_string_lossy().into_owned(),
        },
    );
    assert_eq!(repository(&worktree).unwrap().branch, "worktree/test");
    assert!(!worktree.join("new.txt").exists());
    assert_eq!(lock_root(path).unwrap(), lock_root(&worktree).unwrap());
    run(
        path,
        [
            OsStr::new("worktree"),
            OsStr::new("remove"),
            worktree.as_os_str(),
        ],
        "cleanup",
    )
    .unwrap();
    op(
        path,
        GitOperation::Checkout {
            commit: base.clone(),
        },
    );
    assert!(repository(path).unwrap().detached);
    assert_eq!(head(path), base);
}

#[test]
fn local_upstream_divergence_and_remote_deletion_use_an_isolated_remote() {
    let remote_parent = tempdir().unwrap();
    let remote = remote_parent.path().join("remote.git");
    checked(
        raw(
            None,
            [OsStr::new("init"), OsStr::new("--bare"), remote.as_os_str()],
        )
        .unwrap(),
        "init",
    )
    .unwrap();
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "base.txt", "base\n");
    run(
        path,
        [
            OsStr::new("remote"),
            OsStr::new("add"),
            OsStr::new("origin"),
            remote.as_os_str(),
        ],
        "remote",
    )
    .unwrap();
    sync(path, "push").unwrap();
    op(
        path,
        GitOperation::TrackBranch {
            name: "main".into(),
            upstream: None,
        },
    );
    assert!(repository(path).unwrap().upstream.is_empty());
    op(
        path,
        GitOperation::TrackBranch {
            name: "main".into(),
            upstream: Some("origin/main".into()),
        },
    );
    add_commit(path, "outgoing.txt", "local\n");
    assert_eq!(
        scoped_history(path, 0, None, true).unwrap().commits.len(),
        1
    );
    run(
        path,
        ["push", "origin", "HEAD:refs/heads/feature/test"],
        "push",
    )
    .unwrap();
    sync(path, "fetch").unwrap();
    op(
        path,
        GitOperation::CheckoutTracking {
            name: "origin/feature/test".into(),
            local_name: "tracked/feature".into(),
        },
    );
    assert_eq!(repository(path).unwrap().branch, "tracked/feature");
    assert_eq!(repository(path).unwrap().upstream, "origin/feature/test");
    branch_action(path, "main", "switch", false).unwrap();
    op(
        path,
        GitOperation::DeleteTrackingBranch {
            name: "origin/feature/test".into(),
        },
    );
    assert!(resolve_commit(path, "refs/remotes/origin/feature/test").is_err());
    sync(path, "fetch").unwrap();
    op(
        path,
        GitOperation::DeleteRemoteBranch {
            name: "origin/feature/test".into(),
            remote: None,
        },
    );
    assert!(resolve_commit(&remote, "refs/heads/feature/test").is_err());
    assert!(resolve_commit(&remote, "refs/heads/main").is_ok());
    for name in ["feature/unfetched", "feature/keep"] {
        run(&remote, ["branch", name, "refs/heads/main"], "branch").unwrap();
    }
    let delete_remote = |name: &str| GitOperation::DeleteRemoteBranch {
        remote: Some("origin".into()),
        name: name.into(),
    };
    assert!(execute_operation(path, delete_remote("origin/feature/*")).is_err());
    assert!(execute_operation(path, delete_remote("origin/feature")).is_err());
    assert!(resolve_commit(path, "refs/remotes/origin/feature/unfetched").is_err());
    op(path, delete_remote("origin/feature/unfetched"));
    assert!(resolve_commit(&remote, "refs/heads/feature/unfetched").is_err());
    assert!(resolve_commit(&remote, "refs/heads/feature/keep").is_ok());
}

#[test]
fn repository_reports_each_local_branches_upstream_counts() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "base.txt", "base\n");
    let base = head(path);
    branch_action(path, "topic", "create", false).unwrap();
    add_commit(path, "topic.txt", "topic\n");
    branch_action(path, "main", "switch", false).unwrap();
    add_commit(path, "main.txt", "main\n");
    let main = head(path);
    run(path, ["remote", "add", "origin", "."], "remote").unwrap();
    run(
        path,
        ["update-ref", "refs/remotes/origin/topic", &main],
        "create tracking ref",
    )
    .unwrap();
    run(
        path,
        ["update-ref", "refs/remotes/origin/main", &main],
        "create tracking ref",
    )
    .unwrap();
    run(
        path,
        ["update-ref", "refs/remotes/origin/gone", &base],
        "create tracking ref",
    )
    .unwrap();
    run(
        path,
        ["branch", "--track", "gone", "origin/gone"],
        "create local branch",
    )
    .unwrap();
    run(
        path,
        ["update-ref", "-d", "refs/remotes/origin/gone"],
        "drop tracking ref",
    )
    .unwrap();
    run(
        path,
        ["branch", "--set-upstream-to=origin/topic", "topic"],
        "track topic",
    )
    .unwrap();
    run(
        path,
        ["branch", "--set-upstream-to=origin/main", "main"],
        "track main",
    )
    .unwrap();
    let snapshot = repository(path).unwrap();
    let branch = |name| {
        snapshot
            .branches
            .iter()
            .find(|branch| branch.name == name)
            .unwrap()
    };
    let counts = |name| {
        branch(name)
            .sync
            .as_ref()
            .map(|sync| (sync.ahead, sync.behind))
    };
    assert_eq!(counts("main"), Some((0, 0)));
    assert_eq!(counts("topic"), Some((1, 1)));
    assert_eq!(counts("gone"), None);
    assert_eq!(counts("origin/topic"), None);
    assert!(!branch("topic").current);
}

#[test]
fn full_file_comparison_preserves_blank_lines_during_partial_operations() {
    let folder = fixture();
    let path = folder.path();
    let file = "blank-lines.txt";
    let original = "start\nold a\nold b\nold c\nold d\n\nold e\nold f\nold g\nold h\nseparator\nold last\nend\n";
    let working = "start\nnew a\nnew b\nnew c\nnew d\n\nnew e\nnew f\nnew g\nnew h\nnew i\n\nnew j\nnew k\nnew l\nnew m\nnew n\nseparator\nnew last\nend\n";
    add_commit(path, file, original);
    fs::write(path.join(file), working).unwrap();
    let current = diff(path, file, false, None).unwrap();
    assert!(!current.truncated);
    assert!(current.content.contains(" start\n"));
    assert!(current.content.contains(" end\n"));
    assert_eq!(
        current
            .patch
            .as_ref()
            .unwrap()
            .lines()
            .filter(|line| line.starts_with("@@ "))
            .count(),
        3
    );
    apply_diff_hunk(path, file, &current.content, 2, HunkAction::Stage).unwrap();
    assert_eq!(
        run(path, ["show", ":blank-lines.txt"], "index")
            .unwrap()
            .stdout,
        original.replace("old last", "new last").as_bytes()
    );
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), working);
    for _ in 0..2 {
        let remaining = diff(path, file, false, None).unwrap();
        apply_diff_hunk(path, file, &remaining.content, 0, HunkAction::Discard).unwrap();
    }
    assert_eq!(
        fs::read_to_string(path.join(file)).unwrap(),
        original.replace("old last", "new last")
    );
}

#[test]
#[ignore = "read-only validation on REPONOOK_DIFF_REPOSITORY and REPONOOK_DIFF_FILE"]
fn inspect_real_file_diff_without_writes() {
    let repository = std::env::var("REPONOOK_DIFF_REPOSITORY").unwrap();
    let file = std::env::var("REPONOOK_DIFF_FILE").unwrap();
    let path = Path::new(&repository);
    let before = fs::read(path.join(&file)).unwrap();
    for staged in [false, true] {
        let result = diff(path, &file, staged, None).unwrap();
        assert!(!result.truncated && !result.binary);
        println!(
            "staged={staged}: {} display bytes, {} operation blocks",
            result.content.len(),
            result
                .patch
                .as_deref()
                .unwrap_or_default()
                .lines()
                .filter(|line| line.starts_with("@@ "))
                .count()
        );
    }
    assert_eq!(fs::read(path.join(&file)).unwrap(), before);
}

#[test]
fn full_file_comparison_keeps_all_context_and_separate_operation_hunks() {
    let folder = fixture();
    let path = folder.path();
    let file = "full [1].txt";
    let mut lines: Vec<_> = (1..=80).map(|n| format!("line {n}\n")).collect();
    lines[79] = "last line without newline".into();
    add_commit(path, file, &lines.concat());
    let base = head(path);
    lines[10] = "first change\n".into();
    lines[65] = "second change\n".into();
    let working = lines.concat();
    fs::write(path.join(file), &working).unwrap();
    // User diff context settings must not change the identity of operation blocks.
    run(path, ["config", "diff.context", "100"], "config").unwrap();
    run(path, ["config", "diff.interHunkContext", "100"], "config").unwrap();
    let check = |result: FileDiff| {
        assert!(!result.truncated);
        assert!(result.content.contains(" line 1\n"));
        assert!(result.content.contains(" last line without newline\n"));
        assert_eq!(
            result
                .content
                .lines()
                .filter(|line| line.starts_with("@@ "))
                .count(),
            1
        );
        assert_eq!(
            result
                .patch
                .unwrap()
                .lines()
                .filter(|line| line.starts_with("@@ "))
                .count(),
            2
        );
    };
    check(diff(path, file, false, None).unwrap());
    check(compare_worktree_file(path, file).unwrap());
    stage(path, &[file.into()], false).unwrap();
    check(diff(path, file, true, None).unwrap());
    add_commit(path, file, &working);
    let changed = head(path);
    check(diff(path, file, false, Some(&changed)).unwrap());
    check(compare_commits(path, &base, &changed).unwrap());
    lines[10] = "stash change\n".into();
    fs::write(path.join(file), lines.concat()).unwrap();
    op(
        path,
        GitOperation::StashCreate {
            message: "full context".into(),
            include_untracked: true,
        },
    );
    let stash = stashes(path).unwrap()[0].hash.clone();
    let result = stash_diff(path, &stash).unwrap();
    assert!(
        result.content.contains(" line 1\n")
            && result.content.contains(" last line without newline\n")
    );
}

#[test]
fn full_file_comparison_does_not_truncate_text_above_one_mib() {
    let folder = fixture();
    let path = folder.path();
    let file = "large.txt";
    let mut lines: Vec<_> = (1..=5000)
        .map(|n| format!("row {n}: {}\n", "x".repeat(240)))
        .collect();
    let original = lines.concat();
    assert!(original.len() > MAX_DIFF_BYTES);
    fs::write(path.join(file), &original).unwrap();
    let added = diff(path, file, false, None).unwrap();
    assert!(!added.truncated && added.content.contains("+row 5000:"));
    assert!(!compare_worktree_file(path, file).unwrap().truncated);
    apply_diff_hunk(path, file, &added.content, 0, HunkAction::Stage).unwrap();
    add_commit(path, file, &original);
    lines[2499] = "middle changed\n".into();
    fs::write(path.join(file), lines.concat()).unwrap();
    let changed = diff(path, file, false, None).unwrap();
    assert!(changed.content.len() > MAX_DIFF_BYTES);
    assert!(!changed.truncated);
    assert!(changed.content.contains(" row 1:") && changed.content.contains(" row 5000:"));
    apply_diff_hunk(path, file, &changed.content, 0, HunkAction::Discard).unwrap();
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), original);
}

#[test]
fn large_context_falls_back_to_read_only_hunks() {
    let folder = fixture();
    let path = folder.path();
    let name = "many-lines.txt";
    let mut lines: Vec<_> = (0..MAX_DIFF_DISPLAY_LINES + 2000)
        .map(|line| format!("line {line}\n"))
        .collect();
    add_commit(path, name, &lines.concat());
    let position = lines.len() / 2;
    lines[position] = "edited middle line\n".into();
    fs::write(path.join(name), lines.concat()).unwrap();
    let started = std::time::Instant::now();
    let presentation = diff(path, name, false, None).unwrap();
    println!(
        "62,000-line diff preview: {} ms",
        started.elapsed().as_millis()
    );
    assert!(presentation.truncated);
    assert!(presentation.content.contains("+edited middle line"));
    assert!(presentation
        .content
        .contains(&format!(" line {}\n", position - 3)));
    assert!(presentation
        .content
        .contains(&format!(" line {}\n", position + 3)));
    assert!(presentation.content.lines().count() < 20);
    assert!(apply_diff_hunk(path, name, &presentation.content, 0, HunkAction::Stage).is_err());
}

#[test]
fn history_search_finds_older_commits_and_paginates_matches() {
    use std::io::Write;
    let folder = fixture();
    let path = folder.path();
    let mut import = git_command(Some(path))
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut input = import.stdin.take().unwrap();
        for commit in 0..5000 {
            let subject = if commit == 0 {
                "Older unique subject"
            } else {
                "normal change"
            };
            let author = if commit <= 130 {
                "Older Name"
            } else {
                "Another Author"
            };
            writeln!(input, "commit refs/heads/main\ncommitter {author} <tests@example.invalid> {} +0000\ndata {}\n{}\n",
                1700000000 + commit, subject.len(), subject).unwrap();
        }
    }
    checked(import.wait_with_output().unwrap(), "import").unwrap();
    assert!(!history(path, 0)
        .unwrap()
        .commits
        .iter()
        .any(|c| c.subject.contains("unique")));
    let mut search = HistorySearch {
        filters: None,
        query: "UNIQUE".into(),
        skip: 0,
        revision: Some("refs/heads/main".into()),
        divergence: false,
        file: None,
    };
    let started = std::time::Instant::now();
    let older = search_history(path, &search).unwrap();
    println!("5,000-commit search: {} ms", started.elapsed().as_millis());
    assert_eq!(older.commits.len(), 1);
    assert_eq!(older.commits[0].subject, "Older unique subject");
    search.query = "older name".into();
    assert!(search_history(path, &search).unwrap().has_more);
    search.skip = PAGE_SIZE;
    let tail = search_history(path, &search).unwrap();
    assert_eq!(tail.commits.len(), 31);
    assert!(!tail.has_more);
    assert_eq!(tail.commits.last().unwrap().hash, older.commits[0].hash);
}

#[test]
fn large_directory_keeps_child_tracking_and_status() {
    let folder = fixture();
    let path = folder.path();
    fs::create_dir(path.join("catalog")).unwrap();
    fs::create_dir(path.join("catalog-other")).unwrap();
    let files: Vec<_> = (0..3000)
        .map(|index| format!("catalog/file-{index:04}.txt"))
        .collect();
    for file in &files {
        fs::write(path.join(file), "data\n").unwrap();
    }
    stage(path, &files, false).unwrap();
    commit(path, "add catalog", false).unwrap();
    let changed = &files[0];
    fs::write(path.join(changed), "changed\n").unwrap();
    fs::write(path.join("catalog-other/new.txt"), "new\n").unwrap();
    let started = std::time::Instant::now();
    let root = directory_entries(path, "").unwrap();
    let catalog = directory_entries(path, "catalog").unwrap();
    println!(
        "3,000-entry directory, root and child: {} ms",
        started.elapsed().as_millis()
    );
    assert_eq!(catalog.len(), 3000);
    assert!(catalog.iter().all(|entry| entry.tracked && entry.committed));
    assert!(catalog
        .iter()
        .any(|entry| entry.path == *changed && entry.status == "M"));
    assert!(root
        .iter()
        .any(|entry| entry.path == "catalog-other" && !entry.tracked));
}

#[test]
fn hunk_discard_preserves_other_hunks_and_the_exact_existing_index() {
    let folder = fixture();
    let path = folder.path();
    let file = "中文 [literal] file.txt";
    let mut lines: Vec<_> = (1..=60).map(|n| format!("line {n}\n")).collect();
    add_commit(path, file, &lines.concat());
    lines[25] = "already staged\n".into();
    fs::write(path.join(file), lines.concat()).unwrap();
    stage(path, &[file.into()], false).unwrap();
    let index = run(path, ["ls-files", "--stage", "-z"], "index")
        .unwrap()
        .stdout;
    lines[2] = "early change\ninserted line\n".into();
    lines[50] = "late change\n".into();
    fs::write(path.join(file), lines.concat()).unwrap();
    let before = diff(path, file, false, None).unwrap();
    apply_diff_hunk(path, file, &before.content, 1, HunkAction::Discard).unwrap();
    lines[50] = "line 51\n".into();
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), lines.concat());
    assert_eq!(
        run(path, ["ls-files", "--stage", "-z"], "index")
            .unwrap()
            .stdout,
        index
    );
    assert!(apply_diff_hunk(path, file, &before.content, 0, HunkAction::Discard).is_err());
    let remaining = diff(path, file, false, None).unwrap();
    apply_diff_hunk(path, file, &remaining.content, 0, HunkAction::Discard).unwrap();
    assert!(diff(path, file, false, None).unwrap().content.is_empty());
    assert_eq!(
        run(path, ["ls-files", "--stage", "-z"], "index")
            .unwrap()
            .stdout,
        index
    );
}

#[test]
fn hunk_discard_handles_crlf_missing_newline_new_files_and_deleted_files() {
    let folder = fixture();
    let path = folder.path();
    let file = "tracked.txt";
    run(path, ["config", "core.autocrlf", "true"], "config").unwrap();
    add_commit(path, file, "before\r\nlast");
    fs::write(path.join(file), "after\r\nlast").unwrap();
    let current = diff(path, file, false, None).unwrap();
    apply_diff_hunk(path, file, &current.content, 0, HunkAction::Discard).unwrap();
    assert_eq!(fs::read(path.join(file)).unwrap(), b"before\r\nlast");
    fs::remove_file(path.join(file)).unwrap();
    let current = diff(path, file, false, None).unwrap();
    apply_diff_hunk(path, file, &current.content, 0, HunkAction::Discard).unwrap();
    assert_eq!(fs::read(path.join(file)).unwrap(), b"before\r\nlast");
    fs::write(path.join("new [x].txt"), "中文\r\nlast").unwrap();
    fs::write(path.join("keep.txt"), "keep").unwrap();
    let current = diff(path, "new [x].txt", false, None).unwrap();
    apply_diff_hunk(
        path,
        "new [x].txt",
        &current.content,
        0,
        HunkAction::Discard,
    )
    .unwrap();
    assert!(!path.join("new [x].txt").exists());
    assert_eq!(fs::read_to_string(path.join("keep.txt")).unwrap(), "keep");
    assert!(diff(path, file, true, None).unwrap().content.is_empty());
}

#[test]
fn hunk_discard_rejects_stale_file_index_and_invalid_or_binary_selections() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "file.txt", "base\n");
    fs::write(path.join("file.txt"), "one\n").unwrap();
    let before = diff(path, "file.txt", false, None).unwrap();
    fs::write(path.join("file.txt"), "two\n").unwrap();
    assert!(apply_diff_hunk(path, "file.txt", &before.content, 0, HunkAction::Discard).is_err());
    fs::write(path.join("file.txt"), "new index\n").unwrap();
    stage(path, &["file.txt".into()], false).unwrap();
    fs::write(path.join("file.txt"), "one\n").unwrap();
    assert!(apply_diff_hunk(path, "file.txt", &before.content, 0, HunkAction::Discard).is_err());
    let current = diff(path, "file.txt", false, None).unwrap();
    assert!(apply_diff_hunk(path, "file.txt", &current.content, 100, HunkAction::Discard).is_err());
    fs::write(path.join("binary.bin"), [0, 1, 2]).unwrap();
    let binary = diff(path, "binary.bin", false, None).unwrap();
    assert!(apply_diff_hunk(path, "binary.bin", &binary.content, 0, HunkAction::Discard).is_err());
    assert!(apply_diff_hunk(path, "../outside.txt", "", 0, HunkAction::Discard).is_err());
    assert_eq!(fs::read_to_string(path.join("file.txt")).unwrap(), "one\n");
    assert_eq!(
        run(path, ["show", ":file.txt"], "index").unwrap().stdout,
        b"new index\n"
    );
}

#[test]
fn managed_stash_limits_both_parents_and_restores_selected_index() {
    let folder = fixture();
    let path = folder.path();
    for f in ["selected [x]", "other"] {
        add_commit(path, f, "base\n");
        fs::write(path.join(f), "index\n").unwrap();
    }
    stage(path, &["selected [x]".into(), "other".into()], false).unwrap();
    for f in ["selected [x]", "other"] {
        fs::write(path.join(f), "work\n").unwrap();
    }
    fs::write(path.join("未跟踪 [1]"), "new").unwrap();
    fs::write(path.join("unselected"), "keep").unwrap();
    stash_files(
        path,
        &["selected [x]".into(), "未跟踪 [1]".into()],
        "subset",
        true,
    )
    .unwrap();
    for (rev, file, value) in [
        ("stash^2", "selected [x]", "index"),
        ("stash", "selected [x]", "work"),
        ("stash", "other", "base"),
        ("stash^2", "other", "base"),
        ("", "other", "index"),
        ("", "selected [x]", "base"),
    ] {
        assert_eq!(
            optional(path, &["show", &format!("{rev}:{file}")]),
            value,
            "{rev}:{file}"
        );
    }
    assert_eq!(
        fs::read_to_string(path.join("selected [x]")).unwrap(),
        "base\n"
    );
    assert_eq!(fs::read_to_string(path.join("other")).unwrap(), "work\n");
    assert!(!path.join("未跟踪 [1]").exists());
    assert!(path.join("unselected").exists());
    let hash = resolve_commit(path, "stash").unwrap();
    execute_operation(path, GitOperation::StashApply { hash, pop: false }).unwrap();
    assert_eq!(
        fs::read_to_string(path.join("selected [x]")).unwrap(),
        "work\n"
    );
    assert_eq!(optional(path, &["show", ":selected [x]"]), "index");
    assert_eq!(optional(path, &["show", ":other"]), "index");
    assert_eq!(fs::read_to_string(path.join("未跟踪 [1]")).unwrap(), "new");
}

#[test]
fn managed_reflog_recovers_lost_tip_without_checking_it_out() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a", "first");
    let base = resolve_commit(path, "HEAD").unwrap();
    add_commit(path, "a", "second");
    let lost = resolve_commit(path, "HEAD").unwrap();
    run(path, ["reset", "--hard", &base], "fixture reset").unwrap();
    for branch in [None, Some("main")] {
        let entries = reflog(path, branch, 0).unwrap();
        assert_eq!(entries[1].hash, lost);
        assert!(entries[0].date.contains('T'));
    }
    execute_operation(
        path,
        GitOperation::CreateBranch {
            commit: lost.clone(),
            name: "recovered".into(),
            checkout: false,
        },
    )
    .unwrap();
    assert_eq!(resolve_commit(path, "refs/heads/recovered").unwrap(), lost);
    assert_eq!(resolve_commit(path, "HEAD").unwrap(), base);
}

#[test]
fn managed_tag_publication_only_updates_selected_remote_tag() {
    let folder = fixture();
    let path = folder.path();
    let bare = tempdir().unwrap();
    run(bare.path(), ["init", "--bare"], "bare remote").unwrap();
    run(
        path,
        ["remote", "add", "origin", bare.path().to_str().unwrap()],
        "remote",
    )
    .unwrap();
    add_commit(path, "a", "first");
    let head = resolve_commit(path, "HEAD").unwrap();
    for name in ["v1", "unrelated"] {
        execute_operation(
            path,
            GitOperation::CreateTag {
                name: name.into(),
                commit: head.clone(),
                annotation: Some("发布\n\n说明".into()),
            },
        )
        .unwrap();
    }
    let tags = list_tags(path).unwrap();
    let tag = tags.iter().find(|tag| tag.name == "v1").unwrap();
    assert_eq!(tag.annotation.as_deref(), Some("发布\n\n说明"));
    let push = || GitOperation::PushTag {
        name: tag.name.clone(),
        expected: tag.oid.clone(),
        remote: "origin".into(),
    };
    execute_operation(path, push()).unwrap();
    assert_eq!(
        optional(bare.path(), &["show-ref", "--tags", "--hash"]),
        tag.oid
    );
    run(
        bare.path(),
        ["update-ref", "refs/tags/v1", &head],
        "remote conflict",
    )
    .unwrap();
    assert!(execute_operation(path, push()).is_err());
    execute_operation(
        path,
        GitOperation::DeleteTag {
            name: tag.name.clone(),
            expected: tag.oid.clone(),
        },
    )
    .unwrap();
    assert_eq!(
        optional(bare.path(), &["show-ref", "--tags", "--hash"]),
        head
    );
}

#[test]
fn managed_worktree_protects_current_locked_and_dirty_and_prunes_missing() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "a", "first");
    let external = tempdir().unwrap();
    let dir = external.path().join("附加 worktree");
    let make = |branch: &str| {
        execute_operation(
            path,
            GitOperation::CreateWorktree {
                commit: resolve_commit(path, "HEAD").unwrap(),
                name: branch.into(),
                directory: dir.to_str().unwrap().into(),
            },
        )
        .unwrap()
    };
    make("topic");
    let item = || worktrees(path).unwrap().pop().unwrap();
    assert!(management::remove_worktree(path, &worktrees(path).unwrap()[0]).is_err());
    assert!(management::remove_worktree(&dir, &worktrees(&dir).unwrap()[1]).is_err());
    let clean = item();
    fs::write(dir.join("b"), "untracked").unwrap();
    assert!(management::remove_worktree(path, &clean).is_err());
    fs::remove_file(dir.join("b")).unwrap();
    run(path, ["worktree", "lock", dir.to_str().unwrap()], "lock").unwrap();
    assert!(management::remove_worktree(path, &item()).is_err());
    run(
        path,
        ["worktree", "unlock", dir.to_str().unwrap()],
        "unlock",
    )
    .unwrap();
    management::remove_worktree(path, &item()).unwrap();
    assert!(!dir.exists());
    make("stale");
    fs::remove_dir_all(&dir).unwrap();
    assert!(item().prunable);
    management::prune_worktrees(path, vec![item().path]).unwrap();
    assert_eq!(worktrees(path).unwrap().len(), 1);
}

#[test]
fn managed_cancel_slow_commit_hooks_preserves_index_and_reports_committed_head() {
    use std::{
        thread,
        time::{Duration, Instant},
    };
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "file", "base");
    for hook_name in ["pre-commit", "post-commit"] {
        let old = head(path);
        fs::write(path.join("file"), hook_name).unwrap();
        stage(path, &["file".into()], false).unwrap();
        let hook = path.join(".git/hooks").join(hook_name);
        fs::write(&hook, "#!/bin/sh\necho started > .git/reponook-test-hook\necho hook-started >&2\nsleep 30\necho unexpected >> .git/reponook-test-hook\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let tasks = GitTasks::default();
        let task = tasks.begin(Some("cancel".into()), None).unwrap();
        let result = thread::scope(|scope| {
            let job =
                scope.spawn(|| commit_task(path, "test cancellation", false, None, Some(&task)));
            let started = Instant::now();
            while !path.join(".git/reponook-test-hook").exists() {
                assert!(started.elapsed() < Duration::from_secs(15));
                thread::sleep(Duration::from_millis(20));
            }
            tasks.cancel("cancel").unwrap();
            let result = job.join().unwrap();
            assert!(started.elapsed() < Duration::from_secs(20));
            result
        });
        assert!(!path.join(".git/index.lock").exists());
        assert_eq!(optional(path, &["show", ":file"]), hook_name);
        if hook_name == "pre-commit" {
            assert!(result.is_err());
            assert_eq!(head(path), old);
        } else {
            assert!(result.unwrap().message.contains("HEAD"));
            assert_ne!(head(path), old);
        }
        fs::remove_file(hook).unwrap();
        fs::remove_file(path.join(".git/reponook-test-hook")).unwrap();
        run(path, ["status", "--short"], "check state").unwrap();
    }
}

#[test]
fn managed_amend_cherry_pick_and_revert_publish_the_index() {
    let folder = fixture();
    let path = folder.path();
    let task = GitTask::default();
    add_commit(path, "base", "one");
    let before = head(path);
    fs::write(path.join("base"), "updated").unwrap();
    commit_task(path, "amended", true, Some(&["base".into()]), Some(&task)).unwrap();
    assert_ne!(head(path), before);
    assert!(status(path).unwrap().is_empty());
    run(path, ["switch", "-c", "topic"], "branch").unwrap();
    add_commit(path, "picked", "new");
    let picked = head(path);
    run(path, ["switch", "main"], "main").unwrap();
    for revert in [false, true] {
        let op = if revert {
            GitOperation::Revert {
                commit: head(path),
                mainline: None,
                expected_branch: "main".into(),
                expected_head: head(path),
            }
        } else {
            GitOperation::CherryPick {
                commit: picked.clone(),
                mainline: None,
                expected_branch: "main".into(),
                expected_head: head(path),
            }
        };
        execute_operation_task(path, op, Some(&task)).unwrap();
        assert!(status(path).unwrap().is_empty());
        assert_eq!(path.join("picked").exists(), !revert);
    }
}

#[test]
fn managed_stash_round_trips_staged_deletion_and_rename() {
    let folder = fixture();
    let path = folder.path();
    add_commit(path, "to-delete", "deleted");
    add_commit(path, "old", "renamed");
    run(path, ["rm", "to-delete"], "delete").unwrap();
    run(path, ["mv", "old", "中文 [new]"], "rename").unwrap();
    fs::write(path.join("中文 [new]"), "renamed and edited").unwrap();
    let index = run(path, ["ls-files", "--stage", "-z"], "index")
        .unwrap()
        .stdout;
    stash_files(
        path,
        &["to-delete".into(), "中文 [new]".into()],
        "rename + delete",
        false,
    )
    .unwrap();
    assert!(status(path).unwrap().is_empty());
    assert_eq!(stashes(path).unwrap().len(), 1);
    apply_stash(path, &resolve_commit(path, "stash").unwrap()).unwrap();
    assert_eq!(
        run(path, ["ls-files", "--stage", "-z"], "index")
            .unwrap()
            .stdout,
        index
    );
    assert!(!path.join("to-delete").exists());
    assert!(!path.join("old").exists());
    assert_eq!(
        fs::read_to_string(path.join("中文 [new]")).unwrap(),
        "renamed and edited"
    );
}
