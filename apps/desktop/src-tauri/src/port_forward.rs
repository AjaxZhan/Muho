use crate::locale::{tr, tr_format};
use crate::servers::{load_servers_config_strict, write_atomic_private, ServersConfig};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::{Error as WsError, Message as WsMessage};

const DEFAULT_DAEMON_PORT: u16 = 3721;
const LOOPBACK_PROXY_PORT_START: u16 = 47200;
const LOOPBACK_PROXY_PORT_END: u16 = 48199;
const MAX_CONCURRENT_CONNS_PER_FORWARD: usize = 128;
const TCP_READ_CHUNK_SIZE: usize = 32 * 1024;
const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const MIN_CONN_BROADCAST_INTERVAL: Duration = Duration::from_millis(150);
const ACCEPT_STOP_WAIT_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortForwardItem {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    pub target_machine: String,
    pub target_port: u16,
    pub local_port: u16,
    #[serde(default)]
    pub auto_start: bool,
    pub ipv6_bound: bool,
    pub label: Option<String>,
    pub status: String, // "active" | "waiting" | "auth_error" | "error"
    pub last_error: Option<String>,
    pub reassigned_from: Option<u16>,
    pub conflict_owner: Option<String>,
    pub conflict_reason: Option<String>,
    pub active_connections: usize,
    pub created_at: u64,
}

#[derive(Debug, Clone)]
pub struct ForwardUpstream {
    pub server_name: String,
    pub base_url: String,
    pub bearer_token: String,
    pub tls_sha256: Option<String>,
}

pub type UpstreamResolver = Arc<dyn Fn(&str) -> Result<ForwardUpstream, String> + Send + Sync>;
pub type ReservedPortsFn = Arc<dyn Fn() -> HashSet<u16> + Send + Sync>;
pub type ChangeCallback = Arc<dyn Fn(Vec<PortForwardItem>) + Send + Sync>;

type TlsConfigCache = Arc<Mutex<HashMap<Option<String>, Arc<rustls::ClientConfig>>>>;

#[derive(Debug, Clone, Hash, PartialEq, Eq, Serialize, Deserialize)]
struct ForwardKey {
    server_id: String,
    target_machine: String,
    target_port: u16,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct StartupForward {
    #[serde(flatten)]
    key: ForwardKey,
    // A profile alias may be reused for a different paired Server.
    server_identity: Option<String>,
    local_port: u16,
    label: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ForwardStart {
    Once,
    Save,
    Restore,
}

struct ForwardRuntimeState {
    status: Mutex<String>,
    last_error: Mutex<Option<String>>,
    active_connections: AtomicUsize,
}

struct ForwardEntry {
    id: String,
    key: ForwardKey,
    server_name: String,
    local_port: u16,
    auto_start: bool,
    ipv6_bound: bool,
    label: Option<String>,
    reassigned_from: Option<u16>,
    conflict_owner: Option<String>,
    conflict_reason: Option<String>,
    created_at: u64,
    runtime: Arc<ForwardRuntimeState>,
    cancel_tx: watch::Sender<bool>,
    accept_handles: Vec<JoinHandle<()>>,
}

impl ForwardEntry {
    fn snapshot(&self) -> PortForwardItem {
        let status = self
            .runtime
            .status
            .lock()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_else(|| "active".to_string());
        let last_error = self
            .runtime
            .last_error
            .lock()
            .ok()
            .and_then(|g| g.clone());
        PortForwardItem {
            id: self.id.clone(),
            server_id: self.key.server_id.clone(),
            server_name: self.server_name.clone(),
            target_machine: self.key.target_machine.clone(),
            target_port: self.key.target_port,
            local_port: self.local_port,
            auto_start: self.auto_start,
            ipv6_bound: self.ipv6_bound,
            label: self.label.clone(),
            status,
            last_error,
            reassigned_from: self.reassigned_from,
            conflict_owner: self.conflict_owner.clone(),
            conflict_reason: self.conflict_reason.clone(),
            active_connections: self.runtime.active_connections.load(Ordering::Relaxed),
            created_at: self.created_at,
        }
    }
}

struct ActiveConnGuard {
    rt_state: Arc<ForwardRuntimeState>,
    entries: Arc<Mutex<HashMap<String, ForwardEntry>>>,
    cb: Option<ChangeCallback>,
    last_conn_emit: Arc<Mutex<Instant>>,
}

impl ActiveConnGuard {
    fn new(
        rt_state: Arc<ForwardRuntimeState>,
        entries: Arc<Mutex<HashMap<String, ForwardEntry>>>,
        cb: Option<ChangeCallback>,
        last_conn_emit: Arc<Mutex<Instant>>,
    ) -> Self {
        rt_state.active_connections.fetch_add(1, Ordering::Relaxed);
        notify_snapshot_throttled(&entries, &cb, &last_conn_emit, false);
        Self {
            rt_state,
            entries,
            cb,
            last_conn_emit,
        }
    }
}

impl Drop for ActiveConnGuard {
    fn drop(&mut self) {
        self.rt_state
            .active_connections
            .fetch_sub(1, Ordering::Relaxed);
        notify_snapshot_throttled(&self.entries, &self.cb, &self.last_conn_emit, false);
    }
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_valid_machine_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .next()
            .map(|c| c.is_ascii_alphanumeric())
            .unwrap_or(false)
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

pub fn is_reserved_local_port(port: u16, extra_reserved: &HashSet<u16>) -> bool {
    port == 0
        || port == DEFAULT_DAEMON_PORT
        || (LOOPBACK_PROXY_PORT_START..=LOOPBACK_PROXY_PORT_END).contains(&port)
        || extra_reserved.contains(&port)
}

struct BoundLoopback {
    v4: TcpListener,
    v6: Option<TcpListener>,
    port: u16,
}

enum BindAttemptError {
    AddrInUse,
    PermissionDenied,
    Other(String),
}

/// Binds `127.0.0.1:<port>` (required) and best-effort `[::1]:<port>` (dual-stack loopback).
/// Whenever `[::1]:<actual_port>` returns `AddrInUse` while `127.0.0.1:<actual_port>` succeeded,
/// rejects the port so a local IPv6-only process (e.g. macOS Vite) cannot silently hijack
/// `http://localhost:<port>` from our remote forward (ADR-0014 P1-7).
async fn try_bind_loopback(port: u16) -> Result<BoundLoopback, BindAttemptError> {
    let v4_addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let v4 = TcpListener::bind(v4_addr)
        .await
        .map_err(|e| match e.kind() {
            ErrorKind::AddrInUse => BindAttemptError::AddrInUse,
            ErrorKind::PermissionDenied => BindAttemptError::PermissionDenied,
            _ => BindAttemptError::Other(tr_format!(
                "绑定 127.0.0.1:{port} 失败: {e}",
                "Could not bind 127.0.0.1:{port}: {e}"
            )),
        })?;
    let actual_port = v4
        .local_addr()
        .map_err(|e| {
            BindAttemptError::Other(tr_format!(
                "读取本机绑定端口失败: {e}",
                "Could not read the bound local port: {e}"
            ))
        })?
        .port();

    let v6_addr = SocketAddr::from((Ipv6Addr::LOCALHOST, actual_port));
    let v6 = match TcpListener::bind(v6_addr).await {
        Ok(listener) => Some(listener),
        Err(err) if err.kind() == ErrorKind::AddrInUse => {
            drop(v4);
            return Err(BindAttemptError::AddrInUse);
        }
        Err(_) => None,
    };

    Ok(BoundLoopback {
        v4,
        v6,
        port: actual_port,
    })
}

fn get_or_build_tls_config(
    cache: &TlsConfigCache,
    tls_sha256: Option<&str>,
) -> Result<Arc<rustls::ClientConfig>, String> {
    let key = tls_sha256.map(String::from);
    if let Ok(guard) = cache.lock() {
        if let Some(existing) = guard.get(&key) {
            return Ok(existing.clone());
        }
    }
    let built = crate::proxy::build_tls_client_config(tls_sha256)?;
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, built.clone());
    }
    Ok(built)
}

fn build_tunnel_ws_url(
    base_url: &str,
    target_machine: &str,
    target_port: u16,
) -> Result<(String, bool), String> {
    let mut parsed = url::Url::parse(base_url).map_err(|e| {
        tr_format!(
            "无效的上游 Server URL: {e}",
            "Invalid upstream Server URL: {e}"
        )
    })?;
    let is_tls = match parsed.scheme().to_ascii_lowercase().as_str() {
        "https" | "wss" => {
            let _ = parsed.set_scheme("wss");
            true
        }
        "http" | "ws" => {
            let _ = parsed.set_scheme("ws");
            false
        }
        other => {
            return Err(tr_format!(
                "不支持的上游协议: {other}",
                "Unsupported upstream protocol: {other}"
            ))
        }
    };
    parsed.set_path("/ws/ports/tunnel");
    parsed
        .query_pairs_mut()
        .clear()
        .append_pair("machine", target_machine)
        .append_pair("port", &target_port.to_string());
    Ok((parsed.to_string(), is_tls))
}

/// Client-side singleton managing all active local loopback port forwards across multiple Muho Servers
/// (ADR-0014 D1/D2/D3).
pub struct PortForwardManager {
    home: PathBuf,
    runtime: Arc<tokio::runtime::Runtime>,
    entries: Arc<Mutex<HashMap<String, ForwardEntry>>>,
    on_change: Mutex<Option<ChangeCallback>>,
    tls_cache: TlsConfigCache,
    last_conn_emit: Arc<Mutex<Instant>>,
}

impl PortForwardManager {
    pub fn new(runtime: Arc<tokio::runtime::Runtime>, home: &Path) -> Self {
        Self {
            home: home.to_owned(),
            runtime,
            entries: Arc::new(Mutex::new(HashMap::new())),
            on_change: Mutex::new(None),
            tls_cache: Arc::new(Mutex::new(HashMap::new())),
            last_conn_emit: Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10))),
        }
    }

    fn startup_forwards(&self) -> Result<Vec<StartupForward>, String> {
        match std::fs::read(self.home.join("port-forwards.json")) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|e| {
                tr_format!(
                    "解析端口转发设置失败: {e}",
                    "Could not parse port forwarding settings: {e}"
                )
            }),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(tr_format!(
                "读取端口转发设置失败: {e}",
                "Could not read port forwarding settings: {e}"
            )),
        }
    }

    // Callers hold the entries lock across the read, atomic replacement and runtime update.
    fn update_startup_forwards(
        &self,
        retain: impl Fn(&StartupForward) -> bool,
        add: Option<StartupForward>,
    ) -> Result<(), String> {
        let mut rules = self.startup_forwards()?;
        let original_len = rules.len();
        rules.retain(retain);
        if let Some(rule) = add {
            rules.push(rule);
        } else if original_len == rules.len() {
            return Ok(());
        }
        let json = serde_json::to_string_pretty(&rules).map_err(|e| e.to_string())?;
        write_atomic_private(&self.home.join("port-forwards.json"), &json)
    }

    fn save_startup_forward(
        &self,
        key: &ForwardKey,
        local_port: u16,
        label: Option<String>,
    ) -> Result<(), String> {
        let cfg = load_servers_config_strict(&self.home)?;
        let profile = cfg
            .servers
            .iter()
            .find(|s| s.id == key.server_id)
            .ok_or_else(|| tr("找不到 Server 配置", "Server profile not found").to_string())?;
        let rule = StartupForward {
            key: key.clone(),
            server_identity: profile.server_id.clone(),
            local_port,
            label,
        };
        self.update_startup_forwards(|r| r.key != *key, Some(rule))
    }

    pub fn restore(
        &self,
        cfg: &ServersConfig,
        resolver: UpstreamResolver,
        reserved: ReservedPortsFn,
    ) -> Result<(), String> {
        for rule in self.startup_forwards()? {
            let Some(profile) = cfg.servers.iter().find(|profile| {
                profile.id == rule.key.server_id && profile.server_id == rule.server_identity
            }) else {
                continue;
            };
            // Bind loopback immediately. Each incoming connection resolves the live
            // upstream, even if the Server or its SSH tunnel was offline at launch.
            if let Err(err) = self.start_forward(
                &profile.id,
                &profile.name,
                &rule.key.target_machine,
                rule.key.target_port,
                Some(rule.local_port),
                rule.label,
                ForwardStart::Restore,
                resolver.clone(),
                reserved.clone(),
            ) {
                crate::diag_log::log_line(
                    "ports",
                    &format!("Could not restore port {}: {err}", rule.key.target_port),
                );
            }
        }
        Ok(())
    }

    pub fn set_auto_start(&self, id: &str, enabled: bool) -> Result<PortForwardItem, String> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "PortForwardManager lock poisoned")?;
        let entry = entries
            .get_mut(id)
            .ok_or_else(|| tr("该端口转发已停止", "This port forward has stopped.").to_string())?;
        if entry.auto_start == enabled {
            return Ok(entry.snapshot());
        }
        if enabled {
            self.save_startup_forward(
                &entry.key,
                entry.reassigned_from.unwrap_or(entry.local_port),
                entry.label.clone(),
            )?;
        } else {
            self.update_startup_forwards(|r| r.key != entry.key, None)?;
        }
        entry.auto_start = enabled;
        let item = entry.snapshot();
        drop(entries);
        self.emit_change();
        Ok(item)
    }

    pub fn set_on_change(&self, cb: ChangeCallback) {
        if let Ok(mut guard) = self.on_change.lock() {
            *guard = Some(cb);
        }
    }

    fn emit_change(&self) {
        let cb = self.on_change.lock().ok().and_then(|g| g.clone());
        notify_snapshot_throttled(&self.entries, &cb, &self.last_conn_emit, true);
    }

    pub fn list(&self) -> Vec<PortForwardItem> {
        snapshot_sorted(&self.entries)
    }

    pub fn count_for_server(&self, server_id: &str) -> usize {
        self.entries
            .lock()
            .ok()
            .map(|guard| {
                guard
                    .values()
                    .filter(|e| e.key.server_id == server_id)
                    .count()
            })
            .unwrap_or(0)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_forward(
        &self,
        server_id: &str,
        server_name: &str,
        target_machine: &str,
        target_port: u16,
        requested_local_port: Option<u16>,
        label: Option<String>,
        start: ForwardStart,
        upstream_resolver: UpstreamResolver,
        reserved_ports_fn: ReservedPortsFn,
    ) -> Result<PortForwardItem, String> {
        let sid = server_id.trim();
        let machine = target_machine.trim();
        if sid.is_empty() {
            return Err(tr("server_id 不能为空", "A server_id is required.").to_string());
        }
        if machine != "local" && !is_valid_machine_name(machine) {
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
        if target_port == 0 {
            return Err(tr(
                "目标端口必须在 1–65535 之间",
                "The target port must be between 1 and 65535.",
            )
            .to_string());
        }

        let key = ForwardKey {
            server_id: sid.to_string(),
            target_machine: machine.to_string(),
            target_port,
        };

        // A repeat request can opt in, but a quick forward must never clear a saved preference.
        let reuse = |item: PortForwardItem| {
            if start == ForwardStart::Save && !item.auto_start {
                self.set_auto_start(&item.id, true)
            } else {
                Ok(item)
            }
        };
        {
            let guard = self
                .entries
                .lock()
                .map_err(|_| "PortForwardManager lock poisoned".to_string())?;
            if let Some(existing) = guard.values().find(|e| e.key == key) {
                let item = existing.snapshot();
                drop(guard);
                return reuse(item);
            }
        }

        let preferred_port = requested_local_port.unwrap_or(target_port);
        if preferred_port == 0 {
            return Err(tr(
                "本地端口必须在 1–65535 之间",
                "The local port must be between 1 and 65535.",
            )
            .to_string());
        }

        let extra_reserved = reserved_ports_fn();
        let (in_use_by_server, owned_local_ports): (Option<String>, HashSet<u16>) = {
            let guard = self
                .entries
                .lock()
                .map_err(|_| "PortForwardManager lock poisoned".to_string())?;
            let owner = guard
                .values()
                .find(|e| e.local_port == preferred_port)
                .map(|e| {
                    if e.key.target_machine != "local" {
                        format!("{} / {}", e.server_name, e.key.target_machine)
                    } else {
                        e.server_name.clone()
                    }
                });
            let ports = guard.values().map(|e| e.local_port).collect();
            (owner, ports)
        };

        let mut reassigned_from: Option<u16> = None;
        let mut conflict_owner: Option<String> = None;
        let mut conflict_reason: Option<String> = None;

        let bound = self.runtime.block_on(async {
            if is_reserved_local_port(preferred_port, &extra_reserved) {
                reassigned_from = Some(preferred_port);
                conflict_reason = Some(tr_format!(
                    "{preferred_port} 为 Muho 保留端口，已自动避让",
                    "Muho reserves port {preferred_port}. Another port was selected."
                ));
            } else if let Some(owner_name) = in_use_by_server {
                reassigned_from = Some(preferred_port);
                conflict_owner = Some(owner_name.clone());
                conflict_reason = Some(tr_format!(
                    "{preferred_port} 端口正被 {owner_name} 转发占用",
                    "Port {preferred_port} is already forwarded by {owner_name}."
                ));
            } else {
                match try_bind_loopback(preferred_port).await {
                    Ok(b) => return Ok(b),
                    Err(BindAttemptError::AddrInUse) => {
                        reassigned_from = Some(preferred_port);
                        conflict_reason = Some(tr_format!(
                            "{preferred_port} 端口正被本机其他进程占用",
                            "Another local process is using port {preferred_port}."
                        ));
                    }
                    Err(BindAttemptError::PermissionDenied) => {
                        reassigned_from = Some(preferred_port);
                        conflict_reason = Some(tr_format!(
                            "{preferred_port} 为系统特权端口，已自动避让",
                            "Port {preferred_port} is privileged. Another port was selected."
                        ));
                    }
                    Err(BindAttemptError::Other(msg)) => return Err(msg),
                }
            }

            // Auto-fallback candidates: preferred + 10000, preferred + 20000, then OS ephemeral
            let mut candidates: Vec<u16> = Vec::new();
            if let Some(p) = preferred_port.checked_add(10_000) {
                if p >= 1024 {
                    candidates.push(p);
                }
            }
            if let Some(p) = preferred_port.checked_add(20_000) {
                if p >= 1024 {
                    candidates.push(p);
                }
            }
            for cand in candidates {
                if is_reserved_local_port(cand, &extra_reserved) || owned_local_ports.contains(&cand)
                {
                    continue;
                }
                if let Ok(b) = try_bind_loopback(cand).await {
                    return Ok(b);
                }
            }

            for _ in 0..16 {
                match try_bind_loopback(0).await {
                    Ok(b) => {
                        if !is_reserved_local_port(b.port, &extra_reserved)
                            && !owned_local_ports.contains(&b.port)
                        {
                            return Ok(b);
                        }
                    }
                    Err(BindAttemptError::AddrInUse) => continue,
                    Err(BindAttemptError::PermissionDenied) => {
                        return Err(tr(
                            "无权限绑定本地回环端口",
                            "Permission denied when binding the local loopback port.",
                        )
                        .to_string());
                    }
                    Err(BindAttemptError::Other(m)) => return Err(m),
                }
            }
            Err(tr(
                "无法分配可用的本地回环端口",
                "Could not allocate a local loopback port.",
            )
            .to_string())
        })?;

        let id = format!("pf_{}", crate::servers::random_hex(6));
        let clean_label = label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        // Another window can finish binding while this one is choosing a free port.
        // Commit the preference before starting accept loops so failed saves roll back.
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "PortForwardManager lock poisoned")?;
        if let Some(existing) = entries.values().find(|e| e.key == key) {
            let item = existing.snapshot();
            drop(entries);
            return reuse(item);
        }
        if start == ForwardStart::Save {
            self.save_startup_forward(&key, preferred_port, clean_label.clone())?;
        }
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let runtime_state = Arc::new(ForwardRuntimeState {
            status: Mutex::new("active".to_string()),
            last_error: Mutex::new(None),
            active_connections: AtomicUsize::new(0),
        });

        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNS_PER_FORWARD));
        let entries_ref = self.entries.clone();
        let on_change_cb = self.on_change.lock().ok().and_then(|g| g.clone());
        let tls_cache = self.tls_cache.clone();
        let last_conn_emit = self.last_conn_emit.clone();

        let spawn_accept_loop = |listener: TcpListener| -> JoinHandle<()> {
            let sid = key.server_id.clone();
            let target_machine = key.target_machine.clone();
            let target_port = key.target_port;
            let mut cancel = cancel_rx.clone();
            let sem = semaphore.clone();
            let resolver = upstream_resolver.clone();
            let rt_state = runtime_state.clone();
            let entries_for_emit = entries_ref.clone();
            let cb = on_change_cb.clone();
            let tls_cache_c = tls_cache.clone();
            let last_emit_c = last_conn_emit.clone();
            let rt_handle = self.runtime.handle().clone();

            self.runtime.spawn(async move {
                loop {
                    tokio::select! {
                        changed = cancel.changed() => {
                            if changed.is_err() || *cancel.borrow() {
                                break;
                            }
                        }
                        accepted = listener.accept() => {
                            let Ok((stream, _peer)) = accepted else {
                                if *cancel.borrow() {
                                    break;
                                }
                                tokio::time::sleep(Duration::from_millis(50)).await;
                                continue;
                            };
                            let Ok(permit) = sem.clone().try_acquire_owned() else {
                                drop(stream);
                                continue;
                            };
                            let sid_c = sid.clone();
                            let machine_c = target_machine.clone();
                            let resolver_c = resolver.clone();
                            let rt_state_c = rt_state.clone();
                            let cancel_c = cancel.clone();
                            let entries_c = entries_for_emit.clone();
                            let cb_c = cb.clone();
                            let tls_c = tls_cache_c.clone();
                            let emit_c = last_emit_c.clone();
                            rt_handle.spawn(async move {
                                let _permit = permit;
                                let _conn_guard = ActiveConnGuard::new(
                                    rt_state_c.clone(),
                                    entries_c.clone(),
                                    cb_c.clone(),
                                    emit_c.clone(),
                                );
                                relay_tcp_connection(
                                    stream,
                                    &sid_c,
                                    &machine_c,
                                    target_port,
                                    resolver_c,
                                    rt_state_c,
                                    cancel_c,
                                    entries_c,
                                    cb_c,
                                    tls_c,
                                    emit_c,
                                )
                                .await;
                            });
                        }
                    }
                }
            })
        };

        let mut accept_handles = Vec::with_capacity(2);
        accept_handles.push(spawn_accept_loop(bound.v4));
        if let Some(v6_listener) = bound.v6 {
            accept_handles.push(spawn_accept_loop(v6_listener));
        }

        let entry = ForwardEntry {
            id: id.clone(),
            key: key.clone(),
            server_name: server_name.to_string(),
            local_port: bound.port,
            auto_start: start != ForwardStart::Once,
            ipv6_bound: accept_handles.len() == 2,
            label: clean_label,
            reassigned_from,
            conflict_owner,
            conflict_reason,
            created_at: unix_now_ms(),
            runtime: runtime_state,
            cancel_tx,
            accept_handles,
        };
        let snapshot = entry.snapshot();

        entries.insert(id, entry);
        drop(entries);
        self.emit_change();
        Ok(snapshot)
    }

    fn teardown_entries(&self, entries: Vec<ForwardEntry>) {
        if entries.is_empty() {
            return;
        }
        let mut handles = Vec::new();
        for entry in entries {
            let _ = entry.cancel_tx.send(true);
            handles.extend(entry.accept_handles);
        }
        // Await accept loops briefly so TcpListeners are dropped before returning (prevents immediate
        // stop -> re-forward AddrInUse races, ADR-0014 P1-7).
        if tokio::runtime::Handle::try_current().is_err() {
            self.runtime.block_on(async {
                for handle in handles {
                    let _ = tokio::time::timeout(ACCEPT_STOP_WAIT_TIMEOUT, handle).await;
                }
            });
        } else {
            for handle in handles {
                handle.abort();
            }
        }
    }

    pub fn stop_forward(&self, id: &str) -> Result<(), String> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "PortForwardManager lock poisoned")?;
        let Some(entry) = entries.remove(id) else {
            return Ok(());
        };
        let saved = if entry.auto_start {
            self.update_startup_forwards(|r| r.key != entry.key, None)
        } else {
            Ok(())
        };
        drop(entries);
        self.teardown_entries(vec![entry]);
        self.emit_change();
        saved
    }

    /// Explicit stops forget startup rules. Application shutdown only releases runtime resources.
    pub fn stop_server(&self, server_id: &str) -> Result<usize, String> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "PortForwardManager lock poisoned")?;
        let saved = self.update_startup_forwards(|r| r.key.server_id != server_id, None);
        let ids: Vec<_> = entries
            .values()
            .filter(|e| e.key.server_id == server_id)
            .map(|e| e.id.clone())
            .collect();
        let removed: Vec<_> = ids.iter().filter_map(|id| entries.remove(id)).collect();
        drop(entries);
        let count = removed.len();
        if count > 0 {
            self.teardown_entries(removed);
            self.emit_change();
        }
        // A corrupt settings file must never prevent releasing live listeners.
        saved.map(|()| count)
    }

    pub fn stop_all(&self) {
        let removed: Vec<ForwardEntry> = self
            .entries
            .lock()
            .ok()
            .map(|mut guard| guard.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        self.teardown_entries(removed);
    }
}

fn snapshot_sorted(entries: &Arc<Mutex<HashMap<String, ForwardEntry>>>) -> Vec<PortForwardItem> {
    let mut items: Vec<PortForwardItem> = entries
        .lock()
        .ok()
        .map(|guard| guard.values().map(ForwardEntry::snapshot).collect())
        .unwrap_or_default();
    items.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.server_id.cmp(&b.server_id))
            .then_with(|| a.target_port.cmp(&b.target_port))
    });
    items
}

fn notify_snapshot_throttled(
    entries: &Arc<Mutex<HashMap<String, ForwardEntry>>>,
    cb: &Option<ChangeCallback>,
    last_emit: &Arc<Mutex<Instant>>,
    force: bool,
) {
    let Some(cb) = cb else {
        return;
    };
    if !force {
        let now = Instant::now();
        if let Ok(mut guard) = last_emit.lock() {
            if now.duration_since(*guard) < MIN_CONN_BROADCAST_INTERVAL {
                return;
            }
            *guard = now;
        }
    } else if let Ok(mut guard) = last_emit.lock() {
        *guard = Instant::now();
    }
    cb(snapshot_sorted(entries));
}

fn update_runtime_status(
    rt_state: &Arc<ForwardRuntimeState>,
    entries: &Arc<Mutex<HashMap<String, ForwardEntry>>>,
    cb: &Option<ChangeCallback>,
    last_emit: &Arc<Mutex<Instant>>,
    next_status: &str,
    next_error: Option<String>,
) {
    let mut changed = false;
    if let Ok(mut s) = rt_state.status.lock() {
        if *s != next_status {
            *s = next_status.to_string();
            changed = true;
        }
    }
    if let Ok(mut e) = rt_state.last_error.lock() {
        if *e != next_error {
            *e = next_error;
            changed = true;
        }
    }
    if changed {
        notify_snapshot_throttled(entries, cb, last_emit, true);
    }
}

/// Marks ALL active forwards belonging to `server_id` as `auth_error` when a client token is revoked
/// or rejected with HTTP 401 so idle forwards on the same Server never stay misleadingly green (ADR-0014 P1-5).
fn mark_server_auth_error(
    entries: &Arc<Mutex<HashMap<String, ForwardEntry>>>,
    cb: &Option<ChangeCallback>,
    last_emit: &Arc<Mutex<Instant>>,
    server_id: &str,
    message: &str,
) {
    let mut any_changed = false;
    if let Ok(guard) = entries.lock() {
        for entry in guard.values() {
            if entry.key.server_id != server_id {
                continue;
            }
            if let Ok(mut s) = entry.runtime.status.lock() {
                if *s != "auth_error" {
                    *s = "auth_error".to_string();
                    any_changed = true;
                }
            }
            if let Ok(mut e) = entry.runtime.last_error.lock() {
                let target = Some(message.to_string());
                if *e != target {
                    *e = target;
                    any_changed = true;
                }
            }
        }
    }
    if any_changed {
        notify_snapshot_throttled(entries, cb, last_emit, true);
    }
}

#[allow(clippy::too_many_arguments)]
async fn relay_tcp_connection(
    tcp: TcpStream,
    server_id: &str,
    target_machine: &str,
    target_port: u16,
    upstream_resolver: UpstreamResolver,
    rt_state: Arc<ForwardRuntimeState>,
    mut cancel_rx: watch::Receiver<bool>,
    entries: Arc<Mutex<HashMap<String, ForwardEntry>>>,
    cb: Option<ChangeCallback>,
    tls_cache: TlsConfigCache,
    last_emit: Arc<Mutex<Instant>>,
) {
    let _ = tcp.set_nodelay(true);
    let sid_owned = server_id.to_string();
    let upstream = match tokio::task::spawn_blocking(move || upstream_resolver(&sid_owned)).await {
        Ok(Ok(up)) => up,
        Ok(Err(err)) => {
            update_runtime_status(&rt_state, &entries, &cb, &last_emit, "error", Some(err));
            return;
        }
        Err(err) => {
            update_runtime_status(
                &rt_state,
                &entries,
                &cb,
                &last_emit,
                "error",
                Some(tr_format!(
                    "解析上游失败: {err}",
                    "Could not resolve the upstream Server: {err}"
                )),
            );
            return;
        }
    };

    let (ws_url, is_tls) = match build_tunnel_ws_url(&upstream.base_url, target_machine, target_port)
    {
        Ok(pair) => pair,
        Err(err) => {
            update_runtime_status(&rt_state, &entries, &cb, &last_emit, "error", Some(err));
            return;
        }
    };

    if !is_tls
        && upstream
            .tls_sha256
            .as_deref()
            .is_some_and(|pin| !pin.trim().is_empty())
    {
        update_runtime_status(
            &rt_state,
            &entries,
            &cb,
            &last_emit,
            "error",
            Some(
                tr(
                    "已配置 tls_sha256 证书指纹，拒绝通过明文 ws:// 连接",
                    "Refusing plaintext ws:// connection when tls_sha256 pinning is configured.",
                )
                .to_string(),
            ),
        );
        return;
    }

    let tls_connector = if is_tls {
        match get_or_build_tls_config(&tls_cache, upstream.tls_sha256.as_deref()) {
            Ok(cfg) => Some(tokio_tungstenite::Connector::Rustls(cfg)),
            Err(err) => {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "error",
                    Some(tr_format!(
                        "初始化 TLS 失败: {err}",
                        "Could not initialize TLS: {err}"
                    )),
                );
                return;
            }
        }
    } else {
        None
    };

    let Ok(mut req) = ws_url.into_client_request() else {
        update_runtime_status(
            &rt_state,
            &entries,
            &cb,
            &last_emit,
            "error",
            Some(tr("无效的上游 WebSocket URL", "Invalid upstream WebSocket URL").to_string()),
        );
        return;
    };
    let auth_header = match format!("Bearer {}", upstream.bearer_token).parse() {
        Ok(hv) => hv,
        Err(_) => {
            update_runtime_status(
                &rt_state,
                &entries,
                &cb,
                &last_emit,
                "auth_error",
                Some(
                    tr(
                        "客户端令牌格式无效，请重新配对",
                        "Invalid client token format. Pair again.",
                    )
                    .to_string(),
                ),
            );
            return;
        }
    };
    req.headers_mut().insert("Authorization", auth_header);

    let ws_connect = tokio::select! {
        changed = cancel_rx.changed() => {
            if changed.is_err() || *cancel_rx.borrow() {
                return;
            }
            return;
        }
        res = tokio::time::timeout(
            WS_CONNECT_TIMEOUT,
            tokio_tungstenite::connect_async_tls_with_config(req, None, false, tls_connector),
        ) => res,
    };

    let ws = match ws_connect {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(WsError::Http(resp))) => {
            let status = resp.status().as_u16();
            let err_kind = resp
                .body()
                .as_ref()
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(b).ok())
                .and_then(|v| v.pointer("/error/kind").and_then(|k| k.as_str()).map(String::from));
            if status == 401 {
                mark_server_auth_error(
                    &entries,
                    &cb,
                    &last_emit,
                    server_id,
                    tr(
                        "客户端令牌已失效，请重新配对",
                        "The client token has expired. Pair again.",
                    ),
                );
            } else if status == 403 {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "error",
                    Some(tr(
                        "远端 Server 拒绝转发该端口（如 Server 自身控制端口）",
                        "The remote Server refused to forward this port. Its own control port is reserved.",
                    ).to_string()),
                );
            } else if status == 404 || err_kind.as_deref() == Some("machine_not_found") {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "error",
                    Some(tr_format!(
                        "远端执行机 \"{target_machine}\" 不存在",
                        "Remote Machine “{target_machine}” does not exist."
                    )),
                );
            } else if status == 503 || err_kind.as_deref() == Some("machine_offline") {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "waiting",
                    Some(tr_format!(
                        "远端执行机 \"{target_machine}\" 当前离线",
                        "Remote Machine “{target_machine}” is offline."
                    )),
                );
            } else if err_kind.as_deref() == Some("unsupported_machine_transport") {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "error",
                    Some(tr_format!(
                        "执行机 \"{target_machine}\" 非 SSH 通道（--via），暂不支持端口转发",
                        "Machine “{target_machine}” uses a non-SSH connection (--via). Port forwarding requires SSH."
                    )),
                );
            } else {
                update_runtime_status(
                    &rt_state,
                    &entries,
                    &cb,
                    &last_emit,
                    "error",
                    Some(tr_format!(
                        "远端 Server 拒绝端口隧道握手（HTTP {status}）",
                        "The remote Server rejected the tunnel handshake (HTTP {status})."
                    )),
                );
            }
            return;
        }
        Ok(Err(err)) => {
            update_runtime_status(
                &rt_state,
                &entries,
                &cb,
                &last_emit,
                "error",
                Some(tr_format!(
                    "连接远端 Server 隧道失败: {err}",
                    "Could not connect to the remote Server tunnel: {err}"
                )),
            );
            return;
        }
        Err(_) => {
            update_runtime_status(
                &rt_state,
                &entries,
                &cb,
                &last_emit,
                "error",
                Some(
                    tr(
                        "连接远端 Server 隧道超时",
                        "The remote Server tunnel connection timed out.",
                    )
                    .to_string(),
                ),
            );
            return;
        }
    };

    let (mut ws_tx, mut ws_rx) = ws.split();
    let (mut tcp_read, mut tcp_write) = tcp.into_split();

    let (ws_out_tx, mut ws_out_rx) = tokio::sync::mpsc::channel::<WsMessage>(64);
    // Per-connection cancellation prevents Semaphore / FD / task leaks when either peer dies abruptly
    // while still allowing clean TCP half-close when local client sends FIN (ADR-0014 P0-3).
    let (conn_cancel_tx, conn_cancel_rx) = watch::channel(false);

    // Writer task: drains `ws_out_rx` into `ws_tx`
    let mut cancel_writer = cancel_rx.clone();
    let mut conn_cancel_writer = conn_cancel_rx.clone();
    let ws_writer_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = cancel_writer.changed() => {
                    if changed.is_err() || *cancel_writer.borrow() {
                        let _ = ws_tx.send(WsMessage::Close(None)).await;
                        break;
                    }
                }
                changed = conn_cancel_writer.changed() => {
                    if changed.is_err() || *conn_cancel_writer.borrow() {
                        let _ = ws_tx.send(WsMessage::Close(None)).await;
                        break;
                    }
                }
                maybe_msg = ws_out_rx.recv() => {
                    let Some(msg) = maybe_msg else {
                        break;
                    };
                    if ws_tx.send(msg).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    // TCP -> WS pump (preserves clean half-close via Text {"type":"eof"}; cancels on local RST or WS death)
    let ws_out_for_tcp = ws_out_tx.clone();
    let mut cancel_tcp = cancel_rx.clone();
    let mut conn_cancel_tcp = conn_cancel_rx.clone();
    let conn_cancel_tx_for_tcp = conn_cancel_tx.clone();
    let tcp_to_ws = async move {
        let mut buf = vec![0u8; TCP_READ_CHUNK_SIZE];
        loop {
            tokio::select! {
                changed = cancel_tcp.changed() => {
                    if changed.is_err() || *cancel_tcp.borrow() {
                        break;
                    }
                }
                changed = conn_cancel_tcp.changed() => {
                    if changed.is_err() || *conn_cancel_tcp.borrow() {
                        break;
                    }
                }
                read_res = tcp_read.read(&mut buf) => {
                    match read_res {
                        Ok(0) => {
                            let _ = ws_out_for_tcp
                                .send(WsMessage::Text(r#"{"type":"eof"}"#.into()))
                                .await;
                            // Clean client FIN half-close: do NOT cancel ws_to_tcp so response drains!
                            break;
                        }
                        Ok(n) => {
                            if ws_out_for_tcp
                                .send(WsMessage::Binary(buf[..n].to_vec().into()))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        Err(_) => {
                            let _ = ws_out_for_tcp.send(WsMessage::Close(None)).await;
                            let _ = conn_cancel_tx_for_tcp.send(true);
                            break;
                        }
                    }
                }
            }
        }
    };

    // WS -> TCP pump (exiting for any reason triggers conn_cancel_tx so tcp_to_ws never hangs!)
    let ws_out_for_pong = ws_out_tx;
    let mut cancel_ws = cancel_rx.clone();
    let mut conn_cancel_ws = conn_cancel_rx;
    let conn_cancel_tx_for_ws = conn_cancel_tx;
    let server_id_owned = server_id.to_string();
    let ws_to_tcp = async move {
        loop {
            tokio::select! {
                changed = cancel_ws.changed() => {
                    if changed.is_err() || *cancel_ws.borrow() {
                        break;
                    }
                }
                changed = conn_cancel_ws.changed() => {
                    if changed.is_err() || *conn_cancel_ws.borrow() {
                        break;
                    }
                }
                next_msg = ws_rx.next() => {
                    match next_msg {
                        Some(Ok(WsMessage::Binary(data))) => {
                            if tcp_write.write_all(&data).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(WsMessage::Text(txt))) => {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                                match val.get("type").and_then(|v| v.as_str()) {
                                    Some("ready") => {
                                        update_runtime_status(&rt_state, &entries, &cb, &last_emit, "active", None);
                                    }
                                    Some("eof") => {
                                        let _ = tcp_write.shutdown().await;
                                    }
                                    Some("error") => {
                                        let code = val.get("code").and_then(|v| v.as_str()).unwrap_or("");
                                        let msg = val.get("message").and_then(|v| v.as_str()).map(String::from);
                                        if code == "connection_refused" || code == "dial_timeout" {
                                            update_runtime_status(
                                                &rt_state,
                                                &entries,
                                                &cb,
                                                &last_emit,
                                                "waiting",
                                                Some(tr(
                                                    "远端端口暂未监听，等待服务启动",
                                                    "Waiting for the service to start listening on the remote port.",
                                                ).to_string()),
                                            );
                                        } else {
                                            update_runtime_status(&rt_state, &entries, &cb, &last_emit, "error", msg);
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(WsMessage::Ping(payload))) => {
                            let _ = ws_out_for_pong.try_send(WsMessage::Pong(payload));
                        }
                        Some(Ok(WsMessage::Pong(_))) => {}
                        Some(Ok(WsMessage::Close(frame))) => {
                            if let Some(cf) = frame {
                                match cf.code {
                                    CloseCode::Library(4001) => {
                                        mark_server_auth_error(
                                            &entries,
                                            &cb,
                                            &last_emit,
                                            &server_id_owned,
                                            tr(
                                                "客户端令牌已被吊销，请重新配对",
                                                "The client token was revoked. Pair again.",
                                            ),
                                        );
                                    }
                                    CloseCode::Library(4020) => {
                                        update_runtime_status(
                                            &rt_state,
                                            &entries,
                                            &cb,
                                            &last_emit,
                                            "waiting",
                                            Some(tr(
                                                "远端端口暂未监听，等待服务启动",
                                                "Waiting for the service to start listening on the remote port.",
                                            ).to_string()),
                                        );
                                    }
                                    _ => {}
                                }
                            }
                            let _ = tcp_write.shutdown().await;
                            break;
                        }
                        Some(Ok(WsMessage::Frame(_))) => {}
                        Some(Err(_)) | None => {
                            let _ = tcp_write.shutdown().await;
                            break;
                        }
                    }
                }
            }
        }
        let _ = conn_cancel_tx_for_ws.send(true);
    };

    tokio::join!(tcp_to_ws, ws_to_tcp);
    let _ = tokio::time::timeout(Duration::from_millis(500), ws_writer_task).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;

    fn test_runtime() -> Arc<tokio::runtime::Runtime> {
        Arc::new(
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .worker_threads(2)
                .build()
                .unwrap(),
        )
    }

    fn test_manager(rt: Arc<tokio::runtime::Runtime>) -> PortForwardManager {
        let home =
            std::env::temp_dir().join(format!("muho-ports-{}", crate::servers::random_hex(8)));
        PortForwardManager::new(rt, &home)
    }

    fn empty_reserved() -> ReservedPortsFn {
        Arc::new(HashSet::new)
    }

    fn dummy_resolver(base_url: String) -> UpstreamResolver {
        Arc::new(move |_| {
            Ok(ForwardUpstream {
                server_name: "Mac mini".to_string(),
                base_url: base_url.clone(),
                bearer_token: "test-token".to_string(),
                tls_sha256: None,
            })
        })
    }

    #[test]
    fn restores_only_opted_in_ports_with_the_original_preference_and_server_identity() {
        let manager = test_manager(test_runtime());
        let mut cfg = load_servers_config_strict(&manager.home).unwrap();
        let mut profile = crate::servers::builtin_local_profile();
        profile.id = "mini".into();
        profile.kind = "remote".into();
        profile.server_id = Some("paired-server".into());
        cfg.servers.push(profile);
        crate::servers::save_servers_config(&manager.home, cfg.clone()).unwrap();

        let (occupied, preferred) = loop {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            if !is_reserved_local_port(port, &HashSet::new()) {
                break (listener, port);
            }
        };
        let resolver = dummy_resolver("http://127.0.0.1:1".into());
        let start = |server: &str, machine: &str, mode| {
            manager
                .start_forward(
                    server,
                    server,
                    machine,
                    6006,
                    Some(preferred),
                    Some("TensorBoard".into()),
                    mode,
                    resolver.clone(),
                    empty_reserved(),
                )
                .unwrap()
        };
        let temporary = start("local", "other", ForwardStart::Once);
        assert!(!temporary.auto_start);
        assert!(!manager.home.join("port-forwards.json").exists());
        let local = start("local", "gpu", ForwardStart::Save);
        assert_eq!(local.reassigned_from, Some(preferred));
        assert!(local.auto_start);
        let remote = start("mini", "gpu", ForwardStart::Once);
        let pinned = manager.set_auto_start(&remote.id, true).unwrap();
        assert_eq!(pinned.local_port, remote.local_port);
        assert!(start("mini", "gpu", ForwardStart::Once).auto_start);
        assert_eq!(manager.startup_forwards().unwrap().len(), 2);
        manager.stop_all();
        drop(occupied);

        let next = PortForwardManager::new(test_runtime(), &manager.home);
        next.restore(&cfg, resolver.clone(), empty_reserved())
            .unwrap();
        let items = next.list();
        assert_eq!(items.len(), 2);
        assert!(items
            .iter()
            .all(|f| f.auto_start && f.target_machine == "gpu"));
        let restored = items.iter().find(|f| f.server_id == "local").unwrap();
        assert_eq!(restored.local_port, preferred);
        assert_eq!(restored.label.as_deref(), Some("TensorBoard"));

        let unpinned = next.set_auto_start(&restored.id, false).unwrap();
        assert!(!unpinned.auto_start);
        assert_eq!(next.count_for_server("local"), 1);
        next.stop_all();
        cfg.servers[1].server_id = Some("replacement".into());
        next.restore(&cfg, resolver.clone(), empty_reserved())
            .unwrap();
        assert!(next.list().is_empty());
        cfg.servers[1].server_id = Some("paired-server".into());
        next.restore(&cfg, resolver.clone(), empty_reserved())
            .unwrap();
        assert_eq!(next.count_for_server("mini"), 1);
        next.stop_forward(&next.list()[0].id).unwrap();
        assert!(next.startup_forwards().unwrap().is_empty());

        start("local", "gpu", ForwardStart::Save);
        start("mini", "gpu", ForwardStart::Save);
        assert_eq!(manager.stop_server("mini").unwrap(), 1);
        assert_eq!(
            manager.startup_forwards().unwrap()[0].key.server_id,
            "local"
        );
        assert_eq!(manager.startup_forwards().unwrap().len(), 1);
        manager.stop_all();
        std::fs::remove_dir_all(&manager.home).unwrap();
    }

    #[test]
    fn damaged_settings_never_get_overwritten_or_leave_half_started_forwards() {
        let manager = test_manager(test_runtime());
        std::fs::create_dir_all(&manager.home).unwrap();
        let path = manager.home.join("port-forwards.json");
        let start = |mode| {
            manager.start_forward(
                "local",
                "Local",
                "gpu",
                5173,
                None,
                None,
                mode,
                dummy_resolver("http://127.0.0.1:1".into()),
                empty_reserved(),
            )
        };
        let saved = start(ForwardStart::Save).unwrap();
        std::fs::write(&path, "broken").unwrap();
        assert!(manager.stop_forward(&saved.id).is_err());
        assert!(start(ForwardStart::Save).is_err());
        assert!(manager.list().is_empty());
        let item = start(ForwardStart::Once).unwrap();
        assert!(manager.set_auto_start(&item.id, true).is_err());
        assert!(!manager.list()[0].auto_start);
        manager.stop_forward(&item.id).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "broken");
        std::fs::remove_dir_all(&manager.home).unwrap();
    }

    #[test]
    fn rejects_local_to_local_and_invalid_machine_names_but_allows_layer3() {
        let rt = test_runtime();
        let mgr = test_manager(rt);
        let err = mgr
            .start_forward(
                "local",
                "本机",
                "local",
                5173,
                None,
                None,
                ForwardStart::Once,
                dummy_resolver("http://127.0.0.1:1".into()),
                empty_reserved(),
            )
            .unwrap_err();
        assert!(err.contains(tr("本机", "local Server")));

        let bad_machine = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "-oProxyCommand=id",
                6006,
                None,
                None,
                ForwardStart::Once,
                dummy_resolver("http://127.0.0.1:1".into()),
                empty_reserved(),
            )
            .unwrap_err();
        assert!(bad_machine.contains(tr("无效的执行机名称", "Invalid Machine name")));

        // Layer 3: local Server -> remote execution machine gpu-1 is allowed!
        let l3_item = mgr
            .start_forward(
                "local",
                "本机 (Local)",
                "gpu-1",
                6006,
                None,
                Some("TensorBoard".into()),
                ForwardStart::Once,
                dummy_resolver("http://127.0.0.1:1".into()),
                empty_reserved(),
            )
            .unwrap();
        assert_eq!(l3_item.server_id, "local");
        assert_eq!(l3_item.target_machine, "gpu-1");
        assert_eq!(l3_item.target_port, 6006);
        mgr.stop_all();
    }

    #[test]
    fn resolves_multi_server_port_conflict_without_stealing() {
        let rt = test_runtime();
        let mgr = test_manager(rt);
        let resolver = dummy_resolver("http://127.0.0.1:1".into());

        // Pick a free base port
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base_port = probe.local_addr().unwrap().port();
        drop(probe);

        // Server A gets exact port
        let item_a = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                base_port,
                Some(base_port),
                Some("Vite".into()),
                ForwardStart::Once,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();
        assert_eq!(item_a.local_port, base_port);
        assert!(item_a.reassigned_from.is_none());

        // Idempotent re-forward for same server returns same item
        let item_a_dup = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                base_port,
                Some(base_port),
                None,
                ForwardStart::Once,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();
        assert_eq!(item_a_dup.id, item_a.id);

        // Server B requesting same local port is reassigned cleanly and names Mac mini as owner
        let item_b = mgr
            .start_forward(
                "company",
                "Company",
                "local",
                base_port,
                Some(base_port),
                None,
                ForwardStart::Once,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();
        assert_ne!(item_b.local_port, base_port);
        assert_eq!(item_b.reassigned_from, Some(base_port));
        assert_eq!(item_b.conflict_owner.as_deref(), Some("Mac mini"));
        assert!(item_b
            .conflict_reason
            .as_deref()
            .unwrap_or("")
            .contains("Mac mini"));

        assert_eq!(mgr.count_for_server("mac-mini"), 1);
        assert_eq!(mgr.count_for_server("company"), 1);

        // P1-7: Stopping mac-mini releases base_port immediately so re-forwarding gets exact port
        mgr.stop_server("mac-mini").unwrap();
        assert_eq!(mgr.count_for_server("mac-mini"), 0);
        assert_eq!(mgr.count_for_server("company"), 1);

        let item_a_rebound = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                base_port,
                Some(base_port),
                None,
                ForwardStart::Once,
                resolver,
                empty_reserved(),
            )
            .unwrap();
        assert_eq!(item_a_rebound.local_port, base_port);
        assert!(item_a_rebound.reassigned_from.is_none());

        mgr.stop_all();
    }

    #[test]
    fn avoids_reserved_ports_like_daemon_and_proxy_range() {
        let rt = test_runtime();
        let mgr = test_manager(rt);
        let item = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                3721,
                Some(3721),
                None,
                ForwardStart::Once,
                dummy_resolver("http://127.0.0.1:1".into()),
                empty_reserved(),
            )
            .unwrap();
        assert_ne!(item.local_port, 3721);
        assert_eq!(item.reassigned_from, Some(3721));
        assert!(item
            .conflict_reason
            .as_deref()
            .unwrap_or("")
            .contains(tr("保留端口", "Muho reserves port")));
        mgr.stop_all();
    }

    #[test]
    fn relays_raw_tcp_and_preserves_half_close_over_ws() {
        let rt = test_runtime();

        let ws_port = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                        ws.send(WsMessage::Text(
                            r#"{"type":"ready","resolvedHost":"127.0.0.1"}"#.into(),
                        ))
                        .await
                        .unwrap();
                        let mut collected = Vec::new();
                        while let Some(Ok(msg)) = ws.next().await {
                            match msg {
                                WsMessage::Binary(b) => collected.extend_from_slice(&b),
                                WsMessage::Text(t) if t.contains("\"eof\"") => {
                                    let mut reply = b"PONG:".to_vec();
                                    reply.extend_from_slice(&collected);
                                    ws.send(WsMessage::Binary(reply.into())).await.unwrap();
                                    ws.send(WsMessage::Text(r#"{"type":"eof"}"#.into()))
                                        .await
                                        .unwrap();
                                    ws.send(WsMessage::Close(None)).await.unwrap();
                                    break;
                                }
                                _ => {}
                            }
                        }
                    });
                }
            });
            port
        });

        let mgr = test_manager(rt.clone());
        let resolver = dummy_resolver(format!("http://127.0.0.1:{ws_port}"));
        let item = mgr
            .start_forward(
                "local",
                "Local",
                "gpu",
                5173,
                None,
                Some("Vite".into()),
                ForwardStart::Save,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();

        let check_relay = |port: u16| {
            let received = rt.block_on(async {
                let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                client.write_all(b"hello-rust-relay").await.unwrap();
                client.shutdown().await.unwrap(); // half-close write side!
                let mut out = Vec::new();
                client.read_to_end(&mut out).await.unwrap();
                String::from_utf8(out).unwrap()
            });
            assert_eq!(received, "PONG:hello-rust-relay");
        };
        check_relay(item.local_port);
        mgr.stop_all();

        let cfg = load_servers_config_strict(&mgr.home).unwrap();
        let restarted = PortForwardManager::new(rt.clone(), &mgr.home);
        restarted.restore(&cfg, resolver, empty_reserved()).unwrap();
        check_relay(restarted.list()[0].local_port);
        restarted.stop_all();
        std::fs::remove_dir_all(&mgr.home).unwrap();
    }

    #[test]
    fn releases_active_connections_when_ws_closes_4020_even_if_local_tcp_stays_open() {
        let rt = test_runtime();
        let ws_port = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                        let _ = ws
                            .send(WsMessage::Close(Some(CloseFrame {
                                code: CloseCode::Library(4020),
                                reason: "connection_refused".into(),
                            })))
                            .await;
                    });
                }
            });
            port
        });

        let mgr = test_manager(rt.clone());
        let item = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                5173,
                None,
                None,
                ForwardStart::Once,
                dummy_resolver(format!("http://127.0.0.1:{ws_port}")),
                empty_reserved(),
            )
            .unwrap();

        // Keep local TCP socket open without sending FIN (P0-3 regression test!)
        let _idle_client = rt.block_on(async {
            let s = TcpStream::connect(("127.0.0.1", item.local_port))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
            s
        });

        let latest = mgr.list();
        assert_eq!(latest.len(), 1);
        assert_eq!(latest[0].status, "waiting");
        assert_eq!(latest[0].active_connections, 0);
        mgr.stop_all();
    }

    #[test]
    fn marks_all_forwards_for_server_auth_error_on_4001() {
        let rt = test_runtime();
        let ws_port = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                        let _ = ws
                            .send(WsMessage::Close(Some(CloseFrame {
                                code: CloseCode::Library(4001),
                                reason: "token_revoked".into(),
                            })))
                            .await;
                    });
                }
            });
            port
        });

        let mgr = test_manager(rt.clone());
        let resolver = dummy_resolver(format!("http://127.0.0.1:{ws_port}"));
        let f1 = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                5173,
                None,
                None,
                ForwardStart::Once,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();
        let _f2 = mgr
            .start_forward(
                "mac-mini",
                "Mac mini",
                "local",
                8000,
                None,
                None,
                ForwardStart::Once,
                resolver.clone(),
                empty_reserved(),
            )
            .unwrap();
        let _other = mgr
            .start_forward(
                "company",
                "Company",
                "local",
                9000,
                None,
                None,
                ForwardStart::Once,
                resolver,
                empty_reserved(),
            )
            .unwrap();

        rt.block_on(async {
            let _s = TcpStream::connect(("127.0.0.1", f1.local_port))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        });

        let items = mgr.list();
        for it in &items {
            if it.server_id == "mac-mini" {
                assert_eq!(it.status, "auth_error");
                assert_eq!(it.active_connections, 0);
            } else {
                assert_eq!(it.status, "active");
            }
        }
        mgr.stop_all();
    }
}
