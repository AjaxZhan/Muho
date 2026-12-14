use crate::api::{encode_uri_component, MuhoClient};
use crate::error::{MuhoClientError, Result};
use futures_util::{SinkExt, StreamExt};
use http::header::{AUTHORIZATION, HOST};
use http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::{Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::tungstenite::Message;

const WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(8);
const WS_CLOSE_TIMEOUT: Duration = Duration::from_secs(1);
const WS_PING_INTERVAL: Duration = Duration::from_secs(15);
const WS_SILENCE_TIMEOUT: Duration = Duration::from_secs(35);
const WS_TOKEN_REVOKED_CODE: u16 = 4001;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalWsEvent {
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

#[derive(Debug, Clone)]
pub enum TerminalCommand {
    Input(String),
    Takeover { cols: u16, rows: u16 },
    Release,
    Resize { cols: u16, rows: u16 },
    Focus(bool),
    Close,
}

#[derive(Debug, Clone)]
pub struct TerminalAttachOptions {
    pub mission_id: String,
    pub node_id: String,
    pub cols: u16,
    pub rows: u16,
    pub history: u32,
    pub observe: bool,
    pub window_id: String,
}

fn map_ws_handshake_error(client: &MuhoClient, label: &str, err: WsError) -> MuhoClientError {
    if let WsError::Http(resp) = &err {
        if resp.status() == StatusCode::UNAUTHORIZED {
            client.transport().mark_auth_revoked();
            return MuhoClientError::Unauthorized(format!("{label}: HTTP 401"));
        }
    }
    MuhoClientError::Network(format!("{label}: {err}"))
}

async fn send_ws_bounded<S>(ws_write: &mut S, msg: Message, timeout: Duration) -> bool
where
    S: futures_util::Sink<Message> + Unpin,
{
    matches!(tokio::time::timeout(timeout, ws_write.send(msg)).await, Ok(Ok(())))
}

pub struct TerminalSession {
    cmd_tx: mpsc::Sender<TerminalCommand>,
    event_rx: mpsc::Receiver<TerminalWsEvent>,
}

impl TerminalSession {
    /// Connects to `/ws/nodes/:nid/terminal` over any `MuhoTransport` (Direct or `russh`).
    pub async fn connect(client: &MuhoClient, opts: TerminalAttachOptions) -> Result<Self> {
        let query = format!(
            "mission={}&cols={}&rows={}&history={}&observe={}&window_id={}",
            encode_uri_component(&opts.mission_id),
            opts.cols.max(20),
            opts.rows.max(5),
            opts.history.clamp(50, 5000),
            if opts.observe { "true" } else { "false" },
            encode_uri_component(&opts.window_id),
        );
        let ws_path = format!(
            "{}/ws/nodes/{}/terminal?{query}",
            client.transport().base_path(),
            encode_uri_component(&opts.node_id),
        );
        let ws_url = format!(
            "{}://{}{}",
            client.transport().ws_scheme(),
            client.transport().host_header(),
            ws_path
        );

        let mut req = ws_url
            .into_client_request()
            .map_err(|e| MuhoClientError::InvalidInput(format!("构造 WS 请求失败: {e}")))?;
        req.headers_mut().insert(
            HOST,
            client
                .transport()
                .host_header()
                .parse()
                .map_err(|e| MuhoClientError::InvalidInput(format!("无效 Host 头: {e}")))?,
        );
        if !client.bearer_token().trim().is_empty() {
            req.headers_mut().insert(
                AUTHORIZATION,
                format!("Bearer {}", client.bearer_token().trim())
                    .parse()
                    .map_err(|e| {
                        MuhoClientError::InvalidInput(format!("无效 Authorization 头: {e}"))
                    })?,
            );
        }

        let stream = client.transport().open_stream().await?;
        let (ws_stream, _) = tokio::time::timeout(
            WS_HANDSHAKE_TIMEOUT,
            tokio_tungstenite::client_async(req, stream),
        )
        .await
        .map_err(|_| MuhoClientError::Timeout("终端 WebSocket 握手超时".to_string()))?
        .map_err(|e| map_ws_handshake_error(client, "终端 WebSocket 握手失败", e))?;

        let (mut ws_write, mut ws_read) = ws_stream.split();
        let (cmd_tx, mut cmd_rx) = mpsc::channel::<TerminalCommand>(128);
        let (event_tx, event_rx) = mpsc::channel::<TerminalWsEvent>(256);

        let transport = client.transport().clone();
        let diag = client.diag().clone();
        let node_id = opts.node_id.clone();

        tokio::spawn(async move {
            let mut ping_tick = tokio::time::interval(WS_PING_INTERVAL);
            ping_tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
            ping_tick.tick().await; // consume immediate first tick
            let mut last_rx_at = Instant::now();

            loop {
                tokio::select! {
                    () = event_tx.closed() => {
                        let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                        break;
                    }
                    _ = ping_tick.tick() => {
                        if last_rx_at.elapsed() >= WS_SILENCE_TIMEOUT {
                            diag.warn("ws.terminal", format!("节点 {node_id} 心跳超时（>{}s 无响应），主动断开重连", WS_SILENCE_TIMEOUT.as_secs()));
                            let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                            let _ = event_tx.send(TerminalWsEvent::Closed {
                                reason: "heartbeat_timeout".to_string(),
                            }).await;
                            break;
                        }
                        if !send_ws_bounded(&mut ws_write, Message::Ping(Vec::new().into()), WS_WRITE_TIMEOUT).await {
                            let _ = event_tx.send(TerminalWsEvent::Closed {
                                reason: "ping_write_timeout".to_string(),
                            }).await;
                            break;
                        }
                    }
                    maybe_cmd = cmd_rx.recv() => {
                        match maybe_cmd {
                            Some(TerminalCommand::Input(data)) => {
                                let payload = serde_json::json!({ "type": "input", "data": data }).to_string();
                                if !send_ws_bounded(&mut ws_write, Message::Text(payload.into()), WS_WRITE_TIMEOUT).await {
                                    let _ = event_tx.send(TerminalWsEvent::Closed {
                                        reason: "write_timeout".to_string(),
                                    }).await;
                                    break;
                                }
                            }
                            Some(TerminalCommand::Takeover { cols, rows }) => {
                                let payload = serde_json::json!({ "type": "takeover", "cols": cols, "rows": rows }).to_string();
                                if !send_ws_bounded(&mut ws_write, Message::Text(payload.into()), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Release) => {
                                let payload = serde_json::json!({ "type": "release" }).to_string();
                                if !send_ws_bounded(&mut ws_write, Message::Text(payload.into()), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Resize { cols, rows }) => {
                                let payload = serde_json::json!({ "type": "resize", "cols": cols, "rows": rows }).to_string();
                                if !send_ws_bounded(&mut ws_write, Message::Text(payload.into()), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Focus(focused)) => {
                                let payload = serde_json::json!({ "type": "focus", "focused": focused }).to_string();
                                if !send_ws_bounded(&mut ws_write, Message::Text(payload.into()), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Close) | None => {
                                let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                                break;
                            }
                        }
                    }
                    maybe_msg = ws_read.next() => {
                        match maybe_msg {
                            Some(Ok(Message::Binary(bytes))) => {
                                last_rx_at = Instant::now();
                                if event_tx.send(TerminalWsEvent::Output { data: bytes.to_vec() }).await.is_err() {
                                    break;
                                }
                            }
                            Some(Ok(Message::Text(text))) => {
                                last_rx_at = Instant::now();
                                if let Some(ev) = parse_terminal_control_frame(&text) {
                                    if event_tx.send(ev).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            Some(Ok(Message::Ping(payload))) => {
                                last_rx_at = Instant::now();
                                if !send_ws_bounded(&mut ws_write, Message::Pong(payload), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(Ok(Message::Pong(_))) => {
                                last_rx_at = Instant::now();
                            }
                            Some(Ok(Message::Close(frame))) => {
                                if let Some(cf) = frame {
                                    if u16::from(cf.code) == WS_TOKEN_REVOKED_CODE {
                                        transport.mark_auth_revoked();
                                        let _ = event_tx.send(TerminalWsEvent::AuthRevoked).await;
                                        break;
                                    }
                                    let _ = event_tx.send(TerminalWsEvent::Closed {
                                        reason: cf.reason.to_string(),
                                    }).await;
                                } else {
                                    let _ = event_tx.send(TerminalWsEvent::Closed {
                                        reason: "closed".to_string(),
                                    }).await;
                                }
                                break;
                            }
                            Some(Ok(Message::Frame(_))) => {
                                last_rx_at = Instant::now();
                            }
                            Some(Err(e)) => {
                                diag.warn("ws.terminal", format!("节点 {node_id} 终端连接中断: {e}"));
                                let _ = event_tx.send(TerminalWsEvent::Closed {
                                    reason: format!("stream_error: {e}"),
                                }).await;
                                break;
                            }
                            None => {
                                let _ = event_tx.send(TerminalWsEvent::Closed {
                                    reason: "eof".to_string(),
                                }).await;
                                break;
                            }
                        }
                    }
                }
            }
        });

        Ok(Self { cmd_tx, event_rx })
    }

    pub fn split(self) -> (TerminalHandle, mpsc::Receiver<TerminalWsEvent>) {
        (TerminalHandle { cmd_tx: self.cmd_tx }, self.event_rx)
    }

    pub async fn next_event(&mut self) -> Option<TerminalWsEvent> {
        self.event_rx.recv().await
    }

    pub fn handle(&self) -> TerminalHandle {
        TerminalHandle {
            cmd_tx: self.cmd_tx.clone(),
        }
    }
}

#[derive(Clone)]
pub struct TerminalHandle {
    cmd_tx: mpsc::Sender<TerminalCommand>,
}

impl TerminalHandle {
    pub async fn send_input(&self, data: impl Into<String>) -> Result<()> {
        self.cmd_tx
            .send(TerminalCommand::Input(data.into()))
            .await
            .map_err(|_| MuhoClientError::Cancelled("终端会话已关闭".to_string()))
    }

    pub async fn takeover(&self, cols: u16, rows: u16) -> Result<()> {
        self.cmd_tx
            .send(TerminalCommand::Takeover { cols, rows })
            .await
            .map_err(|_| MuhoClientError::Cancelled("终端会话已关闭".to_string()))
    }

    pub async fn release(&self) -> Result<()> {
        self.cmd_tx
            .send(TerminalCommand::Release)
            .await
            .map_err(|_| MuhoClientError::Cancelled("终端会话已关闭".to_string()))
    }

    pub async fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.cmd_tx
            .send(TerminalCommand::Resize { cols, rows })
            .await
            .map_err(|_| MuhoClientError::Cancelled("终端会话已关闭".to_string()))
    }

    pub async fn focus(&self, focused: bool) -> Result<()> {
        self.cmd_tx
            .send(TerminalCommand::Focus(focused))
            .await
            .map_err(|_| MuhoClientError::Cancelled("终端会话已关闭".to_string()))
    }

    pub async fn close(&self) {
        let _ = self.cmd_tx.send(TerminalCommand::Close).await;
    }
}

fn parse_terminal_control_frame(text: &str) -> Option<TerminalWsEvent> {
    let val: Value = serde_json::from_str(text).ok()?;
    let kind = val.get("type")?.as_str()?;
    match kind {
        "attached" => Some(TerminalWsEvent::Attached {
            terminal: val
                .get("terminal")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            observe: val.get("observe").and_then(Value::as_bool).unwrap_or(true),
            cols: val.get("cols").and_then(Value::as_u64).unwrap_or(80) as u16,
            rows: val.get("rows").and_then(Value::as_u64).unwrap_or(24) as u16,
        }),
        "mode" => Some(TerminalWsEvent::Mode {
            observe: val.get("observe").and_then(Value::as_bool).unwrap_or(true),
        }),
        "resize" => Some(TerminalWsEvent::Resize {
            cols: val.get("cols").and_then(Value::as_u64).unwrap_or(80) as u16,
            rows: val.get("rows").and_then(Value::as_u64).unwrap_or(24) as u16,
        }),
        "closed" => Some(TerminalWsEvent::Closed {
            reason: val
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("closed")
                .to_string(),
        }),
        "error" => Some(TerminalWsEvent::Error {
            message: val
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown terminal error")
                .to_string(),
        }),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Mission Events WebSocket Stream (`/ws/missions/:id/events`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissionWsEvent {
    pub event_type: String,
    pub node_id: Option<String>,
    pub raw_json: String,
    pub auth_revoked: bool,
    pub closed_reason: Option<String>,
}

pub struct MissionEventStream {
    stop_tx: mpsc::Sender<()>,
    event_rx: mpsc::Receiver<MissionWsEvent>,
}

impl MissionEventStream {
    pub async fn connect(client: &MuhoClient, mission_id: &str) -> Result<Self> {
        let ws_path = format!(
            "{}/ws/missions/{}/events",
            client.transport().base_path(),
            encode_uri_component(mission_id),
        );
        let ws_url = format!(
            "{}://{}{}",
            client.transport().ws_scheme(),
            client.transport().host_header(),
            ws_path
        );

        let mut req = ws_url
            .into_client_request()
            .map_err(|e| MuhoClientError::InvalidInput(format!("构造 Mission WS 请求失败: {e}")))?;
        req.headers_mut().insert(
            HOST,
            client
                .transport()
                .host_header()
                .parse()
                .map_err(|e| MuhoClientError::InvalidInput(format!("无效 Host 头: {e}")))?,
        );
        if !client.bearer_token().trim().is_empty() {
            req.headers_mut().insert(
                AUTHORIZATION,
                format!("Bearer {}", client.bearer_token().trim())
                    .parse()
                    .map_err(|e| {
                        MuhoClientError::InvalidInput(format!("无效 Authorization 头: {e}"))
                    })?,
            );
        }

        let stream = client.transport().open_stream().await?;
        let (ws_stream, _) = tokio::time::timeout(
            WS_HANDSHAKE_TIMEOUT,
            tokio_tungstenite::client_async(req, stream),
        )
        .await
        .map_err(|_| MuhoClientError::Timeout("Mission 事件流握手超时".to_string()))?
        .map_err(|e| map_ws_handshake_error(client, "Mission 事件流握手失败", e))?;

        let (mut ws_write, mut ws_read) = ws_stream.split();
        let (stop_tx, mut stop_rx) = mpsc::channel::<()>(1);
        let (event_tx, event_rx) = mpsc::channel::<MissionWsEvent>(128);
        let transport = client.transport().clone();
        let diag = client.diag().clone();
        let mid = mission_id.to_string();

        tokio::spawn(async move {
            let mut ping_tick = tokio::time::interval(WS_PING_INTERVAL);
            ping_tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
            ping_tick.tick().await;
            let mut last_rx_at = Instant::now();

            loop {
                tokio::select! {
                    () = event_tx.closed() => {
                        let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                        break;
                    }
                    _ = stop_rx.recv() => {
                        let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                        break;
                    }
                    _ = ping_tick.tick() => {
                        if last_rx_at.elapsed() >= WS_SILENCE_TIMEOUT {
                            diag.warn("ws.mission", format!("Mission {mid} 事件流心跳超时，主动断开重连"));
                            let _ = send_ws_bounded(&mut ws_write, Message::Close(None), WS_CLOSE_TIMEOUT).await;
                            let _ = event_tx.send(MissionWsEvent {
                                event_type: "closed".to_string(),
                                node_id: None,
                                raw_json: String::new(),
                                auth_revoked: false,
                                closed_reason: Some("heartbeat_timeout".to_string()),
                            }).await;
                            break;
                        }
                        if !send_ws_bounded(&mut ws_write, Message::Ping(Vec::new().into()), WS_WRITE_TIMEOUT).await {
                            let _ = event_tx.send(MissionWsEvent {
                                event_type: "closed".to_string(),
                                node_id: None,
                                raw_json: String::new(),
                                auth_revoked: false,
                                closed_reason: Some("ping_write_timeout".to_string()),
                            }).await;
                            break;
                        }
                    }
                    maybe_msg = ws_read.next() => {
                        match maybe_msg {
                            Some(Ok(Message::Text(text))) => {
                                last_rx_at = Instant::now();
                                let val = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
                                let ev = MissionWsEvent {
                                    event_type: val
                                        .get("type")
                                        .and_then(Value::as_str)
                                        .unwrap_or("unknown")
                                        .to_string(),
                                    node_id: val
                                        .get("nodeId")
                                        .or_else(|| val.get("node_id"))
                                        .and_then(Value::as_str)
                                        .map(String::from),
                                    raw_json: text.to_string(),
                                    auth_revoked: false,
                                    closed_reason: None,
                                };
                                if event_tx.send(ev).await.is_err() {
                                    break;
                                }
                            }
                            Some(Ok(Message::Ping(p))) => {
                                last_rx_at = Instant::now();
                                if !send_ws_bounded(&mut ws_write, Message::Pong(p), WS_WRITE_TIMEOUT).await {
                                    break;
                                }
                            }
                            Some(Ok(Message::Pong(_))) => {
                                last_rx_at = Instant::now();
                            }
                            Some(Ok(Message::Close(frame))) => {
                                let revoked = frame
                                    .as_ref()
                                    .map(|f| u16::from(f.code) == WS_TOKEN_REVOKED_CODE)
                                    .unwrap_or(false);
                                if revoked {
                                    transport.mark_auth_revoked();
                                }
                                let _ = event_tx.send(MissionWsEvent {
                                    event_type: if revoked { "auth_revoked".to_string() } else { "closed".to_string() },
                                    node_id: None,
                                    raw_json: String::new(),
                                    auth_revoked: revoked,
                                    closed_reason: frame.map(|f| f.reason.to_string()),
                                }).await;
                                break;
                            }
                            Some(Ok(_)) => {
                                last_rx_at = Instant::now();
                            }
                            Some(Err(e)) => {
                                let _ = event_tx.send(MissionWsEvent {
                                    event_type: "closed".to_string(),
                                    node_id: None,
                                    raw_json: String::new(),
                                    auth_revoked: false,
                                    closed_reason: Some(e.to_string()),
                                }).await;
                                break;
                            }
                            None => break,
                        }
                    }
                }
            }
        });

        Ok(Self { stop_tx, event_rx })
    }

    pub async fn next_event(&mut self) -> Option<MissionWsEvent> {
        self.event_rx.recv().await
    }

    pub async fn close(&self) {
        let _ = self.stop_tx.send(()).await;
    }
}
