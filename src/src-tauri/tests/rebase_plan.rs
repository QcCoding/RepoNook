use std::{fs, process::Command};

#[test]
fn installed_sequence_editor_folds_only_planned_commits() {
    let repo = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let mut cmd = Command::new("git");
        cmd.current_dir(repo.path())
            .args([
                "-c",
                "user.name=RepoNook",
                "-c",
                "user.email=test@example.org",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=.git/hooks",
            ])
            .args(args);
        cmd
    };
    let run = |args: &[&str]| {
        let output = git(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    run(&["init", "-b", "main"]);
    let mut ids = Vec::new();
    for name in ["base", "one", "two"] {
        fs::write(repo.path().join(name), name).unwrap();
        run(&["add", name]);
        run(&["commit", "-m", name]);
        ids.push(run(&["rev-parse", "HEAD"]));
    }
    let plan = serde_json::json!([["pick", ids[1]], ["fixup", ids[2]]]);
    let out = git(&[
        "-c",
        "core.commentChar=#",
        "-c",
        "rebase.abbreviateCommands=false",
        "rebase",
        "--interactive",
        "--no-autostash",
        "--no-update-refs",
        "--no-autosquash",
        "--no-rebase-merges",
        "--reapply-cherry-picks",
        &ids[0],
    ])
    .env("REPONOOK_PLAN", plan.to_string())
    .env(
        "GIT_SEQUENCE_EDITOR",
        "\"$REPONOOK_SEQUENCE_APP\" --reponook-sequence",
    )
    .env(
        "REPONOOK_SEQUENCE_APP",
        env!("CARGO_BIN_EXE_reponook-desktop"),
    )
    .env("GIT_EDITOR", "true")
    .output()
    .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(run(&["rev-parse", "HEAD^"]), ids[0]);
    assert_eq!(run(&["show", "HEAD:two"]), "two");
}
