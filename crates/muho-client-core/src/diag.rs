use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_MAX_BYTES: usize = 512 * 1024;
const MAX_LINE_BYTES: usize = 4 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagLevel {
    Debug,
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiagEntry {
    pub ts_ms: u64,
    pub level: DiagLevel,
    pub target: String,
    pub message: String,
}

struct DiagInner {
    entries: VecDeque<DiagEntry>,
    total_bytes: usize,
    max_bytes: usize,
}

/// Thread-safe, bounded (512 KiB default) diagnostic log ring buffer with mandatory secret redaction.
#[derive(Clone)]
pub struct DiagLog {
    inner: Arc<Mutex<DiagInner>>,
}

impl Default for DiagLog {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_BYTES)
    }
}

impl DiagLog {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(DiagInner {
                entries: VecDeque::new(),
                total_bytes: 0,
                max_bytes: max_bytes.max(1024),
            })),
        }
    }

    pub fn record(&self, level: DiagLevel, target: impl Into<String>, message: impl AsRef<str>) {
        let mut msg = redact_sensitive(message.as_ref());
        let max_line = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            MAX_LINE_BYTES.min(guard.max_bytes.saturating_sub(64).max(128))
        };
        if msg.len() > max_line {
            let mut cut = max_line;
            while cut > 0 && !msg.is_char_boundary(cut) {
                cut -= 1;
            }
            msg.truncate(cut);
            msg.push_str("…[truncated]");
        }
        let target = target.into();
        let ts_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let entry_bytes = target.len() + msg.len() + 32;
        let entry = DiagEntry {
            ts_ms,
            level,
            target,
            message: msg,
        };

        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.total_bytes = guard.total_bytes.saturating_add(entry_bytes);
        guard.entries.push_back(entry);
        // Never evict the sole newly-pushed entry even on small buffer configs
        while guard.entries.len() > 1 && guard.total_bytes > guard.max_bytes {
            if let Some(old) = guard.entries.pop_front() {
                let old_bytes = old.target.len() + old.message.len() + 32;
                guard.total_bytes = guard.total_bytes.saturating_sub(old_bytes);
            } else {
                guard.total_bytes = 0;
                break;
            }
        }
    }

    pub fn info(&self, target: impl Into<String>, msg: impl AsRef<str>) {
        self.record(DiagLevel::Info, target, msg);
    }

    pub fn warn(&self, target: impl Into<String>, msg: impl AsRef<str>) {
        self.record(DiagLevel::Warn, target, msg);
    }

    pub fn error(&self, target: impl Into<String>, msg: impl AsRef<str>) {
        self.record(DiagLevel::Error, target, msg);
    }

    pub fn debug(&self, target: impl Into<String>, msg: impl AsRef<str>) {
        self.record(DiagLevel::Debug, target, msg);
    }

    pub fn entries(&self) -> Vec<DiagEntry> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.entries.iter().cloned().collect()
    }

    pub fn export_text(&self) -> String {
        let entries = self.entries();
        let mut out = String::new();
        for e in entries {
            let lvl = match e.level {
                DiagLevel::Debug => "DEBUG",
                DiagLevel::Info => "INFO",
                DiagLevel::Warn => "WARN",
                DiagLevel::Error => "ERROR",
            };
            out.push_str(&format!("[{}] [{}] {}: {}\n", e.ts_ms, lvl, e.target, e.message));
        }
        out
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.entries.clear();
        guard.total_bytes = 0;
    }
}

/// Redacts Bearer/Basic tokens, `muho-pair://` payloads, private key PEM blocks, URL userinfo,
/// JSON secrets, and query bootstrap/code/passphrase tokens so no credential ever leaks into diagnostics.
pub fn redact_sensitive(input: &str) -> String {
    let mut s = input.to_string();

    // 1. PEM private keys (entire block)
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

    // 2. URL embedded credentials (scheme://user:pass@host)
    for scheme in ["https://", "http://", "wss://", "ws://", "ssh://"] {
        s = redact_url_userinfo(&s, scheme);
    }

    // 3. Bearer / Basic auth tokens (case-insensitive, arbitrary spaces/tabs after scheme)
    s = redact_auth_scheme_ci(&s, "bearer", "[REDACTED_TOKEN]");
    s = redact_auth_scheme_ci(&s, "basic", "[REDACTED_BASIC]");

    // 4. muho-pair:// URIs
    s = redact_after_prefix_ci(&s, "muho-pair://", "[REDACTED_PAIRING]");

    // 5. Query secrets (?bootstrap=, ?__muho_pboot=, ?code=, &token=, &passphrase=)
    for key in [
        "__muho_pboot=",
        "bootstrap=",
        "client_token=",
        "access_token=",
        "passphrase=",
        "password=",
        "token=",
        "code=",
    ] {
        s = redact_after_prefix_ci(&s, key, "[REDACTED]");
    }

    // 6. JSON string fields
    for field in [
        "\"client_token\"",
        "\"access_token\"",
        "\"authorization\"",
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
            // Authority ends at '/', '?', '#', whitespace, or delimiter
            let auth_end = rest
                .find(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '?' | '#' | '"' | '\'' | ',' | ')' | ']'))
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
            // Ensure word boundary before scheme and at least one horizontal space after it
            let boundary_ok = match_start == 0
                || !bytes[match_start - 1].is_ascii_alphanumeric();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_basic_url_userinfo_pairing_and_private_keys() {
        let raw = "Authorization: Bearer   secret_abc123 Basic dXNlcjpwYXNz url=https://alice:topsecret@mac.ts.net:3721/api?passphrase=xyz uri=muho-pair://eyJjb2RlIjoiMTIzIn0 json={\"client_token\": \"tok_999\", \"token\": \"t2\", \"access_token\": \"at3\", \"password\": \"pw123\"} key=-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef\n-----END OPENSSH PRIVATE KEY-----";
        let red = redact_sensitive(raw);
        for leaked in [
            "secret_abc123",
            "dXNlcjpwYXNz",
            "alice:topsecret",
            "xyz",
            "eyJjb2RlIjoiMTIzIn0",
            "tok_999",
            "t2",
            "at3",
            "pw123",
            "abcdef",
        ] {
            assert!(!red.contains(leaked), "leaked {leaked} in: {red}");
        }
        assert!(red.contains("[REDACTED_TOKEN]"));
        assert!(red.contains("[REDACTED_BASIC]"));
        assert!(red.contains("[REDACTED_USERINFO]@mac.ts.net:3721"));
        assert!(red.contains("[REDACTED_PAIRING]"));
        assert!(red.contains("[REDACTED_PRIVATE_KEY]"));
    }

    #[test]
    fn ring_buffer_enforces_size_limit_and_keeps_latest_entry() {
        let log = DiagLog::new(1024);
        for i in 0..100 {
            log.info("net", format!("line {i} payload 0123456789abcdef0123456789"));
        }
        let exported = log.export_text();
        assert!(exported.len() <= 2048);
        assert!(exported.contains("line 99"));
        assert!(!exported.contains("line 0 "));

        // Single huge line on a tiny ring buffer must be truncated, NOT evicted empty
        let small = DiagLog::new(1024);
        small.info("huge", "x".repeat(3000));
        assert_eq!(small.entries().len(), 1);
        assert!(small.entries()[0].message.ends_with("…[truncated]"));
    }
}
