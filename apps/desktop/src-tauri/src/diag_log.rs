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

pub fn log_line(scope: &str, message: &str) {
    let Some(lock) = LOGGER.get() else {
        return;
    };
    let clean: String = message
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
}
