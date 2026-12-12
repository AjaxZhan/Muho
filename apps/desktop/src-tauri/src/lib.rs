mod notifications;

use serde::{Deserialize, Serialize};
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
    #[serde(rename = "bootstrapCode")]
    bootstrap_code: String,
}

#[derive(Debug, Deserialize)]
struct BootstrapCodeResponse {
    code: Option<String>,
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
    stderr_tail: Arc<Mutex<String>>,
    last_error: Arc<Mutex<Option<StartupErrorPayload>>>,
    shutting_down: Arc<AtomicBool>,
    supervisor_started: Arc<AtomicBool>,
    booting: Arc<AtomicBool>,
}

impl ManagedDaemon {
    fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            stderr_tail: Arc::new(Mutex::new(String::new())),
            last_error: Arc::new(Mutex::new(None)),
            shutting_down: Arc::new(AtomicBool::new(false)),
            supervisor_started: Arc::new(AtomicBool::new(false)),
            booting: Arc::new(AtomicBool::new(false)),
        }
    }

    fn kill_owned_child(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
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
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".muho")
}

fn read_daemon_json() -> Option<DaemonRuntimeInfo> {
    let path = muho_home_dir().join("daemon.json");
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn enriched_path() -> String {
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

fn run_command_with_timeout(cmd: &mut Command, timeout: Duration) -> Result<Output, String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法执行命令: {e}"))?;

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                return child
                    .wait_with_output()
                    .map_err(|e| format!("读取命令输出失败: {e}"));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("命令执行超时（{}s）", timeout.as_secs()));
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(format!("等待命令退出失败: {e}")),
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
            return (false, None, Some("hc-core 未在运行".to_string()));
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
        Some("hc-core 未运行".to_string())
    };
    (false, None, detail)
}

fn probe_hc_core() -> HcProbe {
    let path_env = enriched_path();
    let bin_name = if cfg!(windows) { "hc.exe" } else { "hc" };
    let Some(hc_bin) = find_executable_in_path(bin_name, &path_env) else {
        return HcProbe {
            installed: false,
            hc_path: None,
            running: false,
            version: None,
            error: Some("未在 PATH 中检测到 hc (Herdr Core) 可执行文件".to_string()),
        };
    };

    let hc_path = Some(hc_bin.display().to_string());
    let mut cmd = Command::new(&hc_bin);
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
    let bin_name = if cfg!(windows) { "hc.exe" } else { "hc" };
    let Some(hc_bin) = find_executable_in_path(bin_name, &path_env) else {
        return Err("未检测到 hc (Herdr Core) 命令行工具，请先安装 Herdr".to_string());
    };

    let mut cmd = Command::new(&hc_bin);
    cmd.args(["server", subcommand]).env("PATH", &path_env);
    let out = run_command_with_timeout(&mut cmd, Duration::from_secs(10))
        .map_err(|e| format!("执行 `hc server {subcommand}` 失败: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("`hc server {subcommand}` 退出异常 ({})", out.status)
        } else {
            format!("`hc server {subcommand}` 失败: {detail}")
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
    #[cfg(not(unix))]
    {
        let _ = pid;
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
    let addr_host = if host == "localhost" { "127.0.0.1" } else { host };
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

fn check_daemon_alive(info: &DaemonRuntimeInfo) -> bool {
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
        Some((200, _)) => true,
        Some((404, _)) => matches!(
            loopback_http_request(
                &info.host,
                info.port,
                "GET",
                "/api/ui/health",
                &info.token,
                6000,
            ),
            Some((200, _))
        ),
        _ => false,
    }
}

fn mint_fresh_bootstrap_code(info: &DaemonRuntimeInfo) -> String {
    if let Some((200, body)) = loopback_http_request(
        &info.host,
        info.port,
        "POST",
        "/api/ui/auth/bootstrap-code",
        &info.token,
        3000,
    ) {
        if let Ok(parsed) = serde_json::from_str::<BootstrapCodeResponse>(&body) {
            if let Some(code) = parsed.code {
                if !code.is_empty() {
                    return code;
                }
            }
        }
    }
    info.bootstrap_code.clone()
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

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

#[tauri::command]
fn relaunch_desktop_app(app: tauri::AppHandle) -> Result<(), String> {
    let app_path = detect_desktop_app_path()
        .ok_or_else(|| "当前不是打包桌面端应用，请手动重启".to_string())?;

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
            .map_err(|e| format!("拉起新版 Muho.app 失败: {e}"))?;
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
            .map_err(|e| format!("拉起新版 Muho 失败: {e}"))?;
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
    let candidate = dir.join("muho-daemon");
    if candidate.exists() {
        return Some(candidate);
    }
    None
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

fn emit_splash_error(app: &tauri::AppHandle, payload: &StartupErrorPayload) {
    if let Some(win) = app.get_webview_window("main") {
        let serialized = serde_json::to_string(payload)
            .unwrap_or_else(|_| "\"本地 Muho Daemon 启动失败\"".to_string());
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

        let mut cmd = Command::new(bun_bin);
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
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法通过 Bun 启动 muho serve: {e}"))?;
        attach_stderr_drain(&mut child, stderr_sink);
        return Ok(child);
    }

    // 2. Production bundle: use compiled `muho-daemon` sidecar next to app executable
    if let Some(sidecar) = find_sidecar_binary() {
        let mut cmd = Command::new(&sidecar);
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
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if let Some(app_path) = detect_desktop_app_path() {
            cmd.env("MUHO_DESKTOP_APP_PATH", app_path);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动内置 muho-daemon: {e}"))?;
        attach_stderr_drain(&mut child, stderr_sink);
        return Ok(child);
    }

    Err("未找到 muho-daemon 可执行文件，请先运行 bun run build:desktop".to_string())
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

fn ensure_daemon_login_url(
    app: &tauri::AppHandle,
    managed: &ManagedDaemon,
    resource_dir: Option<&Path>,
    force_restart_daemon: bool,
    hc_action: Option<&str>,
) -> Result<String, StartupErrorPayload> {
    if let Some(action) = hc_action {
        let label = if action == "restart" {
            "正在重启 hc-core…"
        } else {
            "正在启动 hc-core…"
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
                    "重启 hc-core 失败"
                } else {
                    "启动 hc-core 失败"
                },
                err,
                &hc,
                is_local_port_in_use(DEFAULT_DAEMON_PORT),
                hc.error.clone(),
            ));
        }
    }

    if force_restart_daemon {
        emit_splash_status(app, "正在重启本地 Muho Daemon…");
        managed.kill_owned_child();
        if let Some(existing) = read_daemon_json() {
            terminate_pid_gracefully(existing.pid);
            let wait_deadline = Instant::now() + Duration::from_millis(1800);
            while Instant::now() < wait_deadline && is_local_port_in_use(existing.port) {
                thread::sleep(Duration::from_millis(120));
            }
        }
    } else {
        emit_splash_status(app, "正在连接本地 Daemon…");
        // Reuse already-running local daemon if healthy
        if let Some(existing) = read_daemon_json() {
            if check_daemon_alive(&existing) {
                let code = mint_fresh_bootstrap_code(&existing);
                return Ok(format!("{}/?bootstrap={code}", existing.url));
            }
        }
    }

    // Proactively ensure hc-core is running when `hc` is installed on the machine
    let mut hc_probe = probe_hc_core();
    if hc_probe.installed && !hc_probe.running {
        emit_splash_status(app, "检测到 hc-core 未运行，正在自动启动…");
        if let Ok(started) = run_hc_server_action("start") {
            hc_probe = started;
        } else {
            hc_probe = probe_hc_core();
        }
    }

    emit_splash_status(app, "正在启动本地 Muho Daemon…");
    let prev_pid = read_daemon_json().map(|d| d.pid);
    managed.clear_stderr();

    let child = match spawn_local_daemon(resource_dir, managed.stderr_tail.clone()) {
        Ok(c) => c,
        Err(err) => {
            let port_in_use = is_local_port_in_use(DEFAULT_DAEMON_PORT);
            return Err(build_startup_error(
                "spawn_failed",
                "无法拉起本地 Muho Daemon",
                err,
                &hc_probe,
                port_in_use,
                managed.read_stderr_tail(),
            ));
        }
    };
    let spawned_pid = child.id();
    if let Ok(mut guard) = managed.child.lock() {
        *guard = Some(child);
    }

    // Wait up to 15s for daemon.json & lightweight /api/ui/system/info readiness
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        // Detect early exit immediately instead of waiting for full timeout
        if let Ok(mut guard) = managed.child.lock() {
            if let Some(child_ref) = guard.as_mut() {
                if let Ok(Some(status)) = child_ref.try_wait() {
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
                            format!("端口 {DEFAULT_DAEMON_PORT} 已被占用"),
                            format!(
                                "本地端口 {DEFAULT_DAEMON_PORT} 已有其他进程占用，导致 Muho Daemon 无法监听。可点击下方按钮重启本地 Daemon 或释放端口后重试。"
                            ),
                        )
                    } else {
                        (
                            "daemon_exited",
                            "本地 Muho Daemon 启动失败".to_string(),
                            format!("本地 Muho Daemon 进程意外退出（{status}）。"),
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
            }
        }
        if let Some(info) = read_daemon_json() {
            let is_fresh =
                prev_pid.map(|p| p != info.pid).unwrap_or(true) || info.pid == spawned_pid;
            if is_fresh && check_daemon_alive(&info) {
                let code = mint_fresh_bootstrap_code(&info);
                return Ok(format!("{}/?bootstrap={code}", info.url));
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
            "未检测到 hc-core，且 Daemon 响应超时",
            "本地 Muho Daemon 启动超时，同时系统未检测到 `hc` (Herdr Core) 命令行工具。请先安装 Herdr 或重启 Daemon 重试。".to_string(),
        )
    } else if !final_hc.running {
        (
            "hc_stopped",
            "hc-core 未运行，Daemon 启动超时",
            "检测到 `hc-core` 当前未启动。可点击下方「启动 hc-core 并重试」自动拉起并连接。".to_string(),
        )
    } else if port_in_use {
        (
            "daemon_timeout",
            "本地 Muho Daemon 响应超时",
            format!(
                "hc-core 运行正常，但本地端口 {DEFAULT_DAEMON_PORT} 上的 Muho Daemon 未在预期时间内完成就绪响应。可点击「重启 Daemon 并重试」自动清理并重新启动。"
            ),
        )
    } else {
        (
            "daemon_timeout",
            "本地 Muho Daemon 启动超时",
            "hc-core 运行正常，但本地 Muho Daemon 未能在 15 秒内完成启动。请查看下方日志或点击「重启 Daemon 并重试」。".to_string(),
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
    stderr_tail: Arc<Mutex<String>>,
    shutting_down: Arc<AtomicBool>,
    supervisor_started: Arc<AtomicBool>,
    resource_dir: Option<PathBuf>,
) {
    if supervisor_started.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || {
        let mut crash_window_start = Instant::now();
        let mut crash_count: u32 = 0;

        loop {
            if shutting_down.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(250));

            let exited_code = {
                let mut guard = match managed.lock() {
                    Ok(g) => g,
                    Err(_) => break,
                };
                if let Some(child) = guard.as_mut() {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            *guard = None;
                            Some(status.code())
                        }
                        _ => None,
                    }
                } else {
                    None
                }
            };

            let Some(code_opt) = exited_code else {
                continue;
            };
            if shutting_down.load(Ordering::SeqCst) {
                break;
            }

            let is_intentional_restart = code_opt == Some(MUHO_RESTART_EXIT_CODE);
            if !is_intentional_restart {
                if crash_window_start.elapsed() > Duration::from_secs(60) {
                    crash_window_start = Instant::now();
                    crash_count = 0;
                }
                crash_count += 1;
                if crash_count > 5 {
                    eprintln!("[muho-desktop] Daemon crashed repeatedly; halting auto-respawn");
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
            match spawn_local_daemon(resource_dir.as_deref(), stderr_tail.clone()) {
                Ok(new_child) => {
                    if let Ok(mut guard) = managed.lock() {
                        *guard = Some(new_child);
                    }
                }
                Err(err) => {
                    eprintln!("[muho-desktop] Failed to respawn daemon: {err}");
                }
            }
        }
    });
}

fn launch_bootstrap_task(
    handle: tauri::AppHandle,
    force_restart_daemon: bool,
    hc_action: Option<String>,
) {
    let Some(state) = handle.try_state::<ManagedDaemon>() else {
        return;
    };
    if state.booting.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Ok(mut err_guard) = state.last_error.lock() {
        *err_guard = None;
    }

    let resource_dir = handle.path().resource_dir().ok();
    thread::spawn(move || {
        let res = {
            let Some(state) = handle.try_state::<ManagedDaemon>() else {
                return;
            };
            ensure_daemon_login_url(
                &handle,
                &state,
                resource_dir.as_deref(),
                force_restart_daemon,
                hc_action.as_deref(),
            )
        };

        if let Some(state) = handle.try_state::<ManagedDaemon>() {
            state.booting.store(false, Ordering::SeqCst);
            match res {
                Ok(login_url) => {
                    if let Ok(mut err_guard) = state.last_error.lock() {
                        *err_guard = None;
                    }
                    spawn_daemon_supervisor(
                        state.child.clone(),
                        state.stderr_tail.clone(),
                        state.shutting_down.clone(),
                        state.supervisor_started.clone(),
                        resource_dir,
                    );
                    if let Some(win) = handle.get_webview_window("main") {
                        if let Ok(url) = login_url.parse() {
                            let _ = win.navigate(url);
                        }
                    }
                }
                Err(err_payload) => {
                    if let Ok(mut err_guard) = state.last_error.lock() {
                        *err_guard = Some(err_payload.clone());
                    }
                    emit_splash_error(&handle, &err_payload);
                }
            }
        }
    });
}

#[tauri::command]
fn get_startup_error(app: tauri::AppHandle) -> Option<StartupErrorPayload> {
    let state = app.try_state::<ManagedDaemon>()?;
    state.last_error.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
fn retry_desktop_startup(
    app: tauri::AppHandle,
    restart_daemon: Option<bool>,
    hc_action: Option<String>,
) -> Result<(), String> {
    let sanitized_hc = match hc_action.as_deref() {
        Some("start") => Some("start".to_string()),
        Some("restart") => Some("restart".to_string()),
        _ => None,
    };
    launch_bootstrap_task(app, restart_daemon.unwrap_or(false), sanitized_hc);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let managed = ManagedDaemon::new();

    let app = tauri::Builder::default()
        .manage(managed)
        .invoke_handler(tauri::generate_handler![
            relaunch_desktop_app,
            get_startup_error,
            retry_desktop_startup,
            notifications::desktop_notification_status,
            notifications::send_desktop_notification,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            notifications::setup_notifications(&handle);
            launch_bootstrap_task(handle, false, None);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Muho desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<ManagedDaemon>() {
                state.kill_if_owned();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
            "本地 Muho Daemon 响应超时",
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
            bootstrap_code: "boot".to_string(),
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
            bootstrap_code: "boot".to_string(),
        };
        assert!(check_daemon_alive(&info));
        let seen = handle.join().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[0].starts_with("GET /api/ui/system/info"));
        assert!(seen[1].starts_with("GET /api/ui/health"));
    }
}
