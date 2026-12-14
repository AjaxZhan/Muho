use crate::frb_generated::StreamSink;
use muho_client_core::stream::{MissionEventStream, TerminalAttachOptions, TerminalHandle};
use muho_client_core::{
    generate_ed25519_keypair, pair_direct, pair_via_ssh, parse_pairing_uri, ConnectionState,
    CreateMissionRequest, CreateNodeAgent, CreateNodeHc, CreateNodeRequest, CreateNodeWorkspace,
    DiagLog, MuhoClient, MuhoClientError, NodeAgentConfig, SendNodeMessageRequest, SshAuthMethod,
    TerminalSession, TerminalWsEvent, TransportConfig,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use tokio::sync::{mpsc, RwLock};

// ---------------------------------------------------------------------------
// Global Session Registry (active MuhoClient + active PTY & Mission streams)
// ---------------------------------------------------------------------------

struct ActiveClientEntry {
    epoch: u64,
    server_id: String,
    client: MuhoClient,
}

struct SessionRegistry {
    diag: DiagLog,
    active_epoch: AtomicU64,
    next_gen: AtomicU64,
    active: RwLock<Option<ActiveClientEntry>>,
    terminals: RwLock<HashMap<String, (u64, TerminalHandle)>>,
    mission_stops: RwLock<HashMap<String, (u64, mpsc::Sender<()>)>>,
}

fn registry() -> &'static SessionRegistry {
    static REG: OnceLock<SessionRegistry> = OnceLock::new();
    REG.get_or_init(|| SessionRegistry {
        diag: DiagLog::default(),
        active_epoch: AtomicU64::new(0),
        next_gen: AtomicU64::new(0),
        active: RwLock::new(None),
        terminals: RwLock::new(HashMap::new()),
        mission_stops: RwLock::new(HashMap::new()),
    })
}

async fn require_active_client_with_epoch() -> Result<(MuhoClient, u64), String> {
    let guard = registry().active.read().await;
    guard
        .as_ref()
        .map(|e| (e.client.clone(), e.epoch))
        .ok_or_else(|| "尚未连接任何 Muho Server".to_string())
}

async fn require_active_client() -> Result<MuhoClient, String> {
    require_active_client_with_epoch().await.map(|(c, _)| c)
}

fn remove_if_gen_matches<V>(map: &mut HashMap<String, (u64, V)>, key: &str, gen_id: u64) -> Option<V> {
    if map.get(key).map(|(g, _)| *g) == Some(gen_id) {
        map.remove(key).map(|(_, v)| v)
    } else {
        None
    }
}

fn format_err(e: MuhoClientError) -> String {
    match e {
        MuhoClientError::TokenRevoked | MuhoClientError::Unauthorized(_) => {
            format!("AUTH_REVOKED:{e}")
        }
        MuhoClientError::SshAuthFailed(_) => format!("SSH_AUTH_FAILED:{e}"),
        other => other.to_string(),
    }
}

fn conn_state_str(s: &ConnectionState) -> String {
    match s {
        ConnectionState::Disconnected => "disconnected".to_string(),
        ConnectionState::Connecting => "connecting".to_string(),
        ConnectionState::Connected => "connected".to_string(),
        ConnectionState::Reconnecting { .. } => "reconnecting".to_string(),
        ConnectionState::AuthRevoked => "auth_revoked".to_string(),
    }
}

// ---------------------------------------------------------------------------
// FRB v2 Flat DTOs
// ---------------------------------------------------------------------------

pub struct SshKeypairDto {
    pub private_pem: String,
    pub public_key: String,
}

pub struct PairingPreviewDto {
    pub url: String,
    pub server_id: String,
    pub display_name: Option<String>,
    pub tls_sha256: Option<String>,
}

pub struct PairOutcomeDto {
    pub token_id: String,
    pub client_token: String,
    pub server_id: Option<String>,
    pub machine_id: Option<String>,
    pub display_name: Option<String>,
    pub url: Option<String>,
    pub tls_sha256: Option<String>,
    pub host_key_sha256: Option<String>,
}

pub struct HostKeyPromptDto {
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint_sha256: String,
    pub expected_sha256: Option<String>,
}

pub enum SshPairOutcomeDto {
    Paired(PairOutcomeDto),
    HostKeyUntrusted(HostKeyPromptDto),
}

pub struct SshPairArgs {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub remote_port: u16,
    pub auth_kind: String, // "key" | "password"
    pub private_pem: Option<String>,
    pub passphrase: Option<String>,
    pub password: Option<String>,
    pub host_key_sha256: Option<String>,
    pub client_name: String,
    pub client_machine_id: String,
}

pub struct SshConnectArgs {
    pub server_id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub remote_port: u16,
    pub auth_kind: String, // "key" | "password"
    pub private_pem: Option<String>,
    pub passphrase: Option<String>,
    pub password: Option<String>,
    pub host_key_sha256: Option<String>,
    pub bearer_token: String,
}

pub enum ServerConnectOutcomeDto {
    Connected {
        server_id: String,
        display_name: Option<String>,
        version: Option<String>,
        hc_connected: bool,
    },
    HostKeyUntrusted(HostKeyPromptDto),
    AuthRevoked {
        message: String,
    },
}

pub struct HealthDto {
    pub ok: bool,
    pub hc_connected: bool,
    pub version: Option<String>,
    pub server_display_name: Option<String>,
}

pub struct MachineDto {
    pub name: String,
    pub is_hub: bool,
    pub state: String,
    pub host: Option<String>,
    pub platform: Option<String>,
    pub hc_version: Option<String>,
    pub why: Option<String>,
    pub home_dir: Option<String>,
    pub installed_harnesses: Vec<String>,
    pub active_node_count: u32,
    pub total_node_count: u32,
}

pub struct MachineListDto {
    pub machines: Vec<MachineDto>,
    pub server_display_name: Option<String>,
}

pub struct GpuDto {
    pub name: String,
    pub utilization_percent: Option<f64>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub temperature_c: Option<f64>,
}

pub struct TelemetryDto {
    pub machine: String,
    pub online: bool,
    pub error: Option<String>,
    pub hostname: Option<String>,
    pub os_name: Option<String>,
    pub cpu_model: Option<String>,
    pub cpu_cores: Option<u32>,
    pub cpu_usage_percent: Option<f64>,
    pub mem_used_bytes: Option<u64>,
    pub mem_total_bytes: Option<u64>,
    pub mem_usage_percent: Option<f64>,
    pub gpus: Vec<GpuDto>,
}

pub struct NodeDto {
    pub id: String,
    pub display_name: String,
    pub mission_id: String,
    pub parent: Option<String>,
    pub description: String,
    pub machine: String,
    pub space: String,
    pub tag: String,
    pub address: Option<String>,
    pub workspace_path: String,
    pub effective_path: String,
    pub is_pure_terminal: bool,
    pub agent_client: Option<String>,
    pub agent_role: Option<String>,
    pub agent_model: Option<String>,
    pub running_app: Option<String>,
    pub agent_lost: bool,
    pub reconcile_state: String,
    pub hc_status: Option<String>,
    pub hc_live: bool,
    pub queued_messages: u32,
}

pub struct MissionDto {
    pub id: String,
    pub name: String,
    pub status: String,
    pub background: String,
    pub nodes: Vec<NodeDto>,
}

pub struct DirEntryDto {
    pub name: String,
    pub path: String,
    pub accessible: bool,
}

pub struct DirListingDto {
    pub machine: String,
    pub path: String,
    pub parent: Option<String>,
    pub home: Option<String>,
    pub dirs: Vec<DirEntryDto>,
}

pub struct ModelOptionDto {
    pub id: String,
    pub client: String,
    pub model_name: String,
    pub effort: Option<String>,
}

pub struct CreateNodeOptionsDto {
    pub harnesses: Vec<String>,
    pub models: Vec<ModelOptionDto>,
    pub default_client: String,
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
}

pub struct CreateNodeArgs {
    pub mission_id: String,
    pub id: String,
    pub name: Option<String>,
    pub description: String,
    pub parent: Option<String>,
    pub machine: String,
    pub workspace_path: String,
    pub use_git_worktree: bool,
    pub is_pure_terminal: bool,
    pub agent_client: Option<String>,
    pub agent_role: Option<String>,
    pub agent_model: Option<String>,
    pub agent_effort: Option<String>,
    pub startup_cmd: Option<String>,
    pub initial_prompt: Option<String>,
}

pub struct CreateNodeResultDto {
    pub node_id: String,
    pub spawn_ok: bool,
    pub reconcile_state: Option<String>,
    pub message_id: Option<String>,
    pub send_status: Option<String>,
    pub send_error: Option<String>,
}

pub struct SendReceiptDto {
    pub message_id: String,
    pub status: String,
    pub delivery_mode: Option<String>,
}

pub enum TerminalEventDto {
    Attached {
        terminal: String,
        observe: bool,
        cols: u16,
        rows: u16,
    },
    Output {
        data: Vec<u8>,
    },
    Mode {
        observe: bool,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Closed {
        reason: String,
    },
    Error {
        message: String,
    },
    AuthRevoked,
}

pub struct MissionEventDto {
    pub event_type: String,
    pub node_id: Option<String>,
    pub auth_revoked: bool,
    pub closed_reason: Option<String>,
}

// ---------------------------------------------------------------------------
// Conversion Helpers
// ---------------------------------------------------------------------------

fn build_ssh_auth(
    auth_kind: &str,
    private_pem: Option<String>,
    passphrase: Option<String>,
    password: Option<String>,
) -> Result<SshAuthMethod, String> {
    match auth_kind {
        "key" => {
            let pem = private_pem
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "SSH 私钥不能为空".to_string())?;
            Ok(SshAuthMethod::PrivateKeyPem {
                pem,
                passphrase: passphrase.filter(|s| !s.is_empty()),
            })
        }
        "password" => {
            let pw = password
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "SSH 密码不能为空".to_string())?;
            Ok(SshAuthMethod::Password { password: pw })
        }
        other => Err(format!("不支持的 SSH 认证方式: {other}")),
    }
}

fn map_mission(m: muho_client_core::MissionSnapshot) -> MissionDto {
    let nodes = m
        .nodes
        .into_iter()
        .map(|n| {
            let display_name = n.display_name().to_string();
            let effective_path = n
                .workspace
                .effective_path
                .clone()
                .unwrap_or_else(|| n.workspace.path.clone());
            let is_pure_terminal = n.is_pure_terminal();
            NodeDto {
                id: n.id,
                display_name,
                mission_id: n.mission_id,
                parent: n.parent,
                description: n.description,
                machine: n.hc.machine,
                space: n.hc.space,
                tag: n.hc.tag,
                address: n.hc.address,
                workspace_path: n.workspace.path,
                effective_path,
                is_pure_terminal,
                agent_client: n.agent.as_ref().map(|a| a.client.clone()),
                agent_role: n.agent.as_ref().map(|a| a.role.clone()),
                agent_model: n
                    .agent
                    .as_ref()
                    .and_then(|a| a.config.as_ref())
                    .and_then(|c| c.model.clone()),
                running_app: n.running_app,
                agent_lost: n.agent_lost,
                reconcile_state: n.reconcile_state,
                hc_status: n.hc_status,
                hc_live: n.hc_live,
                queued_messages: n.queued_messages,
            }
        })
        .collect();
    MissionDto {
        id: m.mission.id,
        name: m.mission.name,
        status: m.mission.status,
        background: m.mission.background,
        nodes,
    }
}

// ---------------------------------------------------------------------------
// Public FRB v2 API Functions
// ---------------------------------------------------------------------------

#[flutter_rust_bridge::frb(init)]
pub fn init_app() {
    flutter_rust_bridge::setup_default_user_utils();
}

pub fn generate_ssh_keypair(comment: String) -> Result<SshKeypairDto, String> {
    let (private_pem, public_key) = generate_ed25519_keypair(&comment).map_err(format_err)?;
    Ok(SshKeypairDto {
        private_pem,
        public_key,
    })
}

pub fn parse_pairing_code(uri: String) -> Result<PairingPreviewDto, String> {
    let p = parse_pairing_uri(&uri).map_err(format_err)?;
    Ok(PairingPreviewDto {
        url: p.url,
        server_id: p.server_id,
        display_name: p.display_name,
        tls_sha256: p.tls_sha256,
    })
}

pub async fn pair_direct_server(
    pairing_uri: String,
    client_name: String,
    client_machine_id: String,
) -> Result<PairOutcomeDto, String> {
    let (payload, res) = pair_direct(
        &pairing_uri,
        &client_name,
        &client_machine_id,
        registry().diag.clone(),
    )
    .await
    .map_err(format_err)?;
    Ok(PairOutcomeDto {
        token_id: res.token_id,
        client_token: res.client_token,
        server_id: res
            .identity
            .as_ref()
            .map(|i| i.server_id.clone())
            .or(Some(payload.server_id)),
        machine_id: res.identity.as_ref().map(|i| i.machine_id.clone()),
        display_name: res
            .identity
            .as_ref()
            .map(|i| i.display_name.clone())
            .or(payload.display_name),
        url: Some(payload.url),
        tls_sha256: payload.tls_sha256,
        host_key_sha256: None,
    })
}

pub async fn pair_ssh_server(args: SshPairArgs) -> Result<SshPairOutcomeDto, String> {
    let auth = build_ssh_auth(
        &args.auth_kind,
        args.private_pem,
        args.passphrase,
        args.password,
    )?;
    match pair_via_ssh(
        &args.host,
        args.port,
        &args.username,
        args.remote_port,
        auth,
        args.host_key_sha256,
        &args.client_name,
        &args.client_machine_id,
        registry().diag.clone(),
    )
    .await
    {
        Ok(res) => Ok(SshPairOutcomeDto::Paired(PairOutcomeDto {
            token_id: res.token_id,
            client_token: res.client_token,
            server_id: res.identity.as_ref().map(|i| i.server_id.clone()),
            machine_id: res.identity.as_ref().map(|i| i.machine_id.clone()),
            display_name: res.identity.as_ref().map(|i| i.display_name.clone()),
            url: None,
            tls_sha256: None,
            host_key_sha256: res.host_key_sha256,
        })),
        Err(MuhoClientError::HostKeyUntrusted {
            host,
            port,
            key_type,
            fingerprint_sha256,
            expected_sha256,
        }) => Ok(SshPairOutcomeDto::HostKeyUntrusted(HostKeyPromptDto {
            host,
            port,
            key_type,
            fingerprint_sha256,
            expected_sha256,
        })),
        Err(other) => Err(format_err(other)),
    }
}

async fn teardown_all_active_sessions() -> u64 {
    let new_epoch = registry().active_epoch.fetch_add(1, Ordering::SeqCst) + 1;
    let old_terms: Vec<TerminalHandle> = {
        let mut g = registry().terminals.write().await;
        g.drain().map(|(_, (_, h))| h).collect()
    };
    for h in old_terms {
        h.close().await;
    }
    let old_stops: Vec<mpsc::Sender<()>> = {
        let mut g = registry().mission_stops.write().await;
        g.drain().map(|(_, (_, tx))| tx).collect()
    };
    for tx in old_stops {
        let _ = tx.send(()).await;
    }
    let old_client = {
        let mut g = registry().active.write().await;
        g.take()
    };
    if let Some(entry) = old_client {
        entry.client.disconnect().await;
    }
    new_epoch
}

pub async fn connect_direct_server(
    server_id: String,
    url: String,
    tls_sha256: Option<String>,
    bearer_token: String,
) -> Result<ServerConnectOutcomeDto, String> {
    let connect_epoch = teardown_all_active_sessions().await;
    let client = MuhoClient::from_config(
        TransportConfig::Direct { url, tls_sha256 },
        bearer_token,
        registry().diag.clone(),
    )
    .map_err(format_err)?;

    match client.health().await {
        Ok(h) => {
            let display_name = h.server_identity.as_ref().map(|i| i.display_name.clone());
            {
                let mut g = registry().active.write().await;
                if registry().active_epoch.load(Ordering::SeqCst) != connect_epoch {
                    drop(g);
                    client.disconnect().await;
                    return Err("CANCELLED:server_switched".to_string());
                }
                *g = Some(ActiveClientEntry {
                    epoch: connect_epoch,
                    server_id: server_id.clone(),
                    client,
                });
            }
            Ok(ServerConnectOutcomeDto::Connected {
                server_id,
                display_name,
                version: h.version,
                hc_connected: h.hc_connected,
            })
        }
        Err(e) if e.is_auth_revoked() => {
            client.disconnect().await;
            Ok(ServerConnectOutcomeDto::AuthRevoked {
                message: e.to_string(),
            })
        }
        Err(e) => {
            client.disconnect().await;
            Err(format_err(e))
        }
    }
}

pub async fn connect_ssh_server(args: SshConnectArgs) -> Result<ServerConnectOutcomeDto, String> {
    let connect_epoch = teardown_all_active_sessions().await;
    let auth = build_ssh_auth(
        &args.auth_kind,
        args.private_pem,
        args.passphrase,
        args.password,
    )?;
    let client = MuhoClient::from_config(
        TransportConfig::SshTunnel {
            host: args.host,
            port: args.port,
            username: args.username,
            remote_port: args.remote_port,
            auth,
            host_key_sha256: args.host_key_sha256,
        },
        args.bearer_token,
        registry().diag.clone(),
    )
    .map_err(format_err)?;

    match client.health().await {
        Ok(h) => {
            let display_name = h.server_identity.as_ref().map(|i| i.display_name.clone());
            {
                let mut g = registry().active.write().await;
                if registry().active_epoch.load(Ordering::SeqCst) != connect_epoch {
                    drop(g);
                    client.disconnect().await;
                    return Err("CANCELLED:server_switched".to_string());
                }
                *g = Some(ActiveClientEntry {
                    epoch: connect_epoch,
                    server_id: args.server_id.clone(),
                    client,
                });
            }
            Ok(ServerConnectOutcomeDto::Connected {
                server_id: args.server_id,
                display_name,
                version: h.version,
                hc_connected: h.hc_connected,
            })
        }
        Err(MuhoClientError::HostKeyUntrusted {
            host,
            port,
            key_type,
            fingerprint_sha256,
            expected_sha256,
        }) => {
            client.disconnect().await;
            Ok(ServerConnectOutcomeDto::HostKeyUntrusted(HostKeyPromptDto {
                host,
                port,
                key_type,
                fingerprint_sha256,
                expected_sha256,
            }))
        }
        Err(e) if e.is_auth_revoked() => {
            client.disconnect().await;
            Ok(ServerConnectOutcomeDto::AuthRevoked {
                message: e.to_string(),
            })
        }
        Err(e) => {
            client.disconnect().await;
            Err(format_err(e))
        }
    }
}

pub async fn disconnect_active_server() {
    let _ = teardown_all_active_sessions().await;
}

pub async fn poke_active_reconnect() -> Result<String, String> {
    let client = require_active_client().await?;
    client.poke_reconnect().await.map_err(format_err)?;
    Ok(conn_state_str(&client.connection_state()))
}

pub async fn get_connection_state() -> String {
    let guard = registry().active.read().await;
    match guard.as_ref() {
        Some(e) => conn_state_str(&e.client.connection_state()),
        None => "disconnected".to_string(),
    }
}

pub async fn get_active_server_id() -> Option<String> {
    let guard = registry().active.read().await;
    guard.as_ref().map(|e| e.server_id.clone())
}

pub fn export_diag_logs() -> String {
    registry().diag.export_text()
}

pub fn clear_diag_logs() {
    registry().diag.clear();
}

// ---------------------------------------------------------------------------
// Domain APIs (Machines, Missions, Nodes, Tasks, Terminal)
// ---------------------------------------------------------------------------

pub async fn fetch_health() -> Result<HealthDto, String> {
    let client = require_active_client().await?;
    let h = client.health().await.map_err(format_err)?;
    Ok(HealthDto {
        ok: h.ok,
        hc_connected: h.hc_connected,
        version: h.version,
        server_display_name: h.server_identity.map(|i| i.display_name),
    })
}

pub async fn fetch_machines(refresh: bool) -> Result<MachineListDto, String> {
    let client = require_active_client().await?;
    let res = client.list_machines(refresh).await.map_err(format_err)?;
    let machines = res
        .machines
        .into_iter()
        .map(|m| MachineDto {
            name: m.name,
            is_hub: m.is_hub,
            state: m.state,
            host: m.host.or(m.target),
            platform: m.platform,
            hc_version: m.hc_version,
            why: m.why,
            home_dir: m.home_dir,
            installed_harnesses: m.installed_harnesses,
            active_node_count: m.active_node_count,
            total_node_count: m.total_node_count,
        })
        .collect();
    Ok(MachineListDto {
        machines,
        server_display_name: res.server_display_name,
    })
}

pub async fn reconnect_machine(name: String) -> Result<(), String> {
    let client = require_active_client().await?;
    let _ = client.connect_machine(&name).await.map_err(format_err)?;
    Ok(())
}

pub async fn fetch_machine_telemetry(name: String) -> Result<TelemetryDto, String> {
    let client = require_active_client().await?;
    let t = client.machine_telemetry(&name).await.map_err(format_err)?;
    Ok(TelemetryDto {
        machine: t.machine,
        online: t.online,
        error: t.error,
        hostname: t.system.hostname,
        os_name: t.system.os_name,
        cpu_model: t.cpu.model,
        cpu_cores: t.cpu.cores_logical,
        cpu_usage_percent: t.cpu.usage_percent,
        mem_used_bytes: t.memory.used_bytes,
        mem_total_bytes: t.memory.total_bytes,
        mem_usage_percent: t.memory.usage_percent,
        gpus: t
            .gpus
            .into_iter()
            .map(|g| GpuDto {
                name: g.name,
                utilization_percent: g.utilization_percent,
                memory_used_bytes: g.memory_used_bytes,
                memory_total_bytes: g.memory_total_bytes,
                temperature_c: g.temperature_c,
            })
            .collect(),
    })
}

pub async fn fetch_missions() -> Result<Vec<MissionDto>, String> {
    let client = require_active_client().await?;
    let list = client.list_missions().await.map_err(format_err)?;
    Ok(list.into_iter().map(map_mission).collect())
}

pub async fn fetch_mission(mission_id: String) -> Result<MissionDto, String> {
    let client = require_active_client().await?;
    let m = client.get_mission(&mission_id).await.map_err(format_err)?;
    Ok(map_mission(m))
}

pub async fn create_mission(
    id: String,
    name: String,
    background: String,
) -> Result<MissionDto, String> {
    let client = require_active_client().await?;
    let m = client
        .create_mission(&CreateMissionRequest {
            id,
            name,
            background,
        })
        .await
        .map_err(format_err)?;
    Ok(map_mission(m))
}

pub async fn reconcile_mission(mission_id: String) -> Result<(), String> {
    let client = require_active_client().await?;
    let _ = client
        .reconcile_mission(&mission_id, false)
        .await
        .map_err(format_err)?;
    Ok(())
}

fn resolve_create_node_options(
    harnesses_res: Result<Vec<muho_client_core::HarnessInfo>, MuhoClientError>,
    models_res: Result<Vec<muho_client_core::ModelProfile>, MuhoClientError>,
    defaults_res: Result<muho_client_core::DispatcherDefaults, MuhoClientError>,
) -> Result<CreateNodeOptionsDto, String> {
    if let Err(e) = &harnesses_res {
        if e.is_auth_revoked() {
            return Err(format_err(harnesses_res.unwrap_err()));
        }
    }
    if let Err(e) = &models_res {
        if e.is_auth_revoked() {
            return Err(format_err(models_res.unwrap_err()));
        }
    }
    if let Err(e) = &defaults_res {
        if e.is_auth_revoked() {
            return Err(format_err(defaults_res.unwrap_err()));
        }
    }
    let (harnesses_res, models_res, defaults_res) = match (harnesses_res, models_res, defaults_res) {
        (Err(e), Err(_), Err(_)) => return Err(format_err(e)),
        other => other,
    };

    let harnesses = harnesses_res
        .unwrap_or_default()
        .into_iter()
        .map(|h| h.client)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let models = models_res
        .unwrap_or_default()
        .into_iter()
        .map(|m| ModelOptionDto {
            id: m.id,
            client: m.client,
            model_name: m.model_name,
            effort: m.effort,
        })
        .collect();
    let defaults = defaults_res.unwrap_or_default();
    let default_client = if defaults.client.is_empty() {
        harnesses
            .first()
            .cloned()
            .unwrap_or_else(|| "codex".to_string())
    } else {
        defaults.client
    };
    Ok(CreateNodeOptionsDto {
        harnesses: if harnesses.is_empty() {
            vec![
                "codex".to_string(),
                "claude".to_string(),
                "agy".to_string(),
            ]
        } else {
            harnesses
        },
        models,
        default_client,
        default_model: defaults.model,
        default_effort: defaults.effort,
    })
}

pub async fn fetch_create_node_options() -> Result<CreateNodeOptionsDto, String> {
    let client = require_active_client().await?;
    let (harnesses_res, models_res, defaults_res) = tokio::join!(
        client.list_harnesses(),
        client.list_models(),
        client.get_dispatch_defaults()
    );
    resolve_create_node_options(harnesses_res, models_res, defaults_res)
}

pub async fn fetch_remote_dirs(
    machine: String,
    path: Option<String>,
) -> Result<DirListingDto, String> {
    let client = require_active_client().await?;
    let listing = client
        .list_dirs(&machine, path.as_deref())
        .await
        .map_err(format_err)?;
    Ok(DirListingDto {
        machine: listing.machine,
        path: listing.path,
        parent: listing.parent,
        home: listing.home,
        dirs: listing
            .dirs
            .into_iter()
            .map(|d| DirEntryDto {
                name: d.name,
                path: d.path,
                accessible: d.accessible.unwrap_or(true),
            })
            .collect(),
    })
}

pub async fn create_node_and_send(args: CreateNodeArgs) -> Result<CreateNodeResultDto, String> {
    let client = require_active_client().await?;
    let agent = if args.is_pure_terminal {
        None
    } else {
        let model = args.agent_model.filter(|s| !s.trim().is_empty());
        let effort = args.agent_effort.filter(|s| !s.trim().is_empty());
        let config = if model.is_some() || effort.is_some() {
            Some(NodeAgentConfig { model, effort })
        } else {
            None
        };
        Some(CreateNodeAgent {
            client: args
                .agent_client
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "codex".to_string()),
            role: args
                .agent_role
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "developer".to_string()),
            config,
        })
    };

    let req = CreateNodeRequest {
        id: args.id.clone(),
        name: args.name.filter(|s| !s.trim().is_empty()),
        description: args.description,
        parent: args.parent.filter(|s| !s.trim().is_empty()),
        hc: CreateNodeHc {
            machine: if args.machine.trim().is_empty() {
                "local".to_string()
            } else {
                args.machine
            },
            space: args.mission_id.clone(),
            tag: args.id.clone(),
        },
        workspace: CreateNodeWorkspace {
            path: args.workspace_path,
            isolation: if args.use_git_worktree {
                "git-worktree".to_string()
            } else {
                "none".to_string()
            },
        },
        agent,
        cmd: args.startup_cmd.filter(|s| !s.trim().is_empty()),
    };

    let res = client
        .create_node_and_optionally_send(&args.mission_id, &req, args.initial_prompt.as_deref())
        .await
        .map_err(format_err)?;

    Ok(CreateNodeResultDto {
        node_id: res.node_id,
        spawn_ok: res.spawn_ok,
        reconcile_state: res.reconcile_state,
        message_id: res.send_receipt.as_ref().map(|r| r.message_id.clone()),
        send_status: res.send_receipt.as_ref().map(|r| r.status.clone()),
        send_error: res.send_error,
    })
}

pub async fn delete_node(
    mission_id: String,
    node_id: String,
    kill_terminal: bool,
) -> Result<(), String> {
    let client = require_active_client().await?;
    let _ = client
        .delete_node(&mission_id, &node_id, kill_terminal)
        .await
        .map_err(format_err)?;
    Ok(())
}

pub async fn resume_node(mission_id: String, node_id: String) -> Result<(), String> {
    let client = require_active_client().await?;
    let _ = client
        .resume_node(&mission_id, &node_id)
        .await
        .map_err(format_err)?;
    Ok(())
}

pub async fn ensure_node_alive(mission_id: String, node_id: String) -> Result<(), String> {
    let client = require_active_client().await?;
    let _ = client
        .ensure_node_alive(&mission_id, &node_id)
        .await
        .map_err(format_err)?;
    Ok(())
}

pub async fn send_node_task(
    mission_id: String,
    node_id: String,
    content: String,
    urgent: bool,
) -> Result<SendReceiptDto, String> {
    let client = require_active_client().await?;
    let receipt = client
        .send_node_message(
            &mission_id,
            &node_id,
            &SendNodeMessageRequest {
                content,
                from: "user:mobile".to_string(),
                urgent,
                expects_reply: false,
                kind: Some(if urgent {
                    "steer".to_string()
                } else {
                    "task".to_string()
                }),
            },
        )
        .await
        .map_err(format_err)?;
    Ok(SendReceiptDto {
        message_id: receipt.message_id,
        status: receipt.status,
        delivery_mode: receipt.delivery_mode,
    })
}

pub async fn exec_terminal_command(
    mission_id: String,
    node_id: String,
    command: String,
) -> Result<String, String> {
    let client = require_active_client().await?;
    let res = client
        .terminal_exec(&mission_id, &node_id, &command)
        .await
        .map_err(format_err)?;
    Ok(res.preview.unwrap_or_default())
}

pub async fn read_terminal_snapshot(
    mission_id: String,
    node_id: String,
    lines: u32,
) -> Result<String, String> {
    let client = require_active_client().await?;
    let res = client
        .terminal_read(&mission_id, &node_id, lines)
        .await
        .map_err(format_err)?;
    Ok(res.text)
}

// ---------------------------------------------------------------------------
// Real-Time WebSocket Streams (PTY Terminal & Mission Events)
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub async fn attach_terminal(
    sink: StreamSink<TerminalEventDto>,
    session_id: String,
    mission_id: String,
    node_id: String,
    cols: u16,
    rows: u16,
    observe: bool,
    window_id: String,
) -> Result<(), String> {
    let (client, client_epoch) = require_active_client_with_epoch().await?;
    // Close any pre-existing session with the same id
    if let Some((_, prev)) = registry().terminals.write().await.remove(&session_id) {
        prev.close().await;
    }

    let session = TerminalSession::connect(
        &client,
        TerminalAttachOptions {
            mission_id,
            node_id,
            cols,
            rows,
            history: 500,
            observe,
            window_id,
        },
    )
    .await
    .map_err(format_err)?;

    let (handle, mut rx) = session.split();
    let gen_id = registry().next_gen.fetch_add(1, Ordering::Relaxed) + 1;
    let displaced = {
        let mut g = registry().terminals.write().await;
        if registry().active_epoch.load(Ordering::SeqCst) != client_epoch {
            drop(g);
            handle.close().await;
            return Err("CANCELLED:server_switched".to_string());
        }
        g.insert(session_id.clone(), (gen_id, handle.clone()))
    };
    if let Some((_, prev)) = displaced {
        prev.close().await;
    }

    tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            let dto = match ev {
                TerminalWsEvent::Attached {
                    terminal,
                    observe,
                    cols,
                    rows,
                } => TerminalEventDto::Attached {
                    terminal,
                    observe,
                    cols,
                    rows,
                },
                TerminalWsEvent::Output { data } => TerminalEventDto::Output { data },
                TerminalWsEvent::Mode { observe } => TerminalEventDto::Mode { observe },
                TerminalWsEvent::Resize { cols, rows } => TerminalEventDto::Resize { cols, rows },
                TerminalWsEvent::Closed { reason } => TerminalEventDto::Closed { reason },
                TerminalWsEvent::Error { message } => TerminalEventDto::Error { message },
                TerminalWsEvent::AuthRevoked => TerminalEventDto::AuthRevoked,
            };
            if sink.add(dto).is_err() {
                handle.close().await;
                break;
            }
        }
        let mut g = registry().terminals.write().await;
        let _ = remove_if_gen_matches(&mut g, &session_id, gen_id);
    });

    Ok(())
}

pub async fn terminal_input(session_id: String, data: String) -> Result<(), String> {
    let h = registry()
        .terminals
        .read()
        .await
        .get(&session_id)
        .map(|(_, h)| h.clone())
        .ok_or_else(|| "终端会话未连接".to_string())?;
    h.send_input(data).await.map_err(format_err)
}

pub async fn terminal_takeover(session_id: String, cols: u16, rows: u16) -> Result<(), String> {
    let h = registry()
        .terminals
        .read()
        .await
        .get(&session_id)
        .map(|(_, h)| h.clone())
        .ok_or_else(|| "终端会话未连接".to_string())?;
    h.takeover(cols, rows).await.map_err(format_err)
}

pub async fn terminal_release(session_id: String) -> Result<(), String> {
    let h = registry()
        .terminals
        .read()
        .await
        .get(&session_id)
        .map(|(_, h)| h.clone())
        .ok_or_else(|| "终端会话未连接".to_string())?;
    h.release().await.map_err(format_err)
}

pub async fn terminal_resize(session_id: String, cols: u16, rows: u16) -> Result<(), String> {
    let h = registry()
        .terminals
        .read()
        .await
        .get(&session_id)
        .map(|(_, h)| h.clone())
        .ok_or_else(|| "终端会话未连接".to_string())?;
    h.resize(cols, rows).await.map_err(format_err)
}

pub async fn terminal_close(session_id: String) -> Result<(), String> {
    if let Some((_, h)) = registry().terminals.write().await.remove(&session_id) {
        h.close().await;
    }
    Ok(())
}

pub async fn subscribe_mission_events(
    sink: StreamSink<MissionEventDto>,
    mission_id: String,
    stream_id: String,
) -> Result<(), String> {
    let (client, client_epoch) = require_active_client_with_epoch().await?;
    if let Some((_, prev)) = registry().mission_stops.write().await.remove(&stream_id) {
        let _ = prev.send(()).await;
    }

    let mut stream = MissionEventStream::connect(&client, &mission_id)
        .await
        .map_err(format_err)?;
    let (stop_tx, mut stop_rx) = mpsc::channel::<()>(1);
    let gen_id = registry().next_gen.fetch_add(1, Ordering::Relaxed) + 1;
    let displaced = {
        let mut g = registry().mission_stops.write().await;
        if registry().active_epoch.load(Ordering::SeqCst) != client_epoch {
            drop(g);
            stream.close().await;
            return Err("CANCELLED:server_switched".to_string());
        }
        g.insert(stream_id.clone(), (gen_id, stop_tx))
    };
    if let Some((_, prev)) = displaced {
        let _ = prev.send(()).await;
    }

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop_rx.recv() => {
                    stream.close().await;
                    break;
                }
                maybe_ev = stream.next_event() => {
                    match maybe_ev {
                        Some(ev) => {
                            let dto = MissionEventDto {
                                event_type: ev.event_type,
                                node_id: ev.node_id,
                                auth_revoked: ev.auth_revoked,
                                closed_reason: ev.closed_reason,
                            };
                            if sink.add(dto).is_err() {
                                stream.close().await;
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
        let mut g = registry().mission_stops.write().await;
        let _ = remove_if_gen_matches(&mut g, &stream_id, gen_id);
    });

    Ok(())
}

pub async fn unsubscribe_mission_events(stream_id: String) -> Result<(), String> {
    if let Some((_, tx)) = registry().mission_stops.write().await.remove(&stream_id) {
        let _ = tx.send(()).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gen_safe_removal_never_deletes_newer_session() {
        let mut map: HashMap<String, (u64, &str)> = HashMap::new();
        map.insert("s1".to_string(), (2, "newer"));
        // Stale task from gen 1 exits -> must NOT remove gen 2
        assert_eq!(remove_if_gen_matches(&mut map, "s1", 1), None);
        assert_eq!(map.get("s1").map(|(g, v)| (*g, *v)), Some((2, "newer")));
        // Matching gen 2 exits -> removes cleanly
        assert_eq!(remove_if_gen_matches(&mut map, "s1", 2), Some("newer"));
        assert!(map.is_empty());
    }

    #[test]
    fn resolve_create_node_options_propagates_auth_revoked() {
        let err = resolve_create_node_options(
            Ok(vec![]),
            Err(MuhoClientError::TokenRevoked),
            Ok(muho_client_core::DispatcherDefaults::default()),
        )
        .err()
        .expect("must propagate auth revoked");
        assert!(err.starts_with("AUTH_REVOKED:"), "got: {err}");
    }

    #[test]
    fn resolve_create_node_options_errors_when_all_three_fail() {
        let err = resolve_create_node_options(
            Err(MuhoClientError::Network("offline".into())),
            Err(MuhoClientError::Network("offline".into())),
            Err(MuhoClientError::Network("offline".into())),
        )
        .err()
        .expect("must fail when all 3 requests fail");
        assert!(err.contains("offline"), "got: {err}");
    }

    #[test]
    fn resolve_create_node_options_allows_partial_success() {
        let dto = resolve_create_node_options(
            Ok(vec![muho_client_core::HarnessInfo {
                client: "claude".into(),
                ..Default::default()
            }]),
            Err(MuhoClientError::Network("models endpoint busy".into())),
            Ok(muho_client_core::DispatcherDefaults {
                client: "claude".into(),
                model: Some("claude-sonnet-4".into()),
                effort: Some("high".into()),
            }),
        )
        .expect("partial success should succeed");
        assert_eq!(dto.harnesses, vec!["claude".to_string()]);
        assert_eq!(dto.default_client, "claude");
        assert_eq!(dto.default_model.as_deref(), Some("claude-sonnet-4"));
        assert_eq!(dto.default_effort.as_deref(), Some("high"));
    }

    #[tokio::test]
    async fn teardown_bumps_active_epoch_monotonically() {
        let e1 = teardown_all_active_sessions().await;
        let e2 = teardown_all_active_sessions().await;
        assert!(e2 > e1, "expected monotonic epoch bump: {e1} -> {e2}");
    }
}
