use super::*;
#[cfg(windows)]
use std::process::Stdio;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

fn isolated_git() -> (tempfile::TempDir, Command) {
    let fixture = tempfile::tempdir().unwrap();
    let mut command = crate::git::git_command(None);
    command.current_dir(fixture.path());
    for key in [
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
    ] {
        command.env_remove(key);
    }
    command.env("GIT_CONFIG_NOSYSTEM", "1").env(
        "GIT_CONFIG_GLOBAL",
        if cfg!(windows) { "NUL" } else { "/dev/null" },
    );
    (fixture, command)
}

#[test]
fn selects_windows_proxy_by_protocol_and_keeps_proxy_transport_separate() {
    assert_eq!(
        select_proxy("127.0.0.1:10808", "https").as_deref(),
        Some("http://127.0.0.1:10808")
    );
    let split = "http=127.0.0.1:8080;https=127.0.0.1:8081;socks=127.0.0.1:1080";
    assert_eq!(
        select_proxy(split, "http").as_deref(),
        Some("http://127.0.0.1:8080")
    );
    assert_eq!(
        select_proxy(split, "https").as_deref(),
        Some("http://127.0.0.1:8081")
    );
    assert_eq!(
        select_proxy("socks=127.0.0.1:1080", "https").as_deref(),
        Some("socks5h://127.0.0.1:1080")
    );
    assert_eq!(
        select_proxy("https=https://[::1]:8443", "https").as_deref(),
        Some("https://[::1]:8443")
    );
    assert!(select_proxy("http=127.0.0.1:8080", "https").is_none());
    assert!(select_proxy("DIRECT", "https").is_none());
    assert!(select_proxy("file:///tmp/proxy", "https").is_none());
}

#[test]
fn windows_bypass_matches_hosts_wildcards_local_names_and_ports() {
    let bypass = "localhost;127.*;10.*;*.internal;<local>;https://git.example:8443";
    for remote in [
        "http://localhost/a",
        "https://127.0.0.1/a",
        "https://10.1.2.3/a",
        "https://git.internal/a",
        "https://intranet/a",
        "https://git.example:8443/a",
    ] {
        assert!(
            bypasses(&url::Url::parse(remote).unwrap(), bypass),
            "{remote}"
        );
    }
    for remote in [
        "https://github.com/a",
        "https://notinternal.example/a",
        "https://git.example/a",
        "http://git.example:8443/a",
    ] {
        assert!(
            !bypasses(&url::Url::parse(remote).unwrap(), bypass),
            "{remote}"
        );
    }
}

#[test]
fn explicit_environment_wins_and_disabled_proxy_or_ssh_leaves_routing_intact() {
    for key in ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"] {
        for value in ["http://user-proxy.invalid:9000", ""] {
            let (_fixture, mut command) = isolated_git();
            command.env(key, value);
            configure_with(&mut command, "https://example.invalid/a", |_| {
                panic!("explicit proxy must win")
            });
            assert!(explicit_proxy(&command, "https"));
        }
    }
    for remote in [
        "ssh://git@example.invalid/a",
        "git@example.invalid:a",
        "/local/repo.git",
    ] {
        let (_fixture, mut command) = isolated_git();
        configure_with(&mut command, remote, |_| {
            panic!("must not rewrite SSH or local routes")
        });
    }
    let (_fixture, mut command) = isolated_git();
    configure_with(&mut command, "https://example.invalid/a", |_| None);
    assert!(
        !explicit_proxy(&command, "https"),
        "disabled proxy must leave TUN/system routing intact"
    );
    // A later operation must use fresh settings, without changing process/global configuration.
    configure_with(&mut command, "https://example.invalid/a", |_| {
        Some("http://127.0.0.1:10808".into())
    });
    assert!(explicit_proxy(&command, "https"));
    let (_next_fixture, next) = isolated_git();
    assert!(!explicit_proxy(&next, "https"));
}

fn listener() -> (String, mpsc::Receiver<String>, thread::JoinHandle<()>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    server.set_nonblocking(true).unwrap();
    let address = format!("http://{}", server.local_addr().unwrap());
    let (send, receive) = mpsc::channel();
    let worker = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(12);
        loop {
            match server.accept() {
                Ok((mut socket, _)) => {
                    socket.set_nonblocking(false).unwrap();
                    socket
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    socket
                        .set_write_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut request = Vec::new();
                    let mut buffer = [0u8; 2048];
                    while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                        let length = socket.read(&mut buffer).unwrap();
                        if length == 0 {
                            break;
                        }
                        request.extend_from_slice(&buffer[..length]);
                        assert!(request.len() < 64 * 1024);
                    }
                    send.send(String::from_utf8_lossy(&request).into_owned())
                        .unwrap();
                    socket.write_all(b"HTTP/1.1 502 Isolated proxy test\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
                    break;
                }
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(10))
                }
                Err(error) => panic!("proxy did not receive request: {error}"),
            }
        }
    });
    (address, receive, worker)
}

fn request(mut command: Command, remote: &str) {
    let output = command
        .args([
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=3",
            "ls-remote",
            "--",
            remote,
        ])
        .output()
        .unwrap();
    assert!(!output.status.success()); // Fixture intentionally returns 502; no external network is used.
}

#[test]
fn real_git_uses_http_proxy_and_https_connect_without_resolving_target_dns() {
    for (remote, first_line) in [
        (
            "http://git.reponook-test.invalid/repo.git",
            "GET http://git.reponook-test.invalid/repo.git/info/refs?service=git-upload-pack HTTP/1.1",
        ),
        (
            "https://git.reponook-test.invalid/repo.git",
            "CONNECT git.reponook-test.invalid:443 HTTP/1.1",
        ),
    ] {
        let (proxy, received, worker) = listener();
        let (_fixture, mut command) = isolated_git();
        configure_with(&mut command, remote, |_| Some(proxy));
        request(command, remote);
        assert_eq!(
            received
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .lines()
                .next(),
            Some(first_line)
        );
        worker.join().unwrap();
    }
}

#[test]
fn real_git_preserves_url_specific_proxy_config_no_proxy_and_system_bypass() {
    for mode in ["git-config", "no-proxy", "system-bypass"] {
        let (server, received, worker) = listener();
        let remote = format!("{server}/repo.git");
        let (_fixture, mut command) = isolated_git();
        if mode == "git-config" {
            command.args(["-c", &format!("http.{remote}.proxy=")]);
        }
        if mode == "no-proxy" {
            command.env("NO_PROXY", "127.0.0.1");
        }
        configure_with(&mut command, &remote, |url| {
            if mode == "system-bypass" && bypasses(url, "127.*;<local>") {
                None
            } else {
                Some("http://127.0.0.1:1".into())
            }
        });
        request(command, &remote);
        let request = received.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            request.starts_with("GET /repo.git/info/refs?service=git-upload-pack HTTP/1.1"),
            "{mode}: {request}"
        );
        worker.join().unwrap();
    }
}

#[cfg(windows)]
#[test]
#[ignore = "read-only check against the current Windows proxy/network; run explicitly"]
fn current_windows_proxy_reaches_github_without_pushing() {
    let remote =
        std::env::var("REPONOOK_TEST_NETWORK_URL").expect("set a read-only HTTPS test URL");
    assert!(remote.starts_with("https://github.com/"));
    let (_fixture, mut command) = isolated_git();
    configure(&mut command, &remote);
    let mut child = command
        .args([
            "-c",
            "credential.helper=",
            "-c",
            "core.askPass=",
            "ls-remote",
            "--heads",
            "--",
            &remote,
        ])
        .env("GCM_INTERACTIVE", "never")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(25);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("read-only GitHub query timed out");
        }
        thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
