use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RING_ENTRIES: usize = 300;
const MAX_LINE_CHARS: usize = 2000;
const MAX_LOG_FILE_BYTES: u64 = 512 * 1024;

struct DiagLogger {
    log_path: PathBuf,
    ring: VecDeque<String>,
}

static LOGGER: OnceLock<Mutex<DiagLogger>> = OnceLock::new();

pub fn logs_dir(muho_home: &Path) -> PathBuf {
    let dir = muho_home.join("logs");
    let _ = fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    dir
}

pub fn init(muho_home: &Path) {
    let dir = logs_dir(muho_home);
    let log_path = dir.join("desktop.log");
    let _ = LOGGER.get_or_init(|| {
        Mutex::new(DiagLogger {
            log_path,
            ring: VecDeque::with_capacity(MAX_RING_ENTRIES),
        })
    });
}

fn unix_timestamp_string() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Compact UTC-ish epoch timestamp with millis; zero external chrono dependency
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_millis())
        .unwrap_or(0);
    format!("{secs}.{millis:03}")
}

/// Strip query string from URLs so one-time bootstrap codes (`?__muho_pboot=...` / `?bootstrap=...`)
/// are NEVER persisted to logs.
pub fn sanitize_url(raw: &str) -> String {
    match raw.split_once('?') {
        Some((base, _)) => format!("{base}?<redacted>"),
        None => raw.to_string(),
    }
}

/// Redacts Bearer/Basic tokens, Muho tokens (`mct1_`/`msa1_`/`mn1.`/`mn2.`), `muho-pair://` URIs,
/// private key PEM blocks, URL userinfo, JSON secrets, and query secrets before writing diagnostics.
pub fn redact_sensitive(input: &str) -> String {
    let mut s = input.to_string();

    while let Some(start) = s.find("-----BEGIN ") {
        if let Some(hdr_end) = s[start..].find("PRIVATE KEY-----") {
            let search_from = start + hdr_end + "PRIVATE KEY-----".len();
            if let Some(end_rel) = s[search_from..].find("PRIVATE KEY-----") {
                let end = search_from + end_rel + "PRIVATE KEY-----".len();
                s.replace_range(start..end, "[REDACTED_PRIVATE_KEY]");
                continue;
            }
            s.replace_range(start.., "[REDACTED_PRIVATE_KEY]");
            break;
        } else {
            break;
        }
    }

    for scheme in ["https://", "http://", "wss://", "ws://", "ssh://"] {
        s = redact_url_userinfo(&s, scheme);
    }

    s = redact_auth_scheme_ci(&s, "bearer", "[REDACTED_TOKEN]");
    s = redact_auth_scheme_ci(&s, "basic", "[REDACTED_BASIC]");

    for prefix in ["muho-pair://", "mct1_", "msa1_", "mn1.", "mn2."] {
        s = redact_after_prefix_ci(&s, prefix, "[REDACTED]");
    }

    for key in [
        "__muho_pboot=",
        "bootstrap=",
        "muho_session=",
        "client_token=",
        "access_token=",
        "passphrase=",
        "password=",
        "token=",
        "code=",
    ] {
        s = redact_after_prefix_ci(&s, key, "[REDACTED]");
    }

    for field in [
        "\"client_token\"",
        "\"access_token\"",
        "\"authorization\"",
        "\"uiToken\"",
        "\"cookieSecret\"",
        "\"superagentToken\"",
        "\"bootstrapCode\"",
        "\"token\"",
        "\"password\"",
        "\"passphrase\"",
        "\"private_key\"",
        "\"pem\"",
        "\"code\"",
    ] {
        s = redact_json_string_field(&s, field);
    }

    s
}

fn redact_url_userinfo(input: &str, scheme_lower: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut idx = 0;
    while idx < input.len() {
        if let Some(rel) = lower[idx..].find(scheme_lower) {
            let after_scheme = idx + rel + scheme_lower.len();
            let rest = &input[after_scheme..];
            let auth_end = rest
                .find(|c: char| {
                    c.is_ascii_whitespace()
                        || matches!(c, '/' | '?' | '#' | '"' | '\'' | ',' | ')' | ']')
                })
                .unwrap_or(rest.len());
            let authority = &rest[..auth_end];
            if let Some(at_pos) = authority.rfind('@') {
                out.push_str(&input[idx..after_scheme]);
                out.push_str("[REDACTED_USERINFO]@");
                idx = after_scheme + at_pos + 1;
                continue;
            }
            out.push_str(&input[idx..after_scheme]);
            idx = after_scheme;
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

fn redact_auth_scheme_ci(input: &str, scheme_lower: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut idx = 0;
    while idx < input.len() {
        if let Some(rel) = lower[idx..].find(scheme_lower) {
            let match_start = idx + rel;
            let after_scheme = match_start + scheme_lower.len();
            let boundary_ok =
                match_start == 0 || !bytes[match_start - 1].is_ascii_alphanumeric();
            let mut ws_end = after_scheme;
            while ws_end < bytes.len() && matches!(bytes[ws_end], b' ' | b'\t') {
                ws_end += 1;
            }
            if boundary_ok && ws_end > after_scheme && ws_end < bytes.len() {
                out.push_str(&input[idx..ws_end]);
                out.push_str(replacement);
                let mut val_end = ws_end;
                while val_end < bytes.len() {
                    let b = bytes[val_end];
                    if b.is_ascii_whitespace()
                        || matches!(b, b'&' | b'"' | b'\'' | b',' | b'}' | b')' | b']' | b';')
                    {
                        break;
                    }
                    val_end += 1;
                }
                idx = val_end;
                continue;
            }
            out.push_str(&input[idx..after_scheme]);
            idx = after_scheme;
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

fn redact_after_prefix_ci(input: &str, prefix_lower: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut idx = 0;
    while idx < input.len() {
        if let Some(rel) = lower[idx..].find(prefix_lower) {
            let match_start = idx + rel;
            let val_start = match_start + prefix_lower.len();
            out.push_str(&input[idx..val_start]);
            out.push_str(replacement);
            let mut val_end = val_start;
            while val_end < bytes.len() {
                let b = bytes[val_end];
                if b.is_ascii_whitespace()
                    || matches!(b, b'&' | b'"' | b'\'' | b',' | b'}' | b')' | b']' | b';')
                {
                    break;
                }
                val_end += 1;
            }
            idx = val_end;
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

fn redact_json_string_field(input: &str, quoted_key: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let key_lower = quoted_key.to_ascii_lowercase();
    let mut idx = 0;
    while idx < input.len() {
        if let Some(rel) = lower[idx..].find(&key_lower) {
            let key_start = idx + rel;
            let after_key = key_start + quoted_key.len();
            let rest = &input[after_key..];
            let mut cur = 0;
            let rbytes = rest.as_bytes();
            while cur < rbytes.len() && rbytes[cur].is_ascii_whitespace() {
                cur += 1;
            }
            if cur < rbytes.len() && rbytes[cur] == b':' {
                cur += 1;
                while cur < rbytes.len() && rbytes[cur].is_ascii_whitespace() {
                    cur += 1;
                }
                if cur < rbytes.len() && rbytes[cur] == b'"' {
                    cur += 1;
                    let val_start_abs = after_key + cur;
                    let mut val_end_abs = val_start_abs;
                    let ibytes = input.as_bytes();
                    while val_end_abs < ibytes.len() {
                        if ibytes[val_end_abs] == b'\\' {
                            val_end_abs = (val_end_abs + 2).min(ibytes.len());
                            continue;
                        }
                        if ibytes[val_end_abs] == b'"' {
                            break;
                        }
                        val_end_abs += 1;
                    }
                    out.push_str(&input[idx..val_start_abs]);
                    out.push_str("[REDACTED]");
                    idx = val_end_abs;
                    continue;
                }
            }
            out.push_str(&input[idx..after_key]);
            idx = after_key;
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

pub fn log_line(scope: &str, message: &str) {
    let Some(lock) = LOGGER.get() else {
        return;
    };
    let redacted = redact_sensitive(message);
    let clean: String = redacted
        .replace('\r', " ")
        .replace('\n', " | ")
        .chars()
        .take(MAX_LINE_CHARS)
        .collect();
    let entry = format!("[{}] [{}] {}", unix_timestamp_string(), scope, clean);

    if let Ok(mut guard) = lock.lock() {
        if guard.ring.len() >= MAX_RING_ENTRIES {
            guard.ring.pop_front();
        }
        guard.ring.push_back(entry.clone());

        if let Ok(meta) = fs::metadata(&guard.log_path) {
            if meta.len() > MAX_LOG_FILE_BYTES {
                let rotated = guard.log_path.with_extension("log.1");
                let _ = fs::rename(&guard.log_path, rotated);
            }
        }
        let mut opts = OpenOptions::new();
        opts.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        if let Ok(mut file) = opts.open(&guard.log_path) {
            let _ = writeln!(file, "{entry}");
        }
    }
}

pub fn recent_lines(limit: usize) -> String {
    let Some(lock) = LOGGER.get() else {
        return "(logger not initialized)".to_string();
    };
    let Ok(guard) = lock.lock() else {
        return "(logger lock poisoned)".to_string();
    };
    if guard.ring.is_empty() {
        return "(no desktop log entries yet)".to_string();
    }
    let start = guard.ring.len().saturating_sub(limit);
    guard
        .ring
        .iter()
        .skip(start)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_url_strips_query_secrets() {
        assert_eq!(
            sanitize_url("http://127.0.0.1:43123/?__muho_pboot=secret123"),
            "http://127.0.0.1:43123/?<redacted>"
        );
        assert_eq!(
            sanitize_url("http://127.0.0.1:43123/"),
            "http://127.0.0.1:43123/"
        );
    }

    #[test]
    fn redact_sensitive_strips_tokens_and_keys() {
        let raw = "Authorization: Bearer mct1_supersecret123 muho-pair://abc123 {\"client_token\":\"tok_val\"}";
        let red = redact_sensitive(raw);
        assert!(!red.contains("supersecret123"));
        assert!(!red.contains("abc123"));
        assert!(!red.contains("tok_val"));
    }
}
