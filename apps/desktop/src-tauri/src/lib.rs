mod notifications;

use serde::Deserialize;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent};

const MUHO_RESTART_EXIT_CODE: i32 = 42;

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

struct ManagedDaemon {
    child: Arc<Mutex<Option<Child>>>,
    shutting_down: Arc<AtomicBool>,
}

impl ManagedDaemon {
    fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            shutting_down: Arc::new(AtomicBool::new(false)),
        }
    }

    fn kill_if_owned(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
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

fn loopback_http_request(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    token: &str,
) -> Option<(u16, String)> {
    let addr_host = if host == "localhost" { "127.0.0.1" } else { host };
    let addr: SocketAddr = format!("{addr_host}:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(600)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1200)));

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
    matches!(
        loopback_http_request(&info.host, info.port, "GET", "/api/ui/health", &info.token),
        Some((200, _))
    )
}

fn mint_fresh_bootstrap_code(info: &DaemonRuntimeInfo) -> String {
    if let Some((200, body)) = loopback_http_request(
        &info.host,
        info.port,
        "POST",
        "/api/ui/auth/bootstrap-code",
        &info.token,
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

fn spawn_local_daemon(resource_dir: Option<&Path>) -> Result<Child, String> {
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
            .arg("3721");
        if web_dist.exists() {
            cmd.arg("--web-dist").arg(&web_dist);
        }
        cmd.current_dir(&repo_root)
            .env("PATH", &path_env)
            .env("MUHO_MANAGED_BY", "tauri")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        return cmd
            .spawn()
            .map_err(|e| format!("无法通过 Bun 启动 muho serve: {e}"));
    }

    // 2. Production bundle: use compiled `muho-daemon` sidecar next to app executable
    if let Some(sidecar) = find_sidecar_binary() {
        let mut cmd = Command::new(&sidecar);
        cmd.arg("serve").arg("--port").arg("3721");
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
        return cmd
            .spawn()
            .map_err(|e| format!("无法启动内置 muho-daemon: {e}"));
    }

    Err("未找到 muho-daemon 可执行文件，请先运行 bun run build:desktop".to_string())
}

fn ensure_daemon_login_url(
    managed: &Arc<Mutex<Option<Child>>>,
    resource_dir: Option<&Path>,
) -> Result<String, String> {
    // Reuse already-running local daemon if healthy
    if let Some(existing) = read_daemon_json() {
        if check_daemon_alive(&existing) {
            let code = mint_fresh_bootstrap_code(&existing);
            return Ok(format!("{}/?bootstrap={code}", existing.url));
        }
    }

    // Otherwise spawn our own managed daemon
    let prev_pid = read_daemon_json().map(|d| d.pid);
    let child = spawn_local_daemon(resource_dir)?;
    let spawned_pid = child.id();
    if let Ok(mut guard) = managed.lock() {
        *guard = Some(child);
    }

    // Wait up to 10s for daemon.json & /api/ui/health to become ready
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        // Detect early exit immediately instead of waiting for full timeout
        if let Ok(mut guard) = managed.lock() {
            if let Some(child_ref) = guard.as_mut() {
                if let Ok(Some(status)) = child_ref.try_wait() {
                    let mut err_out = String::new();
                    if let Some(mut stderr) = child_ref.stderr.take() {
                        let _ = stderr.read_to_string(&mut err_out);
                    }
                    let detail = err_out.trim();
                    return Err(if detail.is_empty() {
                        format!("本地 Muho Daemon 意外退出 ({status})")
                    } else {
                        format!("本地 Muho Daemon 启动失败: {detail}")
                    });
                }
            }
        }
        if let Some(info) = read_daemon_json() {
            let is_fresh = prev_pid.map(|p| p != info.pid).unwrap_or(true) || info.pid == spawned_pid;
            if is_fresh && check_daemon_alive(&info) {
                let code = mint_fresh_bootstrap_code(&info);
                return Ok(format!("{}/?bootstrap={code}", info.url));
            }
        }
        thread::sleep(Duration::from_millis(150));
    }

    Err("本地 Muho Daemon 启动超时，请确认 hc-core 正常运行".to_string())
}

fn spawn_daemon_supervisor(
    managed: Arc<Mutex<Option<Child>>>,
    shutting_down: Arc<AtomicBool>,
    resource_dir: Option<PathBuf>,
) {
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
            match spawn_local_daemon(resource_dir.as_deref()) {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let managed = ManagedDaemon::new();
    let child_arc = managed.child.clone();
    let shutting_down_arc = managed.shutting_down.clone();

    let app = tauri::Builder::default()
        .manage(managed)
        .invoke_handler(tauri::generate_handler![
            relaunch_desktop_app,
            notifications::desktop_notification_status,
            notifications::send_desktop_notification,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            notifications::setup_notifications(&handle);
            let resource_dir = app.path().resource_dir().ok();
            let child_ref = child_arc.clone();
            let shutting_down_ref = shutting_down_arc.clone();

            thread::spawn(move || {
                match ensure_daemon_login_url(&child_ref, resource_dir.as_deref()) {
                    Ok(login_url) => {
                        spawn_daemon_supervisor(child_ref, shutting_down_ref, resource_dir);
                        if let Some(win) = handle.get_webview_window("main") {
                            if let Ok(url) = login_url.parse() {
                                let _ = win.navigate(url);
                            }
                        }
                    }
                    Err(err_msg) => {
                        if let Some(win) = handle.get_webview_window("main") {
                            let escaped = serde_json::to_string(&err_msg).unwrap_or_else(|_| "\"启动失败\"".to_string());
                            let _ = win.eval(&format!("window.__muhoSplashError && window.__muhoSplashError({escaped});"));
                        }
                    }
                }
            });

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
