use crate::servers::{deterministic_proxy_port, random_hex};
use bytes::Bytes;
use http::header::{AUTHORIZATION, CONNECTION, COOKIE, HOST, LOCATION, ORIGIN, SET_COOKIE, UPGRADE};
use http::{HeaderValue, Method, Request, Response, StatusCode, Version};
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as RustlsError, SignatureScheme};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::TlsConnector;

type BoxBody = Full<Bytes>;

#[derive(Debug, Clone)]
pub struct ProxyUpstream {
    pub server_id: String,
    pub server_name: String,
    pub base_url: String,
    pub bearer_token: String,
    pub tls_sha256: Option<String>,
}

struct ProxyState {
    proxy_port: u16,
    cookie_name: String,
    cookie_secret: String,
    bootstrap_codes: Mutex<HashSet<String>>,
    upstream: Mutex<ProxyUpstream>,
}

pub struct LoopbackProxyHandle {
    pub proxy_port: u16,
    state: Arc<ProxyState>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl LoopbackProxyHandle {
    pub fn mint_bootstrap_url(&self) -> String {
        let code = random_hex(32);
        if let Ok(mut guard) = self.state.bootstrap_codes.lock() {
            guard.insert(code.clone());
        }
        format!("http://127.0.0.1:{}/?__muho_pboot={code}", self.proxy_port)
    }

    pub fn update_upstream(&self, next: ProxyUpstream) {
        if let Ok(mut guard) = self.state.upstream.lock() {
            *guard = next;
        }
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for LoopbackProxyHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Debug)]
struct PinnedSha256Verifier {
    expected_hex: String,
}

impl ServerCertVerifier for PinnedSha256Verifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        let mut hasher = Sha256::new();
        hasher.update(end_entity.as_ref());
        let actual: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        let expected = self.expected_hex.trim().to_ascii_lowercase().replace(':', "");
        if constant_time_eq(actual.as_bytes(), expected.as_bytes()) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(RustlsError::General(format!(
                "TLS certificate SHA-256 mismatch (got {actual})"
            )))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn build_tls_connector(tls_sha256: Option<&str>) -> Result<TlsConnector, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = if let Some(pin) = tls_sha256.filter(|s| !s.trim().is_empty()) {
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS protocol config error: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedSha256Verifier {
                expected_hex: pin.to_string(),
            }))
            .with_no_client_auth()
    } else {
        let verifier = rustls_platform_verifier::Verifier::new();
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS protocol config error: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth()
    };
    Ok(TlsConnector::from(Arc::new(config)))
}

trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

async fn connect_upstream_stream(
    parsed: &url::Url,
    tls_sha256: Option<&str>,
) -> Result<Box<dyn AsyncStream>, String> {
    let host = parsed
        .host_str()
        .ok_or_else(|| "Upstream URL missing host".to_string())?;
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "Upstream URL missing port".to_string())?;
    let tcp = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        TcpStream::connect((host, port)),
    )
    .await
    .map_err(|_| format!("连接上游 {host}:{port} 超时"))?
    .map_err(|e| format!("连接上游 {host}:{port} 失败: {e}"))?;

    if parsed.scheme() == "https" {
        let connector = build_tls_connector(tls_sha256)?;
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| format!("无效 TLS 主机名: {host}"))?;
        let tls = connector
            .connect(server_name, tcp)
            .await
            .map_err(|e| format!("TLS 握手失败: {e}"))?;
        Ok(Box::new(tls))
    } else {
        Ok(Box::new(tcp))
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_cookie_value(cookie_header: &str, name: &str) -> Option<String> {
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn is_websocket_upgrade(req: &Request<Incoming>) -> bool {
    let has_upgrade = req
        .headers()
        .get(UPGRADE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false);
    let has_conn = req
        .headers()
        .get(CONNECTION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_ascii_lowercase().contains("upgrade"))
        .unwrap_or(false);
    has_upgrade && has_conn
}

fn text_response(status: StatusCode, msg: &str) -> Response<BoxBody> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(Full::new(Bytes::from(msg.to_string())))
        .unwrap()
}

fn recovery_html_response(status: StatusCode, server_name: &str, reason: &str) -> Response<BoxBody> {
    let escaped_name = server_name.replace('<', "&lt;").replace('>', "&gt;");
    let escaped_reason = reason.replace('<', "&lt;").replace('>', "&gt;");
    let html = format!(
        r#"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Muho · 连接中断</title>
<style>
body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#0f1115;color:#f4f4f6}}
.card{{max-width:460px;padding:24px;border-radius:14px;background:#181b22;border:1px solid rgba(255,255,255,.12)}}
h2{{margin:0 0 8px;font-size:18px}}
p{{margin:0 0 18px;font-size:13px;line-height:1.6;color:#a1a1aa}}
.row{{display:flex;gap:10px}}
button{{padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:#262a36;color:#fff;cursor:pointer;font-size:13px}}
button.primary{{background:#2563eb;border-color:#2563eb}}
</style></head><body><div class="card">
<h2>无法连接到 {escaped_name}</h2>
<p>{escaped_reason}</p>
<div class="row">
<button class="primary" onclick="location.reload()">重试连接</button>
<button onclick="window.__TAURI_INTERNALS__?.invoke('switch_server',{{serverId:'local'}})">一键切回本机 (Local)</button>
</div></div></body></html>"#
    );
    Response::builder()
        .status(status)
        .header("content-type", "text/html; charset=utf-8")
        .body(Full::new(Bytes::from(html)))
        .unwrap()
}

/// Starts a per-server `LoopbackProxy` bound strictly to `127.0.0.1` with deterministic priority port.
pub async fn start_loopback_proxy(
    upstream: ProxyUpstream,
    prefer_port: Option<u16>,
) -> Result<LoopbackProxyHandle, String> {
    let target_port = prefer_port.unwrap_or_else(|| deterministic_proxy_port(&upstream.server_id));
    let listener = match TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], target_port))).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .map_err(|e| format!("无法绑定本机回环代理端口: {e}"))?,
    };
    let proxy_port = listener
        .local_addr()
        .map_err(|e| format!("获取代理端口失败: {e}"))?
        .port();

    let state = Arc::new(ProxyState {
        proxy_port,
        cookie_name: format!("__muho_p_{proxy_port}"),
        cookie_secret: random_hex(32),
        bootstrap_codes: Mutex::new(HashSet::new()),
        upstream: Mutex::new(upstream),
    });

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let state_loop = state.clone();

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { continue };
                    let st = state_loop.clone();
                    tokio::spawn(async move {
                        let io = TokioIo::new(stream);
                        let svc = service_fn(move |req| handle_proxy_request(req, st.clone()));
                        let _ = hyper::server::conn::http1::Builder::new()
                            .serve_connection(io, svc)
                            .with_upgrades()
                            .await;
                    });
                }
            }
        }
    });

    Ok(LoopbackProxyHandle {
        proxy_port,
        state,
        shutdown_tx: Some(shutdown_tx),
    })
}

async fn handle_proxy_request(
    req: Request<Incoming>,
    state: Arc<ProxyState>,
) -> Result<Response<BoxBody>, std::convert::Infallible> {
    let expected_host = format!("127.0.0.1:{}", state.proxy_port);
    let expected_origin = format!("http://127.0.0.1:{}", state.proxy_port);

    // Gate 1: Strict Host check (anti DNS Rebinding)
    let host_ok = req
        .headers()
        .get(HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| h.eq_ignore_ascii_case(&expected_host))
        .unwrap_or(false);
    if !host_ok {
        return Ok(text_response(StatusCode::FORBIDDEN, "Forbidden Host"));
    }

    // One-time proxy bootstrap (`GET /?__muho_pboot=<secret>`)
    if req.method() == Method::GET {
        if let Some(q) = req.uri().query() {
            let mut boot_code: Option<String> = None;
            let mut remaining: Vec<String> = Vec::new();
            for pair in q.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if k == "__muho_pboot" {
                        boot_code = Some(v.to_string());
                        continue;
                    }
                }
                if !pair.is_empty() {
                    remaining.push(pair.to_string());
                }
            }
            if let Some(code) = boot_code {
                let consumed = state
                    .bootstrap_codes
                    .lock()
                    .ok()
                    .map(|mut set| {
                        let matched = set
                            .iter()
                            .find(|c| constant_time_eq(c.as_bytes(), code.as_bytes()))
                            .cloned();
                        if let Some(m) = matched {
                            set.remove(&m);
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);
                if !consumed {
                    return Ok(text_response(
                        StatusCode::UNAUTHORIZED,
                        "Invalid or used proxy bootstrap code",
                    ));
                }
                let next_loc = if remaining.is_empty() {
                    req.uri().path().to_string()
                } else {
                    format!("{}?{}", req.uri().path(), remaining.join("&"))
                };
                let cookie = format!(
                    "{}={}; HttpOnly; SameSite=Strict; Path=/",
                    state.cookie_name, state.cookie_secret
                );
                return Ok(Response::builder()
                    .status(StatusCode::FOUND)
                    .header(SET_COOKIE, cookie)
                    .header(LOCATION, next_loc)
                    .body(Full::new(Bytes::new()))
                    .unwrap());
            }
        }
    }

    // Gate 2: Strict Origin check (anti CSWSH & CSRF)
    let is_ws = is_websocket_upgrade(&req);
    let is_mutation = !matches!(
        *req.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    let origin_header = req.headers().get(ORIGIN).and_then(|v| v.to_str().ok());
    if let Some(origin) = origin_header {
        if origin != expected_origin {
            return Ok(text_response(StatusCode::FORBIDDEN, "Forbidden Origin"));
        }
    } else if is_ws || is_mutation {
        return Ok(text_response(
            StatusCode::FORBIDDEN,
            "Origin header required",
        ));
    }

    // Gate 3: Port-scoped Cookie check (blocks other local processes / cross-port abuse)
    let cookie_ok = req
        .headers()
        .get(COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| extract_cookie_value(raw, &state.cookie_name))
        .map(|val| constant_time_eq(val.as_bytes(), state.cookie_secret.as_bytes()))
        .unwrap_or(false);
    if !cookie_ok {
        return Ok(text_response(
            StatusCode::UNAUTHORIZED,
            "Proxy session cookie required",
        ));
    }

    let upstream = match state.upstream.lock() {
        Ok(g) => g.clone(),
        Err(_) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "Proxy lock poisoned")),
    };

    if is_ws {
        return Ok(handle_websocket_proxy(req, upstream).await);
    }

    Ok(handle_http_proxy(req, upstream).await)
}

async fn handle_http_proxy(req: Request<Incoming>, upstream: ProxyUpstream) -> Response<BoxBody> {
    let parsed = match url::Url::parse(&upstream.base_url) {
        Ok(u) => u,
        Err(e) => return text_response(StatusCode::BAD_GATEWAY, &format!("Invalid upstream URL: {e}")),
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());
    let is_root_doc = req.method() == Method::GET && (req.uri().path() == "/" || !req.uri().path().starts_with("/api/"));

    let method = req.method().clone();
    let incoming_headers = req.headers().clone();
    let body_bytes = match req.into_body().collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(e) => return text_response(StatusCode::BAD_REQUEST, &format!("Read body failed: {e}")),
    };

    let stream = match connect_upstream_stream(&parsed, upstream.tls_sha256.as_deref()).await {
        Ok(s) => s,
        Err(err) => {
            if is_root_doc {
                return recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &err);
            }
            return text_response(StatusCode::BAD_GATEWAY, &err);
        }
    };

    let io = TokioIo::new(stream);
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(io).await {
        Ok(pair) => pair,
        Err(e) => {
            let msg = format!("Upstream HTTP handshake failed: {e}");
            return if is_root_doc {
                recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &msg)
            } else {
                text_response(StatusCode::BAD_GATEWAY, &msg)
            };
        }
    };
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };

    let mut out_req_builder = Request::builder()
        .method(method)
        .uri(path_and_query)
        .version(Version::HTTP_11)
        .header(HOST, upstream_host)
        .header(AUTHORIZATION, format!("Bearer {}", upstream.bearer_token));

    // Forward headers while STRICTLY STRIPPING Cookie, Origin, Host, Authorization (ADR-0010 P0-1/P0-2)
    for (name, val) in incoming_headers.iter() {
        if name == COOKIE || name == ORIGIN || name == HOST || name == AUTHORIZATION {
            continue;
        }
        out_req_builder = out_req_builder.header(name, val);
    }

    let out_req = match out_req_builder.body(Full::new(body_bytes)) {
        Ok(r) => r,
        Err(e) => return text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("Build upstream req failed: {e}")),
    };

    let up_res = match sender.send_request(out_req).await {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("Upstream request failed: {e}");
            return if is_root_doc {
                recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &msg)
            } else {
                text_response(StatusCode::BAD_GATEWAY, &msg)
            };
        }
    };

    let status = up_res.status();
    if status == StatusCode::UNAUTHORIZED && is_root_doc {
        return recovery_html_response(
            StatusCode::UNAUTHORIZED,
            &upstream.server_name,
            "客户端令牌已失效或被远端 Server 吊销，请重新配对或切回本机。",
        );
    }

    let up_headers = up_res.headers().clone();
    let res_bytes = match up_res.into_body().collect().await {
        Ok(c) => c.to_bytes(),
        Err(e) => return text_response(StatusCode::BAD_GATEWAY, &format!("Upstream body read failed: {e}")),
    };

    let mut resp_builder = Response::builder().status(status);
    // STRICTLY STRIP Set-Cookie from upstream responses (ADR-0010 P0-2)
    for (name, val) in up_headers.iter() {
        if name == SET_COOKIE || name == http::header::TRANSFER_ENCODING || name == http::header::CONTENT_LENGTH {
            continue;
        }
        resp_builder = resp_builder.header(name, val);
    }
    resp_builder
        .body(Full::new(res_bytes))
        .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "Build response failed"))
}

async fn handle_websocket_proxy(
    mut req: Request<Incoming>,
    upstream: ProxyUpstream,
) -> Response<BoxBody> {
    let parsed = match url::Url::parse(&upstream.base_url) {
        Ok(u) => u,
        Err(e) => return text_response(StatusCode::BAD_GATEWAY, &format!("Invalid upstream URL: {e}")),
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());
    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };

    let mut up_stream = match connect_upstream_stream(&parsed, upstream.tls_sha256.as_deref()).await {
        Ok(s) => s,
        Err(err) => return text_response(StatusCode::BAD_GATEWAY, &err),
    };

    // Build raw HTTP/1.1 Upgrade request with Origin & Cookie STRIPPED and Bearer INJECTED
    let mut raw_req = format!(
        "GET {path_and_query} HTTP/1.1\r\nHost: {upstream_host}\r\nAuthorization: Bearer {}\r\n",
        upstream.bearer_token
    );
    for (name, val) in req.headers().iter() {
        if name == COOKIE || name == ORIGIN || name == HOST || name == AUTHORIZATION {
            continue;
        }
        if let Ok(v_str) = val.to_str() {
            raw_req.push_str(&format!("{}: {}\r\n", name.as_str(), v_str));
        }
    }
    raw_req.push_str("\r\n");

    if let Err(e) = up_stream.write_all(raw_req.as_bytes()).await {
        return text_response(StatusCode::BAD_GATEWAY, &format!("WS upstream write failed: {e}"));
    }

    // Read upstream HTTP status line and headers
    let mut reader = BufReader::new(up_stream);
    let mut status_line = String::new();
    if let Err(e) = reader.read_line(&mut status_line).await {
        return text_response(StatusCode::BAD_GATEWAY, &format!("WS upstream read failed: {e}"));
    }
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .and_then(|c| StatusCode::from_u16(c).ok())
        .unwrap_or(StatusCode::BAD_GATEWAY);

    let mut resp_headers: Vec<(String, String)> = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            // Strip Set-Cookie on WS handshake too
            if !k.trim().eq_ignore_ascii_case("set-cookie") {
                resp_headers.push((k.trim().to_string(), v.trim().to_string()));
            }
        }
    }

    if status_code != StatusCode::SWITCHING_PROTOCOLS {
        return text_response(status_code, status_line.trim());
    }

    let mut res_builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
    for (k, v) in resp_headers {
        if let Ok(hv) = HeaderValue::from_str(&v) {
            res_builder = res_builder.header(k, hv);
        }
    }

    let on_upgrade = hyper::upgrade::on(&mut req);
    tokio::spawn(async move {
        if let Ok(upgraded) = on_upgrade.await {
            let mut client_io = TokioIo::new(upgraded);
            // Flush any buffered bytes already read by BufReader before bidirectional copy
            let buffered = reader.buffer().to_vec();
            let mut raw_upstream = reader.into_inner();
            if !buffered.is_empty() {
                if client_io.write_all(&buffered).await.is_err() {
                    return;
                }
            }
            let _ = tokio::io::copy_bidirectional(&mut client_io, &mut raw_upstream).await;
        }
    });

    res_builder.body(Full::new(Bytes::new())).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn raw_http_call(port: u16, raw_request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(raw_request.as_bytes()).await.unwrap();
        let _ = stream.flush().await;
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        loop {
            match tokio::time::timeout(std::time::Duration::from_millis(300), stream.read(&mut tmp)).await {
                Ok(Ok(0)) | Err(_) => break,
                Ok(Ok(n)) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if raw_request.to_ascii_lowercase().contains("connection: upgrade")
                        && buf.windows(4).any(|w| w == b"\r\n\r\n")
                    {
                        break;
                    }
                }
                Ok(Err(_)) => break,
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    }

    #[tokio::test]
    async fn enforces_three_layer_gate_and_strips_cookies_and_origin() {
        // Fake upstream server echoing received headers and setting a forbidden Set-Cookie
        let up_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = up_listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req_txt = String::from_utf8_lossy(&buf[..n]).to_string();
                    let body = req_txt;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nSet-Cookie: muho_session=EVIL_OVERWRITE; Path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = s.write_all(resp.as_bytes()).await;
                });
            }
        });

        let mut proxy = start_loopback_proxy(
            ProxyUpstream {
                server_id: "test-srv".to_string(),
                server_name: "Test Server".to_string(),
                base_url: format!("http://127.0.0.1:{up_port}"),
                bearer_token: "mct1_secret_token".to_string(),
                tls_sha256: None,
            },
            Some(0),
        )
        .await
        .expect("proxy start");
        let p = proxy.proxy_port;

        // 1. DNS Rebinding wrong Host -> 403
        let bad_host = raw_http_call(p, "GET / HTTP/1.1\r\nHost: evil.local\r\nConnection: close\r\n\r\n").await;
        assert!(bad_host.starts_with("HTTP/1.1 403"));

        // 2. Missing cookie -> 401
        let no_cookie = raw_http_call(
            p,
            &format!("GET /api/ui/health HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(no_cookie.starts_with("HTTP/1.1 401"));

        // 3. Bootstrap exchange -> issues port-scoped cookie (single-use)
        let boot_url = proxy.mint_bootstrap_url();
        let boot_query = boot_url.split('?').nth(1).unwrap();
        let boot_res = raw_http_call(
            p,
            &format!("GET /?{boot_query} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(boot_res.starts_with("HTTP/1.1 302"));
        let cookie_line = boot_res
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"))
            .expect("set-cookie header");
        let proxy_cookie = cookie_line
            .split(':')
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .trim()
            .to_string();
        assert!(proxy_cookie.starts_with(&format!("__muho_p_{p}=")));

        // Replay bootstrap must fail -> 401
        let replay = raw_http_call(
            p,
            &format!("GET /?{boot_query} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(replay.starts_with("HTTP/1.1 401"));

        // 4. Evil Origin CSWSH WebSocket upgrade even WITH valid proxy cookie -> 403!
        let cswsh = raw_http_call(
            p,
            &format!(
                "GET /ws/nodes/n1/terminal HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: https://evil.com\r\nCookie: {proxy_cookie}\r\n\r\n"
            ),
        )
        .await;
        assert!(
            cswsh.starts_with("HTTP/1.1 403"),
            "expected 403 for CSWSH WS upgrade, got: {cswsh:?}"
        );

        // 5. Valid POST with local master Cookie ALSO present -> upstream receives Bearer, ZERO Cookie, ZERO Origin; client receives ZERO Set-Cookie!
        let ok_post = raw_http_call(
            p,
            &format!(
                "POST /api/ui/test HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://127.0.0.1:{p}\r\nCookie: muho_session=LOCAL_MASTER_SECRET; {proxy_cookie}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            ),
        )
        .await;
        assert!(ok_post.starts_with("HTTP/1.1 200"));
        let (resp_hdrs, resp_body) = ok_post.split_once("\r\n\r\n").unwrap();
        assert!(!resp_hdrs.to_ascii_lowercase().contains("set-cookie:"));
        assert!(
            resp_body
                .to_ascii_lowercase()
                .contains("authorization: bearer mct1_secret_token"),
            "expected injected Bearer header, got: {resp_body:?}"
        );
        assert!(!resp_body.contains("LOCAL_MASTER_SECRET"));
        assert!(!resp_body.to_ascii_lowercase().contains("\r\norigin:"));
        assert!(!resp_body.to_ascii_lowercase().contains("\r\ncookie:"));

        proxy.shutdown();
    }
}
