use crate::servers::{write_tunnels_file, ActiveTunnelEntry, ServerIdentity};
use serde::Deserialize;
use std::collections::HashMap;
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
    child: Option<Child>,
}

/// Supervises `ssh -N -L` loopback tunnels for remote Muho Servers (ADR-0010 D2 §4)
/// and publishes active tunnel ports to `$MUHO_HOME/tunnels.json` for CLI reuse.
pub struct SshTunnelSupervisor {
    muho_home: PathBuf,
    tunnels: Arc<Mutex<HashMap<String, TunnelRecord>>>,
    monitor_started: Arc<std::sync::atomic::AtomicBool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SshPairResponse {
    #[allow(dead_code)]
    pub token_id: String,
    pub client_token: String,
    pub identity: Option<ServerIdentity>,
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

fn spawn_ssh_forward(ssh_host: &str, local_port: u16, remote_port: u16) -> Result<Child, String> {
    Command::new("ssh")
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
            ssh_host,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 ssh 隧道进程: {e}"))
}

impl SshTunnelSupervisor {
    pub fn new(muho_home: PathBuf) -> Self {
        Self {
            muho_home,
            tunnels: Arc::new(Mutex::new(HashMap::new())),
            monitor_started: Arc::new(std::sync::atomic::AtomicBool::new(false)),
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
        thread::spawn(move || {
            let mut last_tick = SystemTime::now();
            loop {
                thread::sleep(Duration::from_secs(5));
                let now = SystemTime::now();
                let woke_from_sleep = now
                    .duration_since(last_tick)
                    .map(|d| d > Duration::from_secs(25))
                    .unwrap_or(false);
                last_tick = now;

                let mut changed = false;
                if let Ok(mut guard) = tunnels.lock() {
                    for rec in guard.values_mut() {
                        let exited = rec
                            .child
                            .as_mut()
                            .and_then(|c| c.try_wait().ok())
                            .flatten()
                            .is_some();
                        let need_respawn = exited || (woke_from_sleep && !is_port_accepting(rec.local_port));
                        if need_respawn {
                            if let Some(mut old) = rec.child.take() {
                                let _ = old.kill();
                                let _ = old.wait();
                            }
                            if let Ok(child) =
                                spawn_ssh_forward(&rec.ssh_host, rec.local_port, rec.remote_port)
                            {
                                rec.child = Some(child);
                                rec.started_at = unix_now_ms();
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        let snapshot = snapshot_entries(&guard);
                        let _ = write_tunnels_file(&muho_home, &snapshot);
                    }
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
        self.ensure_monitor_running();

        // Check existing healthy tunnel
        if let Ok(mut guard) = self.tunnels.lock() {
            if let Some(rec) = guard.get_mut(server_id) {
                let alive = rec
                    .child
                    .as_mut()
                    .and_then(|c| c.try_wait().ok())
                    .flatten()
                    .is_none();
                if alive
                    && rec.ssh_host == ssh_host
                    && rec.remote_port == remote_port
                    && is_port_accepting(rec.local_port)
                {
                    return Ok(rec.local_port);
                }
                if let Some(mut old) = rec.child.take() {
                    let _ = old.kill();
                    let _ = old.wait();
                }
            }
        }

        let local_port = pick_ephemeral_port()?;
        let mut child = spawn_ssh_forward(ssh_host, local_port, remote_port)?;

        // Wait up to 8s for local port to accept TCP connections
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut ready = false;
        while Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                let mut err_buf = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    use std::io::Read;
                    let _ = stderr.read_to_string(&mut err_buf);
                }
                let hint = if err_buf.contains("Permission denied")
                    || err_buf.contains("passphrase")
                    || err_buf.contains("Host key verification")
                {
                    "请先在终端运行 `ssh-add` 或确认 SSH 密钥免密登录正常，或改用 Direct 配对串。"
                } else {
                    "请确认远端主机可达且 `muho serve` 正在运行。"
                };
                return Err(format!(
                    "SSH 隧道连接 {ssh_host} 失败（{status}）：{} {hint}",
                    err_buf.trim()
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
                "SSH 隧道连接 {ssh_host} 超时（8s）。如使用加密私钥或 2FA，请先在终端执行 `ssh-add` 或使用 ControlMaster。"
            ));
        }

        if let Ok(mut guard) = self.tunnels.lock() {
            guard.insert(
                server_id.to_string(),
                TunnelRecord {
                    server_id: server_id.to_string(),
                    ssh_host: ssh_host.to_string(),
                    remote_port,
                    local_port,
                    started_at: unix_now_ms(),
                    child: Some(child),
                },
            );
            let snapshot = snapshot_entries(&guard);
            let _ = write_tunnels_file(&self.muho_home, &snapshot);
        }

        Ok(local_port)
    }

    pub fn stop_tunnel(&self, server_id: &str) {
        if let Ok(mut guard) = self.tunnels.lock() {
            if let Some(mut rec) = guard.remove(server_id) {
                if let Some(mut child) = rec.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            let snapshot = snapshot_entries(&guard);
            let _ = write_tunnels_file(&self.muho_home, &snapshot);
        }
    }

    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.tunnels.lock() {
            for (_, mut rec) in guard.drain() {
                if let Some(mut child) = rec.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            let _ = write_tunnels_file(&self.muho_home, &[]);
        }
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

/// Runs one-shot SSH pairing against `ssh_host` with enriched remote PATH (ADR-0010 D2 §5).
pub fn pair_via_ssh(
    ssh_host: &str,
    client_name: &str,
    client_machine_id: &str,
) -> Result<SshPairResponse, String> {
    let name_json = serde_json::to_string(client_name).unwrap_or_else(|_| "\"Muho Desktop\"".to_string());
    let mid_json = serde_json::to_string(client_machine_id).unwrap_or_else(|_| "\"\"".to_string());
    let remote_cmd = format!(
        "PATH=\"$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\" muho server token create --name {name_json} --client-machine-id {mid_json} --json"
    );
    let out = Command::new("ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "StrictHostKeyChecking=accept-new",
            ssh_host,
            &remote_cmd,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("执行 ssh 配对失败: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!(
            "远端 SSH 配对失败（{}）：{}。请确认远端已运行 `muho serve` 且 SSH 免密登录已就绪。",
            out.status, stderr
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str::<SshPairResponse>(stdout.trim())
        .map_err(|e| format!("解析远端配对响应失败: {e}（输出: {}）", stdout.trim()))
}
