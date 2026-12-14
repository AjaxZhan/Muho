use crate::diag::DiagLog;
use crate::error::{MuhoClientError, Result};
use crate::model::*;
use crate::transport::{build_transport, ConnectionState, MuhoTransport};
use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, CONNECTION, CONTENT_TYPE, HOST};
use http::{Method, Request, Version};
use http_body_util::{BodyExt, Full, Limited};
use hyper_util::rt::TokioIo;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;

const HTTP_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Percent-encodes a single URL path segment or query value (RFC 3986 unreserved chars).
pub fn encode_uri_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for &b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Low-level one-shot JSON HTTP/1.1 helper working transparently over any `MuhoTransport`
/// (Direct TCP/TLS or in-process `russh` `direct-tcpip` channel).
pub async fn send_raw_http_json(
    transport: &dyn MuhoTransport,
    method: Method,
    path_and_query: &str,
    bearer_token: Option<&str>,
    body_json: Option<&str>,
) -> Result<(u16, Value)> {
    let stream = transport.open_stream().await?;
    let io = TokioIo::new(stream);
    let (mut sender, conn) = tokio::time::timeout(
        HTTP_REQUEST_TIMEOUT,
        hyper::client::conn::http1::handshake(io),
    )
    .await
    .map_err(|_| MuhoClientError::Timeout("HTTP 握手超时".to_string()))?
    .map_err(|e| MuhoClientError::Network(format!("HTTP 握手失败: {e}")))?;

    tokio::spawn(async move {
        let _ = conn.await;
    });

    let full_path = if transport.base_path().is_empty() {
        path_and_query.to_string()
    } else {
        format!("{}{}", transport.base_path(), path_and_query)
    };

    let mut builder = Request::builder()
        .method(method)
        .uri(&full_path)
        .version(Version::HTTP_11)
        .header(HOST, transport.host_header())
        .header(ACCEPT, "application/json")
        .header(CONNECTION, "close");

    if let Some(tok) = bearer_token.filter(|t| !t.trim().is_empty()) {
        builder = builder.header(AUTHORIZATION, format!("Bearer {}", tok.trim()));
    }
    let body_bytes = if let Some(b) = body_json {
        builder = builder.header(CONTENT_TYPE, "application/json");
        Bytes::from(b.to_string())
    } else {
        Bytes::new()
    };

    let req = builder
        .body(Full::new(body_bytes))
        .map_err(|e| MuhoClientError::InvalidInput(format!("构造 HTTP 请求失败: {e}")))?;

    let resp = tokio::time::timeout(HTTP_REQUEST_TIMEOUT, sender.send_request(req))
        .await
        .map_err(|_| MuhoClientError::Timeout(format!("请求超时 ({full_path})")))?
        .map_err(|e| MuhoClientError::Network(format!("发送请求失败 ({full_path}): {e}")))?;

    let status = resp.status().as_u16();
    let limited = Limited::new(resp.into_body(), MAX_RESPONSE_BODY_BYTES);
    let collected = tokio::time::timeout(HTTP_REQUEST_TIMEOUT, limited.collect())
        .await
        .map_err(|_| MuhoClientError::Timeout(format!("读取响应体超时 ({full_path})")))?
        .map_err(|e| MuhoClientError::Network(format!("读取响应体失败 ({full_path}): {e}")))?;
    let bytes = collected.to_bytes();

    if bytes.is_empty() {
        return Ok((status, Value::Object(Default::default())));
    }
    let val = serde_json::from_slice::<Value>(&bytes).unwrap_or_else(|_| {
        serde_json::json!({
            "raw": String::from_utf8_lossy(&bytes).to_string()
        })
    });
    Ok((status, val))
}

/// High-level typed client for Muho Server REST & WebSocket APIs.
#[derive(Clone)]
pub struct MuhoClient {
    transport: Arc<dyn MuhoTransport>,
    bearer_token: String,
    diag: DiagLog,
}

impl MuhoClient {
    pub fn from_config(
        transport_cfg: TransportConfig,
        bearer_token: String,
        diag: DiagLog,
    ) -> Result<Self> {
        let transport = build_transport(transport_cfg, diag.clone())?;
        Ok(Self::new(transport, bearer_token, diag))
    }

    pub fn new(transport: Arc<dyn MuhoTransport>, bearer_token: String, diag: DiagLog) -> Self {
        Self {
            transport,
            bearer_token,
            diag,
        }
    }

    pub fn transport(&self) -> &Arc<dyn MuhoTransport> {
        &self.transport
    }

    pub fn bearer_token(&self) -> &str {
        &self.bearer_token
    }

    pub fn diag(&self) -> &DiagLog {
        &self.diag
    }

    pub fn connection_state(&self) -> ConnectionState {
        self.transport.state()
    }

    pub fn subscribe_connection_state(&self) -> watch::Receiver<ConnectionState> {
        self.transport.subscribe_state()
    }

    /// Forces immediate teardown of stale sockets / SSH tunnels and reconnects (subway switch).
    pub async fn poke_reconnect(&self) -> Result<()> {
        self.diag.info("client", "触发主动探活与快速重连");
        self.transport.poke_reconnect().await
    }

    pub async fn disconnect(&self) {
        self.transport.disconnect().await;
    }

    async fn request_json<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T> {
        let body_str = body
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| MuhoClientError::InvalidInput(format!("序列化请求体失败: {e}")))?;

        let (status, val) = send_raw_http_json(
            self.transport.as_ref(),
            method.clone(),
            path,
            Some(&self.bearer_token),
            body_str.as_deref(),
        )
        .await?;

        if status == 401 {
            self.transport.mark_auth_revoked();
            let msg = val["error"]["message"]
                .as_str()
                .unwrap_or("令牌无效或已吊销")
                .to_string();
            self.diag
                .warn("client.http", format!("401 Unauthorized on {method} {path}: {msg}"));
            return Err(MuhoClientError::Unauthorized(msg));
        }

        if !(200..300).contains(&status) {
            let kind = val["error"]["kind"]
                .as_str()
                .unwrap_or("server_error")
                .to_string();
            let message = val["error"]["message"]
                .as_str()
                .or_else(|| val["raw"].as_str())
                .unwrap_or("服务端请求失败")
                .to_string();
            self.diag.warn(
                "client.http",
                format!("HTTP {status} ({kind}) on {method} {path}: {message}"),
            );
            return Err(MuhoClientError::ServerError {
                status,
                kind,
                message,
            });
        }

        serde_json::from_value::<T>(val)
            .map_err(|e| MuhoClientError::Protocol(format!("解析 {path} 响应失败: {e}")))
    }

    // -----------------------------------------------------------------------
    // Server & Health (wire-aligned with packages/core/src/daemon/server.ts)
    // -----------------------------------------------------------------------

    pub async fn health(&self) -> Result<HealthInfo> {
        let val: Value = self
            .request_json(Method::GET, "/api/ui/health", None)
            .await?;
        let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
        let hc_connected = val
            .get("hc")
            .map(|v| !v.is_null())
            .or_else(|| val.get("hc_connected").and_then(Value::as_bool))
            .unwrap_or(false);
        let version = val
            .get("daemon")
            .and_then(|d| d.get("version"))
            .and_then(Value::as_str)
            .or_else(|| val.get("version").and_then(Value::as_str))
            .map(String::from);
        let server_identity = val
            .get("serverIdentity")
            .or_else(|| val.get("server_identity"))
            .and_then(|v| serde_json::from_value::<ServerIdentity>(v.clone()).ok());
        Ok(HealthInfo {
            ok,
            hc_connected,
            version,
            server_identity,
        })
    }

    pub async fn server_identity(&self) -> Result<ServerIdentity> {
        let val: Value = self
            .request_json(Method::GET, "/api/ui/server/identity", None)
            .await?;
        let inner = val.get("identity").cloned().unwrap_or(val);
        serde_json::from_value::<ServerIdentity>(inner).map_err(|e| {
            MuhoClientError::Protocol(format!("解析 /api/ui/server/identity 失败: {e}"))
        })
    }

    pub async fn system_info(&self) -> Result<SystemInfo> {
        self.request_json(Method::GET, "/api/ui/system/info", None)
            .await
    }

    // -----------------------------------------------------------------------
    // Execution Machines
    // -----------------------------------------------------------------------

    pub async fn list_machines(&self, refresh: bool) -> Result<MachineListResponse> {
        let path = if refresh {
            "/api/ui/machines?refresh=1"
        } else {
            "/api/ui/machines"
        };
        self.request_json(Method::GET, path, None).await
    }

    pub async fn connect_machine(&self, name: &str) -> Result<Value> {
        let path = format!("/api/ui/machines/{}/connect", encode_uri_component(name));
        self.request_json(Method::POST, &path, None).await
    }

    pub async fn machine_telemetry(&self, name: &str) -> Result<MachineTelemetry> {
        let path = format!("/api/ui/machines/{}/telemetry", encode_uri_component(name));
        let val: Value = self.request_json(Method::GET, &path, None).await?;
        let inner = val.get("telemetry").cloned().unwrap_or(val);
        serde_json::from_value::<MachineTelemetry>(inner)
            .map_err(|e| MuhoClientError::Protocol(format!("解析 {path} 响应失败: {e}")))
    }

    // -----------------------------------------------------------------------
    // Missions
    // -----------------------------------------------------------------------

    pub async fn list_missions(&self) -> Result<Vec<MissionSnapshot>> {
        let resp: MissionListResponse = self
            .request_json(Method::GET, "/api/ui/missions", None)
            .await?;
        Ok(resp.missions)
    }

    pub async fn get_mission(&self, mission_id: &str) -> Result<MissionSnapshot> {
        let path = format!("/api/ui/missions/{}", encode_uri_component(mission_id));
        self.request_json(Method::GET, &path, None).await
    }

    pub async fn create_mission(&self, req: &CreateMissionRequest) -> Result<MissionSnapshot> {
        // Wrap MissionFile inside `{ mission: MissionFile }` matching server.ts:4235 & CLI runner.ts:1883
        let body = serde_json::json!({
            "mission": {
                "version": 1,
                "mission": {
                    "id": req.id,
                    "name": req.name,
                    "background": req.background,
                },
                "nodes": [],
                "shared": { "dir": "shared" }
            }
        });
        self.request_json(Method::POST, "/api/ui/missions", Some(&body))
            .await
    }

    pub async fn reconcile_mission(&self, mission_id: &str, dry_run: bool) -> Result<Value> {
        let path = format!(
            "/api/ui/missions/{}/reconcile?dry_run={}",
            encode_uri_component(mission_id),
            if dry_run { "true" } else { "false" }
        );
        self.request_json(Method::POST, &path, None).await
    }

    // -----------------------------------------------------------------------
    // Creation Helpers (Harnesses, Models, Defaults, Remote Dirs)
    // -----------------------------------------------------------------------

    pub async fn list_harnesses(&self) -> Result<Vec<HarnessInfo>> {
        let val: Value = self
            .request_json(Method::GET, "/api/ui/harnesses", None)
            .await?;
        let arr = val.get("harnesses").cloned().unwrap_or(Value::Array(vec![]));
        serde_json::from_value(arr)
            .map_err(|e| MuhoClientError::Protocol(format!("解析 /api/ui/harnesses 失败: {e}")))
    }

    pub async fn list_harness_models(
        &self,
        client_filter: Option<&str>,
    ) -> Result<Vec<HarnessModelDiscovery>> {
        if let Some(c) = client_filter.filter(|s| !s.trim().is_empty()) {
            let path = format!(
                "/api/ui/harnesses/models?client={}",
                encode_uri_component(c.trim())
            );
            let one: HarnessModelDiscovery = self.request_json(Method::GET, &path, None).await?;
            Ok(vec![one])
        } else {
            let val: Value = self
                .request_json(Method::GET, "/api/ui/harnesses/models", None)
                .await?;
            let arr = val.get("harnesses").cloned().unwrap_or(Value::Array(vec![]));
            serde_json::from_value(arr).map_err(|e| {
                MuhoClientError::Protocol(format!("解析 /api/ui/harnesses/models 失败: {e}"))
            })
        }
    }

    pub async fn list_models(&self) -> Result<Vec<ModelProfile>> {
        let val: Value = self
            .request_json(Method::GET, "/api/ui/models", None)
            .await?;
        let arr = val.get("models").cloned().unwrap_or(Value::Array(vec![]));
        serde_json::from_value(arr)
            .map_err(|e| MuhoClientError::Protocol(format!("解析 /api/ui/models 失败: {e}")))
    }

    pub async fn get_dispatch_defaults(&self) -> Result<DispatcherDefaults> {
        let val: Value = self
            .request_json(Method::GET, "/api/ui/dispatch/defaults", None)
            .await?;
        let inner = val.get("defaults").cloned().unwrap_or(val);
        serde_json::from_value(inner).map_err(|e| {
            MuhoClientError::Protocol(format!("解析 /api/ui/dispatch/defaults 失败: {e}"))
        })
    }

    pub async fn list_dirs(
        &self,
        machine: &str,
        dir_path: Option<&str>,
    ) -> Result<DirectoryListing> {
        let mut path = format!("/api/ui/fs/dirs?machine={}", encode_uri_component(machine));
        if let Some(p) = dir_path.filter(|s| !s.trim().is_empty()) {
            path.push_str("&path=");
            path.push_str(&encode_uri_component(p));
        }
        self.request_json(Method::GET, &path, None).await
    }

    // -----------------------------------------------------------------------
    // Nodes & Task Delivery
    // -----------------------------------------------------------------------

    pub async fn create_node(
        &self,
        mission_id: &str,
        node: &CreateNodeRequest,
        spawn: bool,
    ) -> Result<Value> {
        let path = format!("/api/ui/missions/{}/nodes", encode_uri_component(mission_id));
        let body = serde_json::json!({
            "node": node,
            "spawn": spawn,
        });
        self.request_json(Method::POST, &path, Some(&body)).await
    }

    pub async fn delete_node(
        &self,
        mission_id: &str,
        node_id: &str,
        kill_terminal: bool,
    ) -> Result<Value> {
        let path = format!(
            "/api/ui/missions/{}/nodes/{}?kill_terminal={}",
            encode_uri_component(mission_id),
            encode_uri_component(node_id),
            if kill_terminal { "true" } else { "false" }
        );
        self.request_json(Method::DELETE, &path, None).await
    }

    pub async fn resume_node(&self, mission_id: &str, node_id: &str) -> Result<Value> {
        let path = format!(
            "/api/ui/missions/{}/nodes/{}/resume",
            encode_uri_component(mission_id),
            encode_uri_component(node_id)
        );
        self.request_json(Method::POST, &path, None).await
    }

    pub async fn ensure_node_alive(&self, mission_id: &str, node_id: &str) -> Result<Value> {
        let path = format!(
            "/api/ui/missions/{}/nodes/{}/ensure-alive",
            encode_uri_component(mission_id),
            encode_uri_component(node_id)
        );
        self.request_json(Method::POST, &path, None).await
    }

    pub async fn send_node_message(
        &self,
        mission_id: &str,
        node_id: &str,
        req: &SendNodeMessageRequest,
    ) -> Result<SendReceipt> {
        if req.content.trim().is_empty() {
            return Err(MuhoClientError::InvalidInput("消息内容不能为空".to_string()));
        }
        let path = format!(
            "/api/ui/missions/{}/nodes/{}/send",
            encode_uri_component(mission_id),
            encode_uri_component(node_id)
        );
        let body = serde_json::to_value(req)
            .map_err(|e| MuhoClientError::InvalidInput(format!("序列化发送载荷失败: {e}")))?;
        self.request_json(Method::POST, &path, Some(&body)).await
    }

    pub async fn terminal_exec(
        &self,
        mission_id: &str,
        node_id: &str,
        command: &str,
    ) -> Result<TerminalExecResult> {
        if command.trim().is_empty() {
            return Err(MuhoClientError::InvalidInput("执行命令不能为空".to_string()));
        }
        let path = format!(
            "/api/ui/missions/{}/nodes/{}/terminal-exec",
            encode_uri_component(mission_id),
            encode_uri_component(node_id)
        );
        let body = serde_json::json!({
            "command": command,
            "from": "user:mobile",
        });
        self.request_json(Method::POST, &path, Some(&body)).await
    }

    pub async fn terminal_read(
        &self,
        mission_id: &str,
        node_id: &str,
        lines: u32,
    ) -> Result<TerminalReadResult> {
        let clamped = lines.clamp(1, 1000);
        let path = format!(
            "/api/ui/missions/{}/nodes/{}/terminal-read?lines={clamped}",
            encode_uri_component(mission_id),
            encode_uri_component(node_id)
        );
        self.request_json(Method::GET, &path, None).await
    }

    /// One-step subway workflow: creates & spawns a Node, checks actual reconcile state,
    /// and optionally dispatches the initial prompt/command.
    pub async fn create_node_and_optionally_send(
        &self,
        mission_id: &str,
        node: &CreateNodeRequest,
        initial_prompt: Option<&str>,
    ) -> Result<CreateNodeAndSendResult> {
        let create_resp = self.create_node(mission_id, node, true).await?;
        let reconcile_state = create_resp
            .get("node")
            .and_then(|n| n.get("reconcileState").or_else(|| n.get("reconcile_state")))
            .and_then(Value::as_str)
            .map(String::from);
        let spawn_ok = !matches!(
            reconcile_state.as_deref(),
            Some("machine_offline") | Some("stopped") | Some("missing")
        );

        let mut out = CreateNodeAndSendResult {
            node_id: node.id.clone(),
            spawn_ok,
            reconcile_state,
            send_receipt: None,
            send_error: None,
        };

        if let Some(prompt) = initial_prompt.map(str::trim).filter(|s| !s.is_empty()) {
            if !spawn_ok {
                out.send_error = Some("节点未就绪（执行机离线或启动失败），未发送首条指令".to_string());
                return Ok(out);
            }
            if node.agent.is_some() {
                match self
                    .send_node_message(
                        mission_id,
                        &node.id,
                        &SendNodeMessageRequest {
                            content: prompt.to_string(),
                            from: "user:mobile".to_string(),
                            urgent: false,
                            expects_reply: false,
                            kind: Some("task".to_string()),
                        },
                    )
                    .await
                {
                    Ok(receipt) => out.send_receipt = Some(receipt),
                    Err(e) => out.send_error = Some(e.to_string()),
                }
            } else {
                match self.terminal_exec(mission_id, &node.id, prompt).await {
                    Ok(_) => {
                        out.send_receipt = Some(SendReceipt {
                            message_id: String::new(),
                            status: "delivered".to_string(),
                            delivery_mode: Some("terminal_exec".to_string()),
                        });
                    }
                    Err(e) => out.send_error = Some(e.to_string()),
                }
            }
        }
        Ok(out)
    }
}
