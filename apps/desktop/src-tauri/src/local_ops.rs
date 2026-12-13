use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLocalPathResult {
    pub ok: bool,
    pub opened: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

fn build_clipboard_command(cmd_args: &[&str]) -> Command {
    let mut cmd = Command::new(cmd_args[0]);
    if cmd_args.len() > 1 {
        cmd.args(&cmd_args[1..]);
    }
    // macOS GUI-launched .app processes inherit POSIX/C locale (no LANG/LC_CTYPE), which causes
    // `/usr/bin/pbcopy` to silently exit 0 while writing an EMPTY string whenever stdin contains
    // any non-ASCII UTF-8 byte (e.g. Chinese text or TUI box-drawing symbols like `│` / `•`).
    #[cfg(target_os = "macos")]
    {
        cmd.env("LANG", "en_US.UTF-8");
        cmd.env("LC_CTYPE", "UTF-8");
    }
    cmd
}

/// Writes UTF-8 text to the current Desktop machine's native OS clipboard.
pub fn write_local_clipboard(text: &str) -> Result<usize, String> {
    let bytes = text.as_bytes();
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("剪贴板内容超过 2 MiB 限制".to_string());
    }

    #[cfg(target_os = "macos")]
    let candidates: &[&[&str]] = &[&["/usr/bin/pbcopy"], &["pbcopy"]];
    #[cfg(target_os = "windows")]
    let candidates: &[&[&str]] = &[&["clip"]];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[&[&str]] = &[
        &["wl-copy"],
        &["xclip", "-selection", "clipboard"],
        &["xsel", "--clipboard", "--input"],
    ];

    let mut last_err = "未检测到系统剪贴板工具".to_string();
    for cmd_args in candidates {
        let mut cmd = build_clipboard_command(cmd_args);
        // Use Stdio::null() for stderr so background-forking clipboard tools like xclip never hang wait()
        match cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(mut child) => {
                if let Some(mut stdin) = child.stdin.take() {
                    if let Err(e) = stdin.write_all(bytes) {
                        last_err = format!("写入 {} 失败: {e}", cmd_args[0]);
                        let _ = child.kill();
                        let _ = child.wait();
                        continue;
                    }
                }
                match child.wait() {
                    Ok(status) if status.success() => return Ok(bytes.len()),
                    Ok(status) => {
                        last_err = format!("{} 退出码 {:?}", cmd_args[0], status.code());
                    }
                    Err(e) => last_err = e.to_string(),
                }
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(last_err)
}

/// Opens an http(s):// URL in the current Desktop machine's default browser.
pub fn open_local_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("URL 格式无效: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("仅允许打开 http(s):// 链接，拒绝协议: {other}")),
    }
    spawn_os_open(parsed.as_str())?;
    Ok(parsed.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPathSpec {
    pub path: PathBuf,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

/// Parses file:// URLs, `~/...`, relative paths against `cwd`, and optional `:line[:col]` or `#L10C2` suffixes
/// with full parity against `packages/core/src/system/open-target.ts`.
pub fn parse_local_path_spec(
    raw_target: &str,
    cwd: Option<&str>,
    home_dir: Option<&Path>,
) -> Option<ParsedPathSpec> {
    let mut s = raw_target.trim().trim_matches(|c| matches!(c, '"' | '\'' | '`' | '<' | '>'));
    if s.is_empty() {
        return None;
    }

    let mut line: Option<u32> = None;
    let mut column: Option<u32> = None;

    // Strip `#L10` or `#L10C2` or `#L10-L20`
    if let Some(hash_idx) = s.rfind('#') {
        let frag = &s[hash_idx + 1..];
        if let Some(rest) = frag.strip_prefix('L').or_else(|| frag.strip_prefix('l')) {
            let mut parts = rest.split(|c| c == 'C' || c == 'c' || c == '-');
            if let Some(l_str) = parts.next() {
                if let Ok(l) = l_str.parse::<u32>() {
                    line = Some(l);
                    if let Some(c_str) = parts.next() {
                        if let Ok(col) = c_str.parse::<u32>() {
                            column = Some(col);
                        }
                    }
                    s = &s[..hash_idx];
                }
            }
        }
    }

    // Handle `file://...`
    let owned_file_path: String;
    if s.starts_with("file://") {
        if let Ok(u) = url::Url::parse(s) {
            if let Ok(pb) = u.to_file_path() {
                owned_file_path = pb.to_string_lossy().to_string();
                s = &owned_file_path;
            }
        }
    }

    // Strip trailing `:line:col` or `:line`
    if line.is_none() {
        let bytes = s.as_bytes();
        if let Some(last_colon) = s.rfind(':') {
            let tail = &s[last_colon + 1..];
            if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit()) {
                let first_num = tail.parse::<u32>().ok();
                let before = &s[..last_colon];
                if let Some(prev_colon) = before.rfind(':') {
                    let mid = &before[prev_colon + 1..];
                    if !mid.is_empty() && mid.bytes().all(|b| b.is_ascii_digit()) {
                        if let (Some(l), Some(c)) = (mid.parse::<u32>().ok(), first_num) {
                            line = Some(l);
                            column = Some(c);
                            s = &before[..prev_colon];
                        }
                    } else if let Some(l) = first_num {
                        if bytes.len() > 2 {
                            line = Some(l);
                            s = before;
                        }
                    }
                } else if let Some(l) = first_num {
                    if bytes.len() > 2 {
                        line = Some(l);
                        s = before;
                    }
                }
            }
        }
    }

    // Expand `~/`
    let expanded = if s == "~" {
        home_dir?.to_path_buf()
    } else if let Some(rest) = s.strip_prefix("~/") {
        home_dir?.join(rest)
    } else {
        let p = PathBuf::from(s);
        if p.is_absolute() {
            p
        } else {
            let base = cwd
                .map(PathBuf::from)
                .or_else(|| home_dir.map(Path::to_path_buf))?;
            base.join(p)
        }
    };

    Some(ParsedPathSpec {
        path: expanded,
        line,
        column,
    })
}

pub fn resolve_existing_local_path(
    target: &str,
    fallback_target: Option<&str>,
    cwd: Option<&str>,
    home_dir: Option<&Path>,
) -> Result<ParsedPathSpec, String> {
    if let Some(primary) = parse_local_path_spec(target, cwd, home_dir) {
        if primary.path.exists() {
            return Ok(primary);
        }
    }
    if let Some(fb) = fallback_target {
        if let Some(secondary) = parse_local_path_spec(fb, cwd, home_dir) {
            if secondary.path.exists() {
                return Ok(secondary);
            }
        }
    }
    Err(format!("本机路径不存在: {target}"))
}

pub fn open_local_path(
    target: &str,
    fallback_target: Option<&str>,
    cwd: Option<&str>,
) -> Result<OpenLocalPathResult, String> {
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    let resolved = resolve_existing_local_path(target, fallback_target, cwd, home.as_deref())?;
    let display = resolved.path.display().to_string();
    spawn_os_open(&display)?;
    Ok(OpenLocalPathResult {
        ok: true,
        opened: display,
        line: resolved.line,
        column: resolved.column,
    })
}

fn spawn_os_open(arg: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg("--").arg(arg);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", arg]);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(arg);
        c
    };

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法打开目标: {e}"))?;
    // Reap child asynchronously so macOS `open` / Linux `xdg-open` never accumulate <defunct> zombies
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_relative_tilde_line_col_and_hash_suffixes() {
        let home = PathBuf::from("/Users/tester");
        let a = parse_local_path_spec("~/docs/spec.md:42:8", None, Some(&home)).unwrap();
        assert_eq!(a.path, PathBuf::from("/Users/tester/docs/spec.md"));
        assert_eq!(a.line, Some(42));
        assert_eq!(a.column, Some(8));

        let b = parse_local_path_spec("src/main.rs#L15C4", Some("/repo"), Some(&home)).unwrap();
        assert_eq!(b.path, PathBuf::from("/repo/src/main.rs"));
        assert_eq!(b.line, Some(15));
        assert_eq!(b.column, Some(4));
    }

    #[test]
    fn falls_back_to_wrapped_target_when_primary_missing() {
        let dir = std::env::temp_dir();
        let tmp = dir.join(format!("muho-open-test-{}.txt", std::process::id()));
        std::fs::write(&tmp, "hi").unwrap();
        let res = resolve_existing_local_path(
            "nonexistent-wrapped-chunk.txt",
            Some(&format!("{}:12", tmp.display())),
            Some(&dir.display().to_string()),
            None,
        )
        .expect("should resolve fallback");
        assert_eq!(res.path, tmp);
        assert_eq!(res.line, Some(12));
        let _ = std::fs::remove_file(&tmp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_clipboard_command_forces_utf8_locale() {
        let cmd = build_clipboard_command(&["/usr/bin/pbcopy"]);
        assert_eq!(cmd.get_program(), "/usr/bin/pbcopy");
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|val| val.to_string_lossy().to_string()),
                )
            })
            .collect();
        assert!(envs.contains(&("LANG".to_string(), Some("en_US.UTF-8".to_string()))));
        assert!(envs.contains(&("LC_CTYPE".to_string(), Some("UTF-8".to_string()))));
    }
}
