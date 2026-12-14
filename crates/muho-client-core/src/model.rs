use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;

// ---------------------------------------------------------------------------
// Server Profile, Transport & Pairing Models
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ServerIdentity {
    pub server_id: String,
    pub machine_id: String,
    pub display_name: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SshAuthMethod {
    PrivateKeyPem {
        pem: String,
        #[serde(default)]
        passphrase: Option<String>,
    },
    Password {
        password: String,
    },
}

impl fmt::Debug for SshAuthMethod {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PrivateKeyPem { passphrase, .. } => f
                .debug_struct("PrivateKeyPem")
                .field("pem", &"[REDACTED]")
                .field("has_passphrase", &passphrase.is_some())
                .finish(),
            Self::Password { .. } => f
                .debug_struct("Password")
                .field("password", &"[REDACTED]")
                .finish(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum TransportConfig {
    Direct {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tls_sha256: Option<String>,
    },
    SshTunnel {
        host: String,
        #[serde(default = "default_ssh_port")]
        port: u16,
        username: String,
        #[serde(default = "default_remote_port")]
        remote_port: u16,
        auth: SshAuthMethod,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        host_key_sha256: Option<String>,
    },
}

fn default_ssh_port() -> u16 {
    22
}

fn default_remote_port() -> u16 {
    3721
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub transport: TransportConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairingPayload {
    pub url: String,
    pub code: String,
    pub server_id: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub tls_sha256: Option<String>,
}

impl fmt::Debug for PairingPayload {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingPayload")
            .field("url", &self.url)
            .field("code", &"[REDACTED]")
            .field("server_id", &self.server_id)
            .field("display_name", &self.display_name)
            .field("tls_sha256", &self.tls_sha256)
            .finish()
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairResult {
    pub token_id: String,
    pub client_token: String,
    #[serde(default)]
    pub identity: Option<ServerIdentity>,
    #[serde(default)]
    pub host_key_sha256: Option<String>,
}

impl fmt::Debug for PairResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairResult")
            .field("token_id", &self.token_id)
            .field("client_token", &"[REDACTED]")
            .field("identity", &self.identity)
            .field("host_key_sha256", &self.host_key_sha256)
            .finish()
    }
}

// ---------------------------------------------------------------------------
// Health & System Info
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HealthInfo {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub hc_connected: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub server_identity: Option<ServerIdentity>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub arch: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub headless: Option<bool>,
    #[serde(default)]
    pub server_id: Option<String>,
    #[serde(default)]
    pub server_machine_id: Option<String>,
    #[serde(default)]
    pub server_display_name: Option<String>,
    #[serde(default)]
    pub uptime_sec: u64,
}

// ---------------------------------------------------------------------------
// Execution Machines & Telemetry
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineOverview {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_hub: bool,
    #[serde(default)]
    pub state: String, // connected | connecting | needs_login | unreachable | unknown
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub hc_version: Option<String>,
    #[serde(default)]
    pub why: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub home_dir: Option<String>,
    #[serde(default)]
    pub installed_harnesses: Vec<String>,
    #[serde(default)]
    pub active_node_count: u32,
    #[serde(default)]
    pub total_node_count: u32,
    #[serde(default)]
    pub last_probed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineListResponse {
    #[serde(default)]
    pub machines: Vec<MachineOverview>,
    #[serde(default)]
    pub server_identity: Option<ServerIdentity>,
    #[serde(default)]
    pub server_machine_id: Option<String>,
    #[serde(default)]
    pub server_display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineTelemetrySystem {
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub os_name: Option<String>,
    #[serde(default)]
    pub arch: Option<String>,
    #[serde(default)]
    pub uptime_seconds: Option<u64>,
    #[serde(default)]
    pub ip_addresses: Vec<String>,
    #[serde(default)]
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineTelemetryCpu {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cores_logical: Option<u32>,
    #[serde(default)]
    pub cores_physical: Option<u32>,
    #[serde(default)]
    pub usage_percent: Option<f64>,
    #[serde(default)]
    pub load_avg: Option<Vec<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineTelemetryMemory {
    #[serde(default)]
    pub total_bytes: Option<u64>,
    #[serde(default)]
    pub used_bytes: Option<u64>,
    #[serde(default)]
    pub available_bytes: Option<u64>,
    #[serde(default)]
    pub usage_percent: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineGpuInfo {
    #[serde(default)]
    pub index: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub vendor: String,
    #[serde(default)]
    pub utilization_percent: Option<f64>,
    #[serde(default)]
    pub memory_used_bytes: Option<u64>,
    #[serde(default)]
    pub memory_total_bytes: Option<u64>,
    #[serde(default)]
    pub temperature_c: Option<f64>,
    #[serde(default)]
    pub power_draw_w: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineDiskInfo {
    #[serde(default)]
    pub mount: String,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub used_bytes: u64,
    #[serde(default)]
    pub available_bytes: u64,
    #[serde(default)]
    pub usage_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MachineTelemetry {
    #[serde(default)]
    pub machine: String,
    #[serde(default)]
    pub collected_at: String,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub system: MachineTelemetrySystem,
    #[serde(default)]
    pub cpu: MachineTelemetryCpu,
    #[serde(default)]
    pub memory: MachineTelemetryMemory,
    #[serde(default)]
    pub gpus: Vec<MachineGpuInfo>,
    #[serde(default)]
    pub disks: Vec<MachineDiskInfo>,
    #[serde(default)]
    pub process_count: Option<u32>,
}

// ---------------------------------------------------------------------------
// Missions & Nodes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MissionMeta {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub root_path: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub background: String,
    #[serde(default)]
    pub created_at: Option<Value>,
    #[serde(default)]
    pub updated_at: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NodeHcCoord {
    #[serde(default)]
    pub machine: String,
    #[serde(default)]
    pub space: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub address: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NodeWorkspace {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub effective_path: Option<String>,
    #[serde(default)]
    pub isolation: Option<String>,
    #[serde(default)]
    pub inherit_from: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NodeAgentConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NodeAgent {
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub config: Option<NodeAgentConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NodeSnapshot {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, alias = "missionId")]
    pub mission_id: String,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub hc: NodeHcCoord,
    #[serde(default)]
    pub workspace: NodeWorkspace,
    #[serde(default)]
    pub agent: Option<NodeAgent>,
    #[serde(default)]
    pub running_app: Option<String>,
    #[serde(default)]
    pub agent_lost: bool,
    #[serde(default)]
    pub agent_lost_reason: Option<String>,
    #[serde(default)]
    pub node_role: Option<String>,
    #[serde(default)]
    pub reconcile_state: String,
    #[serde(default)]
    pub hc_status: Option<String>,
    #[serde(default)]
    pub hc_live: bool,
    #[serde(default)]
    pub queued_messages: u32,
}

impl NodeSnapshot {
    pub fn display_name(&self) -> &str {
        self.name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.id)
    }

    pub fn is_pure_terminal(&self) -> bool {
        self.agent.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MissionSnapshot {
    #[serde(default)]
    pub mission: MissionMeta,
    #[serde(default)]
    pub nodes: Vec<NodeSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MissionListResponse {
    #[serde(default)]
    pub missions: Vec<MissionSnapshot>,
}

// ---------------------------------------------------------------------------
// Creation & Messaging Payloads
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateMissionRequest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub background: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateNodeHc {
    pub machine: String,
    pub space: String,
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateNodeWorkspace {
    pub path: String,
    #[serde(default = "default_isolation")]
    pub isolation: String,
}

fn default_isolation() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateNodeAgent {
    pub client: String,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<NodeAgentConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateNodeRequest {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub parent: Option<String>,
    pub hc: CreateNodeHc,
    pub workspace: CreateNodeWorkspace,
    #[serde(default)]
    pub agent: Option<CreateNodeAgent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cmd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendNodeMessageRequest {
    pub content: String,
    #[serde(default = "default_mobile_sender")]
    pub from: String,
    #[serde(default)]
    pub urgent: bool,
    #[serde(default)]
    pub expects_reply: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>, // task | steer | notice | ...
}

fn default_mobile_sender() -> String {
    "user:mobile".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SendReceipt {
    #[serde(default)]
    pub message_id: String,
    #[serde(default)]
    pub status: String, // queued | delivered | pending
    #[serde(default)]
    pub delivery_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TerminalExecResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TerminalReadResult {
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default, alias = "content")]
    pub text: String,
    #[serde(default)]
    pub lines: Option<u32>,
    #[serde(default)]
    pub address: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateNodeAndSendResult {
    pub node_id: String,
    pub spawn_ok: bool,
    #[serde(default)]
    pub reconcile_state: Option<String>,
    #[serde(default)]
    pub send_receipt: Option<SendReceipt>,
    #[serde(default)]
    pub send_error: Option<String>,
}

// ---------------------------------------------------------------------------
// Directory Listing, Harnesses, Models & Defaults
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DirectoryEntry {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub accessible: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DirectoryListing {
    #[serde(default)]
    pub machine: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub home: Option<String>,
    #[serde(default)]
    pub dirs: Vec<DirectoryEntry>,
}

/// Matches `packages/core/src/harnesses/index.ts` `listHarnessMetadata()`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HarnessInfo {
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub launch_syntax: String,
    #[serde(default)]
    pub resume_syntax: String,
    #[serde(default)]
    pub provider_mode: String,
    #[serde(default)]
    pub capabilities: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModelEntry {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub supported_efforts: Vec<String>,
    #[serde(default)]
    pub default_effort: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HarnessModelDiscovery {
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub default_efforts: Vec<String>,
    #[serde(default)]
    pub models: Vec<DiscoveredModelEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModelProfile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub model_name: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DispatcherDefaults {
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_impls_redact_secrets() {
        let auth = SshAuthMethod::PrivateKeyPem {
            pem: "SECRET_PEM".into(),
            passphrase: Some("SECRET_PASS".into()),
        };
        let s = format!("{auth:?}");
        assert!(!s.contains("SECRET_PEM"));
        assert!(!s.contains("SECRET_PASS"));

        let pr = PairResult {
            token_id: "tok_1".into(),
            client_token: "SUPER_SECRET_TOKEN".into(),
            identity: None,
            host_key_sha256: None,
        };
        assert!(!format!("{pr:?}").contains("SUPER_SECRET_TOKEN"));

        let pp = PairingPayload {
            url: "https://mac.ts.net".into(),
            code: "SUPER_SECRET_CODE_12345".into(),
            server_id: "srv_1".into(),
            display_name: None,
            tls_sha256: None,
        };
        assert!(!format!("{pp:?}").contains("SUPER_SECRET_CODE_12345"));
    }

    #[test]
    fn node_agent_config_omits_none_fields() {
        let cfg = NodeAgentConfig {
            model: Some("gpt-5".into()),
            effort: None,
        };
        let v = serde_json::to_value(&cfg).unwrap();
        assert_eq!(v.get("model").and_then(Value::as_str), Some("gpt-5"));
        assert!(v.get("effort").is_none());
    }
}
