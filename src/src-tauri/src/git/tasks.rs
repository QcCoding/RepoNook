use super::*;
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{self, Read},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_CAPTURE: usize = 16 * 1024 * 1024;
const MAX_LIVE_LINE: usize = 64 * 1024;

#[derive(Clone, Serialize)]
pub struct GitOutput {
    pub text: String,
}

type RunningTasks = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

#[derive(Clone, Default)]
pub struct GitTasks(RunningTasks);

#[derive(Default)]
pub struct GitTask {
    cancelled: Arc<AtomicBool>,
    output: Option<Channel<GitOutput>>,
    registration: Option<(RunningTasks, String)>,
}

impl GitTasks {
    pub fn begin(
        &self,
        id: Option<String>,
        output: Option<Channel<GitOutput>>,
    ) -> AppResult<GitTask> {
        let mut task = GitTask {
            output,
            cancelled: Arc::default(),
            registration: None,
        };
        if let Some(id) = id {
            if id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            {
                return Err(AppError::new("Git 任务标识无效", ""));
            }
            let mut tasks = self.0.lock().map_err(task_lock_error)?;
            if tasks.contains_key(&id) {
                return Err(AppError::new("Git 任务已存在", ""));
            }
            tasks.insert(id.clone(), task.cancelled.clone());
            task.registration = Some((self.0.clone(), id));
        }
        Ok(task)
    }

    pub fn cancel(&self, id: &str) -> AppResult<()> {
        if let Some(task) = self.0.lock().map_err(task_lock_error)?.get(id) {
            task.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    pub fn shutdown(&self) {
        if let Ok(tasks) = self.0.lock() {
            for cancelled in tasks.values() {
                cancelled.store(true, Ordering::Relaxed);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && self.0.lock().is_ok_and(|tasks| !tasks.is_empty()) {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

fn task_lock_error(error: impl std::fmt::Display) -> AppError {
    AppError::new("无法访问 Git 任务状态", error.to_string())
}

impl Drop for GitTask {
    fn drop(&mut self) {
        if let Some((tasks, id)) = &self.registration {
            if let Ok(mut tasks) = tasks.lock() {
                tasks.remove(id);
            }
        }
    }
}

impl GitTask {
    pub(super) fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }

    pub(super) fn send(&self, text: String) {
        if let Some(output) = &self.output {
            let _ = output.send(GitOutput { text });
        }
    }
}

fn capture(
    mut pipe: impl Read,
    started: Instant,
    activity: &AtomicU64,
    task: Option<&GitTask>,
    clean: &impl Fn(&[u8]) -> Vec<u8>,
) -> io::Result<(Vec<u8>, bool)> {
    let task = task.filter(|task| task.output.is_some());
    let mut captured = Vec::new();
    let mut truncated = false;
    let mut line = Vec::new();
    let mut overlong = false;
    let mut buffer = [0u8; 8192];
    loop {
        let count = pipe.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        activity.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
        let room = MAX_CAPTURE.saturating_sub(captured.len());
        truncated |= count > room;
        captured.extend_from_slice(&buffer[..room.min(count)]);
        if let Some(task) = task {
            let mut batch = Vec::new();
            for byte in &buffer[..count] {
                if matches!(*byte, b'\n' | b'\r') {
                    if !line.is_empty() && !overlong {
                        batch.extend(clean(&line));
                        batch.push(b'\n');
                    }
                    line.clear();
                    overlong = false;
                } else if line.len() < MAX_LIVE_LINE {
                    line.push(*byte);
                } else {
                    overlong = true;
                }
            }
            if !batch.is_empty() {
                task.send(String::from_utf8_lossy(&batch).into_owned());
            }
        }
    }
    if let Some(task) = task {
        if !line.is_empty() && !overlong {
            task.send(String::from_utf8_lossy(&clean(&line)).into_owned());
        }
    }
    // Drop the last partial line before redaction so a split secret is never displayed.
    if truncated {
        let keep = captured
            .iter()
            .rposition(|byte| matches!(*byte, b'\n' | b'\r'))
            .map_or(0, |position| position + 1);
        captured.truncate(keep);
    }
    Ok((clean(&captured), truncated))
}

pub(super) fn run(
    command: &mut Command,
    task: Option<&GitTask>,
    clean: impl Fn(&[u8]) -> Vec<u8> + Sync,
) -> AppResult<Output> {
    run_with_timeout(command, task, &clean, IDLE_TIMEOUT)
}

pub(super) fn local(
    path: &Path,
    command: &mut Command,
    task: Option<&GitTask>,
    label: &str,
) -> AppResult<ActionResult> {
    let Some(task) = task else {
        return action(command.output()?, label);
    };
    let head = optional(path, &["rev-parse", "--verify", "HEAD"]);
    match run_process(command, Some(task), &|bytes| bytes.to_vec(), None) {
        Ok(output) => action(output, label),
        Err(mut error) if task.cancelled() => {
            let after = optional(path, &["rev-parse", "--verify", "HEAD"]);
            if after != head && !after.is_empty() {
                Ok(ActionResult {
                    message: format!("任务停止时 HEAD 已更新至 {after}"),
                    stdout: String::new(),
                    stderr: "已停止后续进程，请核对 Hook 输出。".into(),
                })
            } else {
                error.details = format!(
                    "HEAD：{after}\n当前操作：{}",
                    operation_state(path).as_deref().unwrap_or("无")
                );
                Err(error)
            }
        }
        Err(error) => Err(error),
    }
}

fn run_with_timeout(
    command: &mut Command,
    task: Option<&GitTask>,
    clean: &(impl Fn(&[u8]) -> Vec<u8> + Sync),
    timeout: Duration,
) -> AppResult<Output> {
    run_process(command, task, clean, Some(timeout))
}

fn run_process(
    command: &mut Command,
    task: Option<&GitTask>,
    clean: &(impl Fn(&[u8]) -> Vec<u8> + Sync),
    timeout: Option<Duration>,
) -> AppResult<Output> {
    let cancelled = || task.is_some_and(GitTask::cancelled);
    let cancel_error = || AppError::new("已取消 Git 任务", "Git 已停止。请核对仓库和远程状态。");
    if cancelled() {
        return Err(cancel_error());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| AppError::new("无法启动 Git", error.to_string()))?;
    #[cfg(windows)]
    let job = {
        use std::os::windows::io::AsRawHandle;
        match crate::process_job::ProcessJob::new(child.as_raw_handle()) {
            Ok(job) => Some(job),
            Err(_) if child.try_wait()?.is_some() => None,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::new("无法管理 Git 子进程", error.to_string()));
            }
        }
    };
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let started = Instant::now();
    let activity = AtomicU64::new(0);
    thread::scope(|scope| {
        let read_stdout = scope.spawn(|| capture(stdout, started, &activity, task, clean));
        let read_stderr = scope.spawn(|| capture(stderr, started, &activity, task, clean));
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) if read_stdout.is_finished() && read_stderr.is_finished() => {
                    break Ok(status)
                }
                Ok(_) => {}
                Err(error) => break Err(error.into()),
            }
            if cancelled() {
                break Err(cancel_error());
            }
            let elapsed = started.elapsed().as_millis() as u64;
            if let Some(timeout) = timeout.filter(|timeout| {
                elapsed.saturating_sub(activity.load(Ordering::Relaxed))
                    >= timeout.as_millis() as u64
            }) {
                break Err(AppError::new(
                    "Git 任务等待输出超时",
                    format!(
                        "{} 秒未收到输出。请检查网络或凭据后重试。",
                        timeout.as_secs()
                    ),
                ));
            }
            thread::sleep(Duration::from_millis(20));
        };
        if status.is_err() {
            #[cfg(windows)]
            if let Some(job) = &job {
                job.terminate();
            }
            #[cfg(unix)]
            // The child was started as leader of its own process group.
            unsafe {
                libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        let status = status?;
        let (stdout, stdout_truncated) = read_stdout.join().expect("Git stdout reader")?;
        let (mut stderr, stderr_truncated) = read_stderr.join().expect("Git stderr reader")?;
        if stdout_truncated && task.is_none() {
            return Err(AppError::new("Git 输出过大", "请缩小查询范围。"));
        }
        if stdout_truncated || stderr_truncated {
            stderr.extend_from_slice("\nGit 输出已截断。\n".as_bytes());
        }
        Ok(Output {
            status,
            stdout,
            stderr,
        })
    })
}

pub(super) fn redact(
    value: &[u8],
    url: &str,
    redaction: Option<&crate::credentials::Redaction>,
) -> Vec<u8> {
    let value = redaction.map_or_else(|| value.to_vec(), |redaction| redaction.clean(value));
    let safe_url = redact_url(url);
    if safe_url == url {
        return value;
    }
    String::from_utf8_lossy(&value)
        .replace(url, &safe_url)
        .into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, sync::mpsc};

    #[test]
    fn an_idle_child_is_terminated_at_the_output_deadline() {
        #[cfg(windows)]
        let mut command = {
            let mut command = Command::new("powershell.exe");
            command.args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                "Start-Sleep -Seconds 20",
            ]);
            command
        };
        #[cfg(unix)]
        let mut command = {
            let mut command = Command::new("sleep");
            command.arg("20");
            command
        };
        let started = Instant::now();
        let error = run_with_timeout(
            &mut command,
            None,
            &|bytes| bytes.to_vec(),
            Duration::from_millis(300),
        )
        .unwrap_err();
        assert_eq!(error.message, "Git 任务等待输出超时");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn real_git_streams_and_can_be_cancelled_while_waiting_for_http() {
        let fixture = tempfile::tempdir().unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let url = format!("http://{}/local.git", server.local_addr().unwrap());
        let (connected, received) = mpsc::channel();
        let listener = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let (mut stream, _) = loop {
                match server.accept() {
                    Ok(client) => break client,
                    Err(error)
                        if error.kind() == io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("local HTTP fixture: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                let length = stream.read(&mut buffer).unwrap();
                assert!(length > 0);
                request.extend_from_slice(&buffer[..length]);
            }
            connected.send(()).unwrap();
            match stream.read(&mut buffer) {
                Ok(0) => {}
                Err(error) if error.kind() == io::ErrorKind::ConnectionReset => {}
                result => panic!("client remained connected after cancellation: {result:?}"),
            }
        });
        let tasks = GitTasks::default();
        let (sent, output) = mpsc::channel();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                sent.send(text).unwrap();
            }
            Ok(())
        });
        let task = tasks
            .begin(Some("local-test".into()), Some(channel))
            .unwrap();
        let worker = thread::spawn(move || {
            let mut command = git_command(Some(fixture.path()));
            command
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env(
                    "GIT_CONFIG_GLOBAL",
                    if cfg!(windows) { "NUL" } else { "/dev/null" },
                )
                .env("NO_PROXY", "127.0.0.1")
                .env("GIT_TRACE", "1")
                .args(["ls-remote", "--", &url]);
            run_with_timeout(
                &mut command,
                Some(&task),
                &|bytes| bytes.to_vec(),
                Duration::from_secs(5),
            )
        });
        received.recv_timeout(Duration::from_secs(6)).unwrap();
        assert!(output
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .contains("trace:"));
        tasks.cancel("local-test").unwrap();
        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error.message, "已取消 Git 任务");
        listener.join().unwrap();
        assert!(tasks.0.lock().unwrap().is_empty());
    }
}
