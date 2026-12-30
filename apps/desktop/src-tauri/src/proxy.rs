use crate::locale::{tr, tr_format, Locale};
use crate::servers::{deterministic_proxy_port, random_hex};
use bytes::Bytes;
use http::header::{
    ACCEPT, AUTHORIZATION, CONNECTION, CONTENT_LENGTH, CONTENT_TYPE, COOKIE, HOST, ORIGIN,
    SET_COOKIE, TRANSFER_ENCODING, UPGRADE,
};
use http::{HeaderName, HeaderValue, Method, Request, Response, StatusCode, Version};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as RustlsError, SignatureScheme};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};
use tokio_rustls::TlsConnector;

type BoxBody = Full<Bytes>;

const MAX_WS_HEADERS: usize = 128;
const MAX_WS_HEADER_BYTES: usize = 32 * 1024;
const MAX_BOOTSTRAP_CODES: usize = 16;
const BOOTSTRAP_CODE_TTL: Duration = Duration::from_secs(60);
const MAX_IDLE_UPSTREAM_CONNS: usize = 8;
const UPSTREAM_IDLE_TTL: Duration = Duration::from_secs(45);
const MAX_PROXY_CONCURRENT_CONNS: usize = 256;
const MAX_PROXY_REQ_BODY_BYTES: usize = 24 * 1024 * 1024;
const MAX_PROXY_RES_BODY_BYTES: usize = 32 * 1024 * 1024;
const MAX_PROXY_DOWNLOAD_BODY_BYTES: usize = 128 * 1024 * 1024;
const MUHO_MARK_SVG: &str = include_str!("../../splash/muho-mark.svg");

#[derive(Debug, Clone)]
pub struct ProxyUpstream {
    pub server_id: String,
    pub server_name: String,
    pub base_url: String,
    pub bearer_token: String,
    pub tls_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UpstreamPoolKey {
    base_url: String,
    tls_sha256: Option<String>,
}

struct PooledUpstreamSender {
    key: UpstreamPoolKey,
    sender: hyper::client::conn::http1::SendRequest<BoxBody>,
    idle_since: Instant,
}

struct ProxyState {
    traffic: Arc<TrafficCounters>,
    proxy_port: u16,
    cookie_name: String,
    cookie_secret: String,
    bootstrap_codes: Mutex<HashMap<String, Instant>>,
    upstream: Mutex<ProxyUpstream>,
    cached_tls: Mutex<(Option<String>, Option<TlsConnector>)>,
    upstream_pool: Mutex<Vec<PooledUpstreamSender>>,
    shutdown_rx: watch::Receiver<bool>,
}

pub struct LoopbackProxyHandle {
    pub proxy_port: u16,
    state: Arc<ProxyState>,
    shutdown_tx: Option<watch::Sender<bool>>,
}

impl LoopbackProxyHandle {
    pub fn traffic(&self) -> ProxyTraffic {
        self.state.traffic.snapshot()
    }

    pub fn mint_bootstrap_url(&self) -> String {
        let code = random_hex(32);
        let now = Instant::now();
        if let Ok(mut guard) = self.state.bootstrap_codes.lock() {
            guard.retain(|_, exp| *exp > now);
            while guard.len() >= MAX_BOOTSTRAP_CODES {
                if let Some(oldest_key) = guard
                    .iter()
                    .min_by_key(|(_, exp)| **exp)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest_key);
                } else {
                    break;
                }
            }
            guard.insert(code.clone(), now + BOOTSTRAP_CODE_TTL);
        }
        format!("http://127.0.0.1:{}/?__muho_pboot={code}", self.proxy_port)
    }

    pub fn update_upstream(&self, next: ProxyUpstream) {
        let next_pin = next.tls_sha256.clone();
        let next_base = next.base_url.clone();
        let mut upstream_changed = true;
        if let Ok(mut guard) = self.state.upstream.lock() {
            upstream_changed = guard.base_url != next_base || guard.tls_sha256 != next_pin;
            *guard = next;
        }
        if upstream_changed {
            if let Ok(mut pool) = self.state.upstream_pool.lock() {
                pool.clear();
            }
        }
        if let Ok(mut tls_guard) = self.state.cached_tls.lock() {
            if tls_guard.0 != next_pin {
                *tls_guard = (next_pin, None);
            }
        }
    }

    pub fn upstream_snapshot(&self) -> Option<ProxyUpstream> {
        self.state.upstream.lock().ok().map(|g| g.clone())
    }

    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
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
        #[allow(deprecated)]
        let algs = &rustls::crypto::ring::default_provider().signature_verification_algorithms;
        rustls::crypto::verify_tls12_signature(message, cert, dss, algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        #[allow(deprecated)]
        let algs = &rustls::crypto::ring::default_provider().signature_verification_algorithms;
        rustls::crypto::verify_tls13_signature(message, cert, dss, algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        #[allow(deprecated)]
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// Builds a shared `rustls::ClientConfig` trusting OS Keychain / system CAs (via `rustls-platform-verifier`)
/// or pinning a specific leaf certificate SHA-256 when `tls_sha256` is configured.
pub fn build_tls_client_config(tls_sha256: Option<&str>) -> Result<Arc<rustls::ClientConfig>, String> {
    #[allow(deprecated)]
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
    Ok(Arc::new(config))
}

fn get_or_build_tls_connector(
    state: &ProxyState,
    tls_sha256: Option<&str>,
) -> Result<TlsConnector, String> {
    let want = tls_sha256.map(String::from);
    if let Ok(guard) = state.cached_tls.lock() {
        if guard.0 == want {
            if let Some(ref conn) = guard.1 {
                return Ok(conn.clone());
            }
        }
    }
    let cfg = build_tls_client_config(tls_sha256)?;
    let connector = TlsConnector::from(cfg);
    if let Ok(mut guard) = state.cached_tls.lock() {
        *guard = (want, Some(connector.clone()));
    }
    Ok(connector)
}

trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

#[derive(Default)]
struct TrafficCounters {
    sent: AtomicU64,
    received: AtomicU64,
}

#[derive(serde::Serialize)]
pub struct ProxyTraffic {
    sent: u64,
    received: u64,
}

impl TrafficCounters {
    fn snapshot(&self) -> ProxyTraffic {
        ProxyTraffic {
            sent: self.sent.load(Ordering::Relaxed),
            received: self.received.load(Ordering::Relaxed),
        }
    }
}

// Count completed upstream I/O, including partial writes and streaming WS frames.
// Retain only the counters so pooled connections never keep ProxyState alive.
struct MeteredStream {
    inner: Box<dyn AsyncStream>,
    traffic: Arc<TrafficCounters>,
}

impl AsyncRead for MeteredStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        std::task::ready!(Pin::new(&mut self.inner).poll_read(cx, buf))?;
        let count = buf.filled().len() - before;
        self.traffic.received.fetch_add(count as u64, Ordering::Relaxed);
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for MeteredStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let count = std::task::ready!(Pin::new(&mut self.inner).poll_write(cx, buf))?;
        self.traffic.sent.fetch_add(count as u64, Ordering::Relaxed);
        Poll::Ready(Ok(count))
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[std::io::IoSlice<'_>],
    ) -> Poll<std::io::Result<usize>> {
        let count = std::task::ready!(Pin::new(&mut self.inner).poll_write_vectored(cx, bufs))?;
        self.traffic.sent.fetch_add(count as u64, Ordering::Relaxed);
        Poll::Ready(Ok(count))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

async fn connect_upstream_stream_with_connector(
    parsed: &url::Url,
    tls_connector: Option<TlsConnector>,
) -> Result<Box<dyn AsyncStream>, String> {
    let host = parsed
        .host_str()
        .ok_or_else(|| "Upstream URL missing host".to_string())?;
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "Upstream URL missing port".to_string())?;
    let tcp = tokio::time::timeout(Duration::from_secs(8), TcpStream::connect((host, port)))
        .await
        .map_err(|_| {
            tr_format!(
                "连接上游 {host}:{port} 超时",
                "Connection to {host}:{port} timed out"
            )
        })?
        .map_err(|e| {
            tr_format!(
                "连接上游 {host}:{port} 失败: {e}",
                "Could not connect to {host}:{port}: {e}"
            )
        })?;
    let _ = tcp.set_nodelay(true);

    if parsed.scheme() == "https" {
        let connector = tls_connector.ok_or_else(|| "TLS connector unavailable".to_string())?;
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| tr_format!("无效 TLS 主机名: {host}", "Invalid TLS hostname: {host}"))?;
        let tls = tokio::time::timeout(Duration::from_secs(8), connector.connect(server_name, tcp))
            .await
            .map_err(|_| {
                tr_format!(
                    "TLS 握手超时 ({host}:{port})",
                    "TLS handshake timed out ({host}:{port})"
                )
            })?
            .map_err(|e| tr_format!("TLS 握手失败: {e}", "TLS handshake failed: {e}"))?;
        Ok(Box::new(tls))
    } else {
        Ok(Box::new(tcp))
    }
}

/// Direct HTTP/HTTPS JSON POST helper used by `add_server_pair` (reuses system CA + `tls_sha256` pinning).
pub async fn send_upstream_json_post(
    base_url: &str,
    path: &str,
    body_json: &str,
    tls_sha256: Option<&str>,
) -> Result<(u16, serde_json::Value), String> {
    let parsed =
        url::Url::parse(base_url).map_err(|e| tr_format!("URL 无效: {e}", "Invalid URL: {e}"))?;
    if parsed.scheme() != "https"
        && tls_sha256.is_some_and(|pin| !pin.trim().is_empty())
    {
        return Err(tr(
            "已配置 tls_sha256 证书指纹，拒绝通过明文 http:// 连接",
            "Refusing plaintext http:// connection when tls_sha256 pinning is configured.",
        )
        .to_string());
    }
    let connector = if parsed.scheme() == "https" {
        Some(TlsConnector::from(build_tls_client_config(tls_sha256)?))
    } else {
        None
    };
    let stream = connect_upstream_stream_with_connector(&parsed, connector).await?;
    let io = TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|e| tr_format!("HTTP 握手失败: {e}", "HTTP handshake failed: {e}"))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };
    let req = Request::builder()
        .method(Method::POST)
        .uri(path)
        .version(Version::HTTP_11)
        .header(HOST, upstream_host)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body_json.to_string())))
        .map_err(|e| tr_format!("构造请求失败: {e}", "Could not build request: {e}"))?;
    let resp = tokio::time::timeout(Duration::from_secs(10), sender.send_request(req))
        .await
        .map_err(|_| tr("配对请求超时", "Pairing request timed out").to_string())?
        .map_err(|e| {
            tr_format!(
                "发送配对请求失败: {e}",
                "Could not send the pairing request: {e}"
            )
        })?;
    let status = resp.status().as_u16();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| {
            tr_format!(
                "读取配对响应失败: {e}",
                "Could not read the pairing response: {e}"
            )
        })?
        .to_bytes();
    let val = serde_json::from_slice::<serde_json::Value>(&bytes)
        .unwrap_or_else(|_| serde_json::json!({}));
    Ok((status, val))
}

/// Authenticated HTTP/HTTPS JSON request helper for Desktop native actions (e.g. restarting a remote Server).
pub async fn send_upstream_authed_json(
    method: Method,
    base_url: &str,
    path: &str,
    bearer_token: &str,
    body_json: Option<&str>,
    tls_sha256: Option<&str>,
) -> Result<(u16, serde_json::Value), String> {
    let parsed =
        url::Url::parse(base_url).map_err(|e| tr_format!("URL 无效: {e}", "Invalid URL: {e}"))?;
    if parsed.scheme() != "https"
        && tls_sha256.is_some_and(|pin| !pin.trim().is_empty())
    {
        return Err(tr(
            "已配置 tls_sha256 证书指纹，拒绝通过明文 http:// 连接",
            "Refusing plaintext http:// connection when tls_sha256 pinning is configured.",
        )
        .to_string());
    }
    let connector = if parsed.scheme() == "https" {
        Some(TlsConnector::from(build_tls_client_config(tls_sha256)?))
    } else {
        None
    };
    let stream = connect_upstream_stream_with_connector(&parsed, connector).await?;
    let io = TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|e| tr_format!("HTTP 握手失败: {e}", "HTTP handshake failed: {e}"))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .version(Version::HTTP_11)
        .header(HOST, upstream_host)
        .header(AUTHORIZATION, format!("Bearer {bearer_token}"));
    let body_bytes = if let Some(raw) = body_json {
        builder = builder.header(CONTENT_TYPE, "application/json");
        Bytes::from(raw.to_string())
    } else {
        Bytes::new()
    };
    let req = builder
        .body(Full::new(body_bytes))
        .map_err(|e| tr_format!("构造请求失败: {e}", "Could not build request: {e}"))?;
    let resp = tokio::time::timeout(Duration::from_secs(10), sender.send_request(req))
        .await
        .map_err(|_| tr("远端请求超时", "Remote request timed out").to_string())?
        .map_err(|e| {
            tr_format!(
                "发送远端请求失败: {e}",
                "Could not send the remote request: {e}"
            )
        })?;
    let status = resp.status().as_u16();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| {
            tr_format!(
                "读取远端响应失败: {e}",
                "Could not read the remote response: {e}"
            )
        })?
        .to_bytes();
    let val = serde_json::from_slice::<serde_json::Value>(&bytes)
        .unwrap_or_else(|_| serde_json::json!({}));
    Ok((status, val))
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

fn extract_cookie_value_from_headers(headers: &http::HeaderMap, name: &str) -> Option<String> {
    for hdr in headers.get_all(COOKIE) {
        if let Ok(raw) = hdr.to_str() {
            for part in raw.split(';') {
                let trimmed = part.trim();
                if let Some((k, v)) = trimmed.split_once('=') {
                    if k.trim() == name {
                        return Some(v.trim().to_string());
                    }
                }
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

fn is_hop_by_hop_or_stripped_request_header(name: &HeaderName) -> bool {
    if name == COOKIE
        || name == ORIGIN
        || name == HOST
        || name == AUTHORIZATION
        || name == CONNECTION
        || name == TRANSFER_ENCODING
        || name == CONTENT_LENGTH
        || name == UPGRADE
    {
        return true;
    }
    let lower = name.as_str();
    matches!(
        lower,
        "keep-alive" | "proxy-connection" | "proxy-authenticate" | "proxy-authorization" | "te" | "trailer"
    )
}

fn is_hop_by_hop_or_stripped_response_header(name: &HeaderName) -> bool {
    if name == SET_COOKIE
        || name == TRANSFER_ENCODING
        || name == CONTENT_LENGTH
        || name == CONNECTION
        || name == UPGRADE
    {
        return true;
    }
    matches!(name.as_str(), "keep-alive" | "proxy-connection" | "te" | "trailer")
}

fn has_crlf(s: &str) -> bool {
    s.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

/// Rejects path traversal, duplicate slashes, backslashes, and percent-encoded dot/slash sequences
/// before Gate 3 or WebSocket routing so no path normalization discrepancy can bypass `/api/*` or
/// `/ws/*` checks (STRIDE H-05).
fn is_safe_proxy_path(path: &str) -> bool {
    if !path.starts_with('/') {
        return false;
    }
    if path.contains("..") || path.contains("//") || path.contains('\\') || path.contains('\0') {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return false;
    }
    true
}

/// Explicit allowlist of WebSocket paths accessible from WebView through LoopbackProxy.
/// Strictly excludes `/ws/ports/tunnel` and any unknown future native WS endpoints.
fn is_allowed_webview_ws_path(path: &str) -> bool {
    if matches!(
        path,
        "/ws/system/events" | "/ws/superagent/stream" | "/ws/superagent/terminal"
    ) {
        return true;
    }
    let segs: Vec<&str> = path.split('/').collect();
    if segs.len() == 5
        && segs[0].is_empty()
        && segs[1] == "ws"
        && segs[2] == "missions"
        && !segs[3].is_empty()
        && segs[4] == "events"
    {
        return true;
    }
    if segs.len() == 5
        && segs[0].is_empty()
        && segs[1] == "ws"
        && (segs[2] == "nodes" || segs[2] == "operators")
        && !segs[3].is_empty()
        && segs[4] == "terminal"
    {
        return true;
    }
    false
}

fn is_allowed_ws_upgrade_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "upgrade"
            | "connection"
            | "sec-websocket-key"
            | "sec-websocket-version"
            | "sec-websocket-protocol"
            | "sec-websocket-extensions"
            | "user-agent"
            | "accept-language"
    )
}

fn escape_inline_script_json(json: &str) -> String {
    json.replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
}

fn is_html_navigation_request(req: &Request<Incoming>) -> bool {
    if req.method() != Method::GET {
        return false;
    }
    let path = req.uri().path();
    if path.starts_with("/api/") || path.starts_with("/ws/") {
        return false;
    }
    if path == "/" {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    let is_static_asset = [
        ".js", ".mjs", ".css", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".map",
        ".woff", ".woff2", ".ttf", ".json",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext));
    if is_static_asset {
        return false;
    }
    req.headers()
        .get(ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|a| a.to_ascii_lowercase().contains("text/html"))
        .unwrap_or(false)
}

fn escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn text_response(status: StatusCode, msg: &str) -> Response<BoxBody> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(Full::new(Bytes::from(msg.to_string())))
        .unwrap()
}

fn recovery_html_response(status: StatusCode, server_name: &str, reason: &str) -> Response<BoxBody> {
    let html = recovery_html(Locale::current(), server_name, reason);
    Response::builder()
        .status(status)
        .header("content-type", "text/html; charset=utf-8")
        .body(Full::new(Bytes::from(html)))
        .unwrap()
}

fn recovery_html(locale: Locale, server_name: &str, reason: &str) -> String {
    let escaped_name = escape_html(server_name);
    let escaped_reason = escape_html(reason);
    let lang = locale.tag();
    let title = locale.text("连接中断", "Connection lost");
    let failed = locale.text("无法连接到", "Could not connect to");
    let retry = locale.text("重试连接", "Retry connection");
    let switch = locale.text("一键切回本机 (Local)", "Switch to local Server");
    format!(
        r#"<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8"><title>Muho · {title}</title>
<style>
body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#0f1115;color:#f4f4f6}}
.card{{max-width:460px;padding:24px;border-radius:14px;background:#181b22;border:1px solid rgba(255,255,255,.12)}}
h2{{margin:0 0 8px;font-size:18px}}
p{{margin:0 0 18px;font-size:13px;line-height:1.6;color:#a1a1aa}}
.row{{display:flex;gap:10px}}
button{{padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:#262a36;color:#fff;cursor:pointer;font-size:13px}}
button.primary{{background:#2563eb;border-color:#2563eb}}
</style></head><body><div class="card">
<h2>{failed} {escaped_name}</h2>
<p>{escaped_reason}</p>
<div class="row">
<button class="primary" onclick="location.reload()">{retry}</button>
<button onclick="window.__TAURI_INTERNALS__?.invoke('switch_server',{{serverId:'local'}})">{switch}</button>
</div></div></body></html>"#
    )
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
            .map_err(|e| {
                tr_format!(
                    "无法绑定本机回环代理端口: {e}",
                    "Could not bind the local loopback proxy port: {e}"
                )
            })?,
    };
    let proxy_port = listener
        .local_addr()
        .map_err(|e| tr_format!("获取代理端口失败: {e}", "Could not get the proxy port: {e}"))?
        .port();

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let initial_pin = upstream.tls_sha256.clone();
    let state = Arc::new(ProxyState {
        traffic: Arc::default(),
        proxy_port,
        cookie_name: format!("__muho_p_{proxy_port}"),
        cookie_secret: random_hex(32),
        bootstrap_codes: Mutex::new(HashMap::new()),
        upstream: Mutex::new(upstream),
        cached_tls: Mutex::new((initial_pin, None)),
        upstream_pool: Mutex::new(Vec::new()),
        shutdown_rx: shutdown_rx.clone(),
    });

    let state_loop = state.clone();
    let conn_semaphore = Arc::new(Semaphore::new(MAX_PROXY_CONCURRENT_CONNS));

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { continue };
                    let Ok(permit) = conn_semaphore.clone().try_acquire_owned() else {
                        drop(stream);
                        continue;
                    };
                    let _ = stream.set_nodelay(true);
                    let st = state_loop.clone();
                    let mut conn_cancel = shutdown_rx.clone();
                    tokio::spawn(async move {
                        let _permit = permit;
                        let io = TokioIo::new(stream);
                        let svc = service_fn(move |req| handle_proxy_request(req, st.clone()));
                        let conn = hyper::server::conn::http1::Builder::new()
                            .timer(TokioTimer::new())
                            .header_read_timeout(Duration::from_secs(10))
                            .serve_connection(io, svc)
                            .with_upgrades();
                        tokio::select! {
                            _ = conn => {}
                            _ = conn_cancel.changed() => {}
                        }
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
        crate::diag_log::log_line("proxy", &format!("403 Forbidden Host path={}", req.uri().path()));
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
                // Reject protocol-relative paths like `//evil.com/` (ADR-0010 P0-4)
                let req_path = req.uri().path();
                if req_path.starts_with("//") || req_path.contains('\\') {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "Invalid bootstrap path"));
                }
                let now = Instant::now();
                let consumed = state
                    .bootstrap_codes
                    .lock()
                    .ok()
                    .map(|mut map| {
                        map.retain(|_, exp| *exp > now);
                        let matched = map
                            .keys()
                            .find(|c| constant_time_eq(c.as_bytes(), code.as_bytes()))
                            .cloned();
                        if let Some(m) = matched {
                            map.remove(&m);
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
                    "/".to_string()
                } else {
                    format!("/?{}", remaining.join("&"))
                };
                // Use SameSite=Lax + 200 OK JS redirect (instead of SameSite=Strict + 302) so macOS WKWebView
                // reliably commits the HttpOnly cookie across the tauri:// -> http://127.0.0.1 transition.
                // Cross-site mutations & WebSockets remain strictly blocked by Gate 2 (exact Origin check).
                let cookie = format!(
                    "{}={}; HttpOnly; SameSite=Lax; Path=/",
                    state.cookie_name, state.cookie_secret
                );
                let next_loc_json = escape_inline_script_json(
                    &serde_json::to_string(&next_loc).unwrap_or_else(|_| "\"/\"".to_string()),
                );
                let server_label = state
                    .upstream
                    .lock()
                    .ok()
                    .map(|u| u.server_name.clone())
                    .unwrap_or_else(|| "Muho Server".to_string());
                let escaped_label = escape_html(&server_label);
                let locale = Locale::current();
                let lang = locale.tag();
                let connecting = locale.text("正在连接", "Connecting to");
                let boot_html = format!(
                    r#"<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Muho</title><style>
:root {{ color-scheme:light; --bg:#f8f8fa; --fg:#1d1d20; --muted:#65656d; --ring:rgba(28,28,32,.14) }}
[data-theme="porcelain"] {{ --bg:#fff; --fg:#18181b; --muted:#71717a }}
[data-theme="paper"] {{ --bg:#fbf9f5; --fg:#221f1a; --muted:#8d8476 }}
:is([data-theme="frost"], [data-theme="obsidian"], [data-theme="espresso"], [data-theme="nordic"]) {{
  color-scheme:dark; --bg:#0d0e11; --fg:#f4f4f6; --muted:#a1a1aa; --ring:rgba(255,255,255,.14)
}}
[data-theme="frost"] {{ --bg:#0e1115; --fg:#f6f7f9; --muted:#abb2bd }}
[data-theme="espresso"] {{ --bg:#141110 }}
[data-theme="nordic"] {{ --bg:#11161f }}
html,body{{margin:0;height:100%;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;-webkit-font-smoothing:antialiased;user-select:none}}.wrap{{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px}}.mark{{width:52px;height:52px;border-radius:14px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,.12)}}.mark svg{{width:100%;height:100%;display:block}}.title{{font-size:20px;font-weight:700;letter-spacing:.08em}}.status{{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--muted)}}.spinner{{width:14px;height:14px;border:2px solid var(--ring);border-top-color:var(--fg);border-radius:999px;animation:spin .75s linear infinite}}@keyframes spin{{to{{transform:rotate(360deg)}}}}
</style><script>
try {{
  document.documentElement.dataset.theme = localStorage.getItem('muho_theme_v1') || 'frost-light';
}} catch (_) {{}}
</script></head><body><div class="wrap"><div class="mark">{MUHO_MARK_SVG}</div><div class="title">MUHO</div><div class="status"><span class="spinner"></span><span>{connecting} {escaped_label}…</span></div></div><script>window.location.replace({next_loc_json});</script></body></html>"#
                );
                return Ok(Response::builder()
                    .status(StatusCode::OK)
                    .header(SET_COOKIE, cookie)
                    .header(CONTENT_TYPE, "text/html; charset=utf-8")
                    .header("cache-control", "no-store")
                    .body(Full::new(Bytes::from(boot_html)))
                    .unwrap());
            }
        }
    }

    // Gate 2: Strict Origin check (anti CSWSH & CSRF)
    let is_ws = is_websocket_upgrade(&req);
    let is_mutation = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    let origin_header = req.headers().get(ORIGIN).and_then(|v| v.to_str().ok());
    if let Some(origin) = origin_header {
        if origin != expected_origin {
            crate::diag_log::log_line(
                "proxy",
                &format!("403 Forbidden Origin path={} origin={origin}", req.uri().path()),
            );
            return Ok(text_response(StatusCode::FORBIDDEN, "Forbidden Origin"));
        }
    } else if is_ws || is_mutation {
        crate::diag_log::log_line(
            "proxy",
            &format!("403 Origin required method={} path={}", req.method(), req.uri().path()),
        );
        return Ok(text_response(
            StatusCode::FORBIDDEN,
            "Origin header required",
        ));
    }

    // Gate 2.5: Reject raw path traversal / normalization ambiguity before auth or WS routing (STRIDE H-05).
    let req_path = req.uri().path();
    if !is_safe_proxy_path(req_path) {
        crate::diag_log::log_line(
            "proxy",
            &format!("400 Unsafe proxy path method={} path={req_path}", req.method()),
        );
        return Ok(text_response(StatusCode::BAD_REQUEST, "Invalid request path"));
    }

    // Gate 3: Port-scoped Cookie check across ALL Cookie headers (blocks other local processes / cross-port abuse).
    // Note: Vite emits `<script type="module" crossorigin>` and `<link rel="stylesheet" crossorigin>` which
    // WebKit/WKWebView fetches WITHOUT cookies (`credentials: "omit"`). Allow read-only static frontend assets
    // (non-`/api/*`, non-`/ws/*`) without cookie, while NEVER injecting `Authorization: Bearer` unless the
    // proxy session cookie is verified!
    let requires_auth_cookie =
        is_ws || is_mutation || req_path.starts_with("/api/") || req_path.starts_with("/ws/");
    let cookie_ok = extract_cookie_value_from_headers(req.headers(), &state.cookie_name)
        .map(|val| constant_time_eq(val.as_bytes(), state.cookie_secret.as_bytes()))
        .unwrap_or(false);
    if requires_auth_cookie && !cookie_ok {
        crate::diag_log::log_line(
            "proxy",
            &format!("401 Missing proxy cookie method={} path={}", req.method(), req_path),
        );
        return Ok(text_response(
            StatusCode::UNAUTHORIZED,
            "Proxy session cookie required",
        ));
    }

    let upstream = match state.upstream.lock() {
        Ok(g) => g.clone(),
        Err(_) => {
            return Ok(text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Proxy lock poisoned",
            ))
        }
    };

    if has_crlf(&upstream.bearer_token) {
        return Ok(text_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Invalid upstream credential",
        ));
    }

    if is_ws {
        // Defense-in-depth (ADR-0014 P0-1 / STRIDE H-05): allowlist only WebView WebSocket routes.
        // `/ws/ports/tunnel` and any future native WS endpoints are strictly forbidden from WebView.
        if !is_allowed_webview_ws_path(req_path) {
            return Ok(text_response(
                StatusCode::FORBIDDEN,
                "Forbidden: WebSocket endpoint is not accessible from WebView proxy",
            ));
        }
        return Ok(handle_websocket_proxy(req, state, upstream).await);
    }

    Ok(handle_http_proxy(req, state, upstream, cookie_ok).await)
}

fn take_pooled_upstream_sender(
    state: &ProxyState,
    key: &UpstreamPoolKey,
) -> Option<hyper::client::conn::http1::SendRequest<BoxBody>> {
    let mut pool = state.upstream_pool.lock().ok()?;
    let now = Instant::now();
    pool.retain(|entry| {
        now.saturating_duration_since(entry.idle_since) < UPSTREAM_IDLE_TTL
            && !entry.sender.is_closed()
    });
    // Pop LIFO so the warmest keep-alive socket is reused first
    if let Some(pos) = pool.iter().rposition(|entry| entry.key == *key) {
        Some(pool.remove(pos).sender)
    } else {
        None
    }
}

fn return_pooled_upstream_sender(
    state: &ProxyState,
    key: UpstreamPoolKey,
    sender: hyper::client::conn::http1::SendRequest<BoxBody>,
) {
    if sender.is_closed() {
        return;
    }
    if let Ok(mut pool) = state.upstream_pool.lock() {
        let now = Instant::now();
        pool.retain(|entry| {
            now.saturating_duration_since(entry.idle_since) < UPSTREAM_IDLE_TTL
                && !entry.sender.is_closed()
        });
        while pool.len() >= MAX_IDLE_UPSTREAM_CONNS {
            pool.remove(0);
        }
        pool.push(PooledUpstreamSender {
            key,
            sender,
            idle_since: now,
        });
    }
}

async fn dial_upstream_http1_sender(
    parsed: &url::Url,
    tls_connector: Option<TlsConnector>,
    traffic: Arc<TrafficCounters>,
) -> Result<hyper::client::conn::http1::SendRequest<BoxBody>, String> {
    let inner = connect_upstream_stream_with_connector(parsed, tls_connector).await?;
    let io = TokioIo::new(MeteredStream { inner, traffic });
    let (sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|e| {
            tr_format!(
                "上游 HTTP 握手失败: {e}",
                "Upstream HTTP handshake failed: {e}"
            )
        })?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    Ok(sender)
}

async fn handle_http_proxy(
    req: Request<Incoming>,
    state: Arc<ProxyState>,
    upstream: ProxyUpstream,
    inject_auth: bool,
) -> Response<BoxBody> {
    let parsed = match url::Url::parse(&upstream.base_url) {
        Ok(u) => u,
        Err(e) => {
            return text_response(StatusCode::BAD_GATEWAY, &format!("Invalid upstream URL: {e}"))
        }
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());
    let is_root_doc = is_html_navigation_request(&req);

    let method = req.method().clone();
    let is_idempotent = matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
    let incoming_headers = req.headers().clone();
    let body_bytes = match Limited::new(req.into_body(), MAX_PROXY_REQ_BODY_BYTES)
        .collect()
        .await
    {
        Ok(collected) => collected.to_bytes(),
        Err(e) => {
            return text_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &format!("Request body rejected or exceeded limit: {e}"),
            )
        }
    };

    if parsed.scheme() != "https"
        && upstream
            .tls_sha256
            .as_deref()
            .is_some_and(|pin| !pin.trim().is_empty())
    {
        let err = tr(
            "已配置 tls_sha256 证书指纹，拒绝通过明文 http:// 连接",
            "Refusing plaintext http:// connection when tls_sha256 pinning is configured.",
        )
        .to_string();
        return if is_root_doc {
            recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &err)
        } else {
            text_response(StatusCode::BAD_GATEWAY, &err)
        };
    }

    let tls_connector = if parsed.scheme() == "https" {
        match get_or_build_tls_connector(&state, upstream.tls_sha256.as_deref()) {
            Ok(c) => Some(c),
            Err(err) => {
                return if is_root_doc {
                    recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &err)
                } else {
                    text_response(StatusCode::BAD_GATEWAY, &err)
                };
            }
        }
    } else {
        None
    };

    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };

    let build_out_req = || -> Result<Request<BoxBody>, String> {
        let mut out_req_builder = Request::builder()
            .method(method.clone())
            .uri(path_and_query.as_str())
            .version(Version::HTTP_11)
            .header(HOST, upstream_host.as_str());
        if inject_auth && !upstream.bearer_token.is_empty() {
            out_req_builder = out_req_builder
                .header(AUTHORIZATION, format!("Bearer {}", upstream.bearer_token));
        }
        // Strictly strip Cookie, Origin, Host, Authorization, and ALL hop-by-hop / Transfer-Encoding headers (ADR-0010 P0-4)
        for (name, val) in incoming_headers.iter() {
            if is_hop_by_hop_or_stripped_request_header(name) {
                continue;
            }
            out_req_builder = out_req_builder.header(name, val);
        }
        out_req_builder
            .body(Full::new(body_bytes.clone()))
            .map_err(|e| format!("Build upstream req failed: {e}"))
    };

    let pool_key = UpstreamPoolKey {
        base_url: upstream.base_url.clone(),
        tls_sha256: upstream.tls_sha256.clone(),
    };

    // Reuse an idle keep-alive upstream HTTP/1.1 connection when available; fall back to dialing fresh.
    let mut from_pool = false;
    let mut sender = loop {
        if let Some(mut pooled) = take_pooled_upstream_sender(&state, &pool_key) {
            if pooled.ready().await.is_ok() {
                from_pool = true;
                break pooled;
            }
            // Stale idle connection died before sending anything; try next pooled or dial fresh.
            continue;
        }
        match dial_upstream_http1_sender(&parsed, tls_connector.clone(), state.traffic.clone()).await {
            Ok(fresh) => break fresh,
            Err(err) => {
                return if is_root_doc {
                    recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &err)
                } else {
                    text_response(StatusCode::BAD_GATEWAY, &err)
                };
            }
        }
    };

    let out_req = match build_out_req() {
        Ok(r) => r,
        Err(msg) => return text_response(StatusCode::INTERNAL_SERVER_ERROR, &msg),
    };

    let mut send_result =
        tokio::time::timeout(Duration::from_secs(30), sender.send_request(out_req)).await;

    // Classic HTTP/1.1 keep-alive race: upstream closed idle socket right as we wrote an idempotent request.
    // Retry once transparently on a fresh connection.
    if from_pool && is_idempotent {
        if let Ok(Err(ref e)) = send_result {
            if e.is_closed() || e.is_incomplete_message() || e.is_canceled() {
                match dial_upstream_http1_sender(&parsed, tls_connector.clone(), state.traffic.clone()).await {
                    Ok(fresh) => {
                        if let Ok(retry_req) = build_out_req() {
                            sender = fresh;
                            send_result = tokio::time::timeout(
                                Duration::from_secs(30),
                                sender.send_request(retry_req),
                            )
                            .await;
                        }
                    }
                    Err(err) => {
                        return if is_root_doc {
                            recovery_html_response(
                                StatusCode::BAD_GATEWAY,
                                &upstream.server_name,
                                &err,
                            )
                        } else {
                            text_response(StatusCode::BAD_GATEWAY, &err)
                        };
                    }
                }
            }
        }
    }

    let up_res = match send_result {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            let msg = tr_format!("上游请求失败: {e}", "Upstream request failed: {e}");
            return if is_root_doc {
                recovery_html_response(StatusCode::BAD_GATEWAY, &upstream.server_name, &msg)
            } else {
                text_response(StatusCode::BAD_GATEWAY, &msg)
            };
        }
        Err(_) => {
            let msg = tr("上游请求超时（30 秒）", "Upstream request timed out (30s)").to_string();
            return if is_root_doc {
                recovery_html_response(StatusCode::GATEWAY_TIMEOUT, &upstream.server_name, &msg)
            } else {
                text_response(StatusCode::GATEWAY_TIMEOUT, &msg)
            };
        }
    };

    let status = up_res.status();
    if status == StatusCode::UNAUTHORIZED && is_root_doc {
        return recovery_html_response(
            StatusCode::UNAUTHORIZED,
            &upstream.server_name,
            tr(
                "客户端令牌已失效或被远端 Server 吊销，请重新配对或切回本机。",
                "The client token has expired or the remote Server revoked it. Pair again or switch to the local Server.",
            ),
        );
    }

    let up_headers = up_res.headers().clone();
    let upstream_wants_close = up_headers
        .get_all(CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|s| {
            s.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("close"))
        });

    let (body_timeout, max_res_bytes) = if path_and_query.contains("/files/download") {
        (Duration::from_secs(180), MAX_PROXY_DOWNLOAD_BODY_BYTES)
    } else {
        (Duration::from_secs(60), MAX_PROXY_RES_BODY_BYTES)
    };
    let res_bytes = match tokio::time::timeout(
        body_timeout,
        Limited::new(up_res.into_body(), max_res_bytes).collect(),
    )
    .await
    {
        Ok(Ok(c)) => c.to_bytes(),
        Ok(Err(e)) => {
            return text_response(
                StatusCode::BAD_GATEWAY,
                &format!("Upstream body read failed or exceeded limit: {e}"),
            )
        }
        Err(_) => {
            return text_response(
                StatusCode::GATEWAY_TIMEOUT,
                "Upstream body read timed out",
            )
        }
    };

    // Return the clean keep-alive connection to the pool for immediate reuse
    if !upstream_wants_close && !sender.is_closed() {
        return_pooled_upstream_sender(&state, pool_key, sender);
    }

    let mut resp_builder = Response::builder().status(status);
    // Strictly strip Set-Cookie and hop-by-hop headers from upstream responses (ADR-0010 P0-2/P0-4)
    for (name, val) in up_headers.iter() {
        if is_hop_by_hop_or_stripped_response_header(name) {
            continue;
        }
        resp_builder = resp_builder.header(name, val);
    }
    resp_builder.body(Full::new(res_bytes)).unwrap_or_else(|_| {
        text_response(StatusCode::INTERNAL_SERVER_ERROR, "Build response failed")
    })
}

async fn handle_websocket_proxy(
    mut req: Request<Incoming>,
    state: Arc<ProxyState>,
    upstream: ProxyUpstream,
) -> Response<BoxBody> {
    let parsed = match url::Url::parse(&upstream.base_url) {
        Ok(u) => u,
        Err(e) => {
            return text_response(StatusCode::BAD_GATEWAY, &format!("Invalid upstream URL: {e}"))
        }
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());
    if has_crlf(&path_and_query) {
        return text_response(StatusCode::BAD_REQUEST, "Invalid WebSocket URI");
    }
    let upstream_host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("127.0.0.1")),
        None => parsed.host_str().unwrap_or("127.0.0.1").to_string(),
    };

    if parsed.scheme() != "https"
        && upstream
            .tls_sha256
            .as_deref()
            .is_some_and(|pin| !pin.trim().is_empty())
    {
        return text_response(
            StatusCode::BAD_GATEWAY,
            "Refusing plaintext ws:// connection when tls_sha256 pinning is configured",
        );
    }

    let tls_connector = if parsed.scheme() == "https" {
        match get_or_build_tls_connector(&state, upstream.tls_sha256.as_deref()) {
            Ok(c) => Some(c),
            Err(err) => return text_response(StatusCode::BAD_GATEWAY, &err),
        }
    } else {
        None
    };

    let mut up_stream = match connect_upstream_stream_with_connector(&parsed, tls_connector).await {
        Ok(inner) => MeteredStream {
            inner,
            traffic: state.traffic.clone(),
        },
        Err(err) => return text_response(StatusCode::BAD_GATEWAY, &err),
    };

    // Build raw HTTP/1.1 Upgrade request with explicit header allowlist and Bearer INJECTED (CRLF-guarded)
    let mut raw_req = format!(
        "GET {path_and_query} HTTP/1.1\r\nHost: {upstream_host}\r\nAuthorization: Bearer {}\r\n",
        upstream.bearer_token
    );
    for (name, val) in req.headers().iter() {
        if !is_allowed_ws_upgrade_header(name) {
            continue;
        }
        if let Ok(v_str) = val.to_str() {
            if has_crlf(name.as_str()) || has_crlf(v_str) {
                continue;
            }
            raw_req.push_str(&format!("{}: {}\r\n", name.as_str(), v_str));
        }
    }
    raw_req.push_str("\r\n");

    if tokio::time::timeout(Duration::from_secs(10), up_stream.write_all(raw_req.as_bytes()))
        .await
        .map_err(|_| "timeout".to_string())
        .and_then(|r| r.map_err(|e| e.to_string()))
        .is_err()
    {
        return text_response(StatusCode::BAD_GATEWAY, "WS upstream write failed or timed out");
    }

    // Read upstream HTTP status line and headers with bounded timeout & per-line byte caps (ADR-0010 P0-4)
    let mut reader = BufReader::new(up_stream);
    let handshake_res = tokio::time::timeout(Duration::from_secs(10), async {
        let mut status_line = String::new();
        {
            let mut limited = (&mut reader).take((MAX_WS_HEADER_BYTES + 1) as u64);
            limited
                .read_line(&mut status_line)
                .await
                .map_err(|e| format!("WS upstream read failed: {e}"))?;
        }
        if status_line.len() > MAX_WS_HEADER_BYTES {
            return Err("WS upstream status line exceeded safety limit".to_string());
        }
        let status_code = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .and_then(|c| StatusCode::from_u16(c).ok())
            .unwrap_or(StatusCode::BAD_GATEWAY);

        let mut resp_headers: Vec<(String, String)> = Vec::new();
        let mut total_bytes = status_line.len();
        loop {
            let remaining = MAX_WS_HEADER_BYTES.saturating_sub(total_bytes) + 1;
            let mut line = String::new();
            let n = {
                let mut limited = (&mut reader).take(remaining as u64);
                limited
                    .read_line(&mut line)
                    .await
                    .map_err(|e| format!("WS header read failed: {e}"))?
            };
            if n == 0 {
                break;
            }
            total_bytes += n;
            if total_bytes > MAX_WS_HEADER_BYTES || resp_headers.len() >= MAX_WS_HEADERS {
                return Err("WS upstream response headers exceeded safety limit".to_string());
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                break;
            }
            if let Some((k, v)) = trimmed.split_once(':') {
                if !k.trim().eq_ignore_ascii_case("set-cookie") {
                    resp_headers.push((k.trim().to_string(), v.trim().to_string()));
                }
            }
        }
        Ok::<(StatusCode, String, Vec<(String, String)>), String>((
            status_code,
            status_line,
            resp_headers,
        ))
    })
    .await;

    let (status_code, status_line, resp_headers) = match handshake_res {
        Ok(Ok(tuple)) => tuple,
        Ok(Err(msg)) => return text_response(StatusCode::BAD_GATEWAY, &msg),
        Err(_) => return text_response(StatusCode::GATEWAY_TIMEOUT, "WS upstream handshake timed out"),
    };

    if status_code != StatusCode::SWITCHING_PROTOCOLS {
        return text_response(status_code, status_line.trim());
    }

    let mut res_builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
    for (k, v) in resp_headers {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(&v),
        ) {
            res_builder = res_builder.header(hn, hv);
        }
    }

    let built_resp = match res_builder.body(Full::new(Bytes::new())) {
        Ok(r) => r,
        Err(_) => {
            return text_response(
                StatusCode::BAD_GATEWAY,
                "Failed to build WebSocket upgrade response",
            )
        }
    };

    let on_upgrade = hyper::upgrade::on(&mut req);
    let mut ws_cancel = state.shutdown_rx.clone();
    tokio::spawn(async move {
        if let Ok(upgraded) = on_upgrade.await {
            let mut client_io = TokioIo::new(upgraded);
            let buffered = reader.buffer().to_vec();
            let mut raw_upstream = reader.into_inner();
            if !buffered.is_empty() && client_io.write_all(&buffered).await.is_err() {
                return;
            }
            tokio::select! {
                _ = tokio::io::copy_bidirectional(&mut client_io, &mut raw_upstream) => {}
                _ = ws_cancel.changed() => {}
            }
        }
    });

    built_resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_page_localizes_controls_and_escapes_dynamic_values() {
        for (locale, retry) in [
            (Locale::English, "Retry connection"),
            (Locale::Chinese, "重试连接"),
        ] {
            let html = recovery_html(locale, "<host>", "原始错误 <script>");
            assert!(html.contains(&format!("lang=\"{}\"", locale.tag())));
            assert!(html.contains(retry));
            assert!(html.contains("&lt;host&gt;"));
            assert!(html.contains("原始错误 &lt;script&gt;"));
            assert!(html.contains("invoke('switch_server',{serverId:'local'})"));
        }
    }

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn raw_http_call(port: u16, raw_request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(raw_request.as_bytes()).await.unwrap();
        let _ = stream.flush().await;
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        loop {
            match tokio::time::timeout(Duration::from_millis(300), stream.read(&mut tmp)).await {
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
    async fn enforces_three_layer_gate_strips_hop_by_hop_and_blocks_protocol_relative_redirect() {
        let up_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = up_listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req_txt = String::from_utf8_lossy(&buf[..n]).to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nSet-Cookie: muho_session=EVIL_OVERWRITE; Path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        req_txt.len(),
                        req_txt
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
        let bad_host = raw_http_call(
            p,
            "GET / HTTP/1.1\r\nHost: evil.local\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(bad_host.starts_with("HTTP/1.1 403"));

        // 2. Protocol-relative redirect `//evil.com/?__muho_pboot=...` -> 400
        let boot_url = proxy.mint_bootstrap_url();
        let boot_query = boot_url.split('?').nth(1).unwrap();
        let bad_redir = raw_http_call(
            p,
            &format!("GET //evil.com/?{boot_query} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(bad_redir.starts_with("HTTP/1.1 400"));

        // 3. Valid bootstrap -> 200 OK JS redirect + port-scoped SameSite=Lax cookie
        let boot_res = raw_http_call(
            p,
            &format!("GET /?{boot_query} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(boot_res.starts_with("HTTP/1.1 200"));
        assert!(boot_res.contains("window.location.replace(\"/\")"));
        let cookie_line = boot_res
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"))
            .expect("set-cookie header");
        assert!(cookie_line.contains("SameSite=Lax"));
        let proxy_cookie = cookie_line
            .split(':')
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .trim()
            .to_string();

        // 3b. Vite `crossorigin` static asset without Cookie -> allowed (200) WITHOUT injecting Bearer token!
        let asset_res = raw_http_call(
            p,
            &format!(
                "GET /assets/index.js HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://127.0.0.1:{p}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert!(asset_res.starts_with("HTTP/1.1 200"));
        let (_, asset_body) = asset_res.split_once("\r\n\r\n").unwrap();
        assert!(!asset_body.to_ascii_lowercase().contains("authorization:"));

        // 3c. Protected /api/* without Cookie -> 401 Unauthorized
        let unauth_api = raw_http_call(
            p,
            &format!("GET /api/ui/health HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(unauth_api.starts_with("HTTP/1.1 401"));

        // 4. CSWSH WS upgrade with evil Origin -> 403
        let cswsh = raw_http_call(
            p,
            &format!(
                "GET /ws/nodes/n1/terminal HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: https://evil.com\r\nCookie: {proxy_cookie}\r\n\r\n"
            ),
        )
        .await;
        assert!(cswsh.starts_with("HTTP/1.1 403"));

        // 5. Valid POST with multiple Cookie headers + hop-by-hop Keep-Alive -> stripped cleanly!
        let ok_post = raw_http_call(
            p,
            &format!(
                "POST /api/ui/test HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://127.0.0.1:{p}\r\nCookie: muho_session=LOCAL_MASTER_SECRET\r\nCookie: {proxy_cookie}\r\nKeep-Alive: timeout=5\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            ),
        )
        .await;
        assert!(ok_post.starts_with("HTTP/1.1 200"));
        let (resp_hdrs, resp_body) = ok_post.split_once("\r\n\r\n").unwrap();
        assert!(!resp_hdrs.to_ascii_lowercase().contains("set-cookie:"));
        assert!(resp_body
            .to_ascii_lowercase()
            .contains("authorization: bearer mct1_secret_token"));
        assert!(!resp_body.contains("LOCAL_MASTER_SECRET"));
        assert!(!resp_body.to_ascii_lowercase().contains("\r\norigin:"));
        assert!(!resp_body.to_ascii_lowercase().contains("\r\ncookie:"));
        assert!(!resp_body.to_ascii_lowercase().contains("\r\nkeep-alive:"));

        proxy.shutdown();
    }

    #[tokio::test]
    async fn reuses_upstream_keep_alive_connection_across_sequential_requests() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let up_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let accept_count_bg = accept_count.clone();

        tokio::spawn(async move {
            while let Ok((stream, _)) = up_listener.accept().await {
                accept_count_bg.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(|req: Request<Incoming>| async move {
                        let path = req.uri().path().to_string();
                        Ok::<_, std::convert::Infallible>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header("content-type", "text/plain")
                                .body(Full::new(Bytes::from(format!("ok:{path}"))))
                                .unwrap(),
                        )
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .keep_alive(true)
                        .serve_connection(io, svc)
                        .await;
                });
            }
        });

        let mut proxy = start_loopback_proxy(
            ProxyUpstream {
                server_id: "pool-srv".to_string(),
                server_name: "Pool Server".to_string(),
                base_url: format!("http://127.0.0.1:{up_port}"),
                bearer_token: "mct1_pool_token".to_string(),
                tls_sha256: None,
            },
            Some(0),
        )
        .await
        .expect("proxy start");
        let p = proxy.proxy_port;

        // Bootstrap cookie
        let boot_url = proxy.mint_bootstrap_url();
        let boot_query = boot_url.split('?').nth(1).unwrap();
        let boot_res = raw_http_call(
            p,
            &format!("GET /?{boot_query} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        let cookie_line = boot_res
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"))
            .expect("set-cookie");
        let proxy_cookie = cookie_line
            .split(':')
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .trim()
            .to_string();

        // Issue 5 sequential API requests through the proxy; upstream should accept only 1 TCP connection
        for idx in 0..5 {
            let before = proxy.traffic();
            let res = raw_http_call(
                p,
                &format!(
                    "GET /api/ui/ping/{idx} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nCookie: {proxy_cookie}\r\nConnection: close\r\n\r\n"
                ),
            )
            .await;
            assert!(res.starts_with("HTTP/1.1 200"), "req {idx} failed: {res}");
            assert!(res.ends_with(&format!("ok:/api/ui/ping/{idx}")));
            let after = proxy.traffic();
            assert!(after.sent > before.sent);
            assert!(after.received > before.received);
        }

        assert_eq!(
            accept_count.load(Ordering::SeqCst),
            1,
            "expected LoopbackProxy to reuse a single upstream keep-alive TCP connection"
        );

        proxy.shutdown();
    }

    #[tokio::test]
    async fn counts_only_transferred_bytes_in_each_direction_per_proxy() {
        let (inner, mut peer) = tokio::io::duplex(4);
        let mut stream = MeteredStream {
            inner: Box::new(inner),
            traffic: Arc::default(),
        };
        let other = TrafficCounters::default();
        assert_eq!(stream.write(b"12345678").await.unwrap(), 4);
        peer.write_all(b"abc").await.unwrap();
        let mut dest = [0; 8];
        assert_eq!(stream.read(&mut dest).await.unwrap(), 3);
        assert_eq!(stream.traffic.snapshot().sent, 4);
        assert_eq!(stream.traffic.snapshot().received, 3);
        assert_eq!(other.snapshot().sent, 0);
        assert_eq!(other.snapshot().received, 0);
    }

    #[test]
    fn rejects_traversal_paths_and_enforces_ws_allowlist() {
        assert!(is_safe_proxy_path("/api/ui/health"));
        assert!(!is_safe_proxy_path("/assets/../api/ui/health"));
        assert!(!is_safe_proxy_path("/ws/nodes/../ports/tunnel"));
        assert!(!is_safe_proxy_path("/ws/%2e%2e/ports/tunnel"));
        assert!(!is_safe_proxy_path("//ws/ports/tunnel"));

        assert!(is_allowed_webview_ws_path("/ws/system/events"));
        assert!(is_allowed_webview_ws_path("/ws/superagent/stream"));
        assert!(is_allowed_webview_ws_path("/ws/superagent/terminal"));
        assert!(is_allowed_webview_ws_path("/ws/missions/m1/events"));
        assert!(is_allowed_webview_ws_path("/ws/nodes/dev/terminal"));
        assert!(is_allowed_webview_ws_path("/ws/operators/op1/terminal"));
        assert!(!is_allowed_webview_ws_path("/ws/ports/tunnel"));
        assert!(!is_allowed_webview_ws_path("/ws/unknown/route"));

        assert_eq!(
            escape_inline_script_json("\"</script><script>alert(1)</script>\""),
            "\"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e\""
        );
    }
}
