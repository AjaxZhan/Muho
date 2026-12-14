pub mod direct;
pub mod russh_tunnel;

pub use direct::DirectTransport;
pub use russh_tunnel::SshTunnelTransport;

use crate::diag::DiagLog;
use crate::error::Result;
use crate::model::TransportConfig;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::watch;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ConnectionState {
    Disconnected,
    Connecting,
    Connected,
    Reconnecting {
        attempt: u32,
        last_error: String,
    },
    AuthRevoked,
}

pub trait MuhoTransport: Send + Sync {
    /// Opens a fresh byte stream connected to the target Muho Server's HTTP/WS listener.
    /// For `DirectTransport`, this opens TCP (+ optional TLS); for `SshTunnelTransport`,
    /// this opens an in-memory SSH `direct-tcpip` channel with zero local TCP ports exposed.
    fn open_stream(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>>>;

    /// HTTP `Host` header value matching the upstream listener.
    fn host_header(&self) -> String;

    /// Logical HTTP base path prefix (empty string for root, or `/subpath` if reverse-proxied).
    fn base_path(&self) -> &str;

    /// WebSocket URI scheme (`"ws"` or `"wss"`).
    fn ws_scheme(&self) -> &'static str;

    fn state(&self) -> ConnectionState;

    fn subscribe_state(&self) -> watch::Receiver<ConnectionState>;

    /// Marks the current connection as revoked (e.g. after HTTP 401 / WS 4001) to halt reconnects.
    fn mark_auth_revoked(&self);

    /// Forces immediate probe / teardown of potentially half-open sockets (e.g., subway network switch).
    fn poke_reconnect(&self) -> BoxFuture<'_, Result<()>>;

    fn disconnect(&self) -> BoxFuture<'_, ()>;
}

/// Constructs the appropriate `MuhoTransport` implementation from `TransportConfig`.
pub fn build_transport(
    config: TransportConfig,
    diag: DiagLog,
) -> Result<Arc<dyn MuhoTransport>> {
    match config {
        TransportConfig::Direct { url, tls_sha256 } => {
            let t = DirectTransport::new(url, tls_sha256, diag)?;
            Ok(Arc::new(t))
        }
        TransportConfig::SshTunnel {
            host,
            port,
            username,
            remote_port,
            auth,
            host_key_sha256,
        } => {
            let t = SshTunnelTransport::new(
                host,
                port,
                username,
                remote_port,
                auth,
                host_key_sha256,
                diag,
            )?;
            Ok(Arc::new(t))
        }
    }
}
