use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::header::{AUTHORIZATION, CONTENT_TYPE, UPGRADE};
use http::{Method, Request, Response, StatusCode};
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use muho_client_core::*;
use russh::keys::ssh_key::{Algorithm, HashAlg, PrivateKey, PublicKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Server as _, Session};
use russh::{Channel, ChannelId};
use serde_json::json;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

struct MockMuhoState {
    valid_token: String,
    revoked: bool,
    created_nodes: Vec<String>,
    created_missions: Vec<String>,
    sent_messages: Vec<(String, String, bool)>,
    ws_closed_count: usize,
}

async fn start_mock_muho_server(valid_token: &str) -> (SocketAddr, Arc<Mutex<MockMuhoState>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let state = Arc::new(Mutex::new(MockMuhoState {
        valid_token: valid_token.to_string(),
        revoked: false,
        created_nodes: vec![],
        created_missions: vec![],
        sent_messages: vec![],
        ws_closed_count: 0,
    }));

    let state_bg = state.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let st = state_bg.clone();
            tokio::spawn(async move {
                let io = TokioIo::new(stream);
                let svc = service_fn(move |req: Request<Incoming>| {
                    let st = st.clone();
                    async move { handle_mock_req(req, st).await }
                });
                let _ = http1::Builder::new()
                    .serve_connection(io, svc)
                    .with_upgrades()
                    .await;
            });
        }
    });

    (addr, state)
}

async fn handle_mock_req(
    req: Request<Incoming>,
    state: Arc<Mutex<MockMuhoState>>,
) -> std::result::Result<Response<Full<Bytes>>, hyper::Error> {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let query = req.uri().query().unwrap_or("").to_string();

    if method == Method::POST && path == "/api/auth/pair" {
        let body = req.into_body().collect().await?.to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&body).unwrap_or(json!({}));
        let code = val["code"].as_str().unwrap_or("");
        if code == "0123456789abcdef01234567" {
            let tok = state.lock().unwrap().valid_token.clone();
            return Ok(json_resp(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "token_id": "tok_test_1",
                    "client_token": tok,
                    "identity": {
                        "server_id": "srv_home",
                        "machine_id": "m_home",
                        "display_name": "zhan-mac-mini"
                    }
                }),
            ));
        }
        return Ok(json_resp(
            StatusCode::UNAUTHORIZED,
            json!({ "error": { "kind": "invalid_code", "message": "Invalid pairing code" } }),
        ));
    }

    let auth_hdr = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let (expected_tok, is_revoked) = {
        let g = state.lock().unwrap();
        (g.valid_token.clone(), g.revoked)
    };
    let is_ws = req
        .headers()
        .get(UPGRADE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false);

    if is_ws {
        let ws_key = req
            .headers()
            .get("sec-websocket-key")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let accept = tokio_tungstenite::tungstenite::handshake::derive_accept_key(ws_key.as_bytes());
        let st_ws = state.clone();
        let is_revoked_ws = is_revoked || auth_hdr != format!("Bearer {expected_tok}");
        tokio::spawn(async move {
            if let Ok(upgraded) = hyper::upgrade::on(req).await {
                let ws_stream = tokio_tungstenite::WebSocketStream::from_raw_socket(
                    TokioIo::new(upgraded),
                    tokio_tungstenite::tungstenite::protocol::Role::Server,
                    None,
                )
                .await;
                let (mut tx, mut rx) = ws_stream.split();
                if is_revoked_ws {
                    let _ = tx
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::Library(4001),
                            reason: "token_revoked".into(),
                        })))
                        .await;
                    return;
                }
                if path.ends_with("/terminal") {
                    let observe = query.contains("observe=true");
                    let _ = tx
                        .send(Message::Text(
                            json!({
                                "type": "attached",
                                "terminal": "local/default/t1",
                                "observe": observe,
                                "cols": 100,
                                "rows": 36
                            })
                            .to_string()
                            .into(),
                        ))
                        .await;
                    let _ = tx
                        .send(Message::Binary(b"hello from pty\r\n".to_vec().into()))
                        .await;
                    while let Some(Ok(msg)) = rx.next().await {
                        match msg {
                            Message::Text(txt) => {
                                let cmd: serde_json::Value =
                                    serde_json::from_str(&txt).unwrap_or(json!({}));
                                match cmd["type"].as_str() {
                                    Some("takeover") => {
                                        let _ = tx
                                            .send(Message::Text(
                                                json!({ "type": "mode", "observe": false })
                                                    .to_string()
                                                    .into(),
                                            ))
                                            .await;
                                    }
                                    Some("input") => {
                                        let data = cmd["data"].as_str().unwrap_or("");
                                        let _ = tx
                                            .send(Message::Binary(
                                                format!("echo:{data}").into_bytes().into(),
                                            ))
                                            .await;
                                    }
                                    _ => {}
                                }
                            }
                            Message::Close(_) => break,
                            _ => {}
                        }
                    }
                    st_ws.lock().unwrap().ws_closed_count += 1;
                } else if path.ends_with("/events") {
                    let _ = tx
                        .send(Message::Text(
                            json!({ "type": "node.status", "nodeId": "n1", "status": "working" })
                                .to_string()
                                .into(),
                        ))
                        .await;
                    while let Some(Ok(msg)) = rx.next().await {
                        if matches!(msg, Message::Close(_)) {
                            break;
                        }
                    }
                }
            }
        });
        return Ok(Response::builder()
            .status(StatusCode::SWITCHING_PROTOCOLS)
            .header(UPGRADE, "websocket")
            .header("connection", "Upgrade")
            .header("sec-websocket-accept", accept)
            .body(Full::new(Bytes::new()))
            .unwrap());
    }

    if is_revoked || auth_hdr != format!("Bearer {expected_tok}") {
        return Ok(json_resp(
            StatusCode::UNAUTHORIZED,
            json!({ "error": { "kind": "unauthorized", "message": "token revoked" } }),
        ));
    }

    // Wire-accurate responses matching packages/core/src/daemon/server.ts
    match (method, path.as_str()) {
        (Method::GET, "/api/ui/health") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "ok": true,
                "daemon": { "pid": 1234, "url": "http://127.0.0.1:3721", "port": 3721, "startedAt": 1000, "version": "1.1.3", "runtimeMode": "standalone_binary" },
                "hc": { "version": "0.1.23", "ok": true },
                "machines": [],
                "herdrSpaces": [],
                "serverIdentity": { "server_id": "srv_home", "machine_id": "m_home", "display_name": "zhan-mac-mini" }
            }),
        )),
        (Method::GET, "/api/ui/server/identity") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "ok": true,
                "identity": { "server_id": "srv_home", "machine_id": "m_home", "display_name": "zhan-mac-mini" },
                "headless": true,
                "publicUrl": null
            }),
        )),
        (Method::GET, "/api/ui/machines") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "machines": [{
                    "name": "local",
                    "is_hub": true,
                    "state": "connected",
                    "platform": "darwin",
                    "installed_harnesses": ["codex", "claude"],
                    "active_node_count": 1,
                    "total_node_count": 1
                }],
                "server_display_name": "zhan-mac-mini"
            }),
        )),
        (Method::GET, "/api/ui/machines/local/telemetry") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "telemetry": {
                    "machine": "local",
                    "collected_at": "2026-12-14T12:00:00Z",
                    "online": true,
                    "system": { "hostname": "zhan-mac-mini", "os_name": "macOS" },
                    "cpu": { "cores_logical": 10, "usage_percent": 22.5 },
                    "memory": { "total_bytes": 17179869184u64, "used_bytes": 8589934592u64, "usage_percent": 50.0 },
                    "gpus": [],
                    "disks": []
                }
            }),
        )),
        (Method::GET, "/api/ui/harnesses") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "harnesses": [{
                    "client": "codex",
                    "launchSyntax": "codex",
                    "resumeSyntax": "codex resume",
                    "providerMode": "native",
                    "capabilities": { "resume": true }
                }],
                "machines": [],
                "muhoHome": "/Users/zhan-mini/.muho"
            }),
        )),
        (Method::GET, "/api/ui/harnesses/models") => {
            if query.contains("client=codex") {
                Ok(json_resp(
                    StatusCode::OK,
                    json!({
                        "client": "codex",
                        "available": true,
                        "source": "cli",
                        "defaultModel": "gpt-5.3-codex",
                        "defaultEfforts": ["low", "medium", "high"],
                        "models": [{ "id": "gpt-5.3-codex", "label": "GPT-5.3 Codex", "supportedEfforts": ["medium", "high"], "defaultEffort": "medium" }]
                    }),
                ))
            } else {
                Ok(json_resp(
                    StatusCode::OK,
                    json!({ "harnesses": [{ "client": "codex", "available": true, "source": "cli", "defaultEfforts": [], "models": [] }] }),
                ))
            }
        }
        (Method::POST, "/api/ui/missions") => {
            let body = req.into_body().collect().await?.to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            // Validate exact server.ts:4235 contract: `body.mission` must be a full MissionFile
            let inner = val.get("mission").unwrap_or(&val);
            let mid = inner
                .get("mission")
                .and_then(|m| m.get("id"))
                .and_then(|v| v.as_str());
            let mname = inner
                .get("mission")
                .and_then(|m| m.get("name"))
                .and_then(|v| v.as_str());
            if let (Some(id), Some(name)) = (mid, mname) {
                state.lock().unwrap().created_missions.push(id.to_string());
                Ok(json_resp(
                    StatusCode::CREATED,
                    json!({
                        "mission": { "id": id, "name": name, "status": "active", "background": "" },
                        "nodes": []
                    }),
                ))
            } else {
                Ok(json_resp(
                    StatusCode::BAD_REQUEST,
                    json!({ "error": { "kind": "invalid_params", "message": "mission.mission.id required" } }),
                ))
            }
        }
        (Method::GET, "/api/ui/missions") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "missions": [{
                    "mission": { "id": "Muho-Dev", "name": "Muho 开发", "status": "active", "background": "Mobile dev" },
                    "nodes": [{
                        "id": "App_dev",
                        "name": "App Dev",
                        "missionId": "Muho-Dev",
                        "parent": null,
                        "description": "Mobile",
                        "hc": { "machine": "local", "space": "default", "tag": "app", "address": "local/default/t1" },
                        "workspace": { "path": "/Users/zhan-mini/tools/muho" },
                        "agent": { "client": "codex", "role": "dev" },
                        "reconcile_state": "synced",
                        "hc_status": "idle",
                        "hc_live": true,
                        "queued_messages": 0
                    }]
                }]
            }),
        )),
        (Method::GET, "/api/ui/fs/dirs") => Ok(json_resp(
            StatusCode::OK,
            json!({
                "machine": "local",
                "path": "/Users/zhan-mini/tools",
                "parent": "/Users/zhan-mini",
                "home": "/Users/zhan-mini",
                "dirs": [{ "name": "muho", "path": "/Users/zhan-mini/tools/muho", "accessible": true }]
            }),
        )),
        (Method::POST, "/api/ui/missions/Muho-Dev/nodes") => {
            let body = req.into_body().collect().await?.to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            // Verify strict Zod schema: agent.config.effort must NOT be serialized as null
            if let Some(cfg) = val["node"]["agent"]["config"].as_object() {
                if cfg.get("effort").map(|v| v.is_null()).unwrap_or(false)
                    || cfg.get("model").map(|v| v.is_null()).unwrap_or(false)
                {
                    return Ok(json_resp(
                        StatusCode::BAD_REQUEST,
                        json!({ "error": { "kind": "invalid_params", "message": "effort/model cannot be null" } }),
                    ));
                }
            }
            let nid = val["node"]["id"].as_str().unwrap_or("unknown").to_string();
            let reconcile = if val["node"]["hc"]["machine"].as_str() == Some("offline-box") {
                "machine_offline"
            } else {
                "synced"
            };
            state.lock().unwrap().created_nodes.push(nid.clone());
            Ok(json_resp(
                StatusCode::CREATED,
                json!({ "ok": true, "node": { "id": nid, "reconcileState": reconcile } }),
            ))
        }
        (Method::POST, p)
            if p.starts_with("/api/ui/missions/Muho-Dev/nodes/") && p.ends_with("/send") =>
        {
            let body = req.into_body().collect().await?.to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let nid = p
                .trim_start_matches("/api/ui/missions/Muho-Dev/nodes/")
                .trim_end_matches("/send")
                .to_string();
            let content = val["content"].as_str().unwrap_or("").to_string();
            let urgent = val["urgent"].as_bool().unwrap_or(false);
            state
                .lock()
                .unwrap()
                .sent_messages
                .push((nid, content, urgent));
            Ok(json_resp(
                StatusCode::ACCEPTED,
                json!({ "message_id": "msg_001", "status": "delivered", "delivery_mode": "immediate" }),
            ))
        }
        (Method::POST, "/api/ui/missions/Muho-Dev/nodes/App_dev/terminal-exec") => Ok(json_resp(
            StatusCode::OK,
            json!({ "ok": true, "node_id": "App_dev", "address": "local/default/t1", "preview": "ls -la" }),
        )),
        (Method::GET, "/api/ui/missions/Muho-Dev/nodes/App_dev/terminal-read") => Ok(json_resp(
            StatusCode::OK,
            json!({ "node_id": "App_dev", "address": "local/default/t1", "lines": 2, "text": "$ cargo test\nok" }),
        )),
        _ => Ok(json_resp(
            StatusCode::NOT_FOUND,
            json!({ "error": { "kind": "not_found", "message": format!("unhandled {path}") } }),
        )),
    }
}

fn json_resp(status: StatusCode, body: serde_json::Value) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body.to_string())))
        .unwrap()
}

// ---------------------------------------------------------------------------
// In-process russh Test Server (verifies TOFU, Ed25519 auth, exec pairing & direct-tcpip)
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct MockSshServer {
    allowed_user: String,
    allowed_pubkey: PublicKey,
    target_http_port: u16,
    issued_token: String,
}

impl server::Server for MockSshServer {
    type Handler = MockSshSession;

    fn new_client(&mut self, _: Option<SocketAddr>) -> Self::Handler {
        MockSshSession {
            allowed_user: self.allowed_user.clone(),
            allowed_pubkey: self.allowed_pubkey.clone(),
            target_http_port: self.target_http_port,
            issued_token: self.issued_token.clone(),
            channels: HashMap::new(),
        }
    }
}

struct MockSshSession {
    allowed_user: String,
    allowed_pubkey: PublicKey,
    target_http_port: u16,
    issued_token: String,
    channels: HashMap<ChannelId, Channel<Msg>>,
}

impl server::Handler for MockSshSession {
    type Error = russh::Error;

    async fn auth_publickey_offered(
        &mut self,
        user: &str,
        key: russh::server::PublicKeyOffer<'_>,
    ) -> std::result::Result<Auth, Self::Error> {
        if user == self.allowed_user && key.public_key.key_data() == self.allowed_pubkey.key_data() {
            Ok(Auth::Accept)
        } else {
            Ok(Auth::reject())
        }
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: russh::server::VerifiedPublicKey<'_>,
    ) -> std::result::Result<Auth, Self::Error> {
        if user == self.allowed_user && key.public_key.key_data() == self.allowed_pubkey.key_data() {
            Ok(Auth::Accept)
        } else {
            Ok(Auth::reject())
        }
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> std::result::Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel_id: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> std::result::Result<(), Self::Error> {
        let cmd = String::from_utf8_lossy(data);
        if cmd.contains("server token create") {
            let out = json!({
                "token_id": "tok_ssh_1",
                "client_token": self.issued_token,
                "identity": {
                    "server_id": "srv_home",
                    "machine_id": "m_home",
                    "display_name": "zhan-mac-mini"
                }
            })
            .to_string();
            session.channel_success(channel_id)?;
            session.data(channel_id, out.into_bytes())?;
            // Intentionally send Eof BEFORE ExitStatus (exact OpenSSH behavior!)
            session.eof(channel_id)?;
            session.exit_status_request(channel_id, 0)?;
            session.close(channel_id)?;
        } else {
            session.channel_success(channel_id)?;
            session.eof(channel_id)?;
            session.exit_status_request(channel_id, 127)?;
            session.close(channel_id)?;
        }
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> std::result::Result<(), Self::Error> {
        if host_to_connect != "127.0.0.1" || port_to_connect != u32::from(self.target_http_port) {
            return Ok(());
        }
        let mut upstream = TcpStream::connect(("127.0.0.1", self.target_http_port))
            .await
            .map_err(russh::Error::from)?;
        reply.accept().await;
        tokio::spawn(async move {
            let mut ch_stream = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut ch_stream, &mut upstream).await;
        });
        Ok(())
    }
}

async fn start_mock_ssh_server(
    allowed_user: &str,
    allowed_pubkey: PublicKey,
    target_http_port: u16,
    issued_token: &str,
) -> (SocketAddr, String) {
    let mut rng = rand::rng();
    let host_key = PrivateKey::random(&mut rng, Algorithm::Ed25519).expect("host key");
    let fp = host_key
        .public_key()
        .fingerprint(HashAlg::Sha256)
        .to_string();
    let fp_clean = fp.strip_prefix("SHA256:").unwrap_or(&fp).to_string();

    let cfg = Arc::new(server::Config {
        keys: vec![host_key],
        auth_rejection_time: std::time::Duration::from_millis(10),
        ..Default::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ssh");
    let addr = listener.local_addr().expect("ssh addr");
    let mut srv = MockSshServer {
        allowed_user: allowed_user.to_string(),
        allowed_pubkey,
        target_http_port,
        issued_token: issued_token.to_string(),
    };
    tokio::spawn(async move {
        let _ = srv.run_on_socket(cfg, &listener).await;
    });
    (addr, fp_clean)
}

// ---------------------------------------------------------------------------
// Integration Tests
// ---------------------------------------------------------------------------

#[tokio::test]
async fn direct_transport_e2e_wire_aligned_rest_ws_drop_and_revocation() {
    let (addr, state) = start_mock_muho_server("tok_direct_secret").await;
    let diag = DiagLog::default();

    // 1. Direct pairing via muho-pair://
    let pair_json = json!({
        "url": format!("http://{addr}"),
        "code": "0123456789abcdef01234567",
        "server_id": "srv_home",
        "display_name": "zhan-mac-mini"
    });
    let uri = format!(
        "muho-pair://{}",
        URL_SAFE_NO_PAD.encode(pair_json.to_string().as_bytes())
    );
    let (payload, pair_res) = pair_direct(&uri, "Pixel-9", "mob_1", diag.clone())
        .await
        .expect("pair_direct");
    assert_eq!(pair_res.client_token, "tok_direct_secret");
    assert_eq!(payload.server_id, "srv_home");

    // 2. Build MuhoClient and verify wire-accurate REST DTOs
    let client = MuhoClient::from_config(
        TransportConfig::Direct {
            url: payload.url,
            tls_sha256: None,
        },
        pair_res.client_token,
        diag.clone(),
    )
    .expect("client");

    let health = client.health().await.expect("health");
    assert!(health.ok && health.hc_connected);
    assert_eq!(health.version.as_deref(), Some("1.1.3"));
    assert_eq!(
        health.server_identity.as_ref().map(|i| i.display_name.as_str()),
        Some("zhan-mac-mini")
    );

    let ident = client.server_identity().await.expect("server_identity");
    assert_eq!(ident.server_id, "srv_home");
    assert_eq!(ident.display_name, "zhan-mac-mini");

    let machines = client.list_machines(false).await.expect("machines");
    assert_eq!(machines.machines.len(), 1);
    let telem = client.machine_telemetry("local").await.expect("telemetry");
    assert!(telem.online);
    assert_eq!(telem.machine, "local");
    assert_eq!(telem.cpu.cores_logical, Some(10));

    let harnesses = client.list_harnesses().await.expect("harnesses");
    assert_eq!(harnesses.len(), 1);
    assert_eq!(harnesses[0].client, "codex");

    let hmodels = client
        .list_harness_models(Some("codex"))
        .await
        .expect("harness models");
    assert_eq!(hmodels[0].default_model.as_deref(), Some("gpt-5.3-codex"));

    let created_mission = client
        .create_mission(&CreateMissionRequest {
            id: "Subway-Test".to_string(),
            name: "Subway Test".to_string(),
            background: "Testing".to_string(),
        })
        .await
        .expect("create_mission");
    assert_eq!(created_mission.mission.id, "Subway-Test");
    assert_eq!(state.lock().unwrap().created_missions, vec!["Subway-Test"]);

    let missions = client.list_missions().await.expect("missions");
    assert_eq!(missions.len(), 1);
    assert_eq!(missions[0].nodes[0].display_name(), "App Dev");

    let dirs = client
        .list_dirs("local", Some("/Users/zhan-mini/tools"))
        .await
        .expect("dirs");
    assert_eq!(dirs.dirs[0].name, "muho");

    // 3. One-step Create Node (with partial NodeAgentConfig) + Send Initial Prompt
    let one_step = client
        .create_node_and_optionally_send(
            "Muho-Dev",
            &CreateNodeRequest {
                id: "subway_fix".to_string(),
                name: Some("Subway Fix".to_string()),
                description: "Fix bug on train".to_string(),
                parent: None,
                hc: CreateNodeHc {
                    machine: "local".to_string(),
                    space: "default".to_string(),
                    tag: "subway".to_string(),
                },
                workspace: CreateNodeWorkspace {
                    path: "/Users/zhan-mini/tools/muho".to_string(),
                    isolation: "none".to_string(),
                },
                agent: Some(CreateNodeAgent {
                    client: "codex".to_string(),
                    role: "developer".to_string(),
                    config: Some(NodeAgentConfig {
                        model: Some("gpt-5.3-codex".to_string()),
                        effort: None, // Must be omitted, not serialized as null
                    }),
                }),
                cmd: None,
            },
            Some("run cargo test please"),
        )
        .await
        .expect("one-step");
    assert!(one_step.spawn_ok);
    assert_eq!(one_step.send_receipt.unwrap().message_id, "msg_001");

    // Verify offline machine spawn accurately reports spawn_ok = false
    let offline_step = client
        .create_node_and_optionally_send(
            "Muho-Dev",
            &CreateNodeRequest {
                id: "offline_node".to_string(),
                name: None,
                description: String::new(),
                parent: None,
                hc: CreateNodeHc {
                    machine: "offline-box".to_string(),
                    space: "default".to_string(),
                    tag: "off".to_string(),
                },
                workspace: CreateNodeWorkspace {
                    path: "/tmp".to_string(),
                    isolation: "none".to_string(),
                },
                agent: None,
                cmd: None,
            },
            Some("echo hi"),
        )
        .await
        .expect("offline step");
    assert!(!offline_step.spawn_ok);
    assert!(offline_step.send_error.is_some());

    // 4. Quick terminal snapshot (`text` field) + terminal-exec (`preview` field)
    let snap = client
        .terminal_read("Muho-Dev", "App_dev", 100)
        .await
        .expect("terminal_read");
    assert!(snap.text.contains("cargo test"));
    let exec_res = client
        .terminal_exec("Muho-Dev", "App_dev", "ls -la")
        .await
        .expect("terminal_exec");
    assert!(exec_res.ok);
    assert_eq!(exec_res.preview.as_deref(), Some("ls -la"));

    // 5. Interactive PTY WebSocket + drop-without-close cleanup verification
    let mut term = TerminalSession::connect(
        &client,
        stream::TerminalAttachOptions {
            mission_id: "Muho-Dev".to_string(),
            node_id: "App_dev".to_string(),
            cols: 100,
            rows: 36,
            history: 200,
            observe: true,
            window_id: "mob_win_1".to_string(),
        },
    )
    .await
    .expect("ws terminal");

    let ev1 = term.next_event().await.expect("attached");
    assert!(matches!(ev1, TerminalWsEvent::Attached { observe: true, .. }));
    let ev2 = term.next_event().await.expect("output");
    assert!(matches!(ev2, TerminalWsEvent::Output { data } if data == b"hello from pty\r\n"));

    let handle = term.handle();
    handle.takeover(80, 24).await.expect("takeover");
    let ev3 = term.next_event().await.expect("mode");
    assert!(matches!(ev3, TerminalWsEvent::Mode { observe: false }));
    handle.send_input("ls\n").await.expect("input");
    let ev4 = term.next_event().await.expect("echo");
    assert!(matches!(ev4, TerminalWsEvent::Output { data } if data == b"echo:ls\n"));

    // Drop TerminalSession WITHOUT calling handle.close() while still holding `handle`:
    // background task MUST notice `event_tx.closed()` and close WS cleanly!
    drop(term);
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    assert!(
        state.lock().unwrap().ws_closed_count >= 1,
        "dropping TerminalSession receiver must close server WS even while handle is alive"
    );
    drop(handle);

    // 6. Mission events WS
    let mut events = MissionEventStream::connect(&client, "Muho-Dev")
        .await
        .expect("mission events");
    let mev = events.next_event().await.expect("node.status");
    assert_eq!(mev.event_type, "node.status");
    assert_eq!(mev.node_id.as_deref(), Some("n1"));
    events.close().await;

    // 7. Token revocation (HTTP 401 halts reconnect permanently)
    state.lock().unwrap().revoked = true;
    let err = client.health().await.expect_err("should 401");
    assert!(err.is_auth_revoked());
    assert_eq!(client.connection_state(), ConnectionState::AuthRevoked);
    let err2 = client
        .poke_reconnect()
        .await
        .expect_err("revoked blocks reconnect");
    assert!(matches!(err2, MuhoClientError::TokenRevoked));
}

#[tokio::test]
async fn russh_in_process_tunnel_e2e_tofu_pairing_rest_ws_and_revocation() {
    let (http_addr, state) = start_mock_muho_server("tok_ssh_secret").await;
    let (priv_pem, pub_line) = generate_ed25519_keypair("pixel9@muho").expect("keygen");
    let allowed_pub = PublicKey::from_openssh(&pub_line).expect("parse pub");
    let (ssh_addr, real_fp) =
        start_mock_ssh_server("zhan", allowed_pub, http_addr.port(), "tok_ssh_secret").await;
    let diag = DiagLog::default();

    // 1. Strict TOFU: unknown host key MUST be rejected with observed SHA-256 fingerprint
    let untrusted = pair_via_ssh(
        "127.0.0.1",
        ssh_addr.port(),
        "zhan",
        http_addr.port(),
        SshAuthMethod::PrivateKeyPem {
            pem: priv_pem.clone(),
            passphrase: None,
        },
        None,
        "Pixel-9",
        "mob_1",
        diag.clone(),
    )
    .await
    .expect_err("must reject unknown host key");

    let observed_fp = match untrusted {
        MuhoClientError::HostKeyUntrusted {
            fingerprint_sha256, ..
        } => fingerprint_sha256,
        other => panic!("expected HostKeyUntrusted, got {other:?}"),
    };
    assert_eq!(observed_fp, real_fp);

    // 2. MITM protection: wrong pinned fingerprint MUST be rejected
    let mitm = pair_via_ssh(
        "127.0.0.1",
        ssh_addr.port(),
        "zhan",
        http_addr.port(),
        SshAuthMethod::PrivateKeyPem {
            pem: priv_pem.clone(),
            passphrase: None,
        },
        Some("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string()),
        "Pixel-9",
        "mob_1",
        diag.clone(),
    )
    .await
    .expect_err("must reject mismatched host key");
    assert!(matches!(mitm, MuhoClientError::HostKeyUntrusted { .. }));

    // 3. Wrong SSH user produces non-retryable SshAuthFailed (never loops into fail2ban)
    let bad_auth = pair_via_ssh(
        "127.0.0.1",
        ssh_addr.port(),
        "wrong_user",
        http_addr.port(),
        SshAuthMethod::PrivateKeyPem {
            pem: priv_pem.clone(),
            passphrase: None,
        },
        Some(observed_fp.clone()),
        "Pixel-9",
        "mob_1",
        diag.clone(),
    )
    .await
    .expect_err("wrong user must fail auth");
    assert!(matches!(bad_auth, MuhoClientError::SshAuthFailed(_)));
    assert!(!bad_auth.is_retryable());

    // 4. Trusted TOFU fingerprint -> SSH one-click pairing succeeds (even with Eof before ExitStatus)
    let pair_res = pair_via_ssh(
        "127.0.0.1",
        ssh_addr.port(),
        "zhan",
        http_addr.port(),
        SshAuthMethod::PrivateKeyPem {
            pem: priv_pem.clone(),
            passphrase: None,
        },
        Some(observed_fp.clone()),
        "Pixel-9",
        "mob_1",
        diag.clone(),
    )
    .await
    .expect("pair_via_ssh");
    assert_eq!(pair_res.client_token, "tok_ssh_secret");
    assert_eq!(pair_res.identity.unwrap().display_name, "zhan-mac-mini");

    // 5. Full REST + WS PTY through in-memory russh direct-tcpip (ZERO local ports!)
    let client = MuhoClient::from_config(
        TransportConfig::SshTunnel {
            host: "127.0.0.1".to_string(),
            port: ssh_addr.port(),
            username: "zhan".to_string(),
            remote_port: http_addr.port(),
            auth: SshAuthMethod::PrivateKeyPem {
                pem: priv_pem,
                passphrase: None,
            },
            host_key_sha256: Some(observed_fp),
        },
        pair_res.client_token,
        diag.clone(),
    )
    .expect("ssh client");

    let health = client.health().await.expect("health over ssh");
    assert!(health.ok && health.hc_connected);
    let missions = client.list_missions().await.expect("missions over ssh");
    assert_eq!(missions[0].mission.id, "Muho-Dev");

    let mut term = TerminalSession::connect(
        &client,
        stream::TerminalAttachOptions {
            mission_id: "Muho-Dev".to_string(),
            node_id: "App_dev".to_string(),
            cols: 96,
            rows: 32,
            history: 100,
            observe: true,
            window_id: "mob_ssh_win".to_string(),
        },
    )
    .await
    .expect("ws terminal over ssh");
    assert!(matches!(
        term.next_event().await,
        Some(TerminalWsEvent::Attached { observe: true, .. })
    ));
    assert!(matches!(
        term.next_event().await,
        Some(TerminalWsEvent::Output { data }) if data == b"hello from pty\r\n"
    ));
    term.handle().close().await;

    // 6. Subway reconnect simulation (`poke_reconnect` tears down SSH and rebuilds cleanly)
    client.poke_reconnect().await.expect("poke_reconnect");
    let health_after = client.health().await.expect("health after reconnect");
    assert!(health_after.ok);

    // 7. Token revocation over SSH tunnel MUST block subsequent cached-handle calls immediately
    state.lock().unwrap().revoked = true;
    let rev1 = client.health().await.expect_err("should 401 over ssh");
    assert!(rev1.is_auth_revoked());
    assert_eq!(client.connection_state(), ConnectionState::AuthRevoked);
    let rev2 = client
        .list_missions()
        .await
        .expect_err("cached SSH handle must be blocked after AuthRevoked");
    assert!(matches!(rev2, MuhoClientError::TokenRevoked));

    client.disconnect().await;
    assert_eq!(client.connection_state(), ConnectionState::Disconnected);

    // 8. Diagnostic logs must NEVER contain raw client token or private key
    let exported = diag.export_text();
    assert!(!exported.contains("tok_ssh_secret"));
    assert!(!exported.contains("PRIVATE KEY"));
}
