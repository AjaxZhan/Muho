mod diag_log;
mod local_ops;
mod locale;
mod notifications;
mod port_forward;
mod proxy;
mod servers;
mod tunnel;

use crate::locale::{tr, tr_format, Locale, ServerMenu};
use crate::port_forward::{
    ForwardStart, ForwardUpstream, PortForwardItem, PortForwardManager, ReservedPortsFn,
    UpstreamResolver,
};
use crate::proxy::{start_loopback_proxy, LoopbackProxyHandle, ProxyUpstream};
use crate::servers::{
    delete_credential, is_valid_server_id, load_credentials, load_or_create_identity,
    load_servers_config, load_servers_config_strict, parse_pairing_uri, random_hex,
    save_credential, save_servers_config, ServerIdentity, ServerProfile, ServerTransport,
    ServersConfig,
};
use crate::tunnel::{pair_via_ssh, SshTunnelSupervisor};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent};

const MUHO_RESTART_EXIT_CODE: i32 = 42;
const DEFAULT_DAEMON_PORT: u16 = 3721;
const MAX_STDERR_TAIL_BYTES: usize = 4096;

#[derive(Debug, Deserialize, Clone)]
struct DaemonRuntimeInfo {
    pid: u32,
    host: String,
    port: u16,
    url: String,
    token: String,
}

#[derive(Debug, Clone, Default)]
struct HcProbe {
    installed: bool,
    hc_path: Option<String>,
    running: bool,
    version: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StartupErrorPayload {
    kind: String,
    title: String,
    message: String,
    hc_installed: bool,
    hc_running: bool,
    hc_version: Option<String>,
    hc_path: Option<String>,
    daemon_port: u16,
    port_in_use: bool,
    stderr: Option<String>,
}

struct ManagedDaemon {
    child: Arc<Mutex<Option<Child>>>,
    reused_daemon: Arc<Mutex<Option<DaemonRuntimeInfo>>>,
    stderr_tail: Arc<Mutex<String>>,
    last_errors: Arc<Mutex<HashMap<String, StartupErrorPayload>>>,
    shutting_down: Arc<AtomicBool>,
    supervisor_started: Arc<AtomicBool>,
    boot_in_progress: Arc<AtomicBool>,
    local_boot_lock: Arc<Mutex<()>>,
}

impl ManagedDaemon {
    fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            reused_daemon: Arc::new(Mutex::new(None)),
            stderr_tail: Arc::new(Mutex::new(String::new())),
            last_errors: Arc::new(Mutex::new(HashMap::new())),
            shutting_down: Arc::new(AtomicBool::new(false)),
            supervisor_started: Arc::new(AtomicBool::new(false)),
            boot_in_progress: Arc::new(AtomicBool::new(false)),
            local_boot_lock: Arc::new(Mutex::new(())),
        }
    }

    fn set_reused_daemon(&self, info: Option<DaemonRuntimeInfo>) {
        if let Ok(mut guard) = self.reused_daemon.lock() {
            *guard = info;
        }
    }

    fn kill_owned_child(&self) {
        let taken = self.child.lock().ok().and_then(|mut g| g.take());
        if let Some(mut child) = taken {
            // Send SIGTERM first so muho-daemon checkpoints SQLite WAL cleanly; escalate to SIGKILL after 1.5s
            #[cfg(unix)]
            terminate_pid_gracefully(child.id());
            // Windows has no SIGTERM. Closing the private pipe requests a clean shutdown.
            #[cfg(windows)]
            drop(child.stdin.take());
            let deadline = Instant::now() + Duration::from_millis(1500);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(Duration::from_millis(50));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn kill_if_owned(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        self.kill_owned_child();
    }

    fn clear_stderr(&self) {
        if let Ok(mut guard) = self.stderr_tail.lock() {
            guard.clear();
        }
    }

    fn read_stderr_tail(&self) -> Option<String> {
        let guard = self.stderr_tail.lock().ok()?;
        let trimmed = guard.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
}

fn attach_stderr_drain(child: &mut Child, sink: Arc<Mutex<String>>) {
    if let Some(mut stderr) = child.stderr.take() {
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                if let Ok(mut guard) = sink.lock() {
                    guard.push_str(&chunk);
                    if guard.len() > MAX_STDERR_TAIL_BYTES {
                        let excess = guard.len() - MAX_STDERR_TAIL_BYTES;
                        let mut cut = excess;
                        while cut < guard.len() && !guard.is_char_boundary(cut) {
                            cut += 1;
                        }
                        guard.drain(..cut);
                    }
                }
            }
        });
    }
}

fn muho_home_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("MUHO_HOME") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    std::env::home_dir().expect("Cannot locate user profile").join(".muho")
}

pub(crate) fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    command
}

fn read_daemon_json() -> Option<DaemonRuntimeInfo> {
    let path = muho_home_dir().join("daemon.json");
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

#[cfg(windows)]
pub(crate) fn enriched_path() -> String {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&current)
        .filter(|dir| !dir.as_os_str().is_empty())
        .collect();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Programs/herdr-core"));
    }
    if let Some(home) = std::env::home_dir() {
        for subdir in [".local/bin", ".bun/bin", ".cargo/bin"] {
            dirs.push(home.join(subdir));
        }
    }
    std::env::join_paths(dirs).unwrap_or(current).to_string_lossy().into_owned()
}

#[cfg(not(windows))]
pub(crate) fn enriched_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let current = std::env::var("PATH").unwrap_or_default();
    let extras = [
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{home}/.local/bin"),
        format!("{home}/.bun/bin"),
        format!("{home}/.cargo/bin"),
        "/usr/bin".to_string(),
        "/bin".to_string(),
        "/usr/sbin".to_string(),
        "/sbin".to_string(),
    ];
    let mut parts: Vec<String> = extras.into_iter().filter(|p| !p.is_empty()).collect();
    if !current.is_empty() {
        parts.push(current);
    }
    parts.join(":")
}

fn find_executable_in_path(name: &str, path_env: &str) -> Option<PathBuf> {
    for dir in std::env::split_paths(path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn spawn_capped_pipe_reader<R: Read + Send + 'static>(
    mut reader: R,
    cap: usize,
) -> (Arc<Mutex<Vec<u8>>>, Arc<AtomicBool>) {
    let buf = Arc::new(Mutex::new(Vec::new()));
    let done = Arc::new(AtomicBool::new(false));
    let buf_clone = buf.clone();
    let done_clone = done.clone();
    thread::spawn(move || {
        let mut chunk = [0u8; 2048];
        while let Ok(n) = reader.read(&mut chunk) {
            if n == 0 {
                break;
            }
            if let Ok(mut guard) = buf_clone.lock() {
                if guard.len() < cap {
                    let take = (cap - guard.len()).min(n);
                    guard.extend_from_slice(&chunk[..take]);
                }
            }
        }
        done_clone.store(true, Ordering::SeqCst);
    });
    (buf, done)
}

pub(crate) fn run_command_with_timeout(cmd: &mut Command, timeout: Duration) -> Result<Output, String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| tr_format!("无法执行命令: {e}", "Could not run command: {e}"))?;

    // Drain stdout & stderr concurrently so >64 KiB output never deadlocks on pipe buffer,
    // and daemonized grandchildren inheriting FDs never hang exit collection forever.
    let (stdout_buf, stdout_done) = child
        .stdout
        .take()
        .map(|r| spawn_capped_pipe_reader(r, 64 * 1024))
        .unwrap_or_else(|| (Arc::new(Mutex::new(Vec::new())), Arc::new(AtomicBool::new(true))));
    let (stderr_buf, stderr_done) = child
        .stderr
        .take()
        .map(|r| spawn_capped_pipe_reader(r, 64 * 1024))
        .unwrap_or_else(|| (Arc::new(Mutex::new(Vec::new())), Arc::new(AtomicBool::new(true))));

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                // Brief grace period for reader threads to finish draining remaining bytes
                let drain_deadline = Instant::now() + Duration::from_millis(200);
                while Instant::now() < drain_deadline
                    && !(stdout_done.load(Ordering::SeqCst) && stderr_done.load(Ordering::SeqCst))
                {
                    thread::sleep(Duration::from_millis(15));
                }
                let stdout = stdout_buf.lock().map(|g| g.clone()).unwrap_or_default();
                let stderr = stderr_buf.lock().map(|g| g.clone()).unwrap_or_default();
                return Ok(Output {
                    status,
                    stdout,
                    stderr,
                });
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(tr_format!(
                        "命令执行超时（{}s）",
                        "Command timed out after {}s",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(tr_format!(
                    "等待命令退出失败: {e}",
                    "Failed to wait for command exit: {e}"
                ));
            }
        }
    }
}

fn parse_hc_server_status(success: bool, stdout: &str, stderr: &str) -> (bool, Option<String>, Option<String>) {
    let trimmed_out = stdout.trim();
    let trimmed_err = stderr.trim();
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed_out) {
        if let Some(err_obj) = val.get("error") {
            let msg = err_obj
                .get("message")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| (!trimmed_err.is_empty()).then(|| trimmed_err.to_string()));
            return (false, None, msg);
        }
        if val.get("running").and_then(|v| v.as_bool()) == Some(false) {
            return (
                false,
                None,
                Some(tr("hc-core 未在运行", "hc-core is not running").to_string()),
            );
        }
        let version = val
            .get("version")
            .and_then(|v| v.as_str())
            .map(String::from);
        if success
            && (val.get("pid").is_some()
                || version.is_some()
                || val.get("running").and_then(|v| v.as_bool()) == Some(true))
        {
            return (true, version, None);
        }
    }

    if success {
        return (true, None, None);
    }

    let detail = if !trimmed_err.is_empty() {
        Some(trimmed_err.to_string())
    } else if !trimmed_out.is_empty() {
        Some(trimmed_out.to_string())
    } else {
        Some(tr("hc-core 未运行", "hc-core is not running").to_string())
    };
    (false, None, detail)
}

fn find_hc(path: &str) -> Option<PathBuf> {
    if cfg!(windows) {
        find_executable_in_path("herdr-core.exe", path)
            .or_else(|| find_executable_in_path("hc.exe", path))
    } else {
        find_executable_in_path("hc", path)
    }
}

fn probe_hc_core() -> HcProbe {
    let path_env = enriched_path();
    let Some(hc_bin) = find_hc(&path_env) else {
        return HcProbe {
            installed: false,
            hc_path: None,
            running: false,
            version: None,
            error: Some(
                tr(
                    "未在 PATH 中检测到 hc (Herdr Core) 可执行文件",
                    "Could not find hc (Herdr Core) on PATH",
                )
                .to_string(),
            ),
        };
    };

    let hc_path = Some(hc_bin.display().to_string());
    let mut cmd = background_command(&hc_bin);
    cmd.args(["server", "status", "--json"]).env("PATH", &path_env);

    match run_command_with_timeout(&mut cmd, Duration::from_secs(4)) {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            let (running, version, error) =
                parse_hc_server_status(out.status.success(), &stdout, &stderr);
            HcProbe {
                installed: true,
                hc_path,
                running,
                version,
                error,
            }
        }
        Err(err) => HcProbe {
            installed: true,
            hc_path,
            running: false,
            version: None,
            error: Some(err),
        },
    }
}

fn run_hc_server_action(subcommand: &str) -> Result<HcProbe, String> {
    let path_env = enriched_path();
    let Some(hc_bin) = find_hc(&path_env) else {
        return Err(tr(
            "未检测到 hc (Herdr Core) 命令行工具，请先安装 Herdr",
            "Could not find hc (Herdr Core). Install Herdr first.",
        )
        .to_string());
    };

    let mut cmd = background_command(&hc_bin);
    cmd.args(["server", subcommand]).env("PATH", &path_env);
    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(10)).map_err(|e| {
        tr_format!(
            "执行 `hc server {subcommand}` 失败: {e}",
            "Could not run `hc server {subcommand}`: {e}"
        )
    })?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            tr_format!(
                "`hc server {subcommand}` 退出异常 ({})",
                "`hc server {subcommand}` exited unexpectedly ({})",
                out.status
            )
        } else {
            tr_format!(
                "`hc server {subcommand}` 失败: {detail}",
                "`hc server {subcommand}` failed: {detail}"
            )
        });
    }

    for _ in 0..10 {
        let probe = probe_hc_core();
        if probe.running {
            return Ok(probe);
        }
        thread::sleep(Duration::from_millis(250));
    }
    Ok(probe_hc_core())
}

fn is_local_port_in_use(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            return false;
        }
        let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
        CloseHandle(handle);
        running
    }
}

fn terminate_pid_gracefully(pid: u32) {
    #[cfg(unix)]
    {
        if pid == 0 || pid == std::process::id() {
            return;
        }
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        if pid == 0 || pid == std::process::id() {
            return;
        }
        // Pin the process before checking its authenticated identity to avoid PID reuse.
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) };
        if handle.is_null() {
            return;
        }
        let live_pid = read_daemon_json()
            .filter(|info| info.pid == pid)
            .and_then(|info| probe_daemon_info(&info))
            .and_then(|probe| probe.pid);
        unsafe {
            if live_pid == Some(pid) {
                TerminateProcess(handle, 1);
            }
            CloseHandle(handle);
        }
    }
}

fn loopback_http_request(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    token: &str,
    read_timeout_ms: u64,
) -> Option<(u16, String)> {
    let addr_host = if host == "localhost" || host == "0.0.0.0" {
        "127.0.0.1"
    } else {
        host
    };
    let addr: SocketAddr = format!("{addr_host}:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(read_timeout_ms)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(read_timeout_ms)));

    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut response = String::new();
    let _ = stream.read_to_string(&mut response);
    let mut lines = response.lines();
    let status_line = lines.next()?;
    let status_code = status_line.split_whitespace().nth(1)?.parse::<u16>().ok()?;
    let body = response
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.to_string())
        .unwrap_or_default();
    Some((status_code, body))
}

#[derive(Debug, Clone, Default)]
struct DaemonProbe {
    #[cfg(windows)]
    pid: Option<u32>,
    version: Option<String>,
    runtime_mode: Option<String>,
}

fn is_newer_semver(candidate: &str, current: &str) -> bool {
    fn parse(raw: &str) -> (u64, u64, u64, String) {
        let cleaned = raw.trim().trim_start_matches(['v', 'V']);
        let (core, pre) = match cleaned.split_once('-') {
            Some((c, p)) => (c, p.to_string()),
            None => (cleaned, String::new()),
        };
        let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
        (
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            pre,
        )
    }
    let (a0, a1, a2, apre) = parse(candidate);
    let (b0, b1, b2, bpre) = parse(current);
    if (a0, a1, a2) != (b0, b1, b2) {
        return (a0, a1, a2) > (b0, b1, b2);
    }
    match (apre.is_empty(), bpre.is_empty()) {
        (true, false) => true,
        (false, true) => false,
        (false, false) => apre > bpre,
        (true, true) => false,
    }
}

fn probe_daemon_info(info: &DaemonRuntimeInfo) -> Option<DaemonProbe> {
    // Use lightweight in-memory `/api/ui/system/info` (~2ms) instead of `/api/ui/health`,
    // because `/api/ui/health` fans out to remote `hc` machines and can legitimately take >3s.
    match loopback_http_request(
        &info.host,
        info.port,
        "GET",
        "/api/ui/system/info",
        &info.token,
        3000,
    ) {
        Some((200, body)) => {
            let parsed = serde_json::from_str::<serde_json::Value>(&body).ok();
            let version = parsed
                .as_ref()
                .and_then(|v| v.get("version"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let runtime_mode = parsed
                .as_ref()
                .and_then(|v| v.get("runtimeMode"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Some(DaemonProbe {
                #[cfg(windows)]
                pid: parsed.as_ref()?.get("pid").and_then(|v| u32::try_from(v.as_u64()?).ok()),
                version,
                runtime_mode,
            })
        }
        Some((404, _)) => match loopback_http_request(
            &info.host,
            info.port,
            "GET",
            "/api/ui/health",
            &info.token,
            6000,
        ) {
            Some((200, _)) => Some(DaemonProbe::default()),
            _ => None,
        },
        _ => None,
    }
}

fn check_daemon_alive(info: &DaemonRuntimeInfo) -> bool {
    probe_daemon_info(info).is_some()
}

fn detect_desktop_app_path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        let mut cursor = exe.as_path();
        while let Some(parent) = cursor.parent() {
            if parent.extension().and_then(|e| e.to_str()) == Some("app") {
                return Some(parent.to_path_buf());
            }
            cursor = parent;
        }
        None
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(appimage) = std::env::var("APPIMAGE") {
            let trimmed = appimage.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
        None
    }

    #[cfg(windows)]
    {
        std::env::current_exe().ok()
    }
}

#[cfg(windows)]
fn launch_windows_installer() -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::os::windows::fs::OpenOptionsExt;

    let info = read_daemon_json().ok_or("Local Muho Server unavailable")?;
    let (200, body) = loopback_http_request(
        &info.host, info.port, "GET", "/api/ui/system/update/status", &info.token, 3000,
    ).ok_or("Could not read update status")? else {
        return Err("Could not verify update status".into());
    };
    let status: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    if status["phase"] != "ready_to_restart" || status["runtimeMode"] != "desktop_sidecar" {
        return Err("Windows update is not ready".into());
    }
    let expected = status["installerSha256"].as_str().ok_or("Missing installer digest")?;
    // Use a fixed location and hold a read-only sharing lock through CreateProcess.
    let installer = muho_home_dir().join("updates/staging/windows/setup.exe");
    let mut file = fs::OpenOptions::new().read(true).share_mode(1)
        .open(&installer).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
    if format!("{:x}", hash.finalize()) != expected {
        return Err("Windows installer SHA-256 mismatch".into());
    }
    Command::new(installer).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn relaunch_desktop_app(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    let ctx = ensure_trusted_window(&window, true)?;
    if ctx.is_remote {
        return Err(tr(
            "远端 Server 窗口不允许重启本机桌面端应用",
            "Remote Server windows cannot restart the local desktop app.",
        )
        .to_string());
    }
    #[cfg(windows)]
    launch_windows_installer()?;
    if let Some(hub) = app.try_state::<DesktopServerHub>() {
        hub.shutdown_all();
    }
    #[cfg(not(windows))]
    let app_path = detect_desktop_app_path().ok_or_else(|| {
        tr(
            "当前不是打包桌面端应用，请手动重启",
            "Restart Muho manually when running outside a packaged desktop app.",
        )
        .to_string()
    })?;

    if let Some(state) = app.try_state::<ManagedDaemon>() {
        state.kill_if_owned();
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("/bin/sh")
            .arg("-c")
            .arg("sleep 0.5 && open -n \"$1\"")
            .arg("_")
            .arg(&app_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                tr_format!(
                    "拉起新版 Muho.app 失败: {e}",
                    "Could not launch the new Muho.app: {e}"
                )
            })?;
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("/bin/sh")
            .arg("-c")
            .arg("sleep 0.5 && \"$1\" >/dev/null 2>&1 &")
            .arg("_")
            .arg(&app_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                tr_format!(
                    "拉起新版 Muho 失败: {e}",
                    "Could not launch the new Muho version: {e}"
                )
            })?;
    }

    let handle = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(80));
        handle.exit(0);
    });
    Ok(())
}

fn find_sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let candidate = dir.join(format!("muho-daemon{}", std::env::consts::EXE_SUFFIX));
    if candidate.exists() {
        return Some(candidate);
    }
    None
}

// Use the installer's offline entry point for DMG, AppImage, DEB and NSIS users.
// Pass the path as data, including when the application directory contains quotes.
fn desktop_cli_command(sidecar: &Path) -> Command {
    #[cfg(unix)]
    {
        let mut command = background_command("/bin/sh");
        command
            .args([
                "-c",
                include_str!("../../../../scripts/install.sh"),
                "install.sh",
                "--link-cli",
            ])
            .arg(sidecar);
        command
    }
    #[cfg(windows)]
    {
        let installer = include_str!("../../../../scripts/install.ps1");
        let mut command = background_command("powershell.exe");
        command
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("& {{\n{installer}\n}} -LinkCli $env:MUHO_BUNDLED_CLI"))
            .env("MUHO_BUNDLED_CLI", sidecar);
        command
    }
}

fn expose_desktop_cli() {
    let Some(sidecar) = find_sidecar_binary() else {
        return;
    };
    if cfg!(debug_assertions)
        || sidecar.starts_with("/Volumes")
        || sidecar.to_string_lossy().contains("/AppTranslocation/")
    {
        return;
    }
    thread::spawn(move || {
        if !matches!(desktop_cli_command(&sidecar).status(), Ok(status) if status.success()) {
            diag_log::log_line("cli", "Could not configure the user PATH for muho");
        }
    });
}

/// Best-effort atomic wrapper shim `$MUHO_HOME/bin/muho` delegating to the packaged `muho-daemon`
/// sidecar so remote SSH pairing works even when the user only installed `Muho.app` without standalone CLI.
/// Uses a regular wrapper script replaced via atomic rename (NEVER a symlink to `muho-daemon`) so no
/// process can ever overwrite the bundle binary by following a symlink.
fn ensure_muho_bin_symlink() {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let Some(sidecar) = find_sidecar_binary() else {
            return;
        };
        let bin_dir = muho_home_dir().join("bin");
        if fs::create_dir_all(&bin_dir).is_err() {
            return;
        }
        let shim_path = bin_dir.join("muho");
        let sidecar_str = sidecar.to_string_lossy();
        let quoted = format!("'{}'", sidecar_str.replace('\'', "'\\''"));
        let script = format!("#!/bin/sh\nexec {quoted} \"$@\"\n");

        if let Ok(meta) = fs::symlink_metadata(&shim_path) {
            if meta.file_type().is_file() {
                if let Ok(existing) = fs::read_to_string(&shim_path) {
                    if existing == script {
                        return;
                    }
                    // Preserve any real non-script binary installed by the user at ~/.muho/bin/muho
                    if !existing.starts_with("#!/bin/sh\n") {
                        return;
                    }
                } else {
                    // Non-UTF8 binary file: do not overwrite
                    return;
                }
            }
        }

        let tmp_path = bin_dir.join(format!(".muho.tmp.{}", std::process::id()));
        if fs::write(&tmp_path, script.as_bytes()).is_ok() {
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o755));
            let _ = fs::rename(&tmp_path, &shim_path);
        }
    }
}

#[cfg(debug_assertions)]
fn find_dev_repo_root() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.parent()?.parent()?.parent()?.to_path_buf();
    if root.join("packages").join("cli").join("src").join("bin.ts").exists() {
        return Some(root);
    }
    None
}

fn emit_splash_status(app: &tauri::AppHandle, text: &str) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(escaped) = serde_json::to_string(text) {
            let _ = win.eval(&format!(
                "window.__muhoSplashStatus && window.__muhoSplashStatus({escaped});"
            ));
        }
    }
}

#[allow(dead_code)]
fn emit_splash_error(app: &tauri::AppHandle, payload: &StartupErrorPayload) {
    if let Some(win) = app.get_webview_window("main") {
        let serialized = serde_json::to_string(payload).unwrap_or_else(|_| {
            tr(
                "\"本机 Muho Server 启动失败\"",
                "\"Local Muho Server failed to start\"",
            )
            .to_string()
        });
        let _ = win.eval(&format!(
            "window.__muhoSplashError && window.__muhoSplashError({serialized});"
        ));
    }
}

fn spawn_local_daemon(
    resource_dir: Option<&Path>,
    stderr_sink: Arc<Mutex<String>>,
) -> Result<Child, String> {
    let path_env = enriched_path();

    // 1. Development mode (`bun run dev:desktop`): always run latest TypeScript source via Bun
    #[cfg(debug_assertions)]
    if let Some(repo_root) = find_dev_repo_root() {
        let cli_entry = repo_root.join("packages").join("cli").join("src").join("bin.ts");
        let web_dist = repo_root.join("apps").join("web").join("dist");
        let bun_bin = ["/opt/homebrew/bin/bun", "/usr/local/bin/bun", "bun"]
            .into_iter()
            .find(|p| *p == "bun" || Path::new(p).exists())
            .unwrap_or("bun");

        let mut cmd = background_command(bun_bin);
        cmd.arg("run")
            .arg(&cli_entry)
            .arg("serve")
            .arg("--port")
            .arg(DEFAULT_DAEMON_PORT.to_string());
        if web_dist.exists() {
            cmd.arg("--web-dist").arg(&web_dist);
        }
        cmd.current_dir(&repo_root)
            .env("PATH", &path_env)
            .env("MUHO_MANAGED_BY", "tauri")
            .env("MUHO_SUPERVISOR_PID", std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.stdin(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| {
            tr_format!(
                "无法通过 Bun 启动 muho serve: {e}",
                "Could not start muho serve with Bun: {e}"
            )
        })?;
        attach_stderr_drain(&mut child, stderr_sink);
        return Ok(child);
    }

    // 2. Production bundle: use compiled `muho-daemon` sidecar next to app executable
    if let Some(sidecar) = find_sidecar_binary() {
        let mut cmd = background_command(&sidecar);
        cmd.arg("serve")
            .arg("--port")
            .arg(DEFAULT_DAEMON_PORT.to_string());
        if let Some(res_dir) = resource_dir {
            let web_dist = res_dir.join("web-dist");
            if web_dist.exists() {
                cmd.arg("--web-dist").arg(web_dist);
            }
        }
        cmd.env("PATH", &path_env)
            .env("MUHO_MANAGED_BY", "tauri")
            .env("MUHO_SUPERVISOR_PID", std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if let Some(app_path) = detect_desktop_app_path() {
            cmd.env("MUHO_DESKTOP_APP_PATH", app_path);
        }
        #[cfg(windows)]
        cmd.stdin(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| {
            tr_format!(
                "无法启动内置 muho-daemon: {e}",
                "Could not start the bundled Muho Server: {e}"
            )
        })?;
        attach_stderr_drain(&mut child, stderr_sink);
        return Ok(child);
    }

    Err(tr(
        "未找到 muho-daemon 可执行文件，请先运行 bun run build:desktop",
        "Could not find the muho-daemon executable. Run bun run build:desktop first.",
    )
    .to_string())
}

fn build_startup_error(
    kind: &str,
    title: impl Into<String>,
    message: impl Into<String>,
    hc: &HcProbe,
    port_in_use: bool,
    stderr: Option<String>,
) -> StartupErrorPayload {
    StartupErrorPayload {
        kind: kind.to_string(),
        title: title.into(),
        message: message.into(),
        hc_installed: hc.installed,
        hc_running: hc.running,
        hc_version: hc.version.clone(),
        hc_path: hc.hc_path.clone(),
        daemon_port: DEFAULT_DAEMON_PORT,
        port_in_use,
        stderr,
    }
}

fn ensure_local_daemon_running(
    app: &tauri::AppHandle,
    managed: &ManagedDaemon,
    resource_dir: Option<&Path>,
    force_restart_daemon: bool,
    hc_action: Option<&str>,
) -> Result<DaemonRuntimeInfo, StartupErrorPayload> {
    if let Some(action) = hc_action {
        let label = if action == "restart" {
            tr("正在重启 hc-core…", "Restarting hc-core…")
        } else {
            tr("正在启动 hc-core…", "Starting hc-core…")
        };
        emit_splash_status(app, label);
        if let Err(err) = run_hc_server_action(action) {
            let hc = probe_hc_core();
            let kind = if !hc.installed {
                "hc_missing"
            } else {
                "hc_stopped"
            };
            return Err(build_startup_error(
                kind,
                if action == "restart" {
                    tr("重启 hc-core 失败", "Could not restart hc-core")
                } else {
                    tr("启动 hc-core 失败", "Could not start hc-core")
                },
                err,
                &hc,
                is_local_port_in_use(DEFAULT_DAEMON_PORT),
                hc.error.clone(),
            ));
        }
    }

    if force_restart_daemon {
        emit_splash_status(
            app,
            tr(
                "正在重启本机 Muho Server…",
                "Restarting the local Muho Server…",
            ),
        );
        managed.set_reused_daemon(None);
        managed.kill_owned_child();
        if let Some(existing) = read_daemon_json() {
            // Only send SIGTERM if daemon.json still points to a live Muho Server (prevents PID-reuse kill)
            if check_daemon_alive(&existing) {
                terminate_pid_gracefully(existing.pid);
                let wait_deadline = Instant::now() + Duration::from_millis(1800);
                while Instant::now() < wait_deadline && is_local_port_in_use(existing.port) {
                    thread::sleep(Duration::from_millis(120));
                }
            }
        }
    } else {
        emit_splash_status(
            app,
            tr("正在连接本机 Server…", "Connecting to the local Server…"),
        );
        // Reuse already-running local daemon if healthy and not older than this Desktop build
        if let Some(existing) = read_daemon_json() {
            if let Some(probe) = probe_daemon_info(&existing) {
                let desktop_ver = env!("CARGO_PKG_VERSION");
                let is_outdated = probe
                    .version
                    .as_deref()
                    .map(|v| is_newer_semver(desktop_ver, v))
                    .unwrap_or(false);
                if is_outdated {
                    let old_ver = probe.version.as_deref().unwrap_or("unknown");
                    diag_log::log_line(
                        "daemon",
                        &format!(
                            "Upgrading outdated local daemon pid={} port={} from v{} to v{}",
                            existing.pid, existing.port, old_ver, desktop_ver
                        ),
                    );
                    emit_splash_status(
                        app,
                        &tr_format!(
                            "检测到旧版本 Server (v{old_ver})，正在切换至最新版本 (v{desktop_ver})…",
                            "Switching from Server v{old_ver} to v{desktop_ver}…"),
                    );
                    managed.set_reused_daemon(None);
                    terminate_pid_gracefully(existing.pid);
                    let wait_deadline = Instant::now() + Duration::from_millis(1800);
                    while Instant::now() < wait_deadline && is_local_port_in_use(existing.port) {
                        thread::sleep(Duration::from_millis(120));
                    }
                } else {
                    managed.set_reused_daemon(Some(existing.clone()));
                    diag_log::log_line(
                        "daemon",
                        &format!(
                            "Reusing live local daemon pid={} port={} version={} mode={}",
                            existing.pid,
                            existing.port,
                            probe.version.as_deref().unwrap_or("unknown"),
                            probe.runtime_mode.as_deref().unwrap_or("unknown")
                        ),
                    );
                    return Ok(existing);
                }
            }
        }
    }

    // Proactively ensure hc-core is running when `hc` is installed on the machine
    let mut hc_probe = probe_hc_core();
    if hc_probe.installed && !hc_probe.running {
        emit_splash_status(
            app,
            tr(
                "检测到 hc-core 未运行，正在自动启动…",
                "hc-core is stopped. Starting it now…",
            ),
        );
        if let Ok(started) = run_hc_server_action("start") {
            hc_probe = started;
        } else {
            hc_probe = probe_hc_core();
        }
    }

    emit_splash_status(
        app,
        tr(
            "正在启动本机 Muho Server…",
            "Starting the local Muho Server…",
        ),
    );
    let prev_pid = read_daemon_json().map(|d| d.pid);
    managed.clear_stderr();

    let child = match spawn_local_daemon(resource_dir, managed.stderr_tail.clone()) {
        Ok(c) => c,
        Err(err) => {
            let port_in_use = is_local_port_in_use(DEFAULT_DAEMON_PORT);
            return Err(build_startup_error(
                "spawn_failed",
                tr(
                    "无法拉起本机 Muho Server",
                    "Could not start the local Muho Server",
                ),
                err,
                &hc_probe,
                port_in_use,
                managed.read_stderr_tail(),
            ));
        }
    };
    let spawned_pid = child.id();
    diag_log::log_line(
        "daemon",
        &format!("Spawned local muho-daemon pid={spawned_pid} port={DEFAULT_DAEMON_PORT}"),
    );
    if let Ok(mut guard) = managed.child.lock() {
        *guard = Some(child);
    }
    managed.set_reused_daemon(None);

    // Wait up to 15s for daemon.json & lightweight /api/ui/system/info readiness
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        // Detect early exit immediately, clear managed.child, and release lock BEFORE sleeping/probing
        let exited_status = if let Ok(mut guard) = managed.child.lock() {
            if let Some(child_ref) = guard.as_mut() {
                if let Ok(Some(status)) = child_ref.try_wait() {
                    *guard = None;
                    Some(status)
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        if let Some(status) = exited_status {
            // Brief pause so the stderr reader thread flushes final bytes
            thread::sleep(Duration::from_millis(80));
            let stderr_tail = managed.read_stderr_tail();
            let port_in_use = is_local_port_in_use(DEFAULT_DAEMON_PORT);
            let is_port_conflict = stderr_tail
                .as_deref()
                .map(|s| {
                    s.contains("EADDRINUSE")
                        || s.contains("address already in use")
                        || s.contains("Failed to start server")
                })
                .unwrap_or(false)
                && port_in_use;

            let (kind, title, message) = if is_port_conflict {
                (
                    "port_in_use",
                    tr_format!("端口 {DEFAULT_DAEMON_PORT} 已被占用", "Port {DEFAULT_DAEMON_PORT} is in use"),
                    tr_format!(
                        "本机端口 {DEFAULT_DAEMON_PORT} 已有其他进程占用，导致 Muho Server 无法监听。可点击下方按钮重启本机 Server 或释放端口后重试。",
                        "Another process is using local port {DEFAULT_DAEMON_PORT}. Restart the local Server or free the port and try again."
                    ),
                )
            } else {
                (
                    "daemon_exited",
                    tr(
                        "本机 Muho Server 启动失败",
                        "Local Muho Server failed to start",
                    )
                    .to_string(),
                    tr_format!(
                        "本机 Muho Server 进程意外退出（{status}）。",
                        "The local Muho Server exited unexpectedly ({status})."
                    ),
                )
            };
            return Err(build_startup_error(
                kind,
                title,
                message,
                &hc_probe,
                port_in_use,
                stderr_tail,
            ));
        }
        if let Some(info) = read_daemon_json() {
            let is_fresh =
                prev_pid.map(|p| p != info.pid).unwrap_or(true) || info.pid == spawned_pid;
            if is_fresh && check_daemon_alive(&info) {
                return Ok(info);
            }
        }
        thread::sleep(Duration::from_millis(150));
    }

    // Re-probe hc-core and port state to give an accurate diagnosis instead of guessing
    let final_hc = probe_hc_core();
    let port_in_use = is_local_port_in_use(DEFAULT_DAEMON_PORT);
    let stderr_tail = managed.read_stderr_tail();

    let (kind, title, message) = if !final_hc.installed {
        (
            "hc_missing",
            tr("未检测到 hc-core，且本机 Server 响应超时", "hc-core was not found and the local Server timed out"),
            tr(
                "本机 Muho Server 启动超时，同时系统未检测到 `hc` (Herdr Core) 命令行工具。请先安装 Herdr 或重启本机 Server 重试。",
                "The local Muho Server timed out and the hc (Herdr Core) command is missing. Install Herdr or restart the local Server and try again.",
            ).to_string(),
        )
    } else if !final_hc.running {
        (
            "hc_stopped",
            tr(
                "hc-core 未运行，本机 Server 启动超时",
                "hc-core is stopped and the local Server timed out",
            ),
            tr(
                "检测到 `hc-core` 当前未启动。可点击下方「启动 hc-core 并重试」自动拉起并连接。",
                "Click “Start hc-core and retry” to start hc-core and reconnect.",
            )
            .to_string(),
        )
    } else if port_in_use {
        (
            "daemon_timeout",
            tr("本机 Muho Server 响应超时", "Local Muho Server response timed out"),
            tr_format!(
                "hc-core 运行正常，但本机端口 {DEFAULT_DAEMON_PORT} 上的 Muho Server 未在预期时间内完成就绪响应。可点击「重启本机 Server 并重试」自动清理并重新启动。",
                "hc-core is running, but Muho Server did not respond on port {DEFAULT_DAEMON_PORT} in time. Click “Restart local Server and retry”."
            ),
        )
    } else {
        (
            "daemon_timeout",
            tr("本机 Muho Server 启动超时", "Local Muho Server startup timed out"),
            tr(
                "hc-core 运行正常，但本机 Muho Server 未能在 15 秒内完成启动。请查看下方日志或点击「重启本机 Server 并重试」。",
                "hc-core is running, but the local Muho Server failed to start within 15 seconds. Check the logs below or click “Restart local Server and retry”.",
            ).to_string(),
        )
    };

    Err(build_startup_error(
        kind,
        title,
        message,
        &final_hc,
        port_in_use,
        stderr_tail,
    ))
}

fn spawn_daemon_supervisor(
    managed: Arc<Mutex<Option<Child>>>,
    reused_daemon: Arc<Mutex<Option<DaemonRuntimeInfo>>>,
    stderr_tail: Arc<Mutex<String>>,
    shutting_down: Arc<AtomicBool>,
    supervisor_started: Arc<AtomicBool>,
    boot_in_progress: Arc<AtomicBool>,
    resource_dir: Option<PathBuf>,
) {
    if supervisor_started.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || {
        let mut crash_window_start = Instant::now();
        let mut crash_count: u32 = 0;
        let mut reused_check_ticks: u32 = 0;

        loop {
            if shutting_down.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(250));
            if boot_in_progress.load(Ordering::SeqCst) {
                continue;
            }

            let (has_owned_child, exited_code) = {
                let mut guard = match managed.lock() {
                    Ok(g) => g,
                    Err(_) => break,
                };
                if let Some(child) = guard.as_mut() {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            *guard = None;
                            (false, Some(status.code()))
                        }
                        _ => (true, None),
                    }
                } else {
                    (false, None)
                }
            };

            let mut need_respawn = false;
            let mut is_intentional_restart = false;

            if let Some(code_opt) = exited_code {
                is_intentional_restart = code_opt == Some(MUHO_RESTART_EXIT_CODE);
                diag_log::log_line(
                    "daemon",
                    &format!(
                        "Owned local daemon exited code={:?} intentional_restart={}",
                        code_opt, is_intentional_restart
                    ),
                );
                if let Ok(mut rg) = reused_daemon.lock() {
                    *rg = None;
                }
                need_respawn = true;
            } else if !has_owned_child {
                reused_check_ticks = reused_check_ticks.wrapping_add(1);
                if reused_check_ticks % 8 == 0 {
                    let tracked = reused_daemon.lock().ok().and_then(|g| g.clone());
                    if let Some(reused) = tracked {
                        if !is_pid_alive(reused.pid) {
                            // Give any external self-relay (`--wait-pid`) a short window to start
                            // and publish a fresh daemon.json before we respawn a new sidecar.
                            let mut adopted: Option<DaemonRuntimeInfo> = None;
                            let grace_deadline = Instant::now() + Duration::from_millis(1600);
                            while Instant::now() < grace_deadline {
                                if shutting_down.load(Ordering::SeqCst)
                                    || boot_in_progress.load(Ordering::SeqCst)
                                {
                                    break;
                                }
                                if let Some(latest) = read_daemon_json() {
                                    if latest.pid != reused.pid && check_daemon_alive(&latest) {
                                        adopted = Some(latest);
                                        break;
                                    }
                                }
                                thread::sleep(Duration::from_millis(250));
                            }
                            if shutting_down.load(Ordering::SeqCst) {
                                break;
                            }
                            if boot_in_progress.load(Ordering::SeqCst) {
                                continue;
                            }
                            if let Some(new_info) = adopted {
                                diag_log::log_line(
                                    "daemon",
                                    &format!(
                                        "Reused local daemon pid={} replaced by live pid={}; adopting tracking",
                                        reused.pid, new_info.pid
                                    ),
                                );
                                if let Ok(mut rg) = reused_daemon.lock() {
                                    *rg = Some(new_info);
                                }
                                crash_count = 0;
                            } else {
                                diag_log::log_line(
                                    "daemon",
                                    &format!(
                                        "Reused local daemon pid={} exited without replacement; spawning latest muho-daemon",
                                        reused.pid
                                    ),
                                );
                                if let Ok(mut rg) = reused_daemon.lock() {
                                    *rg = None;
                                }
                                is_intentional_restart = false;
                                need_respawn = true;
                            }
                        }
                    }
                }
            }

            if !need_respawn || shutting_down.load(Ordering::SeqCst) {
                if shutting_down.load(Ordering::SeqCst) {
                    break;
                }
                continue;
            }

            if !is_intentional_restart {
                if crash_window_start.elapsed() > Duration::from_secs(60) {
                    crash_window_start = Instant::now();
                    crash_count = 0;
                }
                crash_count += 1;
                if crash_count > 5 {
                    eprintln!("[muho-desktop] Daemon crashed repeatedly; halting auto-respawn");
                    diag_log::log_line("daemon", "Daemon crashed repeatedly; halting auto-respawn");
                    break;
                }
                thread::sleep(Duration::from_millis(500 * u64::from(crash_count)));
            } else {
                // Reset crash budget on clean operator-requested restart
                crash_count = 0;
                thread::sleep(Duration::from_millis(120));
            }

            if shutting_down.load(Ordering::SeqCst) {
                break;
            }
            if boot_in_progress.load(Ordering::SeqCst) {
                continue;
            }
            match spawn_local_daemon(resource_dir.as_deref(), stderr_tail.clone()) {
                Ok(new_child) => {
                    let new_pid = new_child.id();
                    diag_log::log_line(
                        "daemon",
                        &format!("Supervisor respawned latest muho-daemon pid={new_pid} port={DEFAULT_DAEMON_PORT}"),
                    );
                    if let Ok(mut guard) = managed.lock() {
                        *guard = Some(new_child);
                    }
                    if let Ok(mut rg) = reused_daemon.lock() {
                        *rg = None;
                    }
                }
                Err(err) => {
                    eprintln!("[muho-desktop] Failed to respawn daemon: {err}");
                    diag_log::log_line("daemon", &format!("Failed to respawn daemon: {err}"));
                }
            }
        }
    });
}

fn bootstrap_with_port_forwards(app: tauri::AppHandle) {
    let hub = app.state::<DesktopServerHub>();
    let cfg = load_servers_config(&hub.muho_home);
    let (resolver, reserved) = forward_callbacks(&app);
    if let Err(err) = hub.port_forwards.restore(&cfg, resolver, reserved) {
        diag_log::log_line("ports", &err);
    }
    connect_window_to_server_async(
        app.clone(),
        "main".to_string(),
        cfg.active_server.clone(),
        false,
        None,
    );
    // Background forwards to downstream Machines also need a running local Server
    // when the first window opens on a remote Server.
    if cfg.active_server != "local" && hub.port_forwards.count_for_server("local") > 0 {
        let state = app.state::<ManagedDaemon>();
        if let Err(err) = ensure_supervised_local_server(&app, &state, false, None) {
            diag_log::log_line(
                "ports",
                &format!("Local Server startup failed: {}", err.kind),
            );
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopBridgeInfo {
    pub api_version: u32,
    pub client_machine_id: String,
    pub client_display_name: String,
    pub active_server_id: String,
    pub active_server_name: String,
    pub active_server_mode: String, // "local" | "ssh-tunnel" | "direct"
    pub is_remote_server: bool,
    pub window_label: String,
    pub window_id: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone)]
struct WindowBinding {
    server_id: String,
    server_name: String,
    server_mode: String,
    window_id: String,
    proxy_port: u16,
    locale: Locale,
}

impl WindowBinding {
    fn server_menu(&self) -> ServerMenu {
        if self.proxy_port == 0 {
            ServerMenu::Startup
        } else if self.server_id == "local" {
            ServerMenu::Local
        } else {
            ServerMenu::Remote
        }
    }
}

pub struct DesktopServerHub {
    muho_home: PathBuf,
    runtime: Arc<tokio::runtime::Runtime>,
    tunnels: Arc<SshTunnelSupervisor>,
    port_forwards: Arc<PortForwardManager>,
    proxies: Arc<Mutex<HashMap<String, LoopbackProxyHandle>>>,
    notify_cancels: Arc<Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>>,
    windows: Arc<Mutex<HashMap<String, WindowBinding>>>,
    client_identity: ServerIdentity,
    window_seq: std::sync::atomic::AtomicU64,
}

impl DesktopServerHub {
    fn new(muho_home: PathBuf) -> Self {
        let runtime = Arc::new(
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .worker_threads(2)
                .build()
                .expect("failed to build Muho desktop tokio runtime"),
        );
        let client_identity = load_or_create_identity(&muho_home);
        let port_forwards = Arc::new(PortForwardManager::new(runtime.clone(), &muho_home));
        Self {
            muho_home: muho_home.clone(),
            runtime,
            tunnels: Arc::new(SshTunnelSupervisor::new(muho_home)),
            port_forwards,
            proxies: Arc::new(Mutex::new(HashMap::new())),
            notify_cancels: Arc::new(Mutex::new(HashMap::new())),
            windows: Arc::new(Mutex::new(HashMap::new())),
            client_identity,
            window_seq: std::sync::atomic::AtomicU64::new(1),
        }
    }

    fn bridge_info_for_window(&self, window_label: &str) -> DesktopBridgeInfo {
        let binding = self
            .windows
            .lock()
            .ok()
            .and_then(|g| g.get(window_label).cloned());
        let (server_id, server_name, server_mode, window_id) = match binding {
            Some(b) => (b.server_id, b.server_name, b.server_mode, b.window_id),
            None => (
                "local".to_string(),
                tr("本机 (Local)", "Local").to_string(),
                "local".to_string(),
                format!("win-{window_label}"),
            ),
        };
        let is_remote = server_id != "local";
        DesktopBridgeInfo {
            api_version: 1,
            client_machine_id: self.client_identity.machine_id.clone(),
            client_display_name: self.client_identity.display_name.clone(),
            active_server_id: server_id,
            active_server_name: server_name,
            active_server_mode: server_mode,
            is_remote_server: is_remote,
            window_label: window_label.to_string(),
            window_id,
            capabilities: vec![
                "multi_server".to_string(),
                "multi_window".to_string(),
                "local_clipboard".to_string(),
                "local_clipboard_image".to_string(),
                "local_open".to_string(),
                "local_open_temp_html".to_string(),
                "local_open_temp_image".to_string(),
                "save_excalidraw_copy".to_string(),
                "save_downloaded_file".to_string(),
                "pick_download_destination".to_string(),
                "write_download_chunk".to_string(),
                "native_notifications_owned".to_string(),
                "port_forwarding".to_string(),
                "port_forward_auto_start".to_string(),
                "proxy_traffic".to_string(),
            ],
        }
    }

    fn ensure_proxy_and_watcher(
        &self,
        upstream: ProxyUpstream,
    ) -> Result<(u16, String), String> {
        let server_id = upstream.server_id.clone();
        let server_name = upstream.server_name.clone();
        let base_url = upstream.base_url.clone();
        let bearer_token = upstream.bearer_token.clone();
        let tls_sha256 = upstream.tls_sha256.clone();

        let (proxy_port, boot_url) = {
            let mut guard = self
                .proxies
                .lock()
                .map_err(|_| "Proxy state lock poisoned".to_string())?;
            if let Some(existing) = guard.get(&server_id) {
                existing.update_upstream(upstream);
                (existing.proxy_port, existing.mint_bootstrap_url())
            } else {
                let handle = self
                    .runtime
                    .block_on(start_loopback_proxy(upstream, None))?;
                let port = handle.proxy_port;
                let url = handle.mint_bootstrap_url();
                guard.insert(server_id.clone(), handle);
                (port, url)
            }
        };

        // Restart / ensure sole Rust notification watcher for this server_id
        if let Ok(mut cancels) = self.notify_cancels.lock() {
            if let Some(prev_tx) = cancels.remove(&server_id) {
                let _ = prev_tx.send(true);
            }
            let (tx, rx) = tokio::sync::watch::channel(false);
            cancels.insert(server_id.clone(), tx);
            let _guard = self.runtime.enter();
            notifications::spawn_server_notification_watcher(
                server_id,
                server_name,
                base_url,
                bearer_token,
                tls_sha256,
                rx,
            );
        }

        Ok((proxy_port, boot_url))
    }

    fn stop_server_ui_resources(&self, server_id: &str) {
        if let Ok(mut cancels) = self.notify_cancels.lock() {
            if let Some(tx) = cancels.remove(server_id) {
                let _ = tx.send(true);
            }
        }
        if let Ok(mut proxies) = self.proxies.lock() {
            if let Some(mut handle) = proxies.remove(server_id) {
                handle.shutdown();
            }
        }
    }

    fn stop_server_resources(&self, server_id: &str) {
        if let Err(err) = self.port_forwards.stop_server(server_id) {
            diag_log::log_line("ports", &err);
        }
        self.stop_server_ui_resources(server_id);
        self.tunnels.stop_tunnel(server_id);
    }

    fn cleanup_unused_server_resources(&self, app: &tauri::AppHandle, server_id: &str) {
        if server_id == "local" {
            return;
        }
        let has_open_window = self
            .windows
            .lock()
            .ok()
            .map(|guard| {
                guard.iter().any(|(label, binding)| {
                    binding.server_id == server_id && app.get_webview_window(label).is_some()
                })
            })
            .unwrap_or(false);
        if !has_open_window {
            // UI proxy & notification watcher are only needed while a window is open (ADR-0014 D2)
            self.stop_server_ui_resources(server_id);
            // Keep underlying SSH control tunnel alive as long as background port forwards exist!
            if self.port_forwards.count_for_server(server_id) == 0 {
                self.tunnels.stop_tunnel(server_id);
            }
        }
    }

    fn resolve_live_forward_upstream(&self, server_id: &str) -> Result<ForwardUpstream, String> {
        // Phase 2 Layer 3: Local Server can forward ports from its downstream Execution Machines
        if server_id == "local" {
            let path = self.muho_home.join("daemon.json");
            let raw = fs::read_to_string(&path).map_err(|_| {
                tr(
                    "本机 Muho Server 尚未就绪（缺少 daemon.json）",
                    "The local Muho Server is not ready (missing daemon.json)",
                )
                .to_string()
            })?;
            let info: DaemonRuntimeInfo = serde_json::from_str(&raw).map_err(|_| {
                tr(
                    "解析本机 daemon.json 失败",
                    "Could not parse the local daemon.json file",
                )
                .to_string()
            })?;
            return Ok(ForwardUpstream {
                server_name: tr("本机 (Local)", "Local").to_string(),
                base_url: info.url,
                bearer_token: info.token,
                tls_sha256: None,
            });
        }
        let cfg = load_servers_config(&self.muho_home);
        let profile = cfg
            .servers
            .into_iter()
            .find(|s| s.id == server_id)
            .ok_or_else(|| {
                tr_format!(
                    "未找到远端 Server \"{server_id}\" 配置",
                    "No configuration found for remote Server “{server_id}”"
                )
            })?;
        let creds = load_credentials(&self.muho_home);
        let token = profile
            .credential_ref
            .as_deref()
            .and_then(|k| creds.get(k))
            .cloned()
            .unwrap_or_default();
        if token.is_empty() {
            return Err(tr_format!(
                "Server \"{}\" 缺少客户端令牌",
                "Server “{}” is missing a client token",
                profile.name
            ));
        }
        match profile.transport {
            Some(ServerTransport::SshTunnel {
                ssh_host,
                remote_port,
            }) => {
                let (local_port, rotated) = if let Some(port) = self.tunnels.active_local_port(&profile.id) {
                    (port, false)
                } else {
                    (
                        self.tunnels
                            .ensure_tunnel(&profile.id, &ssh_host, remote_port)?,
                        true,
                    )
                };
                let base_url = format!("http://127.0.0.1:{local_port}");
                // Keep any active LoopbackProxy in sync if ensure_tunnel rotated to a new local port (ADR-0014 P0-2)
                if rotated {
                    if let Ok(proxies) = self.proxies.lock() {
                        if let Some(handle) = proxies.get(&profile.id) {
                            handle.update_upstream(ProxyUpstream {
                                server_id: profile.id.clone(),
                                server_name: profile.name.clone(),
                                base_url: base_url.clone(),
                                bearer_token: token.clone(),
                                tls_sha256: None,
                            });
                        }
                    }
                }
                Ok(ForwardUpstream {
                    server_name: profile.name,
                    base_url,
                    bearer_token: token,
                    tls_sha256: None,
                })
            }
            Some(ServerTransport::Direct { url, tls_sha256 }) => Ok(ForwardUpstream {
                server_name: profile.name,
                base_url: url,
                bearer_token: token,
                tls_sha256,
            }),
            None => Err(tr_format!(
                "Server \"{}\" 传输配置无效",
                "Invalid transport settings for Server “{}”",
                profile.name
            )),
        }
    }

    fn release_window(&self, app: &tauri::AppHandle, window_label: &str) {
        let removed_server_id = self
            .windows
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(window_label))
            .map(|b| b.server_id);
        if let Some(sid) = removed_server_id {
            self.cleanup_unused_server_resources(app, &sid);
        }
    }

    fn prebind_window(&self, window_label: &str, profile: &ServerProfile) -> DesktopBridgeInfo {
        let server_mode = match profile.transport {
            Some(ServerTransport::SshTunnel { .. }) => "ssh-tunnel",
            Some(ServerTransport::Direct { .. }) => "direct",
            None => "local",
        }
        .to_string();
        let window_id = format!("win-{window_label}-{}", random_hex(4));
        if let Ok(mut guard) = self.windows.lock() {
            guard.insert(
                window_label.to_string(),
                WindowBinding {
                    server_id: profile.id.clone(),
                    server_name: profile.name.clone(),
                    server_mode,
                    window_id,
                    proxy_port: 0, // No active proxy until the connection succeeds.
                    locale: Locale::current(),
                },
            );
        }
        self.bridge_info_for_window(window_label)
    }

    fn shutdown_all(&self) {
        self.port_forwards.stop_all();
        if let Ok(mut cancels) = self.notify_cancels.lock() {
            for (_, tx) in cancels.drain() {
                let _ = tx.send(true);
            }
        }
        if let Ok(mut proxies) = self.proxies.lock() {
            for (_, mut handle) in proxies.drain() {
                handle.shutdown();
            }
        }
        self.tunnels.stop_all();
    }
}

pub fn resolve_window_label_for_server(app: &tauri::AppHandle, server_id: &str) -> Option<String> {
    let hub = app.try_state::<DesktopServerHub>()?;
    let guard = hub.windows.lock().ok()?;
    for (label, binding) in guard.iter() {
        if binding.server_id == server_id && app.get_webview_window(label).is_some() {
            return Some(label.clone());
        }
    }
    None
}

fn emit_window_splash_status(app: &tauri::AppHandle, window_label: &str, text: &str) {
    if let Some(win) = app.get_webview_window(window_label) {
        if let Ok(escaped) = serde_json::to_string(text) {
            let _ = win.eval(&format!(
                "window.__muhoSplashStatus && window.__muhoSplashStatus({escaped});"
            ));
        }
    }
}

fn emit_window_splash_error(
    app: &tauri::AppHandle,
    window_label: &str,
    payload: &StartupErrorPayload,
) {
    if let Some(win) = app.get_webview_window(window_label) {
        let serialized = serde_json::to_string(payload).unwrap_or_else(|_| {
            tr(
                "\"连接 Muho Server 失败\"",
                "\"Failed to connect to Muho Server\"",
            )
            .to_string()
        });
        let _ = win.eval(&format!(
            "window.__muhoSplashError && window.__muhoSplashError({serialized});"
        ));
    }
}

fn inject_bridge_into_window(app: &tauri::AppHandle, window_label: &str) {
    let Some(hub) = app.try_state::<DesktopServerHub>() else {
        return;
    };
    let info = hub.bridge_info_for_window(window_label);
    if let Ok(json) = serde_json::to_string(&info) {
        if let Some(win) = app.get_webview_window(window_label) {
            let _ = win.eval(&format!(
                "window.__MUHO_DESKTOP_BRIDGE__ = {json}; window.dispatchEvent(new CustomEvent('muho:bridge-ready', {{ detail: {json} }}));"
            ));
        }
    }
}

fn ensure_supervised_local_server(
    handle: &tauri::AppHandle,
    state: &ManagedDaemon,
    force_restart: bool,
    hc_action: Option<&str>,
) -> Result<DaemonRuntimeInfo, StartupErrorPayload> {
    let resource_dir = handle.path().resource_dir().ok();
    // Serialize concurrent local boots and pause the supervisor while booting.
    let _boot_guard = state
        .local_boot_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    state.boot_in_progress.store(true, Ordering::SeqCst);
    let result = ensure_local_daemon_running(
        handle,
        state,
        resource_dir.as_deref(),
        force_restart,
        hc_action,
    );
    state.boot_in_progress.store(false, Ordering::SeqCst);
    let info = result?;
    spawn_daemon_supervisor(
        state.child.clone(),
        state.reused_daemon.clone(),
        state.stderr_tail.clone(),
        state.shutting_down.clone(),
        state.supervisor_started.clone(),
        state.boot_in_progress.clone(),
        resource_dir,
    );
    Ok(info)
}

fn connect_window_to_server_blocking(
    handle: &tauri::AppHandle,
    window_label: &str,
    server_id: &str,
    force_restart_daemon: bool,
    hc_action: Option<&str>,
    emit_splash_on_error: bool,
) -> Result<(), StartupErrorPayload> {
    let muho_home = muho_home_dir();
    let Some(hub) = handle.try_state::<DesktopServerHub>() else {
        return Err(build_startup_error(
            "hub_unavailable",
            tr(
                "桌面端 Server Hub 未初始化",
                "Desktop Server Hub is unavailable",
            ),
            tr(
                "内部状态异常，请重启 Muho Desktop。",
                "An internal error occurred. Restart Muho Desktop.",
            ),
            &HcProbe::default(),
            false,
            None,
        ));
    };

    let result: Result<(ProxyUpstream, String), StartupErrorPayload> = if server_id == "local" {
        let Some(state) = handle.try_state::<ManagedDaemon>() else {
            return Err(build_startup_error(
                "daemon_unavailable",
                tr(
                    "本机 Server 管理器未初始化",
                    "Local Server manager is unavailable",
                ),
                tr(
                    "内部状态异常，请重启 Muho Desktop。",
                    "An internal error occurred. Restart Muho Desktop.",
                ),
                &HcProbe::default(),
                false,
                None,
            ));
        };
        if let Ok(mut err_guard) = state.last_errors.lock() {
            err_guard.remove(window_label);
        }
        ensure_supervised_local_server(handle, &state, force_restart_daemon, hc_action).map(
            |info| {
                (
                    ProxyUpstream {
                        server_id: "local".to_string(),
                        server_name: tr("本机 (Local)", "Local").to_string(),
                        base_url: info.url,
                        bearer_token: info.token,
                        tls_sha256: None,
                    },
                    "local".to_string(),
                )
            },
        )
    } else {
        if emit_splash_on_error {
            emit_window_splash_status(
                handle,
                window_label,
                &tr_format!(
                    "正在连接远端 Server ({server_id})...",
                    "Connecting to remote Server ({server_id})…"
                ),
            );
        }
        let cfg = load_servers_config(&muho_home);
        let Some(profile) = cfg.servers.into_iter().find(|s| s.id == server_id) else {
            let err = build_startup_error(
                "remote_not_found",
                tr("未找到远端 Server 配置", "Remote Server configuration not found"),
                tr_format!(
                    "配置中不存在 Server \"{server_id}\"，可一键切回本机 (Local)。",
                    "Server “{server_id}” is missing from the configuration. You can switch back to the local Server."),
                &HcProbe::default(),
                false,
                None,
            );
            if emit_splash_on_error {
                emit_window_splash_error(handle, window_label, &err);
            }
            return Err(err);
        };
        let creds = load_credentials(&muho_home);
        let token = profile
            .credential_ref
            .as_deref()
            .and_then(|k| creds.get(k))
            .cloned()
            .unwrap_or_default();
        if token.is_empty() {
            let err = build_startup_error(
                "remote_auth_missing",
                tr_format!(
                    "Server \"{}\" 缺少客户端令牌",
                    "Server “{}” is missing a client token",
                    profile.name
                ),
                tr(
                    "请重新配对该远端 Server，或一键切回本机 (Local)。",
                    "Pair with the remote Server again or switch to the local Server.",
                )
                .to_string(),
                &HcProbe::default(),
                false,
                None,
            );
            if emit_splash_on_error {
                emit_window_splash_error(handle, window_label, &err);
            }
            return Err(err);
        }
        match profile.transport {
            Some(ServerTransport::SshTunnel {
                ssh_host,
                remote_port,
            }) => {
                if emit_splash_on_error {
                    emit_window_splash_status(
                        handle,
                        window_label,
                        &tr_format!(
                            "正在建立 SSH 隧道 ({ssh_host})...",
                            "Opening SSH tunnel ({ssh_host})…"
                        ),
                    );
                }
                match hub.tunnels.ensure_tunnel(&profile.id, &ssh_host, remote_port) {
                    Ok(local_port) => Ok((
                        ProxyUpstream {
                            server_id: profile.id.clone(),
                            server_name: profile.name.clone(),
                            base_url: format!("http://127.0.0.1:{local_port}"),
                            bearer_token: token,
                            tls_sha256: None,
                        },
                        "ssh-tunnel".to_string(),
                    )),
                    Err(msg) => Err(build_startup_error(
                        "remote_tunnel_failed",
                        tr_format!(
                            "连接远端 Server \"{}\" 失败",
                            "Could not connect to remote Server “{}”",
                            profile.name
                        ),
                        msg,
                        &HcProbe::default(),
                        false,
                        None,
                    )),
                }
            }
            Some(ServerTransport::Direct { url, tls_sha256 }) => Ok((
                ProxyUpstream {
                    server_id: profile.id.clone(),
                    server_name: profile.name.clone(),
                    base_url: url,
                    bearer_token: token,
                    tls_sha256,
                },
                "direct".to_string(),
            )),
            None => Err(build_startup_error(
                "remote_invalid",
                tr_format!(
                    "Server \"{}\" 传输配置无效",
                    "Invalid transport settings for Server “{}”",
                    profile.name
                ),
                tr(
                    "缺少 ssh-tunnel 或 direct 传输配置。",
                    "Configure either ssh-tunnel or direct transport.",
                )
                .to_string(),
                &HcProbe::default(),
                false,
                None,
            )),
        }
    };

    match result {
        Ok((upstream, server_mode)) => {
            // If window was closed while SSH tunnel/local boot was in flight, clean up immediately (no leak!)
            if handle.get_webview_window(window_label).is_none() {
                hub.cleanup_unused_server_resources(handle, server_id);
                return Ok(());
            }
            let server_name = upstream.server_name.clone();
            match hub.ensure_proxy_and_watcher(upstream) {
                Ok((proxy_port, boot_url)) => {
                    if handle.get_webview_window(window_label).is_none() {
                        hub.cleanup_unused_server_resources(handle, server_id);
                        return Ok(());
                    }
                    let prev_server_id = {
                        let mut guard = hub.windows.lock().unwrap_or_else(|e| e.into_inner());
                        let previous = guard.get(window_label);
                        let prev_sid = previous.map(|b| b.server_id.clone());
                        let locale = previous.map(|b| b.locale).unwrap_or_else(Locale::current);
                        let existing_wid = previous
                            .map(|b| b.window_id.clone())
                            .unwrap_or_else(|| format!("win-{window_label}-{}", random_hex(4)));
                        guard.insert(
                            window_label.to_string(),
                            WindowBinding {
                                server_id: server_id.to_string(),
                                server_name: server_name.clone(),
                                server_mode,
                                window_id: existing_wid,
                                proxy_port,
                                locale,
                            },
                        );
                        prev_sid
                    };
                    if let Some(state) = handle.try_state::<ManagedDaemon>() {
                        if let Ok(mut err_guard) = state.last_errors.lock() {
                            err_guard.remove(window_label);
                        }
                    }
                    if let Some(old_sid) = prev_server_id {
                        if old_sid != server_id {
                            hub.cleanup_unused_server_resources(handle, &old_sid);
                        }
                    }
                    if let Some(win) = handle.get_webview_window(window_label) {
                        // Update native recovery actions even if the next page never loads.
                        let window = win.clone();
                        let _ = win.run_on_main_thread(move || {
                            if window.is_focused().unwrap_or(false) {
                                sync_window_menu(window.app_handle(), window.label());
                            }
                        });
                        let title = if server_id == "local" {
                            "Muho".to_string()
                        } else {
                            format!("Muho · {server_name}")
                        };
                        let _ = win.set_title(&title);
                        diag_log::log_line(
                            "window",
                            &format!(
                                "Navigating window={window_label} server={server_id} proxy_port={proxy_port}"
                            ),
                        );
                        if let Ok(url) = boot_url.parse() {
                            let _ = win.navigate(url);
                        }
                    }
                    thread::sleep(Duration::from_millis(250));
                    inject_bridge_into_window(handle, window_label);
                    Ok(())
                }
                Err(err_msg) => {
                    let err = build_startup_error(
                        "proxy_failed",
                        tr(
                            "启动本机安全回环代理失败",
                            "Could not start the secure local loopback proxy",
                        ),
                        err_msg,
                        &HcProbe::default(),
                        false,
                        None,
                    );
                    if emit_splash_on_error {
                        emit_window_splash_error(handle, window_label, &err);
                    }
                    Err(err)
                }
            }
        }
        Err(err_payload) => {
            diag_log::log_line(
                "window",
                &format!(
                    "Connect failed window={window_label} server={server_id} kind={} title={} msg={}",
                    err_payload.kind, err_payload.title, err_payload.message
                ),
            );
            if let Some(state) = handle.try_state::<ManagedDaemon>() {
                if let Ok(mut err_guard) = state.last_errors.lock() {
                    err_guard.insert(window_label.to_string(), err_payload.clone());
                }
            }
            if emit_splash_on_error {
                emit_window_splash_error(handle, window_label, &err_payload);
            }
            Err(err_payload)
        }
    }
}

fn connect_window_to_server_async(
    handle: tauri::AppHandle,
    window_label: String,
    server_id: String,
    force_restart_daemon: bool,
    hc_action: Option<String>,
) {
    thread::spawn(move || {
        let _ = connect_window_to_server_blocking(
            &handle,
            &window_label,
            &server_id,
            force_restart_daemon,
            hc_action.as_deref(),
            true,
        );
    });
}

fn restart_remote_server_for_window(app_handle: tauri::AppHandle, target_label: String) {
    let active_server_id = app_handle
        .try_state::<DesktopServerHub>()
        .map(|hub| hub.bridge_info_for_window(&target_label).active_server_id)
        .unwrap_or_else(|| "local".to_string());

    // A delayed menu event must never restart a newly focused local Server.
    if active_server_id == "local" {
        return;
    }

    thread::spawn(move || {
        let Some(hub) = app_handle.try_state::<DesktopServerHub>() else {
            return;
        };
        let upstream = hub
            .proxies
            .lock()
            .ok()
            .and_then(|guard| guard.get(&active_server_id).and_then(|p| p.upstream_snapshot()));

        let Some(upstream) = upstream else {
            // Proxy not active yet — reconnect this remote server profile directly
            let _ = connect_window_to_server_blocking(
                &app_handle,
                &target_label,
                &active_server_id,
                false,
                None,
                true,
            );
            return;
        };

        diag_log::log_line(
            "server",
            &format!(
                "Restarting remote server id={} name={}",
                upstream.server_id, upstream.server_name
            ),
        );

        let restart_res = hub.runtime.block_on(crate::proxy::send_upstream_authed_json(
            http::Method::POST,
            &upstream.base_url,
            "/api/ui/system/daemon/restart",
            &upstream.bearer_token,
            Some(r#"{"reason":"desktop_menu_requested"}"#),
            upstream.tls_sha256.as_deref(),
        ));

        let (old_pid, old_started_at) = match restart_res {
            Ok((status, body)) if (200..300).contains(&status) => (
                body.get("oldPid").and_then(|v| v.as_u64()),
                body.get("oldStartedAt").and_then(|v| v.as_u64()),
            ),
            Ok((status, body)) => {
                let err_msg = body
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|m| m.as_str())
                    .unwrap_or(tr(
                        "远端 Server 拒绝了重启请求",
                        "The remote Server declined the restart request",
                    ));
                diag_log::log_line(
                    "server",
                    &format!(
                        "Remote server restart rejected id={} status={} err={}",
                        upstream.server_id, status, err_msg
                    ),
                );
                let _ = notifications::deliver_native_notification(
                    notifications::DesktopNotificationPayload {
                        id: None,
                        event_type: Some("server_restart".to_string()),
                        title: tr_format!(
                            "重启远端 Server 失败（{}）",
                            "Remote Server restart failed ({})",
                            upstream.server_name
                        ),
                        subtitle: None,
                        body: format!("HTTP {status}: {err_msg}"),
                        sound: None,
                        mission_id: None,
                        node_id: None,
                        server_id: Some(upstream.server_id.clone()),
                    },
                );
                return;
            }
            Err(err) => {
                diag_log::log_line(
                    "server",
                    &format!(
                        "Remote server restart request failed id={} err={}",
                        upstream.server_id, err
                    ),
                );
                // Reconnect tunnel/direct in case connection had gone stale
                let _ = connect_window_to_server_blocking(
                    &app_handle,
                    &target_label,
                    &active_server_id,
                    false,
                    None,
                    true,
                );
                return;
            }
        };

        // Poll remote health until the new daemon PID/startedAt comes online (up to 20s)
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut reconnected = false;
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(450));
            if let Ok((200, health)) = hub.runtime.block_on(crate::proxy::send_upstream_authed_json(
                http::Method::GET,
                &upstream.base_url,
                "/api/ui/health",
                &upstream.bearer_token,
                None,
                upstream.tls_sha256.as_deref(),
            )) {
                let cur_pid = health.pointer("/daemon/pid").and_then(|v| v.as_u64());
                let cur_started = health.pointer("/daemon/startedAt").and_then(|v| v.as_u64());
                let changed = match (old_pid, cur_pid, old_started_at, cur_started) {
                    (Some(op), Some(cp), _, _) if op != cp => true,
                    (_, _, Some(os), Some(cs)) if os != cs => true,
                    (None, _, None, _) => true,
                    _ => false,
                };
                if changed {
                    reconnected = true;
                    break;
                }
            }
        }

        let _ = connect_window_to_server_blocking(
            &app_handle,
            &target_label,
            &active_server_id,
            false,
            None,
            true,
        );

        let _ = notifications::deliver_native_notification(
            notifications::DesktopNotificationPayload {
                id: None,
                event_type: Some("server_restart".to_string()),
                title: if reconnected {
                    tr_format!(
                        "远端 Server 已重启（{}）",
                        "Remote Server restarted ({})",
                        upstream.server_name
                    )
                } else {
                    tr_format!(
                        "已触发远端 Server 重启（{}）",
                        "Remote Server restart requested ({})",
                        upstream.server_name
                    )
                },
                subtitle: None,
                body: if reconnected {
                    tr(
                        "已自动重新连接并加载最新界面，运行中的终端未中断。",
                        "Reconnected and reloaded the interface. Running terminals stayed connected.",
                    ).to_string()
                } else {
                    tr(
                        "正在等待远端服务恢复并重连。",
                        "Waiting for the remote Server to come back online and reconnect.",
                    )
                    .to_string()
                },
                sound: None,
                mission_id: None,
                node_id: None,
                server_id: Some(upstream.server_id.clone()),
            },
        );
    });
}

fn is_bound_proxy(url: &url::Url, proxy_port: u16) -> bool {
    proxy_port != 0
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(proxy_port)
}

fn is_splash_origin(url: &url::Url) -> bool {
    let scheme = url.scheme();
    let host = url.host_str().unwrap_or_default();
    if scheme == "tauri" && host == "localhost" {
        return true;
    }
    if (scheme == "http" || scheme == "https") && host == "tauri.localhost" {
        return true;
    }
    #[cfg(debug_assertions)]
    {
        if scheme == "http"
            && matches!(host, "127.0.0.1" | "localhost")
            && url.port() == Some(5173)
        {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone)]
pub(crate) struct WindowTrustContext {
    pub server_id: String,
    pub is_remote: bool,
    #[allow(dead_code)]
    pub is_splash: bool,
}

/// Enforces per-window IPC origin isolation (STRIDE C-01):
/// Every Tauri command MUST come from either the window's own bound `LoopbackProxy` origin
/// (`http://127.0.0.1:<proxy_port>`) or (when `allow_splash` is true) the built-in Tauri splash origin.
pub(crate) fn ensure_trusted_window(
    window: &tauri::WebviewWindow,
    allow_splash: bool,
) -> Result<WindowTrustContext, String> {
    let url = window
        .url()
        .map_err(|_| "Could not verify window origin".to_string())?;
    let hub = window
        .app_handle()
        .try_state::<DesktopServerHub>()
        .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
    let binding = hub
        .windows
        .lock()
        .map_err(|_| "Window state unavailable".to_string())?
        .get(window.label())
        .cloned();
    if let Some(b) = binding {
        if is_bound_proxy(&url, b.proxy_port) {
            return Ok(WindowTrustContext {
                is_remote: b.server_id != "local",
                server_id: b.server_id,
                is_splash: false,
            });
        }
    }
    if allow_splash && is_splash_origin(&url) {
        return Ok(WindowTrustContext {
            server_id: "local".to_string(),
            is_remote: false,
            is_splash: true,
        });
    }
    diag_log::log_line(
        "ipc_guard",
        &format!(
            "Blocked untrusted IPC origin window={} url={}",
            window.label(),
            diag_log::sanitize_url(url.as_str())
        ),
    );
    Err(tr(
        "拒绝来自未绑定来源的桌面端 IPC 调用",
        "Blocked desktop IPC call from an untrusted or unbound window origin.",
    )
    .to_string())
}

fn is_allowed_window_navigation(
    app: &tauri::AppHandle,
    label: &str,
    target: &url::Url,
) -> bool {
    if is_splash_origin(target) {
        return true;
    }
    if let Some(hub) = app.try_state::<DesktopServerHub>() {
        if let Ok(guard) = hub.windows.lock() {
            if let Some(binding) = guard.get(label) {
                if is_bound_proxy(target, binding.proxy_port) {
                    return true;
                }
            }
        }
        // Also permit navigation to any active proxy port registered by this app during server switch
        if target.scheme() == "http" && target.host_str() == Some("127.0.0.1") {
            if let Some(port) = target.port() {
                if let Ok(proxies) = hub.proxies.lock() {
                    if proxies.values().any(|p| p.proxy_port == port) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn sync_window_menu(app: &tauri::AppHandle, label: &str) {
    let binding = app.try_state::<DesktopServerHub>().and_then(|hub| {
        let windows = hub.windows.lock().ok()?;
        windows.get(label).map(|b| (b.locale, b.server_menu()))
    });
    let (locale, target) = binding.unwrap_or_else(|| (Locale::current(), ServerMenu::Startup));
    if let Err(err) = locale.install_menu(app, target) {
        diag_log::log_line("menu", &err.to_string());
    }
}

#[tauri::command]
fn set_ui_locale(
    window: tauri::WebviewWindow,
    hub: tauri::State<'_, DesktopServerHub>,
    locale: Locale,
) -> Result<(), String> {
    let url = window.url().map_err(|err| err.to_string())?;
    let (update_bridge, target) = {
        // The loopback ACL covers multiple Servers. A page can only set the
        // display language of its own bound window, never another proxy.
        let mut windows = hub.windows.lock().map_err(|_| "Window state unavailable")?;
        let binding = windows
            .get_mut(window.label())
            .filter(|binding| is_bound_proxy(&url, binding.proxy_port))
            .ok_or("Window is not connected to its Server proxy")?;
        binding.locale = locale;
        let local_name = locale.text("本机 (Local)", "Local");
        let update_name = binding.server_id == "local" && binding.server_name != local_name;
        if update_name {
            binding.server_name = local_name.into();
        }
        (update_name, binding.server_menu())
    };
    if update_bridge {
        inject_bridge_into_window(window.app_handle(), window.label());
    }
    if window.is_focused().map_err(|err| err.to_string())? {
        locale
            .install_menu(window.app_handle(), target)
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_window_bridge_info(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<DesktopBridgeInfo, String> {
    ensure_trusted_window(&window, true)?;
    let hub = app
        .try_state::<DesktopServerHub>()
        .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
    Ok(hub.bridge_info_for_window(window.label()))
}

#[tauri::command]
fn get_proxy_traffic(
    window: tauri::WebviewWindow,
    hub: tauri::State<'_, DesktopServerHub>,
) -> Result<proxy::ProxyTraffic, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    let proxies = hub.proxies.lock().map_err(|_| "Proxy state unavailable")?;
    let proxy = proxies.get(&ctx.server_id).ok_or("Server proxy unavailable")?;
    Ok(proxy.traffic())
}

#[tauri::command]
fn list_servers(window: tauri::WebviewWindow) -> Result<ServersConfig, String> {
    ensure_trusted_window(&window, true)?;
    let mut config = load_servers_config(&muho_home_dir());
    // Only localize the built-in display name in the IPC response.
    for profile in &mut config.servers {
        if profile.id == "local" && profile.name == "本机 (Local)" {
            profile.name = tr("本机 (Local)", "Local").into();
        }
    }
    Ok(config)
}

#[tauri::command]
async fn switch_server(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<(), String> {
    ensure_trusted_window(&window, true)?;
    let muho_home = muho_home_dir();
    let cfg = load_servers_config(&muho_home);
    if !cfg.servers.iter().any(|s| s.id == server_id) {
        return Err(tr_format!(
            "Server \"{server_id}\" 不存在",
            "Server “{server_id}” does not exist"
        ));
    }
    let win_label = window.label().to_string();
    let app_clone = app.clone();
    let target_id = server_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        connect_window_to_server_blocking(&app_clone, &win_label, &target_id, false, None, false)
    })
    .await
    .map_err(|e| tr_format!("切换 Server 任务异常: {e}", "Could not switch Servers: {e}"))?;

    match res {
        Ok(()) => {
            if window.label() == "main" {
                if let Ok(latest_cfg) = load_servers_config_strict(&muho_home) {
                    let _ = save_servers_config(
                        &muho_home,
                        ServersConfig {
                            active_server: server_id,
                            ..latest_cfg
                        },
                    );
                }
            }
            Ok(())
        }
        Err(err_payload) => Err(format!("{}：{}", err_payload.title, err_payload.message)),
    }
}

#[tauri::command]
fn open_server_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<String, String> {
    ensure_trusted_window(&window, true)?;
    let muho_home = muho_home_dir();
    let cfg = load_servers_config(&muho_home);
    let profile = cfg
        .servers
        .iter()
        .find(|s| s.id == server_id)
        .ok_or_else(|| {
            tr_format!(
                "Server \"{server_id}\" 不存在",
                "Server “{server_id}” does not exist"
            )
        })?;

    if let Some(existing_label) = resolve_window_label_for_server(&app, &server_id) {
        if let Some(win) = app.get_webview_window(&existing_label) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            return Ok(existing_label);
        }
    }

    let hub = app
        .try_state::<DesktopServerHub>()
        .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
    let seq = hub.window_seq.fetch_add(1, Ordering::Relaxed);
    let safe_id: String = server_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let label = format!("server-{safe_id}-{seq}");

    let init_bridge = hub.prebind_window(&label, profile);
    let expected_port = crate::servers::deterministic_proxy_port(&server_id);
    let init_script = serde_json::to_string(&init_bridge)
        .ok()
        .map(|json| {
            format!(
                "if (window.location && window.location.port === '{expected_port}') {{ window.__MUHO_DESKTOP_BRIDGE__ = {json}; }}"
            )
        });

    let nav_app = app.clone();
    let nav_label = label.clone();
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .on_navigation(move |target| is_allowed_window_navigation(&nav_app, &nav_label, target))
    .initialization_script(format!(
        "window.__MUHO_SPLASH_LOCALE__ = '{}';",
        Locale::current().tag()
    ))
    .title(format!("Muho · {}", profile.name))
    // Let the WebView deliver HTML file drops to the targeted Agent terminal.
    .disable_drag_drop_handler()
    .inner_size(1400.0, 900.0)
    .min_inner_size(1024.0, 680.0)
    .center();
    if let Some(script) = init_script {
        builder = builder.initialization_script(&script);
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    if let Err(e) = builder.build() {
        hub.release_window(&app, &label);
        return Err(tr_format!(
            "创建新 Server 窗口失败: {e}",
            "Could not open a new Server window: {e}"
        ));
    }

    connect_window_to_server_async(app, label.clone(), server_id, false, None);
    Ok(label)
}

#[tauri::command]
async fn add_server_ssh(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    name: Option<String>,
    ssh_host: String,
    remote_port: Option<u16>,
    switch_now: Option<bool>,
) -> Result<ServerProfile, String> {
    ensure_trusted_window(&window, true)?;
    let clean_id = id.trim().to_string();
    if !is_valid_server_id(&clean_id) {
        return Err(tr(
            "Server ID 仅支持字母/数字/._-，且不能为 local",
            "Use letters, digits, dots, underscores or hyphens for the Server ID. The ID “local” is reserved.",
        ).to_string());
    }
    let clean_host = ssh_host.trim().to_string();
    if clean_host.is_empty() {
        return Err(tr("SSH 主机名不能为空", "Enter an SSH hostname.").to_string());
    }
    let muho_home = muho_home_dir();
    let (client_label, client_machine_id) = {
        let hub = app
            .try_state::<DesktopServerHub>()
            .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
        (
            format!("{} (Desktop)", hub.client_identity.display_name),
            hub.client_identity.machine_id.clone(),
        )
    };
    let ssh_host_clone = clean_host.clone();
    let pair_res = tauri::async_runtime::spawn_blocking(move || {
        pair_via_ssh(&ssh_host_clone, &client_label, &client_machine_id)
    })
    .await
    .map_err(|e| tr_format!("SSH 配对任务异常: {e}", "SSH pairing failed: {e}"))??;

    let cred_ref = format!("cred_{clean_id}");
    save_credential(&muho_home, &cred_ref, &pair_res.client_token)?;

    let profile = ServerProfile {
        id: clean_id.clone(),
        name: name
            .filter(|n| !n.trim().is_empty())
            .or_else(|| pair_res.identity.as_ref().map(|i| i.display_name.clone()))
            .unwrap_or_else(|| clean_host.clone()),
        kind: "remote".to_string(),
        transport: Some(ServerTransport::SshTunnel {
            ssh_host: clean_host,
            remote_port: remote_port.unwrap_or(3721),
        }),
        credential_ref: Some(cred_ref),
        server_id: pair_res.identity.as_ref().map(|i| i.server_id.clone()),
        machine_id: pair_res.identity.as_ref().map(|i| i.machine_id.clone()),
        display_name: pair_res.identity.as_ref().map(|i| i.display_name.clone()),
    };

    let mut cfg = load_servers_config_strict(&muho_home)?;
    cfg.servers.retain(|s| s.id != clean_id);
    cfg.servers.push(profile.clone());
    save_servers_config(&muho_home, cfg)?;

    if switch_now.unwrap_or(true) {
        let win_label = window.label().to_string();
        let app_clone = app.clone();
        let target_id = clean_id.clone();
        let conn_res = tauri::async_runtime::spawn_blocking(move || {
            connect_window_to_server_blocking(&app_clone, &win_label, &target_id, false, None, false)
        })
        .await
        .map_err(|e| {
            tr_format!(
                "连接新 Server 异常: {e}",
                "Could not connect to the new Server: {e}"
            )
        })?;
        match conn_res {
            Ok(()) => {
                if window.label() == "main" {
                    if let Ok(latest) = load_servers_config_strict(&muho_home) {
                        let _ = save_servers_config(
                            &muho_home,
                            ServersConfig {
                                active_server: clean_id,
                                ..latest
                            },
                        );
                    }
                }
            }
            Err(err_payload) => {
                return Err(tr_format!(
                    "已保存 Server，但建立连接失败（{}：{}）",
                    "Server saved, but the connection failed ({}: {})",
                    err_payload.title, err_payload.message
                ));
            }
        }
    }
    Ok(profile)
}

#[tauri::command]
async fn add_server_pair(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    name: Option<String>,
    pairing_uri: String,
    switch_now: Option<bool>,
) -> Result<ServerProfile, String> {
    ensure_trusted_window(&window, true)?;
    let clean_id = id.trim().to_string();
    if !is_valid_server_id(&clean_id) {
        return Err(tr(
            "Server ID 仅支持字母/数字/._-，且不能为 local",
            "Use letters, digits, dots, underscores or hyphens for the Server ID. The ID “local” is reserved.",
        ).to_string());
    }
    let payload = parse_pairing_uri(&pairing_uri)?;
    let muho_home = muho_home_dir();
    let (client_label, client_machine_id) = {
        let hub = app
            .try_state::<DesktopServerHub>()
            .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
        (
            format!("{} (Desktop)", hub.client_identity.display_name),
            hub.client_identity.machine_id.clone(),
        )
    };
    let pair_body = serde_json::json!({
        "code": payload.code,
        "client_name": client_label,
        "client_machine_id": client_machine_id,
    });
    let body_str = serde_json::to_string(&pair_body).map_err(|e| e.to_string())?;

    let base_url = payload.url.trim_end_matches('/').to_string();
    let (status_code, exchange_json) = crate::proxy::send_upstream_json_post(
        &base_url,
        "/api/auth/pair",
        &body_str,
        payload.tls_sha256.as_deref(),
    )
    .await?;

    if status_code != 200 {
        let msg = exchange_json
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or(tr("配对失败", "Pairing failed"));
        return Err(format!("{msg} (HTTP {status_code})"));
    }

    let client_token = exchange_json
        .get("client_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| {
            tr(
                "远端未返回 client_token",
                "The remote Server did not return a client_token",
            )
            .to_string()
        })?
        .to_string();
    let resp_server_id = exchange_json
        .pointer("/identity/server_id")
        .and_then(|v| v.as_str())
        .map(String::from);
    if let Some(ref sid) = resp_server_id {
        if sid != &payload.server_id {
            return Err(tr(
                "配对校验失败：Server ID 不匹配（可能存在中间人劫持）",
                "Pairing failed because the Server ID does not match. The connection may have been intercepted.",
            ).to_string());
        }
    }

    let cred_ref = format!("cred_{clean_id}");
    save_credential(&muho_home, &cred_ref, &client_token)?;
    let resp_display = exchange_json
        .pointer("/identity/display_name")
        .and_then(|v| v.as_str())
        .map(String::from);
    let resp_mid = exchange_json
        .pointer("/identity/machine_id")
        .and_then(|v| v.as_str())
        .map(String::from);

    let profile = ServerProfile {
        id: clean_id.clone(),
        name: name
            .filter(|n| !n.trim().is_empty())
            .or(resp_display.clone())
            .or(payload.display_name.clone())
            .unwrap_or_else(|| clean_id.clone()),
        kind: "remote".to_string(),
        transport: Some(ServerTransport::Direct {
            url: base_url,
            tls_sha256: payload.tls_sha256,
        }),
        credential_ref: Some(cred_ref),
        server_id: resp_server_id.or(Some(payload.server_id)),
        machine_id: resp_mid,
        display_name: resp_display.or(payload.display_name),
    };

    let mut cfg = load_servers_config_strict(&muho_home)?;
    cfg.servers.retain(|s| s.id != clean_id);
    cfg.servers.push(profile.clone());
    save_servers_config(&muho_home, cfg)?;

    if switch_now.unwrap_or(true) {
        let win_label = window.label().to_string();
        let app_clone = app.clone();
        let target_id = clean_id.clone();
        let conn_res = tauri::async_runtime::spawn_blocking(move || {
            connect_window_to_server_blocking(&app_clone, &win_label, &target_id, false, None, false)
        })
        .await
        .map_err(|e| {
            tr_format!(
                "连接新 Server 异常: {e}",
                "Could not connect to the new Server: {e}"
            )
        })?;
        match conn_res {
            Ok(()) => {
                if window.label() == "main" {
                    if let Ok(latest) = load_servers_config_strict(&muho_home) {
                        let _ = save_servers_config(
                            &muho_home,
                            ServersConfig {
                                active_server: clean_id,
                                ..latest
                            },
                        );
                    }
                }
            }
            Err(err_payload) => {
                return Err(tr_format!(
                    "已保存 Server，但建立连接失败（{}：{}）",
                    "Server saved, but the connection failed ({}: {})",
                    err_payload.title, err_payload.message
                ));
            }
        }
    }
    Ok(profile)
}

#[tauri::command]
fn remove_server(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<ServersConfig, String> {
    ensure_trusted_window(&window, true)?;
    if server_id == "local" {
        return Err(tr(
            "内置本机 Server 不可删除",
            "The built-in local Server cannot be removed.",
        )
        .to_string());
    }
    let muho_home = muho_home_dir();
    let mut cfg = load_servers_config_strict(&muho_home)?;
    if let Some(existing) = cfg.servers.iter().find(|s| s.id == server_id) {
        if let Some(ref cred_ref) = existing.credential_ref {
            let _ = delete_credential(&muho_home, cred_ref);
        }
    }
    cfg.servers.retain(|s| s.id != server_id);
    if cfg.active_server == server_id {
        cfg.active_server = "local".to_string();
    }
    let saved = save_servers_config(&muho_home, cfg)?;

    let affected_windows: Vec<String> = app
        .try_state::<DesktopServerHub>()
        .and_then(|hub| {
            let labels = hub
                .windows
                .lock()
                .ok()
                .map(|guard| {
                    guard
                        .iter()
                        .filter(|(label, b)| {
                            b.server_id == server_id && app.get_webview_window(label).is_some()
                        })
                        .map(|(label, _)| label.clone())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            hub.stop_server_resources(&server_id);
            Some(labels)
        })
        .unwrap_or_default();

    for label in affected_windows {
        connect_window_to_server_async(app.clone(), label, "local".to_string(), false, None);
    }
    Ok(saved)
}

fn forward_callbacks(app: &tauri::AppHandle) -> (UpstreamResolver, ReservedPortsFn) {
    let resolver_app = app.clone();
    let resolver: UpstreamResolver = Arc::new(move |sid| {
        resolver_app
            .state::<DesktopServerHub>()
            .resolve_live_forward_upstream(sid)
    });
    let tunnels = app.state::<DesktopServerHub>().tunnels.clone();
    (resolver, Arc::new(move || tunnels.active_local_ports()))
}

#[tauri::command]
fn list_port_forwards(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<PortForwardItem>, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    let hub = app
        .try_state::<DesktopServerHub>()
        .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
    let all = hub.port_forwards.list();
    if ctx.is_remote {
        Ok(all
            .into_iter()
            .filter(|item| item.server_id == ctx.server_id)
            .collect())
    } else {
        Ok(all)
    }
}

#[tauri::command]
async fn start_port_forward(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: Option<String>,
    target_port: u16,
    local_port: Option<u16>,
    label: Option<String>,
    target_machine: Option<String>,
    auto_start: Option<bool>,
) -> Result<PortForwardItem, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    let win_label = window.label().to_string();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app_clone
            .try_state::<DesktopServerHub>()
            .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
        let bridge = hub.bridge_info_for_window(&win_label);
        let requested_sid = server_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(bridge.active_server_id);
        if ctx.is_remote && requested_sid != ctx.server_id {
            return Err(tr(
                "远端 Server 窗口仅允许管理当前所连接 Server 的端口转发",
                "Remote Server windows can only manage port forwards for their own Server.",
            )
            .to_string());
        }
        let sid = if ctx.is_remote {
            ctx.server_id
        } else {
            requested_sid
        };
        let machine = target_machine
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "local".to_string());

        if machine != "local" && !crate::port_forward::is_valid_machine_name(&machine) {
            return Err(tr_format!(
                "无效的执行机名称 \"{machine}\"",
                "Invalid Machine name “{machine}”"
            ));
        }
        if sid == "local" && machine == "local" {
            return Err(tr(
                "当前已连接本机 Server，无需对本机端口进行转发",
                "You are connected to the local Server. Local ports are already accessible.",
            )
            .to_string());
        }

        // Validate server profile & ensure tunnel is warm before binding local port
        let upstream = hub.resolve_live_forward_upstream(&sid)?;
        let server_name = upstream.server_name;

        let (resolver, reserved_fn) = forward_callbacks(&app_clone);
        let start_res = hub.port_forwards.start_forward(
            &sid,
            &server_name,
            &machine,
            target_port,
            local_port,
            label,
            if auto_start.unwrap_or(false) {
                ForwardStart::Save
            } else {
                ForwardStart::Once
            },
            resolver,
            reserved_fn,
        );
        if start_res.is_err() {
            hub.cleanup_unused_server_resources(&app_clone, &sid);
        }
        start_res
    })
    .await
    .map_err(|e| {
        tr_format!(
            "启动端口转发异常: {e}",
            "Could not start port forwarding: {e}"
        )
    })?
}

fn authorized_forward_owner(
    ctx: &WindowTrustContext,
    manager: &PortForwardManager,
    id: &str,
) -> Result<Option<String>, String> {
    let owner = manager
        .list()
        .into_iter()
        .find(|f| f.id == id)
        .map(|f| f.server_id);
    if ctx.is_remote && owner.as_ref() != Some(&ctx.server_id) {
        return Err(tr(
            "远端 Server 窗口仅允许管理当前所连接 Server 的端口转发",
            "Remote Server windows can only manage port forwards for their own Server.",
        )
        .to_string());
    }
    Ok(owner)
}

#[tauri::command]
async fn set_port_forward_auto_start(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    enabled: bool,
) -> Result<PortForwardItem, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app.state::<DesktopServerHub>();
        authorized_forward_owner(&ctx, &hub.port_forwards, &id)?;
        hub.port_forwards.set_auto_start(&id, enabled)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn stop_port_forward(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<(), String> {
    let ctx = ensure_trusted_window(&window, false)?;
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app_clone
            .try_state::<DesktopServerHub>()
            .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
        let Some(sid) = authorized_forward_owner(&ctx, &hub.port_forwards, &id)? else {
            return Ok(());
        };
        let stopped = hub.port_forwards.stop_forward(&id);
        hub.cleanup_unused_server_resources(&app_clone, &sid);
        stopped
    })
    .await
    .map_err(|e| {
        tr_format!(
            "停止端口转发异常: {e}",
            "Could not stop port forwarding: {e}"
        )
    })?
}

#[tauri::command]
async fn stop_server_port_forwards(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<usize, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    if ctx.is_remote && server_id != ctx.server_id {
        return Err(tr(
            "远端 Server 窗口无权停止其他 Server 的端口转发",
            "Remote Server windows cannot stop port forwards owned by another Server.",
        )
        .to_string());
    }
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app_clone
            .try_state::<DesktopServerHub>()
            .ok_or_else(|| "DesktopServerHub unavailable".to_string())?;
        let stopped = hub.port_forwards.stop_server(&server_id);
        hub.cleanup_unused_server_resources(&app_clone, &server_id);
        stopped
    })
    .await
    .map_err(|e| {
        tr_format!(
            "停止 Server 端口转发异常: {e}",
            "Could not stop port forwarding for this Server: {e}"
        )
    })?
}

#[tauri::command]
async fn write_local_clipboard(
    window: tauri::WebviewWindow,
    text: String,
) -> Result<usize, String> {
    ensure_trusted_window(&window, true)?;
    tauri::async_runtime::spawn_blocking(move || local_ops::write_local_clipboard(&text))
        .await
        .map_err(|e| tr_format!("剪贴板任务异常: {e}", "Clipboard operation failed: {e}"))?
}

#[tauri::command]
async fn read_local_clipboard_image(
    window: tauri::WebviewWindow,
) -> Result<Option<local_ops::LocalClipboardImagePayload>, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    let allow_file_url = !ctx.is_remote;
    tauri::async_runtime::spawn_blocking(move || {
        local_ops::read_local_clipboard_image_with_options(allow_file_url)
    })
    .await
    .map_err(|e| {
        tr_format!(
            "读取本机剪贴板图片任务异常: {e}",
            "Could not read the local clipboard image: {e}"
        )
    })?
}

#[tauri::command]
fn open_local_url(window: tauri::WebviewWindow, url: String) -> Result<String, String> {
    ensure_trusted_window(&window, true)?;
    local_ops::open_local_url(&url)
}

#[tauri::command]
fn open_local_path(
    window: tauri::WebviewWindow,
    target: String,
    fallback_target: Option<String>,
    cwd: Option<String>,
) -> Result<local_ops::OpenLocalPathResult, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    if ctx.is_remote {
        // Remote Server windows may only reveal a local file in Finder/Explorer, never execute it.
        local_ops::reveal_local_path(&target, fallback_target.as_deref(), cwd.as_deref())
    } else {
        local_ops::open_local_path(&target, fallback_target.as_deref(), cwd.as_deref())
    }
}

#[tauri::command]
async fn save_excalidraw_copy(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    content: String,
) -> Result<String, String> {
    ensure_trusted_window(&window, false)?;
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        local_ops::save_excalidraw_copy(&dir, &name, &content)
            .map(|path| path.display().to_string())
    })
    .await
    .map_err(|e| {
        tr_format!(
            "保存 Excalidraw 图纸失败：{e}",
            "Could not save the Excalidraw drawing: {e}"
        )
    })?
}

#[tauri::command]
async fn save_downloaded_file(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let ctx = ensure_trusted_window(&window, false)?;
    if ctx.is_remote {
        return Err(tr(
            "远端 Server 文件下载必须通过系统保存对话框确认路径（pick_download_destination）",
            "Remote Server downloads must choose a destination via the native Save dialog.",
        )
        .to_string());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(tr("请提供文件原始数据", "Provide the raw file payload.").into());
    };
    if bytes.len() > local_ops::MAX_DOWNLOAD_FILE_BYTES + 2048 {
        return Err(tr(
            "文件超过 100 MiB 下载限制",
            "The file exceeds the 100 MiB download limit.",
        )
        .into());
    }
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let payload = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        local_ops::save_downloaded_file_payload(&dir, &payload)
            .map(|path| path.display().to_string())
    })
    .await
    .map_err(|e| {
        tr_format!(
            "保存下载文件失败：{e}",
            "Could not save the downloaded file: {e}"
        )
    })?
}

#[tauri::command]
async fn pick_download_destination(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    sessions: tauri::State<'_, std::sync::Arc<local_ops::DownloadSessionManager>>,
    suggested_name: String,
) -> Result<Option<local_ops::PickedDownloadDestination>, String> {
    ensure_trusted_window(&window, false)?;
    let default_dir = app.path().download_dir().ok();
    #[cfg(target_os = "macos")]
    let picked = {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let name_clone = suggested_name.clone();
        let dir_clone = default_dir.clone();
        app.run_on_main_thread(move || {
            let res = local_ops::pick_save_destination_macos(dir_clone.as_deref(), &name_clone);
            let _ = tx.send(res);
        })
        .map_err(|e| tr_format!("无法打开保存对话框：{e}", "Could not open Save dialog: {e}"))?;
        rx.await
            .map_err(|_| tr("保存对话框已关闭", "Save dialog closed unexpectedly.").to_string())??
    };
    #[cfg(not(target_os = "macos"))]
    let picked = {
        let name_clone = suggested_name.clone();
        let dir_clone = default_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            local_ops::pick_save_destination_other(dir_clone.as_deref(), &name_clone)
        })
        .await
        .map_err(|e| tr_format!("无法打开保存对话框：{e}", "Could not open Save dialog: {e}"))??
    };

    let Some(dest_path) = picked else {
        return Ok(None);
    };
    let (token, registered_path) = sessions.register_target(dest_path)?;
    Ok(Some(local_ops::PickedDownloadDestination {
        token,
        path: registered_path.display().to_string(),
    }))
}

#[tauri::command]
async fn write_download_chunk(
    window: tauri::WebviewWindow,
    sessions: tauri::State<'_, std::sync::Arc<local_ops::DownloadSessionManager>>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    ensure_trusted_window(&window, false)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(tr("请提供下载数据块", "Provide the raw download chunk.").into());
    };
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(tr("单个下载分片超过限制", "Download chunk exceeds size limit.").into());
    }
    let sessions = std::sync::Arc::clone(sessions.inner());
    let payload = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        sessions
            .handle_chunk_payload(&payload)
            .map(|opt| opt.map(|p| p.display().to_string()))
    })
    .await
    .map_err(|e| {
        tr_format!(
            "写入下载分片失败：{e}",
            "Could not write download chunk: {e}"
        )
    })?
}

#[tauri::command]
async fn open_temp_image(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    ensure_trusted_window(&window, false)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(tr("请提供图片原始数据", "Provide the original image data.").into());
    };
    if bytes.len() > local_ops::MAX_IMAGE_BYTES {
        return Err(tr(
            "图片超过 16 MiB 限制",
            "The image exceeds the 16 MiB limit.",
        )
        .into());
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("image-preview");
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || local_ops::open_temp_image(&dir, &bytes))
        .await
        .map_err(|e| {
            tr_format!(
                "打开本机图片失败：{e}",
                "Could not open the local image: {e}"
            )
        })?
}

#[tauri::command]
async fn open_temp_html_in_browser(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    html: String,
    source_key: Option<String>,
) -> Result<String, String> {
    ensure_trusted_window(&window, false)?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("html-preview");
    tauri::async_runtime::spawn_blocking(move || {
        local_ops::open_temp_html_in_browser(&dir, &name, &html, source_key.as_deref())
    })
    .await
    .map_err(|e| {
        tr_format!(
            "打开临时 HTML 失败: {e}",
            "Could not open the temporary HTML file: {e}"
        )
    })?
}

fn build_diagnostic_report(app: &tauri::AppHandle, extra: Option<&str>) -> String {
    let muho_home = muho_home_dir();
    let cfg = load_servers_config(&muho_home);
    let hc = probe_hc_core();
    let daemon_summary = match read_daemon_json() {
        Some(info) => format!(
            "pid={} host={} port={} alive={}",
            info.pid,
            info.host,
            info.port,
            check_daemon_alive(&info)
        ),
        None => "(no daemon.json)".to_string(),
    };
    let windows_summary = app
        .try_state::<DesktopServerHub>()
        .and_then(|hub| {
            hub.windows.lock().ok().map(|guard| {
                if guard.is_empty() {
                    "(none)".to_string()
                } else {
                    guard
                        .iter()
                        .map(|(lbl, b)| {
                            format!(
                                "{lbl}: server={} mode={} proxy_port={}",
                                b.server_id, b.server_mode, b.proxy_port
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("; ")
                }
            })
        })
        .unwrap_or_else(|| "(hub unavailable)".to_string());
    let stderr_tail = app
        .try_state::<ManagedDaemon>()
        .and_then(|m| m.read_stderr_tail())
        .unwrap_or_else(|| "(empty)".to_string());
    let log_dir = diag_log::logs_dir(&muho_home);

    let mut sections = vec![
        "=== Muho Desktop Diagnostic Report ===".to_string(),
        format!(
            "App: Muho Desktop v{} ({}/{})",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH
        ),
        format!("Muho Home: {}", muho_home.display()),
        format!("Logs Dir: {}", log_dir.display()),
        format!("Active Server Config: {}", cfg.active_server),
        format!("Windows: {windows_summary}"),
        format!("Local Daemon: {daemon_summary}"),
        format!(
            "hc-core: installed={} running={} version={} path={} error={}",
            hc.installed,
            hc.running,
            hc.version.as_deref().unwrap_or("none"),
            hc.hc_path.as_deref().unwrap_or("none"),
            hc.error.as_deref().unwrap_or("none")
        ),
        format!("Port {} in use: {}", DEFAULT_DAEMON_PORT, is_local_port_in_use(DEFAULT_DAEMON_PORT)),
        String::new(),
        "--- Local muho-daemon stderr (tail) ---".to_string(),
        stderr_tail,
        String::new(),
        "--- Desktop Event Log (recent) ---".to_string(),
        diag_log::recent_lines(120),
    ];
    if let Some(extra_text) = extra {
        let trimmed = extra_text.trim();
        if !trimmed.is_empty() {
            sections.push(String::new());
            sections.push("--- Frontend Error Context ---".to_string());
            sections.push(trimmed.chars().take(8000).collect());
        }
    }
    sections.join("\n")
}

#[tauri::command]
fn report_frontend_error(
    window: tauri::WebviewWindow,
    message: String,
    stack: Option<String>,
    url: Option<String>,
) {
    if ensure_trusted_window(&window, true).is_err() {
        return;
    }
    let clean_url = url
        .as_deref()
        .map(diag_log::sanitize_url)
        .unwrap_or_else(|| "(unknown)".to_string());
    let detail = match stack {
        Some(s) if !s.trim().is_empty() => format!(
            "window={} url={} msg={} stack={}",
            window.label(),
            clean_url,
            message,
            s.chars().take(1200).collect::<String>()
        ),
        _ => format!("window={} url={} msg={}", window.label(), clean_url, message),
    };
    diag_log::log_line("frontend_error", &detail);
}

#[tauri::command]
async fn copy_desktop_diagnostics(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    extra: Option<String>,
) -> Result<String, String> {
    ensure_trusted_window(&window, true)?;
    let app_clone = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let text = build_diagnostic_report(&app_clone, extra.as_deref());
        let _ = local_ops::write_local_clipboard(&text);
        text
    })
    .await
    .map_err(|e| {
        tr_format!(
            "生成诊断日志失败: {e}",
            "Could not generate diagnostic logs: {e}"
        )
    })?;
    Ok(report)
}

#[tauri::command]
fn get_startup_error(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Option<StartupErrorPayload> {
    ensure_trusted_window(&window, true).ok()?;
    let state = app.try_state::<ManagedDaemon>()?;
    state
        .last_errors
        .lock()
        .ok()
        .and_then(|g| g.get(window.label()).cloned())
}

#[tauri::command]
fn retry_desktop_startup(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    restart_daemon: Option<bool>,
    hc_action: Option<String>,
) -> Result<(), String> {
    ensure_trusted_window(&window, true)?;
    let sanitized_hc = match hc_action.as_deref() {
        Some("start") => Some("start".to_string()),
        Some("restart") => Some("restart".to_string()),
        _ => None,
    };
    let force_restart = restart_daemon.unwrap_or(false);
    let label = window.label().to_string();
    let target_server = if force_restart || sanitized_hc.is_some() {
        "local".to_string()
    } else if let Some(hub) = app.try_state::<DesktopServerHub>() {
        let bound = hub.bridge_info_for_window(&label).active_server_id;
        if label == "main" {
            load_servers_config(&muho_home_dir()).active_server
        } else {
            bound
        }
    } else {
        load_servers_config(&muho_home_dir()).active_server
    };
    connect_window_to_server_async(app, label, target_server, force_restart, sanitized_hc);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let muho_home = muho_home_dir();
    diag_log::init(&muho_home);
    diag_log::log_line(
        "boot",
        &format!(
            "Muho Desktop v{} starting ({}/{})",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH
        ),
    );
    let managed = ManagedDaemon::new();
    let server_hub = DesktopServerHub::new(muho_home);

    let app = tauri::Builder::default()
        .menu(|app| Locale::current().build_menu(app, ServerMenu::Startup))
        .manage(managed)
        .manage(server_hub)
        .manage(std::sync::Arc::new(local_ops::DownloadSessionManager::new()))
        .invoke_handler(tauri::generate_handler![
            relaunch_desktop_app,
            set_ui_locale,
            get_startup_error,
            retry_desktop_startup,
            get_window_bridge_info,
            get_proxy_traffic,
            list_servers,
            switch_server,
            open_server_window,
            add_server_ssh,
            add_server_pair,
            remove_server,
            write_local_clipboard,
            read_local_clipboard_image,
            open_local_url,
            open_local_path,
            open_temp_html_in_browser,
            open_temp_image,
            save_excalidraw_copy,
            save_downloaded_file,
            pick_download_destination,
            write_download_chunk,
            report_frontend_error,
            copy_desktop_diagnostics,
            notifications::desktop_notification_status,
            notifications::send_desktop_notification,
            list_port_forwards,
            start_port_forward,
            set_port_forward_auto_start,
            stop_port_forward,
            stop_server_port_forwards,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                sync_window_menu(window.app_handle(), window.label());
            }
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle().clone();
                if let Some(hub) = app.try_state::<DesktopServerHub>() {
                    hub.release_window(&app, window.label());
                }
                if let Some(state) = app.try_state::<ManagedDaemon>() {
                    if let Ok(mut errs) = state.last_errors.lock() {
                        errs.remove(window.label());
                    }
                }
            }
        })
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                diag_log::log_line(
                    "page_load",
                    &format!(
                        "window={} url={}",
                        window.label(),
                        diag_log::sanitize_url(payload.url().as_str())
                    ),
                );
                let app = window.app_handle().clone();
                inject_bridge_into_window(&app, window.label());
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            // Native Menu Bar escape hatch & diagnostics (always usable even if WebView is blank)
            app.on_menu_event(|app_handle, event| {
                let target_label = app_handle
                    .webview_windows()
                    .into_iter()
                    .find(|(_, w)| w.is_focused().unwrap_or(false))
                    .map(|(lbl, _)| lbl)
                    .unwrap_or_else(|| "main".to_string());
                match event.id().as_ref() {
                    "muho_restart_remote_server" => {
                        restart_remote_server_for_window(app_handle.clone(), target_label);
                    }
                    "muho_switch_local" => {
                        let muho_home = muho_home_dir();
                        let cfg = load_servers_config(&muho_home);
                        let _ = save_servers_config(
                            &muho_home,
                            ServersConfig {
                                active_server: "local".to_string(),
                                ..cfg
                            },
                        );
                        connect_window_to_server_async(
                            app_handle.clone(),
                            target_label,
                            "local".to_string(),
                            false,
                            None,
                        );
                    }
                    "muho_restart_local_server" => {
                        connect_window_to_server_async(
                            app_handle.clone(),
                            target_label,
                            "local".to_string(),
                            true,
                            None,
                        );
                    }
                    "muho_copy_diagnostics" => {
                        let app_clone = app_handle.clone();
                        thread::spawn(move || {
                            let report = build_diagnostic_report(&app_clone, None);
                            let copied = local_ops::write_local_clipboard(&report).is_ok();
                            diag_log::log_line(
                                "diag",
                                &format!("Menu copy_diagnostics copied={copied} bytes={}", report.len()),
                            );
                            let _ = notifications::deliver_native_notification(
                                notifications::DesktopNotificationPayload {
                                    id: None,
                                    event_type: Some("diagnostics".to_string()),
                                    title: tr("Muho 诊断日志", "Muho Diagnostic Logs").to_string(),
                                    subtitle: None,
                                    body: if copied {
                                        tr(
                                            "已复制完整诊断日志到剪贴板，可直接粘贴反馈。",
                                            "Diagnostic logs copied to the clipboard. Paste them into your feedback.",
                                        ).to_string()
                                    } else {
                                        tr(
                                            "日志已写入 ~/.muho/logs/desktop.log。",
                                            "Logs saved to ~/.muho/logs/desktop.log.",
                                        ).to_string()
                                    },
                                    sound: None,
                                    mission_id: None,
                                    node_id: None,
                                    server_id: None,
                                },
                            );
                        });
                    }
                    "muho_open_logs" => {
                        let log_dir = diag_log::logs_dir(&muho_home_dir());
                        let _ = local_ops::open_local_path(
                            &log_dir.to_string_lossy(),
                            None,
                            None,
                        );
                    }
                    "muho_reload_window" => {
                        if let Some(win) = app_handle.get_webview_window(&target_label) {
                            let _ = win.reload();
                        }
                    }
                    "muho_split_right"
                    | "muho_split_down"
                    | "muho_split_left"
                    | "muho_split_up"
                    | "muho_toggle_files"
                    | "muho_split_files_down"
                    | "muho_focus_left"
                    | "muho_focus_right"
                    | "muho_focus_up"
                    | "muho_focus_down"
                    | "muho_toggle_zoom"
                    | "muho_equalize_splits"
                    | "muho_close_pane"
                    | "muho_close_all_splits" => {
                        let action = event.id().as_ref().trim_start_matches("muho_");
                        if let (Some(win), Some(hub)) = (
                            app_handle.get_webview_window(&target_label),
                            app_handle.try_state::<DesktopServerHub>(),
                        ) {
                            let binding = hub
                                .windows
                                .lock()
                                .ok()
                                .and_then(|g| g.get(&target_label).cloned());
                            let url_ok = binding
                                .as_ref()
                                .and_then(|b| win.url().ok().map(|u| is_bound_proxy(&u, b.proxy_port)))
                                .unwrap_or(false);
                            if url_ok {
                                let script = format!(
                                    "window.dispatchEvent(new CustomEvent('muho:menu-action', {{ detail: {{ action: '{action}' }} }}));"
                                );
                                let _ = win.eval(&script);
                            }
                        }
                    }
                    _ => {}
                }
            });
            ensure_muho_bin_symlink();
            expose_desktop_cli();
            if let Some(hub) = handle.try_state::<DesktopServerHub>() {
                let app_for_pf = handle.clone();
                hub.port_forwards.set_on_change(Arc::new(move |items| {
                    let Some(hub_ref) = app_for_pf.try_state::<DesktopServerHub>() else {
                        return;
                    };
                    for (label, win) in app_for_pf.webview_windows() {
                        let binding = hub_ref
                            .windows
                            .lock()
                            .ok()
                            .and_then(|g| g.get(&label).cloned());
                        let Some(b) = binding else { continue };
                        let url_ok = win
                            .url()
                            .map(|u| is_bound_proxy(&u, b.proxy_port))
                            .unwrap_or(false);
                        if !url_ok {
                            continue;
                        }
                        // Scope remote Server windows strictly to their own Server's forwards (STRIDE M-13)
                        let filtered: Vec<&PortForwardItem> = if b.server_id != "local" {
                            items
                                .iter()
                                .filter(|item| item.server_id == b.server_id)
                                .collect()
                        } else {
                            items.iter().collect()
                        };
                        if let Ok(json) = serde_json::to_string(&filtered) {
                            let script = format!(
                                "window.dispatchEvent(new CustomEvent('muho:port-forwards-changed', {{ detail: {json} }}));"
                            );
                            let _ = win.eval(&script);
                        }
                    }
                }));
            }
            notifications::setup_notifications(&handle);
            thread::spawn(move || bootstrap_with_port_forwards(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Muho desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(hub) = app_handle.try_state::<DesktopServerHub>() {
                hub.shutdown_all();
            }
            if let Some(state) = app_handle.try_state::<ManagedDaemon>() {
                state.kill_if_owned();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn desktop_cli_is_available_to_fresh_shells_and_preserves_user_files() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let home = std::env::temp_dir().join(format!("muho user's {}", random_hex(6)));
        fs::create_dir(&home).unwrap();
        let sidecar = home.join("muho-daemon");
        fs::write(&sidecar, "#!/bin/sh\nprintf '%s' \"$1\"\n").unwrap();
        fs::set_permissions(&sidecar, fs::Permissions::from_mode(0o755)).unwrap();
        let profile = home.join(".zshrc");
        fs::write(&profile, "export EXISTING=yes").unwrap();
        let install = || {
            let result = desktop_cli_command(&sidecar)
                .env_clear()
                .env("HOME", &home)
                .env("SHELL", "/bin/zsh")
                .env("PATH", "/usr/bin:/bin")
                .output()
                .unwrap();
            assert!(result.status.success(), "{:?}", result.stderr);
        };
        install();
        install();
        let contents = fs::read_to_string(&profile).unwrap();
        assert!(contents.starts_with("export EXISTING=yes\n"));
        assert_eq!(contents.matches("# Muho CLI").count(), 1);
        let output = Command::new("/bin/sh")
            .env_clear()
            .env("HOME", &home)
            .env("PATH", "/usr/bin:/bin")
            .args(["-c", r#". "$HOME/.zprofile"; . "$HOME/.zshrc"; muho "$EXISTING ok""#])
            .output()
            .unwrap();
        assert_eq!(output.stdout, b"yes ok");
        let shim = home.join(".local/bin/muho");
        assert!(!shim.is_symlink());
        fs::write(&shim, "#!/bin/sh\necho custom\n").unwrap();
        fs::remove_file(&profile).unwrap();
        symlink(&sidecar, &profile).unwrap();
        install();
        assert!(profile.is_symlink());
        assert_eq!(fs::read_to_string(&shim).unwrap(), "#!/bin/sh\necho custom\n");
        assert_eq!(fs::read_to_string(&sidecar).unwrap(), "#!/bin/sh\nprintf '%s' \"$1\"\n");
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn parses_running_hc_server_status_json() {
        let sample = r#"{"pid":844,"live":19,"version":"0.1.23"}"#;
        let (running, version, error) = parse_hc_server_status(true, sample, "");
        assert!(running);
        assert_eq!(version.as_deref(), Some("0.1.23"));
        assert!(error.is_none());
    }

    #[test]
    fn parses_stopped_hc_server_status_error() {
        let sample = r#"{"error":{"kind":"not_running","message":"server is not running"}}"#;
        let (running, version, error) = parse_hc_server_status(false, sample, "");
        assert!(!running);
        assert!(version.is_none());
        assert_eq!(error.as_deref(), Some("server is not running"));
    }

    #[test]
    fn parses_running_false_hc_server_status() {
        let sample = r#"{"running":false}"#;
        let (running, version, error) = parse_hc_server_status(true, sample, "");
        assert!(!running);
        assert!(version.is_none());
        assert!(error.is_some());
    }

    #[test]
    fn build_startup_error_preserves_hc_diagnostics() {
        let hc = HcProbe {
            installed: true,
            hc_path: Some("/Users/test/.local/bin/hc".to_string()),
            running: true,
            version: Some("0.1.23".to_string()),
            error: None,
        };
        let payload = build_startup_error(
            "daemon_timeout",
            "本机 Muho Server 响应超时",
            "detail",
            &hc,
            true,
            Some("stderr line".to_string()),
        );
        assert_eq!(payload.kind, "daemon_timeout");
        assert!(payload.hc_installed);
        assert!(payload.hc_running);
        assert_eq!(payload.hc_version.as_deref(), Some("0.1.23"));
        assert!(payload.port_in_use);
        assert_eq!(payload.stderr.as_deref(), Some("stderr line"));
    }

    #[test]
    fn check_daemon_alive_uses_fast_system_info_endpoint() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let n = stream.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
            );
            req
        });

        let info = DaemonRuntimeInfo {
            pid: 12345,
            host: "127.0.0.1".to_string(),
            port,
            url: format!("http://127.0.0.1:{port}"),
            token: "test-token".to_string(),
        };
        assert!(check_daemon_alive(&info));
        let req = handle.join().unwrap();
        assert!(req.starts_with("GET /api/ui/system/info HTTP/1.1"));
        assert!(req.contains("Authorization: Bearer test-token"));
    }

    #[test]
    fn check_daemon_alive_falls_back_to_health_on_404() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let mut seen = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = req.lines().next().unwrap_or("").to_string();
                if first_line.contains("/api/ui/system/info") {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                } else {
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
                    );
                }
                seen.push(first_line);
            }
            seen
        });

        let info = DaemonRuntimeInfo {
            pid: 12345,
            host: "127.0.0.1".to_string(),
            port,
            url: format!("http://127.0.0.1:{port}"),
            token: "test-token".to_string(),
        };
        assert!(check_daemon_alive(&info));
        let seen = handle.join().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[0].starts_with("GET /api/ui/system/info"));
        assert!(seen[1].starts_with("GET /api/ui/health"));
    }

    #[test]
    fn probe_daemon_info_parses_version_and_runtime_mode() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf).unwrap();
            let body = r#"{"version":"1.1.4","runtimeMode":"desktop_sidecar"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        });

        let info = DaemonRuntimeInfo {
            pid: 12345,
            host: "127.0.0.1".to_string(),
            port,
            url: format!("http://127.0.0.1:{port}"),
            token: "test-token".to_string(),
        };
        let probe = probe_daemon_info(&info).expect("expected probe");
        handle.join().unwrap();
        assert_eq!(probe.version.as_deref(), Some("1.1.4"));
        assert_eq!(probe.runtime_mode.as_deref(), Some("desktop_sidecar"));
    }

    #[test]
    fn semver_and_pid_alive_helpers_work() {
        assert!(is_newer_semver("1.1.5", "1.1.4"));
        assert!(is_newer_semver("v1.2.0", "1.1.9"));
        assert!(!is_newer_semver("1.1.5", "1.1.5"));
        assert!(!is_newer_semver("1.1.4", "1.1.5"));
        assert!(is_newer_semver("1.2.0", "1.2.0-beta.1"));
        assert!(!is_newer_semver("1.2.0-beta.1", "1.2.0"));
        assert!(is_pid_alive(std::process::id()));
        assert!(!is_pid_alive(0));
    }

    #[test]
    fn locale_sync_requires_the_bound_proxy_origin() {
        let url = url::Url::parse("http://127.0.0.1:47201/?mission=demo").unwrap();
        assert!(is_bound_proxy(&url, 47201));
        assert!(!is_bound_proxy(&url, 47202));
        assert!(!is_bound_proxy(&url, 0));
        for origin in [
            "http://localhost:47201",
            "https://127.0.0.1:47201",
            "http://127.0.0.1.example.com:47201",
            "tauri://localhost",
        ] {
            assert!(!is_bound_proxy(&url::Url::parse(origin).unwrap(), 47201));
        }
    }

    #[test]
    fn all_ipc_commands_are_permitted_for_loopback_proxy_acl() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let perm_toml = fs::read_to_string(manifest_dir.join("permissions/muho-commands.toml"))
            .expect("permissions/muho-commands.toml must exist");
        let cap_json = fs::read_to_string(manifest_dir.join("capabilities/default.json"))
            .expect("capabilities/default.json must exist");
        let cap: serde_json::Value =
            serde_json::from_str(&cap_json).expect("valid capabilities/default.json");

        let perms = cap
            .get("permissions")
            .and_then(|v| v.as_array())
            .expect("permissions array");
        assert!(
            perms.iter().any(|p| p.as_str() == Some("allow-muho-commands")),
            "capabilities/default.json must grant allow-muho-commands for remote loopback URLs"
        );
        let remote_urls = cap
            .get("remote")
            .and_then(|r| r.get("urls"))
            .and_then(|u| u.as_array())
            .expect("remote.urls array");
        assert!(
            remote_urls
                .iter()
                .any(|u| u.as_str() == Some("http://127.0.0.1:*")),
            "capabilities/default.json must allow http://127.0.0.1:*"
        );

        let expected_commands = [
            "relaunch_desktop_app",
            "set_ui_locale",
            "get_startup_error",
            "retry_desktop_startup",
            "get_window_bridge_info",
            "get_proxy_traffic",
            "list_servers",
            "switch_server",
            "open_server_window",
            "add_server_ssh",
            "add_server_pair",
            "remove_server",
            "write_local_clipboard",
            "read_local_clipboard_image",
            "open_local_url",
            "open_local_path",
            "open_temp_html_in_browser",
            "open_temp_image",
            "save_excalidraw_copy",
            "save_downloaded_file",
            "pick_download_destination",
            "write_download_chunk",
            "report_frontend_error",
            "copy_desktop_diagnostics",
            "desktop_notification_status",
            "send_desktop_notification",
            "list_port_forwards",
            "start_port_forward",
            "set_port_forward_auto_start",
            "stop_port_forward",
            "stop_server_port_forwards",
        ];
        for cmd in expected_commands {
            let quoted = format!("\"{cmd}\"");
            assert!(
                perm_toml.contains(&quoted),
                "Command {cmd} missing from permissions/muho-commands.toml (will be rejected by Tauri v2 ACL on http://127.0.0.1:*)"
            );
        }
    }
}
