use super::*;

#[test]
fn shell_markers_preserve_fragmented_utf8_and_parse_only_the_bound_session() {
    let mut parser = ShellMarkers::new("session-one");
    let cwd = "D:/仓库 with space";
    let input = format!("中文\x1b]777;reponook;session-one;busy\x07abc\x1b]777;reponook;session-one;ready;{}\x07\x1b]777;reponook;other;busy\x07end", STANDARD.encode(cwd));
    let mut output = Vec::new();
    let mut statuses = Vec::new();
    for byte in input.as_bytes() {
        for event in parser.feed(&[*byte]) {
            match event {
                TerminalEvent::Data { data } => output.extend(data),
                other => statuses.push(other),
            }
        }
    }
    assert_eq!(
        String::from_utf8(output).unwrap(),
        "中文abc\x1b]777;reponook;other;busy\x07end"
    );
    assert!(matches!(&statuses[0], TerminalEvent::Busy));
    assert!(matches!(&statuses[1], TerminalEvent::Ready { cwd: value } if value == cwd));
    assert_eq!(statuses.len(), 2);
    assert!(parser.pending.is_empty());
}

#[test]
fn invalid_or_closed_sessions_reject_input() {
    let state = TerminalState::default();
    assert!(state.write("missing", "hello").is_err());
    assert!(state
        .start(".", "invalid;id", 80, 20, Arc::new(|_| true))
        .is_err());
    state.close("missing");
    state.shutdown();
}

#[test]
fn path_completion_returns_all_matches_and_handles_absolute_unicode_paths() {
    let repo = tempfile::tempdir().unwrap();
    std::fs::create_dir(repo.path().join("中文 目录")).unwrap();
    std::fs::create_dir(repo.path().join(".git")).unwrap();
    for index in 0..3000 {
        std::fs::write(repo.path().join(format!("file-{index:04}.txt")), "").unwrap();
    }
    let started = std::time::Instant::now();
    let all = path_candidates(repo.path(), "").unwrap();
    println!(
        "3,000-file path completion: {} ms",
        started.elapsed().as_millis()
    );
    assert_eq!(all.len(), 3001);
    assert!(all[0].directory);
    assert!(!all.iter().any(|item| item.name.starts_with(".git")));
    assert_eq!(path_candidates(repo.path(), "file-").unwrap().len(), 3000);
    let parent = repo.path().to_string_lossy().replace('\\', "/");
    let absolute = path_candidates(repo.path(), &format!("{parent}/中")).unwrap();
    assert_eq!(absolute[0].name, format!("{parent}/中文 目录/"));
    assert!(path_candidates(repo.path(), "missing/").is_err());
}

#[test]
fn npm_completion_uses_the_nearest_package_without_running_scripts() {
    let repo = tempfile::tempdir().unwrap();
    let child = repo.path().join("中文 app");
    std::fs::create_dir(&child).unwrap();
    std::fs::write(
        repo.path().join("package.json"),
        r#"{"scripts":{"build":"DO-NOT-EXECUTE","dev":"vite","bad":42}}"#,
    )
    .unwrap();
    let scripts = package_scripts(&child).unwrap();
    assert_eq!(scripts.len(), 2);
    assert_eq!(scripts[0].name, "build");
    assert_eq!(scripts[0].command, "DO-NOT-EXECUTE");
    std::fs::write(
        child.join("package.json"),
        r#"{"scripts":{"local":"child-script"}}"#,
    )
    .unwrap();
    assert_eq!(package_scripts(&child).unwrap()[0].name, "local");
    std::fs::write(child.join("package.json"), "invalid json").unwrap();
    assert!(package_scripts(&child).is_err());
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        sync::mpsc::{channel, Receiver},
        time::{Duration, Instant},
    };
    use tempfile::{tempdir, TempDir};

    struct Running {
        state: TerminalState,
        repo: TempDir,
        events: Receiver<TerminalEvent>,
    }
    impl Drop for Running {
        fn drop(&mut self) {
            self.state.shutdown();
        }
    }
    impl Running {
        fn new(id: &str) -> Self {
            let repo = tempdir().unwrap();
            git::init(repo.path().to_str().unwrap()).unwrap();
            let state = TerminalState::default();
            let (sender, events) = channel();
            state
                .start(
                    repo.path().to_str().unwrap(),
                    id,
                    100,
                    24,
                    Arc::new(move |event| sender.send(event).is_ok()),
                )
                .unwrap();
            Self {
                state,
                repo,
                events,
            }
        }
        fn until(
            &self,
            id: &str,
            mut predicate: impl FnMut(&TerminalEvent, &str) -> bool,
        ) -> String {
            let deadline = Instant::now() + Duration::from_secs(25);
            let mut output = Vec::new();
            loop {
                let event = self
                    .events
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .expect("terminal timed out");
                if let TerminalEvent::Data { data } = &event {
                    output.extend(data);
                    // ConPTY and PSReadLine ask a real terminal for its cursor position.
                    if output.windows(4).any(|part| part == b"\x1b[6n") {
                        self.state.write(id, "\x1b[1;1R").unwrap();
                        for byte in output.iter_mut() {
                            if *byte == 0x1b {
                                *byte = b' ';
                            }
                        }
                    }
                }
                if let TerminalEvent::Error { message } = &event {
                    panic!("terminal read failed: {message}");
                }
                let text = String::from_utf8_lossy(&output);
                if predicate(&event, &text) {
                    return text.into_owned();
                }
                if let TerminalEvent::Exit { code } = event {
                    panic!("terminal exited early: {code}: {text}");
                }
            }
        }
        fn ready(&self, id: &str) -> String {
            self.until(id, |event, _| matches!(event, TerminalEvent::Ready { .. }))
        }
        fn output_and_ready(&self, id: &str, expected: &str) -> String {
            let mut ready = false;
            self.until(id, |event, text| {
                ready |= matches!(event, TerminalEvent::Ready { .. });
                ready && text.contains(expected)
            })
        }
    }

    #[test]
    fn composed_dir_runs_without_control_prefix_and_uses_a_short_prompt() {
        let id = "terminal-dir-regression";
        let running = Running::new(id);
        running.ready(id);
        std::fs::write(
            running.repo.path().join("dir-output-marker.txt"),
            "real output",
        )
        .unwrap();
        running.state.write(id, "dir\r").unwrap();
        let output = running.output_and_ready(id, "dir-output-marker.txt");
        assert!(output.contains("> "), "{output}");
        assert!(
            !output.contains("^U") && !output.contains('\x15'),
            "{output}"
        );
        assert!(
            !output.contains("PS "),
            "directory must not repeat in the prompt: {output}"
        );
        running
            .state
            .write(id, "Write-Error 'REPONOOK_REAL_ERROR'\r")
            .unwrap();
        running.output_and_ready(id, "REPONOOK_REAL_ERROR");
    }

    #[test]
    fn powershell_streams_persists_directory_and_environment_and_handles_interactive_input_and_interrupt(
    ) {
        let id = "terminal-live-test";
        let running = Running::new(id);
        running.ready(id);
        std::fs::create_dir(running.repo.path().join("中文 目录")).unwrap();
        running.state.write(id, "$env:REPONOOK_TERMINAL_TEST = 'persistent'; Set-Location -LiteralPath '中文 目录'; Write-Output ('VALUE:' + $env:REPONOOK_TERMINAL_TEST)\r").unwrap();
        let output = running.output_and_ready(id, "VALUE:persistent");
        assert_eq!(
            std::fs::canonicalize(
                running
                    .state
                    .session(id)
                    .unwrap()
                    .cwd
                    .lock()
                    .unwrap()
                    .clone()
            )
            .unwrap(),
            std::fs::canonicalize(running.repo.path().join("中文 目录")).unwrap(),
            "{output}"
        );
        running
            .state
            .write(
                id,
                "$answer = Read-Host 'REPONOOK_INPUT'; Write-Output ('REPLY:' + $answer)\r",
            )
            .unwrap();
        running.until(id, |_, text| text.contains("REPONOOK_INPUT: "));
        running.state.write(id, "HELLO_REPLY\r").unwrap();
        running.output_and_ready(id, "REPLY:HELLO_REPLY");
        running
            .state
            .write(id, "Start-Sleep -Seconds 60\r")
            .unwrap();
        running.until(id, |event, _| matches!(event, TerminalEvent::Busy));
        running.state.write(id, "\x03").unwrap();
        running.ready(id);
        running
            .state
            .write(
                id,
                "Write-Output ('AFTER:' + $env:REPONOOK_TERMINAL_TEST)\r",
            )
            .unwrap();
        running.output_and_ready(id, "AFTER:persistent");
        let started = Instant::now();
        running
            .state
            .write(id, "1..10000 | ForEach-Object { 'fixture line ' + $_ }\r")
            .unwrap();
        let stream = running.output_and_ready(id, "fixture line 10000");
        assert!(stream.contains("fixture line 1\r") || stream.contains("fixture line 1\n"));
        println!(
            "10,000-line Windows PTY stream: {} ms",
            started.elapsed().as_millis()
        );
        running.state.write(id, "exit\r").unwrap();
        running.until(id, |event, _| {
            matches!(event, TerminalEvent::Exit { code: 0 })
        });
        assert!(running.state.session(id).is_err());
    }

    #[test]
    fn closing_a_terminal_kills_its_descendants_and_releases_the_session() {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, WAIT_OBJECT_0},
            System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        };
        let id = "terminal-child-test";
        let running = Running::new(id);
        running.ready(id);
        running.state.write(id, "$child = Start-Process -FilePath ($PSHOME + '/powershell.exe') -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 90' -WindowStyle Hidden -PassThru; Set-Content -LiteralPath 'child.pid' -Value $child.Id\r").unwrap();
        running.ready(id);
        let pid: u32 = std::fs::read_to_string(running.repo.path().join("child.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!process.is_null());
        let session = running.state.session(id).unwrap();
        session
            .master
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .resize(pty_size(132, 30))
            .unwrap();
        assert_eq!(
            session
                .master
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .get_size()
                .unwrap()
                .cols,
            132
        );
        running.state.close(id);
        assert!(running.state.session(id).is_err());
        assert_eq!(unsafe { WaitForSingleObject(process, 5000) }, WAIT_OBJECT_0);
        unsafe {
            CloseHandle(process);
        }
        running.until(id, |event, _| matches!(event, TerminalEvent::Exit { .. }));
    }
}
