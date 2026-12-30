use crate::locale::{tr, tr_format};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ServerIdentity {
    pub server_id: String,
    pub machine_id: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode")]
pub enum ServerTransport {
    #[serde(rename = "ssh-tunnel")]
    SshTunnel {
        ssh_host: String,
        #[serde(default = "default_remote_port")]
        remote_port: u16,
    },
    #[serde(rename = "direct")]
    Direct {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tls_sha256: Option<String>,
    },
}

fn default_remote_port() -> u16 {
    3721
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub kind: String, // "local" | "remote"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<ServerTransport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServersConfig {
    #[serde(default = "default_version")]
    pub version: u8,
    #[serde(default = "default_active_server")]
    pub active_server: String,
    #[serde(default)]
    pub servers: Vec<ServerProfile>,
}

fn default_version() -> u8 {
    1
}

fn default_active_server() -> String {
    "local".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingPayload {
    pub url: String,
    pub code: String,
    pub server_id: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub tls_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveTunnelEntry {
    pub server_id: String,
    pub pid: u32,
    pub local_port: u16,
    pub remote_port: u16,
    pub ssh_host: String,
    pub started_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct CredentialsFile {
    #[serde(default = "default_version")]
    version: u8,
    #[serde(default)]
    credentials: HashMap<String, String>,
}

pub fn builtin_local_profile() -> ServerProfile {
    ServerProfile {
        id: "local".to_string(),
        name: "本机 (Local)".to_string(),
        kind: "local".to_string(),
        transport: None,
        credential_ref: None,
        server_id: None,
        machine_id: None,
        display_name: None,
    }
}

pub fn normalize_servers_config(mut cfg: ServersConfig) -> ServersConfig {
    cfg.version = 1;
    if !cfg.servers.iter().any(|s| s.id == "local") {
        cfg.servers.insert(0, builtin_local_profile());
    }
    if !cfg.servers.iter().any(|s| s.id == cfg.active_server) {
        cfg.active_server = "local".to_string();
    }
    cfg
}

pub fn random_hex(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

use std::sync::{Mutex, OnceLock};

fn config_io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn write_atomic_private(path: &Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| tr_format!("创建目录失败: {e}", "Could not create directory: {e}"))?;
    }
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex(6)));
    let write_res: Result<(), String> = (|| {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(|e| {
                    tr_format!(
                        "创建临时文件失败: {e}",
                        "Could not create temporary file: {e}"
                    )
                })?
        };
        #[cfg(not(unix))]
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| {
                tr_format!(
                    "创建临时文件失败: {e}",
                    "Could not create temporary file: {e}"
                )
            })?;

        file.write_all(content.as_bytes())
            .map_err(|e| tr_format!("写入文件失败: {e}", "Could not write file: {e}"))?;
        let _ = file.sync_data();
        drop(file);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600)).map_err(|e| {
                tr_format!(
                    "设置文件权限 0600 失败: {e}",
                    "Could not set file permissions to 0600: {e}"
                )
            })?;
        }
        fs::rename(&tmp, path).map_err(|e| {
            tr_format!(
                "原子替换文件失败: {e}",
                "Could not replace file atomically: {e}"
            )
        })?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    write_res
}

pub fn load_or_create_identity(muho_home: &Path) -> ServerIdentity {
    let path = muho_home.join("identity.json");
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<ServerIdentity>(&raw) {
            if !parsed.server_id.trim().is_empty() && !parsed.machine_id.trim().is_empty() {
                return parsed;
            }
        }
    }
    let host = std::env::var("HOSTNAME")
        .ok()
        .filter(|h| !h.trim().is_empty())
        .or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().trim_end_matches(".local").to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "muho-desktop".to_string());
    let fresh = ServerIdentity {
        server_id: format!("srv_{}", random_hex(12)),
        machine_id: format!("m_{}", random_hex(12)),
        display_name: host,
    };
    if let Ok(json) = serde_json::to_string_pretty(&fresh) {
        let _ = write_atomic_private(&path, &format!("{json}\n"));
    }
    fresh
}

pub fn load_servers_config(muho_home: &Path) -> ServersConfig {
    let path = muho_home.join("servers.yaml");
    let parsed = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_yaml::from_str::<ServersConfig>(&raw).ok())
        .unwrap_or(ServersConfig {
            version: 1,
            active_server: "local".to_string(),
            servers: vec![builtin_local_profile()],
        });
    normalize_servers_config(parsed)
}

/// Strict loader used before mutating `servers.yaml` so a syntax error or transient read error
/// never overwrites existing remote server profiles with defaults (LESSONS_LEARNED.md §5).
pub fn load_servers_config_strict(muho_home: &Path) -> Result<ServersConfig, String> {
    let path = muho_home.join("servers.yaml");
    if !path.exists() {
        return Ok(normalize_servers_config(ServersConfig {
            version: 1,
            active_server: "local".to_string(),
            servers: vec![builtin_local_profile()],
        }));
    }
    let raw = fs::read_to_string(&path).map_err(|e| {
        tr_format!(
            "读取 servers.yaml 失败（拒绝覆盖）: {e}",
            "Could not read servers.yaml. Write canceled: {e}"
        )
    })?;
    let parsed: ServersConfig = serde_yaml::from_str(&raw).map_err(|e| {
        tr_format!(
            "解析 servers.yaml 失败（拒绝覆盖）: {e}",
            "Could not parse servers.yaml. Write canceled: {e}"
        )
    })?;
    Ok(normalize_servers_config(parsed))
}

pub fn save_servers_config(muho_home: &Path, cfg: ServersConfig) -> Result<ServersConfig, String> {
    let _guard = config_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let normalized = normalize_servers_config(cfg);
    let yaml = serde_yaml::to_string(&normalized).map_err(|e| {
        tr_format!(
            "序列化 servers.yaml 失败: {e}",
            "Could not serialize servers.yaml: {e}"
        )
    })?;
    write_atomic_private(&muho_home.join("servers.yaml"), &yaml)?;
    Ok(normalized)
}

pub fn load_credentials(muho_home: &Path) -> HashMap<String, String> {
    let path = muho_home.join("server-credentials.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<CredentialsFile>(&raw).ok())
        .map(|f| f.credentials)
        .unwrap_or_default()
}

fn load_credentials_strict(muho_home: &Path) -> Result<HashMap<String, String>, String> {
    let path = muho_home.join("server-credentials.json");
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| tr_format!("读取凭据文件失败: {e}", "Could not read credentials: {e}"))?;
    let parsed: CredentialsFile = serde_json::from_str(&raw).map_err(|e| {
        tr_format!(
            "解析凭据文件失败（拒绝覆盖）: {e}",
            "Could not parse credentials. Write canceled: {e}"
        )
    })?;
    Ok(parsed.credentials)
}

pub fn save_credential(muho_home: &Path, key: &str, token: &str) -> Result<(), String> {
    let _guard = config_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut creds = load_credentials_strict(muho_home)?;
    creds.insert(key.to_string(), token.to_string());
    let payload = CredentialsFile {
        version: 1,
        credentials: creds,
    };
    let json = serde_json::to_string_pretty(&payload).map_err(|e| {
        tr_format!(
            "序列化凭据失败: {e}",
            "Could not serialize credentials: {e}"
        )
    })?;
    write_atomic_private(
        &muho_home.join("server-credentials.json"),
        &format!("{json}\n"),
    )
}

pub fn delete_credential(muho_home: &Path, key: &str) -> Result<(), String> {
    let _guard = config_io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut creds = load_credentials_strict(muho_home)?;
    if creds.remove(key).is_none() {
        return Ok(());
    }
    let payload = CredentialsFile {
        version: 1,
        credentials: creds,
    };
    let json = serde_json::to_string_pretty(&payload).map_err(|e| {
        tr_format!(
            "序列化凭据失败: {e}",
            "Could not serialize credentials: {e}"
        )
    })?;
    write_atomic_private(
        &muho_home.join("server-credentials.json"),
        &format!("{json}\n"),
    )
}

pub fn write_tunnels_file(muho_home: &Path, entries: &[ActiveTunnelEntry]) -> Result<(), String> {
    #[derive(Serialize)]
    struct TunnelsFile<'a> {
        version: u8,
        tunnels: &'a [ActiveTunnelEntry],
    }
    let json = serde_json::to_string_pretty(&TunnelsFile {
        version: 1,
        tunnels: entries,
    })
    .map_err(|e| {
        tr_format!(
            "序列化 tunnels.json 失败: {e}",
            "Could not serialize tunnels.json: {e}"
        )
    })?;
    write_atomic_private(&muho_home.join("tunnels.json"), &format!("{json}\n"))
}

/// Deterministic priority port in `47200..48199` per `server_id` (FNV-1a 32-bit, matching TS CLI)
/// so WebView `localStorage` remains stable across Desktop restarts (ADR-0010 D2 §1).
pub fn deterministic_proxy_port(server_id: &str) -> u16 {
    let mut hash: u32 = 2_166_136_261;
    for b in server_id.as_bytes() {
        hash ^= u32::from(*b);
        hash = hash.wrapping_mul(16_777_619);
    }
    47200 + (hash % 1000) as u16
}

pub fn parse_pairing_uri(raw: &str) -> Result<PairingPayload, String> {
    let trimmed = raw.trim();
    let encoded = trimmed
        .strip_prefix("muho-pair://")
        .ok_or_else(|| {
            tr(
                "配对串必须以 muho-pair:// 开头",
                "The pairing link must start with muho-pair://",
            )
            .to_string()
        })?
        .trim();
    let decoded = URL_SAFE_NO_PAD
        .decode(encoded)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(encoded))
        .map_err(|e| {
            tr_format!(
                "配对串 Base64URL 解码失败: {e}",
                "Could not decode the Base64URL pairing link: {e}"
            )
        })?;
    let payload: PairingPayload = serde_json::from_slice(&decoded).map_err(|e| {
        tr_format!(
            "配对串 JSON 格式无效: {e}",
            "Invalid pairing link JSON: {e}"
        )
    })?;
    if payload.code.len() < 16 || payload.server_id.trim().is_empty() {
        return Err(tr(
            "配对串缺少必要字段（code/server_id）",
            "The pairing link is missing code or server_id.",
        )
        .to_string());
    }
    let parsed = url::Url::parse(&payload.url).map_err(|e| {
        tr_format!(
            "配对串中的 Server URL 无效: {e}",
            "Invalid Server URL in the pairing link: {e}"
        )
    })?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(tr(
            "配对串中的 Server URL 必须使用 http:// 或 https://",
            "The Server URL in the pairing link must use http:// or https://",
        )
        .to_string());
    }
    if payload
        .tls_sha256
        .as_deref()
        .is_some_and(|pin| !pin.trim().is_empty())
        && parsed.scheme() != "https"
    {
        return Err(tr(
            "配对串指定了 tls_sha256 证书指纹，但 Server URL 不是 https://（拒绝降级为明文 HTTP）",
            "Pairing link specifies a tls_sha256 fingerprint, so the Server URL must use https://.",
        )
        .to_string());
    }
    Ok(payload)
}

pub fn is_valid_server_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id != "local"
        && id
            .chars()
            .next()
            .map(|c| c.is_ascii_alphanumeric())
            .unwrap_or(false)
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

#[allow(dead_code)]
pub fn server_credentials_path(muho_home: &Path) -> PathBuf {
    muho_home.join("server-credentials.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_port_is_stable_and_in_range() {
        let p1 = deterministic_proxy_port("mac-mini");
        let p2 = deterministic_proxy_port("mac-mini");
        assert_eq!(p1, p2);
        assert!((47200..48200).contains(&p1));
    }

    #[test]
    fn parses_valid_muho_pair_uri() {
        let json = r#"{"url":"https://mac.ts.net:3721","code":"0123456789abcdef01234567","server_id":"srv_123","display_name":"Mac Mini"}"#;
        let uri = format!("muho-pair://{}", URL_SAFE_NO_PAD.encode(json.as_bytes()));
        let parsed = parse_pairing_uri(&uri).expect("should parse");
        assert_eq!(parsed.server_id, "srv_123");
        assert_eq!(parsed.display_name.as_deref(), Some("Mac Mini"));
    }

    #[test]
    fn saves_and_loads_servers_yaml_with_builtin_local() {
        let dir = std::env::temp_dir().join(format!("muho-rust-srv-{}", random_hex(6)));
        let cfg = ServersConfig {
            version: 1,
            active_server: "mac-mini".to_string(),
            servers: vec![ServerProfile {
                id: "mac-mini".to_string(),
                name: "家里 Mac Mini".to_string(),
                kind: "remote".to_string(),
                transport: Some(ServerTransport::SshTunnel {
                    ssh_host: "mac-mini".to_string(),
                    remote_port: 3721,
                }),
                credential_ref: Some("cred_mac-mini".to_string()),
                server_id: Some("srv_abc".to_string()),
                machine_id: Some("m_abc".to_string()),
                display_name: Some("dev-mac-mini".to_string()),
            }],
        };
        let saved = save_servers_config(&dir, cfg).expect("save");
        assert_eq!(saved.servers.len(), 2);
        assert_eq!(saved.servers[0].id, "local");
        let loaded = load_servers_config(&dir);
        assert_eq!(loaded.active_server, "mac-mini");
        assert_eq!(loaded.servers.len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_tls_pin_over_http_and_corrupt_servers_yaml_on_strict_load() {
        let json = r#"{"url":"http://mac.ts.net:3721","code":"0123456789abcdef01234567","server_id":"srv_123","tls_sha256":"deadbeef"}"#;
        let uri = format!("muho-pair://{}", URL_SAFE_NO_PAD.encode(json.as_bytes()));
        assert!(parse_pairing_uri(&uri).is_err());

        let dir = std::env::temp_dir().join(format!("muho-rust-corrupt-{}", random_hex(6)));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("servers.yaml"), "servers: [unterminated").unwrap();
        assert!(load_servers_config_strict(&dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
