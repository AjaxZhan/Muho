use crate::locale::{tr, tr_format};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_DOWNLOAD_FILE_BYTES: usize = 100 * 1024 * 1024;
const DOWNLOAD_PAYLOAD_MAGIC: &[u8; 4] = b"MHD1";
const DOWNLOAD_CHUNK_MAGIC: &[u8; 4] = b"MHD2";
const MAX_DOWNLOAD_NAME_BYTES: usize = 1024;
const DOWNLOAD_SESSION_TTL_SECS: u64 = 30 * 60;
const MAX_ACTIVE_DOWNLOAD_SESSIONS: usize = 16;

pub const DOWNLOAD_FLAG_CHUNK: u8 = 0;
pub const DOWNLOAD_FLAG_FINISH: u8 = 1;
pub const DOWNLOAD_FLAG_ABORT: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalClipboardImagePayload {
    pub mime: String,
    pub data_base64: String,
    pub bytes: usize,
}

pub fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF8") {
        return Some("image/gif");
    }
    if bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLocalPathResult {
    pub ok: bool,
    pub opened: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

fn build_clipboard_command(cmd_args: &[&str]) -> Command {
    let mut cmd = crate::background_command(cmd_args[0]);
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
        return Err(tr(
            "剪贴板内容超过 2 MiB 限制",
            "Clipboard content exceeds the 2 MiB limit.",
        )
        .to_string());
    }

    #[cfg(target_os = "macos")]
    let candidates: &[&[&str]] = &[&["/usr/bin/pbcopy"], &["pbcopy"]];
    #[cfg(target_os = "windows")]
    let candidates: &[&[&str]] = &[&[
        "powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-Command",
        "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
    ]];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[&[&str]] = &[
        &["wl-copy"],
        &["xclip", "-selection", "clipboard"],
        &["xsel", "--clipboard", "--input"],
    ];

    let mut last_err = tr(
        "未检测到系统剪贴板工具",
        "No system clipboard utility found.",
    )
    .to_string();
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
                        last_err = tr_format!(
                            "写入 {} 失败: {e}",
                            "Could not write to {}: {e}",
                            cmd_args[0]
                        );
                        let _ = child.kill();
                        let _ = child.wait();
                        continue;
                    }
                }
                match child.wait() {
                    Ok(status) if status.success() => return Ok(bytes.len()),
                    Ok(status) => {
                        last_err = tr_format!(
                            "{} 退出码 {:?}",
                            "{} exited with code {:?}",
                            cmd_args[0],
                            status.code()
                        );
                    }
                    Err(e) => last_err = e.to_string(),
                }
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(last_err)
}

/// Reads an image (PNG / TIFF converted to PNG / JPEG / GIF / WEBP) from the current
/// Desktop machine's native OS clipboard without touching any remote Server clipboard.
/// Returns `Ok(None)` cleanly when the clipboard holds no image (e.g. plain text or empty).
#[allow(dead_code)]
pub fn read_local_clipboard_image() -> Result<Option<LocalClipboardImagePayload>, String> {
    read_local_clipboard_image_with_options(true)
}

/// Variant allowing remote-server windows to disable `NSPasteboardTypeFileURL` disk reads so an
/// untrusted remote UI can only receive raw pasted image bitmaps, never arbitrary Finder file paths.
pub fn read_local_clipboard_image_with_options(
    allow_file_url: bool,
) -> Result<Option<LocalClipboardImagePayload>, String> {
    #[cfg(target_os = "macos")]
    {
        const JXA_SCRIPT_WITH_FILE_URL: &str = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
function run() {
  var MAX = 16 * 1024 * 1024;
  var pb = $.NSPasteboard.generalPasteboard;
  if (!pb || pb.isNil()) return '';

  var fileUrlStr = pb.stringForType($.NSPasteboardTypeFileURL);
  if (fileUrlStr && !fileUrlStr.isNil()) {
    var url = $.NSURL.URLWithString(fileUrlStr);
    if (url && !url.isNil() && url.isFileURL) {
      var filePath = ObjC.unwrap(url.path);
      if (!/\.(png|jpe?g|gif|webp)$/i.test(filePath)) {
        return '';
      }
      var fm = $.NSFileManager.defaultManager;
      var attrs = fm.attributesOfItemAtPathError(filePath, null);
      if (!attrs || attrs.isNil()) return '';
      var sizeNum = attrs.objectForKey($.NSFileSize);
      var fsize = sizeNum && !sizeNum.isNil() ? Number(ObjC.unwrap(sizeNum)) : 0;
      if (fsize <= 0) return '';
      if (fsize > MAX) return '__TOO_LARGE__';
      var data = $.NSData.dataWithContentsOfFile(filePath);
      if (data && !data.isNil() && data.length > 0) {
        if (data.length > MAX) return '__TOO_LARGE__';
        return ObjC.unwrap(data.base64EncodedStringWithOptions(0));
      }
      return '';
    }
  }

  var png = pb.dataForType($.NSPasteboardTypePNG);
  if (png && !png.isNil() && png.length > 0) {
    if (png.length > MAX) return '__TOO_LARGE__';
    return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  }

  var tiff = pb.dataForType($.NSPasteboardTypeTIFF);
  if (tiff && !tiff.isNil() && tiff.length > 0) {
    if (tiff.length > MAX * 3) return '__TOO_LARGE__';
    var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    if (rep && !rep.isNil()) {
      var conv = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      if (conv && !conv.isNil() && conv.length > 0) {
        if (conv.length > MAX) return '__TOO_LARGE__';
        return ObjC.unwrap(conv.base64EncodedStringWithOptions(0));
      }
    }
  }

  var jpg = pb.dataForType($('public.jpeg'));
  if (jpg && !jpg.isNil() && jpg.length > 0) {
    if (jpg.length > MAX) return '__TOO_LARGE__';
    return ObjC.unwrap(jpg.base64EncodedStringWithOptions(0));
  }

  return '';
}
"#;
        const JXA_SCRIPT_BITMAP_ONLY: &str = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
function run() {
  var MAX = 16 * 1024 * 1024;
  var pb = $.NSPasteboard.generalPasteboard;
  if (!pb || pb.isNil()) return '';

  // Skip Finder file URLs entirely for remote Server windows
  var fileUrlStr = pb.stringForType($.NSPasteboardTypeFileURL);
  if (fileUrlStr && !fileUrlStr.isNil()) return '';

  var png = pb.dataForType($.NSPasteboardTypePNG);
  if (png && !png.isNil() && png.length > 0) {
    if (png.length > MAX) return '__TOO_LARGE__';
    return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  }

  var tiff = pb.dataForType($.NSPasteboardTypeTIFF);
  if (tiff && !tiff.isNil() && tiff.length > 0) {
    if (tiff.length > MAX * 3) return '__TOO_LARGE__';
    var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    if (rep && !rep.isNil()) {
      var conv = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      if (conv && !conv.isNil() && conv.length > 0) {
        if (conv.length > MAX) return '__TOO_LARGE__';
        return ObjC.unwrap(conv.base64EncodedStringWithOptions(0));
      }
    }
  }

  var jpg = pb.dataForType($('public.jpeg'));
  if (jpg && !jpg.isNil() && jpg.length > 0) {
    if (jpg.length > MAX) return '__TOO_LARGE__';
    return ObjC.unwrap(jpg.base64EncodedStringWithOptions(0));
  }

  return '';
}
"#;
        let script = if allow_file_url {
            JXA_SCRIPT_WITH_FILE_URL
        } else {
            JXA_SCRIPT_BITMAP_ONLY
        };
        let output = Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", script])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| {
                tr_format!(
                    "读取本机剪贴板图片失败: {e}",
                    "Could not read the local clipboard image: {e}"
                )
            })?;
        if !output.status.success() {
            return Ok(None);
        }
        let raw_b64 = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw_b64.is_empty() {
            return Ok(None);
        }
        if raw_b64 == "__TOO_LARGE__" {
            return Err(tr(
                "剪贴板图片超过 16 MiB 限制",
                "The clipboard image exceeds the 16 MiB limit.",
            )
            .to_string());
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&raw_b64)
            .map_err(|e| {
                tr_format!(
                    "解码剪贴板图片失败: {e}",
                    "Could not decode the clipboard image: {e}"
                )
            })?;
        if decoded.len() > MAX_IMAGE_BYTES {
            return Err(tr(
                "剪贴板图片超过 16 MiB 限制",
                "The clipboard image exceeds the 16 MiB limit.",
            )
            .to_string());
        }
        let Some(mime) = detect_image_mime(&decoded) else {
            return Ok(None);
        };
        return Ok(Some(LocalClipboardImagePayload {
            mime: mime.to_string(),
            data_base64: raw_b64,
            bytes: decoded.len(),
        }));
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = allow_file_url;
        let candidates: &[&[&str]] = &[
            &["wl-paste", "--no-newline", "--type", "image/png"],
            &["xclip", "-selection", "clipboard", "-t", "image/png", "-o"],
        ];
        for cmd_args in candidates {
            let Ok(output) = Command::new(cmd_args[0])
                .args(&cmd_args[1..])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
            else {
                continue;
            };
            if !output.status.success() || output.stdout.is_empty() {
                continue;
            }
            if output.stdout.len() > MAX_IMAGE_BYTES {
                return Err(tr(
                    "剪贴板图片超过 16 MiB 限制",
                    "The clipboard image exceeds the 16 MiB limit.",
                )
                .to_string());
            }
            if let Some(mime) = detect_image_mime(&output.stdout) {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&output.stdout);
                return Ok(Some(LocalClipboardImagePayload {
                    mime: mime.to_string(),
                    data_base64: b64,
                    bytes: output.stdout.len(),
                }));
            }
        }
        return Ok(None);
    }

    #[cfg(target_os = "windows")]
    {
        let _ = allow_file_url;
        let output = crate::background_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", r#"
                $ErrorActionPreference = 'Stop'
                Add-Type -AssemblyName System.Windows.Forms
                if ([Windows.Forms.Clipboard]::ContainsFileDropList()) { exit 0 }
                $image = [Windows.Forms.Clipboard]::GetImage()
                if ($null -eq $image) { exit 0 }
                $stream = New-Object IO.MemoryStream
                $image.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
                if ($stream.Length -gt 16MB) { exit 2 }
                $stream.WriteTo([Console]::OpenStandardOutput())
            "#])
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.code() == Some(2) || output.stdout.len() > MAX_IMAGE_BYTES {
            return Err(tr("剪贴板图片超过 16 MiB 限制", "The clipboard image exceeds the 16 MiB limit.").into());
        }
        if !output.status.success() {
            return Err(tr("无法读取剪贴板图片", "Could not read the clipboard image.").into());
        }
        Ok(detect_image_mime(&output.stdout).map(|mime| LocalClipboardImagePayload {
            mime: mime.to_string(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(&output.stdout),
            bytes: output.stdout.len(),
        }))
    }
}

/// Opens an http(s):// URL in the current Desktop machine's default browser.
pub fn open_local_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed)
        .map_err(|e| tr_format!("URL 格式无效: {e}", "Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(tr_format!(
                "仅允许打开 http(s):// 链接，拒绝协议: {other}",
                "Only HTTP and HTTPS links are supported. Rejected protocol: {other}"
            ))
        }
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
    Err(tr_format!(
        "本机路径不存在: {target}",
        "Local path does not exist: {target}"
    ))
}

pub fn open_local_path(
    target: &str,
    fallback_target: Option<&str>,
    cwd: Option<&str>,
) -> Result<OpenLocalPathResult, String> {
    if is_unc_network_path(target)
        || fallback_target.is_some_and(is_unc_network_path)
    {
        return Err(tr(
            "拒绝打开网络共享路径（UNC）",
            "Refusing to open network UNC paths.",
        )
        .to_string());
    }
    let home = std::env::home_dir();
    let resolved = resolve_existing_local_path(target, fallback_target, cwd, home.as_deref())?;
    let display = resolved.path.display().to_string();
    if is_unc_network_path(&display) {
        return Err(tr(
            "拒绝打开网络共享路径（UNC）",
            "Refusing to open network UNC paths.",
        )
        .to_string());
    }
    spawn_os_open(&display)?;
    Ok(OpenLocalPathResult {
        ok: true,
        opened: display,
        line: resolved.line,
        column: resolved.column,
    })
}

/// Safe reveal-only alternative used for remote Server windows: highlights the file in Finder /
/// Explorer or opens its parent folder instead of launching executables or scripts (STRIDE C-01).
pub fn reveal_local_path(
    target: &str,
    fallback_target: Option<&str>,
    cwd: Option<&str>,
) -> Result<OpenLocalPathResult, String> {
    if is_unc_network_path(target)
        || fallback_target.is_some_and(is_unc_network_path)
    {
        return Err(tr(
            "拒绝访问网络共享路径（UNC）",
            "Refusing to access network UNC paths.",
        )
        .to_string());
    }
    let home = std::env::home_dir();
    let resolved = resolve_existing_local_path(target, fallback_target, cwd, home.as_deref())?;
    let display = resolved.path.display().to_string();
    if is_unc_network_path(&display) {
        return Err(tr(
            "拒绝访问网络共享路径（UNC）",
            "Refusing to access network UNC paths.",
        )
        .to_string());
    }
    spawn_os_reveal(&resolved.path)?;
    Ok(OpenLocalPathResult {
        ok: true,
        opened: display,
        line: resolved.line,
        column: resolved.column,
    })
}

fn is_unc_network_path(raw: &str) -> bool {
    let t = raw.trim().trim_matches(|c| matches!(c, '"' | '\'' | '`' | '<' | '>'));
    t.starts_with("\\\\") || t.starts_with("//")
}

const MAX_TEMP_HTML_BYTES: usize = 16 * 1024 * 1024;
const PREVIEW_TTL_SECS: u64 = 24 * 60 * 60;
const PREVIEW_MAX_FILES: usize = 30;

fn sanitize_html_filename(raw_name: &str) -> String {
    let base = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("preview.html")
        .trim();
    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    cleaned = cleaned.trim_matches('.').to_string();
    if cleaned.is_empty() {
        cleaned = "preview.html".to_string();
    }
    let lower = cleaned.to_ascii_lowercase();
    if !lower.ends_with(".html") && !lower.ends_with(".htm") {
        cleaned.push_str(".html");
    }
    if cleaned.len() > 80 {
        let ext = if cleaned.to_ascii_lowercase().ends_with(".htm") {
            ".htm"
        } else {
            ".html"
        };
        let stem_max = 80 - ext.len();
        cleaned = format!("{}{}", &cleaned[..stem_max], ext);
    }
    cleaned
}

fn short_stable_hex(input: &str) -> String {
    // FNV-1a 64-bit hash — deterministic, zero extra deps, avoids filename collisions across paths
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn cleanup_preview_dir(dir: &Path, now: std::time::SystemTime, max_age_secs: u64, max_files: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let max_age = std::time::Duration::from_secs(max_age_secs);
    let mut kept: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        let expired = now
            .duration_since(modified)
            .map(|age| age > max_age)
            .unwrap_or(false);
        if expired {
            let _ = std::fs::remove_file(&path);
        } else if !path.extension().is_some_and(|ext| ext == "tmp") {
            kept.push((modified, path));
        }
    }
    if kept.len() > max_files {
        // Sort newest-first and remove the oldest excess files
        kept.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old_path) in kept.into_iter().skip(max_files) {
            let _ = std::fs::remove_file(old_path);
        }
    }
}

fn write_temp_html_in_dir(
    dir: &Path,
    name: &str,
    html: &str,
    source_key: Option<&str>,
) -> Result<PathBuf, String> {
    let bytes = html.as_bytes();
    if bytes.len() > MAX_TEMP_HTML_BYTES {
        return Err(tr(
            "HTML 文件超过 16 MiB 限制",
            "The HTML file exceeds the 16 MiB limit.",
        )
        .to_string());
    }
    let safe_name = sanitize_html_filename(name);
    let hash = short_stable_hex(source_key.unwrap_or(&safe_name));
    write_preview(dir, &format!("{}-{safe_name}", &hash[..10]), bytes)
}

fn write_preview(dir: &Path, filename: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| {
        tr_format!(
            "无法创建临时预览目录: {e}",
            "Could not create the temporary preview directory: {e}"
        )
    })?;
    let meta = std::fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(tr("临时预览目录无效", "Invalid temporary preview directory.").into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    cleanup_preview_dir(
        dir,
        std::time::SystemTime::now(),
        PREVIEW_TTL_SECS,
        PREVIEW_MAX_FILES.saturating_sub(1),
    );

    let target = dir.join(filename);
    let tmp = dir.join(format!(".muho-{}.tmp", crate::servers::random_hex(12)));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp).map_err(|e| {
        tr_format!(
            "无法创建预览文件: {e}",
            "Could not create preview file: {e}"
        )
    })?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if let Err(err) = result.and_then(|_| std::fs::rename(&tmp, &target)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(tr_format!(
            "无法保存预览文件: {err}",
            "Could not save preview file: {err}"
        ));
    }
    Ok(target)
}

fn write_image_preview(dir: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(tr(
            "图片超过 16 MiB 限制",
            "The image exceeds the 16 MiB limit.",
        )
        .into());
    }
    // Use the actual image signature, never a remote path or file extension.
    let extension = match detect_image_mime(bytes) {
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        Some("image/gif") => "gif",
        Some("image/webp") => "webp",
        _ => return Err(tr("不支持的图片格式", "Unsupported image format.").into()),
    };
    let filename = format!("muho-{}.{extension}", crate::servers::random_hex(12));
    write_preview(dir, &filename, bytes)
}

pub fn open_temp_image(dir: &Path, bytes: &[u8]) -> Result<(), String> {
    let path = write_image_preview(dir, bytes)?;
    spawn_os_open(&path.to_string_lossy())
}

/// Writes a fetched HTML file into the private app cache preview directory (auto-pruned by 24h TTL
/// + max 30 files) and opens it in the local machine's default web browser.
pub fn open_temp_html_in_browser(
    dir: &Path,
    name: &str,
    html: &str,
    source_key: Option<&str>,
) -> Result<String, String> {
    let target = write_temp_html_in_dir(dir, name, html, source_key)?;
    let display = target.display().to_string();
    spawn_os_open(&display)?;
    Ok(display)
}

pub fn save_excalidraw_copy(dir: &Path, name: &str, content: &str) -> Result<PathBuf, String> {
    if content.len() > 16 * 1024 * 1024 {
        return Err(tr(
            "图纸超过 16 MiB 限制",
            "The drawing exceeds the 16 MiB limit.",
        )
        .into());
    }
    #[derive(Deserialize)]
    struct Scene {
        r#type: String,
        #[serde(rename = "elements")]
        _elements: Vec<serde::de::IgnoredAny>,
    }
    let scene: Scene = serde_json::from_str(content)
        .map_err(|_| tr("无效的 Excalidraw 图纸", "Invalid Excalidraw drawing."))?;
    if scene.r#type != "excalidraw" {
        return Err(tr("无效的 Excalidraw 图纸", "Invalid Excalidraw drawing.").into());
    }

    // The remote server supplies only a suggested name. Keep the directory and extension local.
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let stem = base
        .strip_suffix(".excalidraw")
        .unwrap_or(base)
        .trim_matches([' ', '.']);
    let stem: String = stem
        .chars()
        .take(56)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = if stem.is_empty() { "drawing" } else { &stem };
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for index in 0..1000 {
        let suffix = if index == 0 {
            String::new()
        } else {
            format!(" ({index})")
        };
        let path = dir.join(format!("{stem}{suffix}.excalidraw"));
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(tr_format!(
                    "无法在下载文件夹创建图纸：{e}",
                    "Could not create the drawing in Downloads: {e}"
                ))
            }
        };
        if let Err(e) = file
            .write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
        {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(tr_format!(
                "无法保存图纸：{e}",
                "Could not save the drawing: {e}"
            ));
        }
        return Ok(path);
    }
    Err(tr(
        "下载文件夹中同名图纸过多",
        "Too many drawings with this name in Downloads.",
    )
    .into())
}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let upper = stem.trim().to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn split_sanitized_download_filename(raw_name: &str) -> (String, String) {
    let base = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == ' ' || c == '.');
    if trimmed.is_empty() {
        return ("download".to_string(), String::new());
    }

    let (raw_stem, raw_ext) = match trimmed.rfind('.') {
        Some(dot_idx) if dot_idx > 0 && dot_idx + 1 < trimmed.len() => {
            let candidate_ext = &trimmed[dot_idx..];
            if candidate_ext.chars().count() <= 16
                && candidate_ext
                    .chars()
                    .skip(1)
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
            {
                (&trimmed[..dot_idx], candidate_ext)
            } else {
                (trimmed, "")
            }
        }
        _ => (trimmed, ""),
    };

    let mut stem: String = raw_stem
        .trim_matches(|c| c == ' ' || c == '.')
        .chars()
        .take(100)
        .collect();
    if stem.is_empty() {
        stem = "download".to_string();
    } else if is_windows_reserved_stem(&stem) {
        stem = format!("_{stem}");
    }
    (stem, raw_ext.to_string())
}

/// Parses a `MHD1` framed binary download payload (`[b"MHD1"][u32 BE name_len][utf8 name][bytes]`)
/// and writes it into `dir` (typically the user's Downloads folder) without overwriting existing files.
pub fn save_downloaded_file_payload(dir: &Path, raw_payload: &[u8]) -> Result<PathBuf, String> {
    if raw_payload.len() < 8 || &raw_payload[..4] != DOWNLOAD_PAYLOAD_MAGIC {
        return Err(tr("无效的下载文件载荷", "Invalid downloaded file payload.").into());
    }
    let name_len = u32::from_be_bytes([
        raw_payload[4],
        raw_payload[5],
        raw_payload[6],
        raw_payload[7],
    ]) as usize;
    if name_len == 0 || name_len > MAX_DOWNLOAD_NAME_BYTES || 8 + name_len > raw_payload.len() {
        return Err(tr("下载文件名无效", "Invalid downloaded filename.").into());
    }
    let name = std::str::from_utf8(&raw_payload[8..8 + name_len])
        .map_err(|_| tr("下载文件名编码无效", "Invalid UTF-8 download filename.").to_string())?;
    let bytes = &raw_payload[8 + name_len..];
    save_downloaded_file(dir, name, bytes)
}

pub fn save_downloaded_file(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() > MAX_DOWNLOAD_FILE_BYTES {
        return Err(tr(
            "文件超过 100 MiB 下载限制",
            "The file exceeds the 100 MiB download limit.",
        )
        .into());
    }
    std::fs::create_dir_all(dir).map_err(|e| {
        tr_format!(
            "无法访问下载文件夹：{e}",
            "Could not access the Downloads folder: {e}"
        )
    })?;
    let (stem, ext) = split_sanitized_download_filename(name);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for index in 0..1000 {
        let suffix = if index == 0 {
            String::new()
        } else {
            format!(" ({index})")
        };
        let path = dir.join(format!("{stem}{suffix}{ext}"));
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(tr_format!(
                    "无法在下载文件夹创建文件：{e}",
                    "Could not create the file in Downloads: {e}"
                ))
            }
        };
        if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(tr_format!(
                "无法保存下载文件：{e}",
                "Could not save the downloaded file: {e}"
            ));
        }
        return Ok(path);
    }
    Err(tr(
        "下载文件夹中同名文件过多",
        "Too many files with this name in Downloads.",
    )
    .into())
}

pub fn sanitized_download_filename(raw_name: &str) -> String {
    let (stem, ext) = split_sanitized_download_filename(raw_name);
    format!("{stem}{ext}")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedDownloadDestination {
    pub token: String,
    pub path: String,
}

#[derive(Debug)]
struct ActiveDownloadSession {
    dest_path: PathBuf,
    tmp_path: PathBuf,
    file: Option<std::fs::File>,
    written_bytes: usize,
    created_at: std::time::Instant,
}

#[derive(Default)]
pub struct DownloadSessionManager {
    sessions: std::sync::Mutex<std::collections::HashMap<String, ActiveDownloadSession>>,
}

impl DownloadSessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_target(&self, dest_path: PathBuf) -> Result<(String, PathBuf), String> {
        let parent = dest_path.parent().ok_or_else(|| {
            tr("无效的保存路径", "Invalid save destination.").to_string()
        })?;
        if !parent.is_dir() {
            return Err(tr(
                "所选保存目录不存在",
                "The selected destination directory does not exist.",
            )
            .into());
        }
        let token = crate::servers::random_hex(16);
        let tmp_path = parent.join(format!(".muho-dl-{token}.tmp"));

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| "Download session lock poisoned".to_string())?;
        let now = std::time::Instant::now();
        let ttl = std::time::Duration::from_secs(DOWNLOAD_SESSION_TTL_SECS);
        let expired: Vec<String> = guard
            .iter()
            .filter(|(_, s)| now.duration_since(s.created_at) > ttl)
            .map(|(k, _)| k.clone())
            .collect();
        for key in expired {
            if let Some(mut old) = guard.remove(&key) {
                old.file.take();
                let _ = std::fs::remove_file(&old.tmp_path);
            }
        }
        if guard.len() >= MAX_ACTIVE_DOWNLOAD_SESSIONS {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, s)| s.created_at)
                .map(|(k, _)| k.clone())
            {
                if let Some(mut old) = guard.remove(&oldest_key) {
                    old.file.take();
                    let _ = std::fs::remove_file(&old.tmp_path);
                }
            }
        }
        guard.insert(
            token.clone(),
            ActiveDownloadSession {
                dest_path: dest_path.clone(),
                tmp_path,
                file: None,
                written_bytes: 0,
                created_at: now,
            },
        );
        Ok((token, dest_path))
    }

    pub fn handle_chunk_payload(&self, raw_payload: &[u8]) -> Result<Option<PathBuf>, String> {
        if raw_payload.len() < 7 || &raw_payload[..4] != DOWNLOAD_CHUNK_MAGIC {
            return Err(tr("无效的下载数据块", "Invalid download chunk payload.").into());
        }
        let flags = raw_payload[4];
        if !matches!(
            flags,
            DOWNLOAD_FLAG_CHUNK | DOWNLOAD_FLAG_FINISH | DOWNLOAD_FLAG_ABORT
        ) {
            return Err(tr("无效的下载控制标志", "Invalid download chunk flag.").into());
        }
        let token_len = u16::from_be_bytes([raw_payload[5], raw_payload[6]]) as usize;
        if token_len == 0 || token_len > 128 || 7 + token_len > raw_payload.len() {
            return Err(tr("下载会话令牌无效", "Invalid download session token.").into());
        }
        let token = std::str::from_utf8(&raw_payload[7..7 + token_len])
            .map_err(|_| tr("下载会话令牌编码无效", "Invalid download token encoding.").to_string())?;
        let chunk = &raw_payload[7 + token_len..];

        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| "Download session lock poisoned".to_string())?;

        if flags == DOWNLOAD_FLAG_ABORT {
            if let Some(mut session) = guard.remove(token) {
                session.file.take();
                let _ = std::fs::remove_file(&session.tmp_path);
            }
            return Ok(None);
        }

        let Some(session) = guard.get_mut(token) else {
            return Err(tr(
                "下载会话不存在或已过期，请重新下载",
                "Download session expired or not found. Please start again.",
            )
            .into());
        };

        let next_total = session.written_bytes.saturating_add(chunk.len());
        if next_total > MAX_DOWNLOAD_FILE_BYTES {
            if let Some(mut removed) = guard.remove(token) {
                removed.file.take();
                let _ = std::fs::remove_file(&removed.tmp_path);
            }
            return Err(tr(
                "文件超过 100 MiB 下载限制",
                "The file exceeds the 100 MiB download limit.",
            )
            .into());
        }

        if session.file.is_none() {
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&session.tmp_path) {
                Ok(f) => session.file = Some(f),
                Err(e) => {
                    guard.remove(token);
                    return Err(tr_format!(
                        "无法创建临时下载文件：{e}",
                        "Could not create temporary download file: {e}"
                    ));
                }
            }
        }

        if !chunk.is_empty() {
            if let Some(ref mut file) = session.file {
                if let Err(e) = file.write_all(chunk) {
                    if let Some(mut removed) = guard.remove(token) {
                        removed.file.take();
                        let _ = std::fs::remove_file(&removed.tmp_path);
                    }
                    return Err(tr_format!(
                        "写入下载文件失败：{e}",
                        "Could not write downloaded data: {e}"
                    ));
                }
                session.written_bytes = next_total;
            }
        }

        if flags == DOWNLOAD_FLAG_FINISH {
            let mut session = guard.remove(token).expect("session checked above");
            let sync_res = if let Some(file) = session.file.take() {
                file.sync_all()
            } else {
                Ok(())
            };
            if let Err(e) = sync_res.and_then(|_| std::fs::rename(&session.tmp_path, &session.dest_path)) {
                let _ = std::fs::remove_file(&session.tmp_path);
                return Err(tr_format!(
                    "无法保存下载文件：{e}",
                    "Could not finalize the downloaded file: {e}"
                ));
            }
            return Ok(Some(session.dest_path));
        }

        Ok(None)
    }
}

#[cfg(target_os = "macos")]
pub fn pick_save_destination_macos(
    default_dir: Option<&Path>,
    suggested_name: &str,
) -> Result<Option<PathBuf>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSSavePanel};
    use objc2_foundation::{NSString, NSURL};

    objc2::rc::autoreleasepool(|_| {
        let Some(mtm) = MainThreadMarker::new() else {
            return Err(tr("保存对话框必须在主线程打开", "Save dialog must run on main thread.").into());
        };
        let panel = NSSavePanel::savePanel(mtm);
        panel.setCanCreateDirectories(true);
        let safe_name = sanitized_download_filename(suggested_name);
        panel.setNameFieldStringValue(&NSString::from_str(&safe_name));
        if let Some(dir) = default_dir.filter(|d| d.is_dir()) {
            let dir_str = dir.to_string_lossy();
            let dir_url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&dir_str), true);
            panel.setDirectoryURL(Some(&dir_url));
        }
        let response = panel.runModal();
        if response == NSModalResponseOK {
            if let Some(url) = panel.URL() {
                if let Some(path_ns) = url.path() {
                    return Ok(Some(PathBuf::from(path_ns.to_string())));
                }
            }
        }
        Ok(None)
    })
}

#[cfg(target_os = "windows")]
pub fn pick_save_destination_other(
    default_dir: Option<&Path>,
    suggested_name: &str,
) -> Result<Option<PathBuf>, String> {
    let safe_name = sanitized_download_filename(suggested_name);
    let initial_dir = default_dir
        .filter(|d| d.is_dir())
        .map(|d| d.display().to_string())
        .unwrap_or_default();
    let script = r#"
        Add-Type -AssemblyName System.Windows.Forms
        $dlg = New-Object System.Windows.Forms.SaveFileDialog
        $dlg.FileName = $env:MUHO_SAVE_NAME
        if ($env:MUHO_SAVE_DIR) { $dlg.InitialDirectory = $env:MUHO_SAVE_DIR }
        $dlg.OverwritePrompt = $true
        if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            [Console]::OutputEncoding = [Text.Encoding]::UTF8
            [Console]::Out.Write($dlg.FileName)
        }
    "#;
    let output = crate::background_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
        .env("MUHO_SAVE_NAME", safe_name)
        .env("MUHO_SAVE_DIR", initial_dir)
        .output()
        .map_err(|e| tr_format!("无法打开保存对话框：{e}", "Could not open Save dialog: {e}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if chosen.is_empty() {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(chosen)))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn pick_save_destination_other(
    default_dir: Option<&Path>,
    suggested_name: &str,
) -> Result<Option<PathBuf>, String> {
    let safe_name = sanitized_download_filename(suggested_name);
    let default_target = default_dir
        .filter(|d| d.is_dir())
        .map(|d| d.join(&safe_name))
        .unwrap_or_else(|| PathBuf::from(&safe_name));
    let default_str = default_target.to_string_lossy().to_string();

    if let Ok(out) = Command::new("zenity")
        .args([
            "--file-selection",
            "--save",
            "--confirm-overwrite",
            &format!("--filename={default_str}"),
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            let chosen = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !chosen.is_empty() {
                return Ok(Some(PathBuf::from(chosen)));
            }
        }
        return Ok(None);
    }
    if let Ok(out) = Command::new("kdialog")
        .args(["--getsavefilename", &default_str])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            let chosen = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !chosen.is_empty() {
                return Ok(Some(PathBuf::from(chosen)));
            }
        }
        return Ok(None);
    }
    Err(tr(
        "未检测到系统保存对话框工具（zenity/kdialog）",
        "No system file save dialog utility found (zenity/kdialog).",
    )
    .into())
}

fn spawn_os_reveal(path: &Path) -> Result<(), String> {
    let target_str = path.to_string_lossy().to_string();
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        if path.is_dir() {
            c.arg("--").arg(&target_str);
        } else {
            c.arg("-R").arg("--").arg(&target_str);
        }
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = crate::background_command("explorer.exe");
        if path.is_dir() {
            c.arg(&target_str);
        } else {
            c.arg(format!("/select,{target_str}"));
        }
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        let mut c = Command::new("xdg-open");
        c.arg(dir.to_string_lossy().as_ref());
        c
    };

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| tr_format!("无法在文件管理器中显示目标: {e}", "Could not reveal target: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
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
        let mut c = crate::background_command("rundll32.exe");
        c.args(["url.dll,FileProtocolHandler", arg]);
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
        .map_err(|e| tr_format!("无法打开目标: {e}", "Could not open the target: {e}"))?;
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
    fn streams_download_chunks_atomically_and_cleans_up_on_abort() {
        let dir =
            std::env::temp_dir().join(format!("muho-stream-{}", crate::servers::random_hex(8)));
        std::fs::create_dir(&dir).unwrap();
        let manager = DownloadSessionManager::new();

        let make_frame = |flags: u8, token: &str, chunk: &[u8]| -> Vec<u8> {
            let tb = token.as_bytes();
            let mut out = Vec::with_capacity(7 + tb.len() + chunk.len());
            out.extend_from_slice(b"MHD2");
            out.push(flags);
            out.extend_from_slice(&(tb.len() as u16).to_be_bytes());
            out.extend_from_slice(tb);
            out.extend_from_slice(chunk);
            out
        };

        let dest = dir.join("深圳中考化学贯通复习讲义.pdf");
        let (token, _) = manager.register_target(dest.clone()).unwrap();
        assert_eq!(
            manager
                .handle_chunk_payload(&make_frame(DOWNLOAD_FLAG_CHUNK, &token, b"%PDF-"))
                .unwrap(),
            None
        );
        // Destination file does not appear until final atomic rename
        assert!(!dest.exists());
        let saved = manager
            .handle_chunk_payload(&make_frame(DOWNLOAD_FLAG_FINISH, &token, b"1.7\n%%EOF"))
            .unwrap();
        assert_eq!(saved, Some(dest.clone()));
        assert_eq!(std::fs::read(&dest).unwrap(), b"%PDF-1.7\n%%EOF");

        // Reusing a finalized token is rejected
        assert!(manager
            .handle_chunk_payload(&make_frame(DOWNLOAD_FLAG_CHUNK, &token, b"more"))
            .is_err());

        // Abort deletes temporary file cleanly
        let dest2 = dir.join("cancelled.pdf");
        let (token2, _) = manager.register_target(dest2.clone()).unwrap();
        manager
            .handle_chunk_payload(&make_frame(DOWNLOAD_FLAG_CHUNK, &token2, b"partial"))
            .unwrap();
        assert_eq!(
            manager
                .handle_chunk_payload(&make_frame(DOWNLOAD_FLAG_ABORT, &token2, b""))
                .unwrap(),
            None
        );
        assert!(!dest2.exists());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_downloaded_files_with_unicode_names_and_deduplication() {
        let dir =
            std::env::temp_dir().join(format!("muho-dl-{}", crate::servers::random_hex(8)));
        std::fs::create_dir(&dir).unwrap();

        let make_payload = |name: &str, body: &[u8]| -> Vec<u8> {
            let name_bytes = name.as_bytes();
            let mut out = Vec::with_capacity(8 + name_bytes.len() + body.len());
            out.extend_from_slice(b"MHD1");
            out.extend_from_slice(&(name_bytes.len() as u32).to_be_bytes());
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(body);
            out
        };

        let pdf_bytes = b"%PDF-1.7\nhello world\n%%EOF\n";
        let p1 = save_downloaded_file_payload(
            &dir,
            &make_payload("../../深圳中考化学贯通复习讲义.pdf", pdf_bytes),
        )
        .unwrap();
        assert_eq!(p1, dir.join("深圳中考化学贯通复习讲义.pdf"));
        assert_eq!(std::fs::read(&p1).unwrap(), pdf_bytes);

        let p2 = save_downloaded_file_payload(
            &dir,
            &make_payload("深圳中考化学贯通复习讲义.pdf", b"v2"),
        )
        .unwrap();
        assert_eq!(p2, dir.join("深圳中考化学贯通复习讲义 (1).pdf"));
        assert_eq!(std::fs::read(&p2).unwrap(), b"v2");
        assert_eq!(std::fs::read(&p1).unwrap(), pdf_bytes);

        // Windows reserved stem & forbidden chars are sanitized
        let p3 = save_downloaded_file_payload(&dir, &make_payload("CON.txt", b"safe")).unwrap();
        assert_eq!(p3, dir.join("_CON.txt"));

        // Invalid magic or truncated header is rejected
        assert!(save_downloaded_file_payload(&dir, b"BAD1\0\0\0\x01a").is_err());
        assert!(save_downloaded_file_payload(&dir, b"MHD1\0\0\0\x05ab").is_err());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_only_excalidraw_scenes_without_overwriting_downloads() {
        let dir = std::env::temp_dir().join(format!("muho-scene-{}", crate::servers::random_hex(8)));
        std::fs::create_dir(&dir).unwrap();
        let scene = r#"{"type":"excalidraw","elements":[],"files":{}}"#;
        let first = save_excalidraw_copy(&dir, "../../图 1.excalidraw", scene).unwrap();
        assert_eq!(first, dir.join("图 1.excalidraw"));
        std::fs::write(&first, "local changes").unwrap();
        let copy = save_excalidraw_copy(&dir, "图 1.excalidraw", scene).unwrap();
        assert_eq!(copy, dir.join("图 1 (1).excalidraw"));
        assert_eq!(std::fs::read_to_string(copy).unwrap(), scene);
        assert_eq!(std::fs::read_to_string(first).unwrap(), "local changes");
        assert!(save_excalidraw_copy(&dir, "wrong", r#"{"type":"other","elements":[]}"#).is_err());
        assert!(save_excalidraw_copy(&dir, "bad", r#"{"type":"excalidraw"}"#).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }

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

    #[test]
    fn sanitizes_and_writes_temp_html_with_cleanup() {
        let dir = std::env::temp_dir().join(format!("muho-html-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let p1 = write_temp_html_in_dir(&dir, "../../evil/report 1", "<h1>ok</h1>", Some("/a/b.html"))
            .expect("should write sanitized html");
        let fname = p1.file_name().unwrap().to_string_lossy();
        assert!(fname.ends_with(".html"));
        assert!(!fname.contains(".."));
        assert_eq!(std::fs::read_to_string(&p1).unwrap(), "<h1>ok</h1>");

        // Create 4 files and enforce max_files = 2
        for idx in 0..4 {
            let f = dir.join(format!("extra-{idx}.html"));
            std::fs::write(&f, "<html></html>").unwrap();
        }
        cleanup_preview_dir(&dir, std::time::SystemTime::now(), PREVIEW_TTL_SECS, 2);
        let remaining = std::fs::read_dir(&dir).unwrap().count();
        assert!(remaining <= 2, "expected <= 2 files after cleanup, got {remaining}");

        let _ = std::fs::remove_dir_all(&dir);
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

    #[test]
    fn image_previews_preserve_original_bytes_and_reject_invalid_payloads() {
        let dir = std::env::temp_dir().join(format!("muho-images-{}", crate::servers::random_hex(8)));
        let mut png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        png.resize(730 * 1024, 0x42);
        let path = write_image_preview(&dir, &png).unwrap();
        assert_eq!(path.extension().unwrap(), "png");
        assert_eq!(std::fs::read(&path).unwrap(), png);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(write_image_preview(&dir, b"<html></html>").is_err());
        png.resize(MAX_IMAGE_BYTES + 1, 0);
        assert!(write_image_preview(&dir, &png).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn detect_image_mime_handles_supported_and_invalid_bytes() {
        let png = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        ];
        assert_eq!(detect_image_mime(&png), Some("image/png"));
        let jpg = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(detect_image_mime(&jpg), Some("image/jpeg"));
        let gif = b"GIF89a000000";
        assert_eq!(detect_image_mime(gif), Some("image/gif"));
        let webp = b"RIFF0000WEBP";
        assert_eq!(detect_image_mime(webp), Some("image/webp"));
        assert_eq!(detect_image_mime(b"hello world!"), None);
        assert_eq!(detect_image_mime(b"short"), None);
    }
}
