use crate::servers::{write_tunnels_file, ActiveTunnelEntry, ServerIdentity};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct TunnelRecord {
    server_id: String,
    ssh_host: String,
    remote_port: u16,
    local_port: u16,
    started_at: u64,
    next_retry_at: Instant,
    consecutive_failures: u32,
    child: Option<Child>,
    stderr_tail: Arc<Mutex<String>>,
}

impl Drop for TunnelRecord {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Supervises `ssh -N -L` loopback tunnels for remote Muho Servers (ADR-0010 D2 §4)
/// and publishes active tunnel ports to `$MUHO_HOME/tunnels.json` for CLI reuse.
pub struct SshTunnelSupervisor {
    muho_home: PathBuf,
    tunnels: Arc<Mutex<HashMap<String, TunnelRecord>>>,
    monitor_started: Arc<std::sync::atomic::AtomicBool>,
    shutting_down: Arc<std::sync::atomic::AtomicBool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SshPairResponse {
    #[allow(dead_code)]
    pub token_id: String,
    pub client_token: String,
    pub identity: Option<ServerIdentity>,
}

/// Validates an SSH host target against option injection (`-o...`) and whitespace/control chars.
pub fn validate_ssh_host(raw: &str) -> Result<String, String> {
    let host = raw.trim();
    if host.is_empty() {
        return Err("SSH 主机名不能为空".to_string());
    }
    if host.starts_with('-') {
        return Err(format!("无效 SSH 主机名 \"{host}\"：不允许以 '-' 开头"));
    }
    if host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("无效 SSH 主机名 \"{host}\"：不允许包含空白或控制字符"));
    }
    Ok(host.to_string())
}

/// Safe POSIX single-quote escaping preventing `$(...)`, `` `...` ``, and `$VAR` expansion.
pub fn posix_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn pick_ephemeral_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("无法分配本机隧道端口: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("读取端口失败: {e}"))?
        .port();
    Ok(port)
}

fn is_port_accepting(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

/// End-to-end HTTP probe through the SSH tunnel (detects half-open/dead tunnels after sleep/wake!).
fn is_tunnel_http_responsive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1000)));
    let req = format!(
        "GET /api/ui/system/info HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 32];
    match stream.read(&mut buf) {
        Ok(n) if n >= 12 => {
            // Any valid HTTP response (200 or 401) proves the remote Muho Server answered end-to-end!
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.")
        }
        _ => false,
    }
}

fn spawn_ssh_forward(
    ssh_host: &str,
    local_port: u16,
    remote_port: u16,
    stderr_sink: Arc<Mutex<String>>,
) -> Result<Child, String> {
    let safe_host = validate_ssh_host(ssh_host)?;
    let path_env = crate::enriched_path();
    let mut child = Command::new("ssh")
        .env("PATH", &path_env)
        .args([
            "-N",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=10",
            "-o",
            "ServerAliveCountMax=2",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-L",
            &format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"),
            "--",
            &safe_host,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 ssh 隧道进程: {e}"))?;

    // Continuously drain stderr so ssh NEVER deadlocks on a full 64 KiB pipe buffer (ADR-0010 P0-3)
    if let Some(mut stderr) = child.stderr.take() {
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                if let Ok(mut guard) = stderr_sink.lock() {
                    guard.push_str(&chunk);
                    if guard.len() > 2048 {
                        let excess = guard.len() - 2048;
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

    Ok(child)
}

impl SshTunnelSupervisor {
    pub fn new(muho_home: PathBuf) -> Self {
        Self {
            muho_home,
            tunnels: Arc::new(Mutex::new(HashMap::new())),
            monitor_started: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            shutting_down: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    pub fn ensure_monitor_running(&self) {
        if self
            .monitor_started
            .swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        let tunnels = self.tunnels.clone();
        let muho_home = self.muho_home.clone();
        let shutting_down = self.shutting_down.clone();
        thread::spawn(move || {
            let mut last_tick = SystemTime::now();
            loop {
                for _ in 0..10 {
                    if shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(500));
                }
                if shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                let now = SystemTime::now();
                let woke_from_sleep = now
                    .duration_since(last_tick)
                    .map(|d| d > Duration::from_secs(25))
                    .unwrap_or(false);
                last_tick = now;

                // Snapshot candidates without holding mutex during network HTTP probe
                let probe_targets: Vec<(String, u16)> = tunnels
                    .lock()
                    .ok()
                    .map(|g| g.values().map(|r| (r.server_id.clone(), r.local_port)).collect())
                    .unwrap_or_default();

                let mut failed_probe = std::collections::HashSet::new();
                if woke_from_sleep {
                    for (sid, port) in &probe_targets {
                        if !is_tunnel_http_responsive(*port) {
                            failed_probe.insert(sid.clone());
                        }
                    }
                }

                // Step 1: Collect dead/stale entries & detach old Children WITHOUT holding mutex during blocking kill/wait/spawn
                struct RespawnTask {
                    server_id: String,
                    ssh_host: String,
                    local_port: u16,
                    remote_port: u16,
                    stderr_tail: Arc<Mutex<String>>,
                    old_child: Option<Child>,
                }
                let mut tasks: Vec<RespawnTask> = Vec::new();
                let mut snapshot_dirty = false;
                let now_inst = Instant::now();
                if let Ok(mut guard) = tunnels.lock() {
                    for rec in guard.values_mut() {
                        let exited_now = rec
                            .child
                            .as_mut()
                            .map(|c| c.try_wait().ok().flatten().is_some())
                            .unwrap_or(false);
                        if exited_now {
                            rec.child = None;
                            snapshot_dirty = true;
                        }
                        let dead = rec.child.is_none();
                        let stale = failed_probe.contains(&rec.server_id);
                        if stale || (dead && now_inst >= rec.next_retry_at) {
                            let old_child = rec.child.take();
                            if old_child.is_some() {
                                snapshot_dirty = true;
                            }
                            tasks.push(RespawnTask {
                                server_id: rec.server_id.clone(),
                                ssh_host: rec.ssh_host.clone(),
                                local_port: rec.local_port,
                                remote_port: rec.remote_port,
                                stderr_tail: rec.stderr_tail.clone(),
                                old_child,
                            });
                        }
                    }
                }

                // Step 2: Reap old children & spawn replacements OUTSIDE mutex
                let mut respawned: Vec<(String, Result<Child, String>)> = Vec::new();
                for mut task in tasks {
                    if let Some(mut old) = task.old_child.take() {
                        let _ = old.kill();
                        let _ = old.wait();
                    }
                    if shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    if let Ok(mut s) = task.stderr_tail.lock() {
                        s.clear();
                    }
                    let res = spawn_ssh_forward(
                        &task.ssh_host,
                        task.local_port,
                        task.remote_port,
                        task.stderr_tail,
                    );
                    respawned.push((task.server_id, res));
                }

                // Step 3: Commit results & update tunnels.json outside mutex
                let mut snapshot_to_write: Option<Vec<ActiveTunnelEntry>> = None;
                if let Ok(mut guard) = tunnels.lock() {
                    for (sid, res) in respawned {
                        match res {
                            Ok(mut child) => {
                                if let Some(rec) = guard.get_mut(&sid) {
                                    rec.child = Some(child);
                                    rec.started_at = unix_now_ms();
                                    rec.consecutive_failures = 0;
                                    rec.next_retry_at = Instant::now();
                                    snapshot_dirty = true;
                                } else {
                                    let _ = child.kill();
                                    let _ = child.wait();
                                }
                            }
                            Err(_) => {
                                if let Some(rec) = guard.get_mut(&sid) {
                                    rec.consecutive_failures = rec.consecutive_failures.saturating_add(1);
                                    let backoff_secs = (2u64 << rec.consecutive_failures.min(4)).min(30);
                                    rec.next_retry_at = Instant::now() + Duration::from_secs(backoff_secs);
                                }
                            }
                        }
                    }
                    if snapshot_dirty {
                        snapshot_to_write = Some(snapshot_entries(&guard));
                    }
                }
                if let Some(snapshot) = snapshot_to_write {
                    let _ = write_tunnels_file(&muho_home, &snapshot);
                }
            }
        });
    }

    /// Ensures an active `ssh -N -L` tunnel for `server_id` and returns its loopback `local_port`.
    pub fn ensure_tunnel(
        &self,
        server_id: &str,
        ssh_host: &str,
        remote_port: u16,
    ) -> Result<u16, String> {
        let safe_host = validate_ssh_host(ssh_host)?;
        self.ensure_monitor_running();

        // Check existing healthy tunnel (end-to-end responsive)
        let existing_port = {
            let mut guard = self.tunnels.lock().map_err(|_| "Tunnel lock poisoned".to_string())?;
            if let Some(rec) = guard.get_mut(server_id) {
                let alive = rec
                    .child
                    .as_mut()
                    .and_then(|c| c.try_wait().ok())
                    .flatten()
                    .is_none();
                if alive && rec.ssh_host == safe_host && rec.remote_port == remote_port {
                    Some(rec.local_port)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(port) = existing_port {
            if is_tunnel_http_responsive(port) {
                return Ok(port);
            }
        }

        let local_port = pick_ephemeral_port()?;
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let mut child = spawn_ssh_forward(&safe_host, local_port, remote_port, stderr_tail.clone())?;

        // Wait up to 8s for local port to accept TCP connections (and verify ssh didn't exit)
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut ready = false;
        while Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                let err_buf = stderr_tail
                    .lock()
                    .ok()
                    .map(|g| g.trim().to_string())
                    .unwrap_or_default();
                let hint = if err_buf.contains("Permission denied")
                    || err_buf.contains("passphrase")
                    || err_buf.contains("Host key verification")
                {
                    "请先在终端运行 `ssh-add` 或确认 SSH 密钥免密登录正常，或改用 Direct 配对串。"
                } else {
                    "请确认远端主机可达且 `muho serve` 正在运行。"
                };
                return Err(format!(
                    "SSH 隧道连接 {safe_host} 失败（{status}）：{err_buf} {hint}"
                ));
            }
            if is_port_accepting(local_port) {
                ready = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }

        if !ready {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "SSH 隧道连接 {safe_host} 超时（8s）。如使用加密私钥或 2FA，请先在终端执行 `ssh-add` 或使用 ControlMaster。"
            ));
        }

        let snapshot_to_write = match self.tunnels.lock() {
            Ok(mut guard) => {
                // Replacing old entry drops it cleanly, killing any superseded ssh child
                guard.insert(
                    server_id.to_string(),
                    TunnelRecord {
                        server_id: server_id.to_string(),
                        ssh_host: safe_host,
                        remote_port,
                        local_port,
                        started_at: unix_now_ms(),
                        next_retry_at: Instant::now(),
                        consecutive_failures: 0,
                        child: Some(child),
                        stderr_tail,
                    },
                );
                Some(snapshot_entries(&guard))
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Tunnel lock poisoned".to_string());
            }
        };
        if let Some(snapshot) = snapshot_to_write {
            let _ = write_tunnels_file(&self.muho_home, &snapshot);
        }

        Ok(local_port)
    }

    pub fn stop_tunnel(&self, server_id: &str) {
        let snapshot = self.tunnels.lock().ok().map(|mut guard| {
            guard.remove(server_id);
            snapshot_entries(&guard)
        });
        if let Some(snap) = snapshot {
            let _ = write_tunnels_file(&self.muho_home, &snap);
        }
    }

    pub fn stop_all(&self) {
        self.shutting_down
            .store(true, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut guard) = self.tunnels.lock() {
            guard.clear();
        }
        let _ = write_tunnels_file(&self.muho_home, &[]);
    }
}

fn snapshot_entries(map: &HashMap<String, TunnelRecord>) -> Vec<ActiveTunnelEntry> {
    map.values()
        .filter_map(|r| {
            let pid = r.child.as_ref()?.id();
            Some(ActiveTunnelEntry {
                server_id: r.server_id.clone(),
                pid,
                local_port: r.local_port,
                remote_port: r.remote_port,
                ssh_host: r.ssh_host.clone(),
                started_at: r.started_at,
            })
        })
        .collect()
}

/// Runs one-shot SSH pairing against `ssh_host` with enriched remote PATH, POSIX single-quoting,
/// `--` option terminator, and explicit `--server local` (ADR-0010 P0-2).
pub fn pair_via_ssh(
    ssh_host: &str,
    client_name: &str,
    client_machine_id: &str,
) -> Result<SshPairResponse, String> {
    let safe_host = validate_ssh_host(ssh_host)?;
    let name_arg = posix_single_quote(client_name);
    let mid_arg = posix_single_quote(client_machine_id);
    let remote_cmd = format!(
        "PATH=\"$HOME/.muho/bin:$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; \
         MUHO_BIN=\"$(command -v muho || command -v muho-daemon || ([ -x /Applications/Muho.app/Contents/MacOS/muho-daemon ] && echo /Applications/Muho.app/Contents/MacOS/muho-daemon) || ([ -x \"$HOME/Applications/Muho.app/Contents/MacOS/muho-daemon\" ] && echo \"$HOME/Applications/Muho.app/Contents/MacOS/muho-daemon\") || true)\"; \
         if [ -z \"$MUHO_BIN\" ]; then echo 'muho executable not found on remote host (install Muho Desktop or muho CLI)' >&2; exit 127; fi; \
         \"$MUHO_BIN\" server token create --server local --name {name_arg} --client-machine-id {mid_arg} --json"
    );
    let path_env = crate::enriched_path();
    let mut cmd = Command::new("ssh");
    cmd.env("PATH", &path_env).args([
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "ServerAliveInterval=10",
        "-o",
        "ServerAliveCountMax=2",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "--",
        &safe_host,
        &remote_cmd,
    ]);
    let out = crate::run_command_with_timeout(&mut cmd, Duration::from_secs(20))
        .map_err(|e| format!("执行 ssh 配对失败: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!(
            "远端 SSH 配对失败（{}）：{}。请确认远端已打开 Muho Desktop 或运行 `muho serve`，且 SSH 免密登录已就绪。",
            out.status, stderr
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let trimmed = stdout.trim();
    let json_slice = trimmed
        .find('{')
        .map(|i| &trimmed[i..])
        .unwrap_or(trimmed);
    serde_json::from_str::<SshPairResponse>(json_slice)
        .map_err(|e| format!("解析远端配对响应失败: {e}（输出: {trimmed}）"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ssh_host_and_escapes_posix_single_quotes() {
        assert!(validate_ssh_host("-oProxyCommand=id").is_err());
        assert!(validate_ssh_host("bad host").is_err());
        assert!(validate_ssh_host("host\nnewline").is_err());
        assert_eq!(validate_ssh_host("mac-mini").unwrap(), "mac-mini");
        assert_eq!(posix_single_quote("$(whoami)'s Mac"), "'$(whoami)'\\''s Mac'");
    }
}
