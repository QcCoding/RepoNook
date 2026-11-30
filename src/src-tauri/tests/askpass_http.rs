#![cfg(windows)]

use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

fn git(path: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap()
}

fn check(output: Output) -> Output {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

struct Server {
    url: String,
    stopped: Arc<AtomicBool>,
    authenticated: Arc<AtomicUsize>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let result = worker.join();
            if !thread::panicking() {
                result.unwrap();
            }
        }
    }
}

fn respond(stream: &mut TcpStream, status: &str, headers: &str, body: &[u8]) {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n",
        body.len()
    )
    .unwrap();
    stream.write_all(body).unwrap();
}

fn serve(mut stream: TcpStream, root: &Path, expected: &str, authenticated: &AtomicUsize) {
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut bytes = Vec::new();
    let mut buffer = [0; 8192];
    let header_end = loop {
        let length = stream.read(&mut buffer).unwrap();
        if length == 0 {
            return;
        }
        bytes.extend_from_slice(&buffer[..length]);
        if let Some(index) = bytes.windows(4).position(|value| value == b"\r\n\r\n") {
            break index + 4;
        }
        assert!(bytes.len() < 64 * 1024);
    };
    let header = String::from_utf8_lossy(&bytes[..header_end]).to_string();
    let header_value = |name: &str| {
        header
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.trim())
            .unwrap_or("")
    };
    if header_value("Authorization") != expected {
        respond(
            &mut stream,
            "401 Unauthorized",
            "WWW-Authenticate: Basic realm=\"RepoNook isolated test\"\r\n",
            b"Authentication required",
        );
        return;
    }
    authenticated.fetch_add(1, Ordering::SeqCst);
    let length: usize = header_value("Content-Length").parse().unwrap_or(0);
    assert!(length < 2 * 1024 * 1024);
    while bytes.len() < header_end + length {
        let received = stream.read(&mut buffer).unwrap();
        assert_ne!(received, 0);
        bytes.extend_from_slice(&buffer[..received]);
    }
    let mut request = header.lines().next().unwrap().split_whitespace();
    let method = request.next().unwrap();
    let target = request.next().unwrap();
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut child = Command::new("git")
        .arg("http-backend")
        .env("GIT_PROJECT_ROOT", root)
        .env("GIT_HTTP_EXPORT_ALL", "1")
        .env("PATH_INFO", path)
        .env("QUERY_STRING", query)
        .env("REQUEST_METHOD", method)
        .env("CONTENT_TYPE", header_value("Content-Type"))
        .env("CONTENT_LENGTH", length.to_string())
        .env("REMOTE_USER", "reponook-test")
        .env("REMOTE_ADDR", "127.0.0.1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&bytes[header_end..header_end + length])
        .unwrap();
    let output = check(child.wait_with_output().unwrap());
    let split = output
        .stdout
        .windows(4)
        .position(|value| value == b"\r\n\r\n")
        .unwrap();
    let response_headers = String::from_utf8_lossy(&output.stdout[..split]);
    let mut status = "200 OK";
    let mut headers = String::new();
    for line in response_headers.lines() {
        if let Some(value) = line.strip_prefix("Status: ") {
            status = value;
        } else {
            headers.push_str(line);
            headers.push_str("\r\n");
        }
    }
    respond(&mut stream, status, &headers, &output.stdout[split + 4..]);
}

fn server(root: &Path, username: &str, password: &str) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/repo.git", listener.local_addr().unwrap());
    let stopped = Arc::new(AtomicBool::new(false));
    let authenticated = Arc::new(AtomicUsize::new(0));
    let (stop, count) = (stopped.clone(), authenticated.clone());
    let root = root.to_path_buf();
    let expected = format!(
        "Basic {}",
        STANDARD.encode(format!("{username}:{password}"))
    );
    let worker = thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => serve(stream, &root, &expected, &count),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10))
                }
                Err(error) => panic!("{error}"),
            }
        }
    });
    Server {
        url,
        stopped,
        authenticated,
        worker: Some(worker),
    }
}

struct SavedCredential(keyring::Entry);
impl Drop for SavedCredential {
    fn drop(&mut self) {
        let _ = self.0.delete_credential();
    }
}

#[test]
fn executable_askpass_authenticates_real_http_push_fetch_and_rejects_bad_or_removed_credentials() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    let bare = root.join("repo.git");
    let work = root.join("work");
    check(git(
        root,
        &["init", "--bare", "-b", "main", bare.to_str().unwrap()],
    ));
    check(git(&bare, &["config", "http.receivepack", "true"]));
    check(git(root, &["init", "-b", "main", work.to_str().unwrap()]));
    for (key, value) in [
        ("user.name", "RepoNook HTTP Test"),
        ("user.email", "test@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", ".git/hooks"),
    ] {
        check(git(&work, &["config", "--local", key, value]));
    }
    std::fs::write(work.join("中文 test.txt"), "isolated synthetic HTTP test\n").unwrap();
    check(git(&work, &["add", "--", "中文 test.txt"]));
    check(git(
        &work,
        &["commit", "-m", "test: authenticated local HTTP"],
    ));
    let username = "reponook.test@example.invalid";
    let password = "synthetic-http-test-token";
    let server = server(root, username, password);
    let id = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
    let saved = SavedCredential(keyring::Entry::new("app.reponook.desktop.http", &id).unwrap());
    saved
        .0
        .set_password(
            &serde_json::json!({ "username": username, "password": password }).to_string(),
        )
        .unwrap();
    let executable = std::env::var_os("REPONOOK_TEST_ASKPASS")
        .unwrap_or_else(|| env!("CARGO_BIN_EXE_reponook-desktop").into());
    let request = |args: &[&str]| {
        Command::new("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "credential.helper=",
                "-c",
                "credential.useHttpPath=true",
                "-c",
                "http.followRedirects=false",
                "-c",
                "http.lowSpeedLimit=1",
                "-c",
                "http.lowSpeedTime=5",
            ])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .env("GIT_ASKPASS", &executable)
            .env("REPONOOK_ASKPASS_CREDENTIAL", &id)
            .env("REPONOOK_ASKPASS_URL", &server.url)
            .output()
            .unwrap()
    };
    check(request(&["push", &server.url, "HEAD:refs/heads/main"]));
    let refs = check(request(&["ls-remote", &server.url]));
    let hash = String::from_utf8_lossy(&check(git(&work, &["rev-parse", "HEAD"])).stdout)
        .trim()
        .to_string();
    assert!(String::from_utf8_lossy(&refs.stdout).contains(&hash));
    assert!(server.authenticated.load(Ordering::SeqCst) >= 3);
    saved
        .0
        .set_password(
            &serde_json::json!({ "username": username, "password": "wrong-synthetic-token" })
                .to_string(),
        )
        .unwrap();
    assert!(!request(&["ls-remote", &server.url]).status.success());
    saved.0.delete_credential().unwrap();
    assert!(!request(&["ls-remote", &server.url]).status.success());
}
