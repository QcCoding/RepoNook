use crate::model::{AppError, AppResult, CredentialInfo};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Write, path::Path, process::Command};
use url::Url;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

const SERVICE: &str = "app.reponook.desktop.http";
const ID_ENV: &str = "REPONOOK_ASKPASS_CREDENTIAL";
const URL_ENV: &str = "REPONOOK_ASKPASS_URL";

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
struct Secret {
    username: String,
    password: String,
}

fn vault_error(error: keyring::Error) -> AppError {
    AppError::new("无法访问系统凭据库", error.to_string())
}

fn entry(id: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, id).map_err(vault_error)
}

fn read(id: &str) -> AppResult<Option<Secret>> {
    match entry(id)?.get_password() {
        Ok(value) => {
            let value = Zeroizing::new(value);
            serde_json::from_str(&value)
                .map(Some)
                .map_err(|_| AppError::new("保存的凭据格式无效", "请移除后重新保存"))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(vault_error(error)),
    }
}

fn http_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()).then_some(url)
}

fn credential_id(repository: &Path, url: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(repository.to_string_lossy().as_bytes());
    hash.update([0]);
    hash.update(url.as_bytes());
    format!("{:x}", hash.finalize())
}

pub fn info(repository: &Path, url: &str) -> AppResult<CredentialInfo> {
    let supported = http_url(url).is_some();
    let saved = if supported {
        read(&credential_id(repository, url))?
    } else {
        None
    };
    Ok(CredentialInfo {
        supported,
        saved: saved.is_some(),
        username: saved
            .map(|secret| secret.username.clone())
            .unwrap_or_default(),
    })
}

pub fn save(repository: &Path, url: &str, username: String, password: String) -> AppResult<()> {
    let secret = Secret { username, password };
    let parsed = http_url(url).ok_or_else(|| {
        AppError::new(
            "此地址不使用 HTTP 凭据",
            "SSH 使用系统密钥和 SSH Agent，本地路径无需凭据",
        )
    })?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::new(
            "请先移除地址中嵌入的凭据",
            "在远程库设置中填写不含用户名和密码的地址",
        ));
    }
    if secret.username.trim().is_empty()
        || secret.password.is_empty()
        || secret
            .username
            .chars()
            .chain(secret.password.chars())
            .any(char::is_control)
    {
        return Err(AppError::new(
            "请输入有效的用户名和密码或访问令牌",
            "凭据不能为空或包含控制字符",
        ));
    }
    let value = Zeroizing::new(
        serde_json::to_string(&secret)
            .map_err(|_| AppError::new("无法保存凭据", "凭据编码失败"))?,
    );
    entry(&credential_id(repository, url))?
        .set_password(&value)
        .map_err(vault_error)
}

pub fn remove(repository: &Path, url: &str) -> AppResult<()> {
    if http_url(url).is_none() {
        return Ok(());
    }
    match entry(&credential_id(repository, url))?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(vault_error(error)),
    }
}

/// Only saved HTTP credentials override helpers, and only for this Git invocation.
/// The environment contains a vault identifier and URL, never the secret.
pub fn configure(
    command: &mut Command,
    repository: &Path,
    url: &str,
) -> AppResult<Option<Redaction>> {
    if http_url(url).is_none() {
        return Ok(None);
    }
    let id = credential_id(repository, url);
    let Some(secret) = read(&id)? else {
        return Ok(None);
    };
    command.args([
        "-c",
        "credential.helper=",
        "-c",
        "credential.useHttpPath=true",
        "-c",
        "http.followRedirects=false",
    ]);
    command
        .arg("-c")
        .arg(format!("credential.username={}", secret.username));
    command
        .env("GIT_ASKPASS", std::env::current_exe()?)
        .env(ID_ENV, id)
        .env(URL_ENV, url);
    Ok(Some(Redaction(secret)))
}

pub struct Redaction(Secret);

impl Redaction {
    pub fn clean(&self, value: &[u8]) -> Vec<u8> {
        String::from_utf8_lossy(value)
            .replace(&self.0.password, "***")
            .into_bytes()
    }
}

fn answer<'a>(secret: &'a Secret, expected: &str, prompt: &str) -> Option<&'a str> {
    let (password, requested) = if let Some(value) = prompt.strip_prefix("Username for '") {
        (false, value.strip_suffix("': ")?)
    } else {
        (
            true,
            prompt.strip_prefix("Password for '")?.strip_suffix("': ")?,
        )
    };
    let requested = http_url(requested)?;
    let mut expected = http_url(expected)?;
    expected.set_username(&secret.username).ok()?;
    if requested.scheme() != expected.scheme()
        || requested.host_str() != expected.host_str()
        || requested.port_or_known_default() != expected.port_or_known_default()
        || requested.path().trim_end_matches('/') != expected.path().trim_end_matches('/')
        || (password && requested.username() != expected.username())
    {
        return None;
    }
    Some(if password {
        &secret.password
    } else {
        &secret.username
    })
}

/// Git starts the application executable as its askpass process, before any GUI initialization.
pub fn run_askpass() -> Option<i32> {
    let id = std::env::var(ID_ENV).ok()?;
    let result = (|| {
        if id.len() != 64 || !id.bytes().all(|value| value.is_ascii_hexdigit()) {
            return None;
        }
        let expected = std::env::var(URL_ENV).ok()?;
        let prompt = std::env::args().nth(1)?;
        let secret = read(&id).ok()??;
        let value = answer(&secret, &expected, &prompt)?;
        writeln!(std::io::stdout().lock(), "{value}").ok()?;
        Some(())
    })();
    Some(if result.is_some() { 0 } else { 1 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn askpass_checks_scheme_host_port_path_and_account() {
        let secret = Secret {
            username: "alice".into(),
            password: "synthetic-token".into(),
        };
        let url = "https://example.invalid/team/repo.git";
        assert_eq!(
            answer(
                &secret,
                url,
                "Username for 'https://example.invalid/team/repo.git': "
            ),
            Some("alice")
        );
        assert_eq!(
            answer(
                &secret,
                url,
                "Password for 'https://alice@example.invalid/team/repo.git': "
            ),
            Some("synthetic-token")
        );
        for prompt in [
            "Password for 'https://alice@other.invalid/team/repo.git': ",
            "Password for 'http://alice@example.invalid/team/repo.git': ",
            "Password for 'https://alice@example.invalid:8443/team/repo.git': ",
            "Password for 'https://alice@example.invalid/other.git': ",
            "Password for 'https://bob@example.invalid/team/repo.git': ",
        ] {
            assert!(answer(&secret, url, prompt).is_none());
        }
        let redaction = Redaction(secret);
        assert_eq!(redaction.clean(b"failed: synthetic-token"), b"failed: ***");
    }

    #[cfg(windows)]
    #[test]
    fn windows_vault_round_trip_is_scoped_and_never_serializes_password_to_info() {
        let directory = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let url = "https://example.invalid/reponook-synthetic-test.git";
        save(
            directory.path(),
            url,
            "reponook-test".into(),
            "synthetic-only-token".into(),
        )
        .unwrap();
        let result = std::panic::catch_unwind(|| {
            let status = info(directory.path(), url).unwrap();
            assert!(status.saved);
            assert_eq!(status.username, "reponook-test");
            assert!(!serde_json::to_string(&status)
                .unwrap()
                .contains("synthetic-only-token"));
            assert!(!info(other.path(), url).unwrap().saved);
            let mut command = Command::new("git");
            assert!(configure(&mut command, directory.path(), url)
                .unwrap()
                .is_some());
            let args: Vec<_> = command
                .get_args()
                .map(|value| value.to_string_lossy().into_owned())
                .collect();
            assert!(args
                .iter()
                .any(|value| value == "credential.username=reponook-test"));
            assert!(args
                .iter()
                .all(|value| !value.contains("synthetic-only-token")));
            assert!(command.get_envs().all(|(_, value)| value
                .is_none_or(|value| !value.to_string_lossy().contains("synthetic-only-token"))));
            assert!(
                !info(directory.path(), "https://example.invalid/other.git")
                    .unwrap()
                    .saved
            );
            save(
                directory.path(),
                url,
                "reponook-test".into(),
                "replacement-token".into(),
            )
            .unwrap();
            assert_eq!(
                read(&credential_id(directory.path(), url))
                    .unwrap()
                    .unwrap()
                    .password,
                "replacement-token"
            );
        });
        remove(directory.path(), url).unwrap();
        result.unwrap();
        assert!(!info(directory.path(), url).unwrap().saved);
        let mut command = Command::new("git");
        assert!(configure(&mut command, directory.path(), url)
            .unwrap()
            .is_none());
        assert_eq!(command.get_args().count(), 0);
        assert_eq!(command.get_envs().count(), 0);
    }
}
