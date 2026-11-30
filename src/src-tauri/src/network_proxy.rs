use std::process::Command;

// libcurl's proxy environment is a fallback: Git's http.<url>.proxy and
// remote.<name>.proxy (including an explicit empty value) keep their precedence.
pub fn configure(command: &mut Command, remote: &str) {
    #[cfg(windows)]
    configure_with(command, remote, windows::resolve);
    #[cfg(not(windows))]
    let _ = (command, remote); // Other platforms retain their existing Git/environment routing.
}

#[cfg(any(windows, test))]
fn configure_with(
    command: &mut Command,
    remote: &str,
    resolve: impl FnOnce(&url::Url) -> Option<String>,
) {
    if let Ok(url) = url::Url::parse(remote) {
        if matches!(url.scheme(), "http" | "https") && !explicit_proxy(command, url.scheme()) {
            if let Some(proxy) = resolve(&url) {
                command.env(format!("{}_proxy", url.scheme()), proxy);
            }
        }
    }
}

#[cfg(any(windows, test))]
fn explicit_proxy(command: &Command, scheme: &str) -> bool {
    let scheme_key = format!("{scheme}_proxy");
    [scheme_key.as_str(), "all_proxy"].iter().any(|key| {
        [key.to_string(), key.to_uppercase()].iter().any(|name| {
            if let Some((_, value)) = command.get_envs().find(|(key, _)| {
                if cfg!(windows) {
                    key.to_string_lossy().eq_ignore_ascii_case(name)
                } else {
                    *key == std::ffi::OsStr::new(name)
                }
            }) {
                value.is_some()
            } else {
                std::env::var_os(name).is_some()
            }
        })
    })
}

#[cfg(any(windows, test))]
fn select_proxy(server: &str, scheme: &str) -> Option<String> {
    let mut fallback = None;
    let mut socks = None;
    for entry in server
        .split([';', ' ', '\t', '\r', '\n'])
        .filter(|s| !s.is_empty())
    {
        if let Some((protocol, endpoint)) = entry.split_once('=') {
            if protocol.eq_ignore_ascii_case(scheme) {
                return proxy_url(endpoint, "http");
            }
            if protocol.eq_ignore_ascii_case("socks") {
                socks = proxy_url(endpoint, "socks5h");
            }
        } else if fallback.is_none() {
            fallback = proxy_url(entry, "http");
        }
    }
    fallback.or(socks)
}

#[cfg(any(windows, test))]
fn proxy_url(endpoint: &str, default_scheme: &str) -> Option<String> {
    let value = if endpoint.contains("://") {
        endpoint.to_owned()
    } else {
        format!("{default_scheme}://{endpoint}")
    };
    let url = url::Url::parse(&value).ok()?;
    (matches!(
        url.scheme(),
        "http" | "https" | "socks4" | "socks4a" | "socks5" | "socks5h"
    ) && url.host_str().is_some()
        && !endpoint.eq_ignore_ascii_case("DIRECT"))
    .then_some(value)
}

#[cfg(any(windows, test))]
fn bypasses(url: &url::Url, bypass: &str) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let authority = format!("{host}:{}", url.port_or_known_default().unwrap_or(0));
    bypass
        .split([';', ',', ' ', '\t', '\r', '\n'])
        .filter(|s| !s.is_empty())
        .any(|entry| {
            let pattern = entry.to_ascii_lowercase();
            if pattern == "<local>" {
                return !host.contains('.') && !host.contains(':');
            }
            let pattern = if let Some((scheme, rest)) = pattern.split_once("://") {
                if scheme != url.scheme() {
                    return false;
                }
                rest.trim_end_matches('/')
            } else {
                pattern.as_str()
            };
            wildcard(pattern.as_bytes(), host.as_bytes())
                || wildcard(pattern.as_bytes(), authority.as_bytes())
        })
}

#[cfg(any(windows, test))]
fn wildcard(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t, mut star, mut retry) = (0, 0, None, 0);
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == text[t] || pattern[p] == b'?') {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == b'*' {
            star = Some(p);
            p += 1;
            retry = t;
        } else if let Some(position) = star {
            p = position + 1;
            retry += 1;
            t = retry;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == b'*' {
        p += 1;
    }
    p == pattern.len()
}

#[cfg(windows)]
mod windows {
    use super::*;
    use windows_sys::Win32::{Foundation::GlobalFree, Networking::WinHttp::*};

    // WinHTTP returns GlobalAlloc strings. Copy and release every returned value,
    // including unused PAC/bypass values, before leaving the calling worker.
    unsafe fn take_string(pointer: *mut u16) -> String {
        if pointer.is_null() {
            return String::new();
        }
        let mut length = 0;
        while *pointer.add(length) != 0 {
            length += 1;
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(pointer, length));
        GlobalFree(pointer.cast());
        text
    }

    pub(super) fn resolve(url: &url::Url) -> Option<String> {
        unsafe {
            let mut config = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
            let ok = WinHttpGetIEProxyConfigForCurrentUser(&mut config);
            let server = take_string(config.lpszProxy);
            let bypass = take_string(config.lpszProxyBypass);
            let pac = take_string(config.lpszAutoConfigUrl);
            if ok == 0 || bypasses(url, &bypass) {
                return None;
            }
            // VPN clients commonly enable a static proxy alongside auto-detect.
            // Resolve that explicit proxy without incurring WPAD discovery delays.
            if !server.is_empty() {
                return select_proxy(&server, url.scheme());
            }
            if pac.is_empty() {
                return None;
            } // No proxy: leave TUN/system routing intact.
            resolve_pac(url, &pac)
        }
    }

    unsafe fn resolve_pac(url: &url::Url, pac: &str) -> Option<String> {
        let agent: Vec<_> = "RepoNook\0".encode_utf16().collect();
        let session = WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            std::ptr::null(),
            std::ptr::null(),
            0,
        );
        if session.is_null() {
            return None;
        }
        WinHttpSetTimeouts(session, 3000, 3000, 3000, 3000);
        let pac: Vec<_> = pac.encode_utf16().chain(Some(0)).collect();
        let mut target = url.clone();
        let _ = target.set_username("");
        let _ = target.set_password(None);
        let target: Vec<_> = target.as_str().encode_utf16().chain(Some(0)).collect();
        let mut options = WINHTTP_AUTOPROXY_OPTIONS {
            dwFlags: WINHTTP_AUTOPROXY_CONFIG_URL,
            lpszAutoConfigUrl: pac.as_ptr(),
            ..Default::default()
        };
        let mut info = WINHTTP_PROXY_INFO::default();
        let ok = WinHttpGetProxyForUrl(session, target.as_ptr(), &mut options, &mut info);
        let server = take_string(info.lpszProxy);
        let bypass = take_string(info.lpszProxyBypass);
        WinHttpCloseHandle(session);
        if ok == 0 || info.dwAccessType == WINHTTP_ACCESS_TYPE_NO_PROXY || bypasses(url, &bypass) {
            return None;
        }
        select_proxy(&server, url.scheme())
    }
}

#[cfg(test)]
mod tests;
