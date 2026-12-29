use crate::diag::DiagLog;
use crate::error::{MuhoClientError, Result};
use crate::tls::build_tls_client_config;
use crate::transport::{AsyncStream, BoxFuture, ConnectionState, MuhoTransport};
use rustls::pki_types::ServerName;
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio_rustls::TlsConnector;
use url::Url;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);

/// Plaintext HTTP is only permitted for loopback, Tailscale (`.ts.net` / `100.64.0.0/10`), and
/// RFC1918 private LAN addresses. Public Internet hosts MUST use HTTPS (STRIDE H-08).
fn is_allowed_plaintext_http_host(host: &str) -> bool {
    let h = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    if h == "localhost" || h.ends_with(".ts.net") || h.ends_with(".local") {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                let [a, b, ..] = v4.octets();
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || (a == 100 && (64..=127).contains(&b))
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback() || ((v6.segments()[0] & 0xfe00) == 0xfc00)
            }
        };
    }
    false
}

pub struct DirectTransport {
    host: String,
    port: u16,
    is_https: bool,
    host_header: String,
    base_path: String,
    tls_connector: Option<TlsConnector>,
    state_tx: watch::Sender<ConnectionState>,
    diag: DiagLog,
}

impl DirectTransport {
    pub fn new(raw_url: String, tls_sha256: Option<String>, diag: DiagLog) -> Result<Self> {
        let parsed = Url::parse(raw_url.trim())
            .map_err(|e| MuhoClientError::InvalidInput(format!("无效 Server URL: {e}")))?;
        let scheme = parsed.scheme();
        if scheme != "http" && scheme != "https" {
            return Err(MuhoClientError::InvalidInput(
                "Direct Server URL 必须以 http:// 或 https:// 开头".to_string(),
            ));
        }
        let is_https = scheme == "https";
        let has_pin = tls_sha256
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if !is_https && has_pin {
            return Err(MuhoClientError::InvalidInput(
                "http:// 明文连接不支持配置 tls_sha256 证书指纹，请使用 https://".to_string(),
            ));
        }
        let raw_host = parsed
            .host_str()
            .ok_or_else(|| MuhoClientError::InvalidInput("Server URL 缺少主机名".to_string()))?;
        let host = raw_host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(raw_host)
            .to_string();
        if !is_https && !is_allowed_plaintext_http_host(&host) {
            return Err(MuhoClientError::InvalidInput(
                "公网地址禁止使用明文 http:// 连接，请使用 https:// 或 Tailscale/SSH 隧道"
                    .to_string(),
            ));
        }
        let port = parsed
            .port_or_known_default()
            .ok_or_else(|| MuhoClientError::InvalidInput("Server URL 缺少端口".to_string()))?;
        let host_header = match parsed.port() {
            Some(p) => format!("{raw_host}:{p}"),
            None => raw_host.to_string(),
        };
        let base_path = parsed.path().trim_end_matches('/').to_string();

        let tls_connector = if is_https {
            Some(TlsConnector::from(build_tls_client_config(
                tls_sha256.as_deref(),
            )?))
        } else {
            None
        };

        let (state_tx, _) = watch::channel(ConnectionState::Disconnected);
        Ok(Self {
            host,
            port,
            is_https,
            host_header,
            base_path,
            tls_connector,
            state_tx,
            diag,
        })
    }

    async fn dial_stream(&self) -> Result<Box<dyn AsyncStream>> {
        let current_state = self.state_tx.borrow().clone();
        if current_state == ConnectionState::AuthRevoked {
            return Err(MuhoClientError::TokenRevoked);
        }
        if current_state != ConnectionState::Connected {
            self.state_tx.send_replace(ConnectionState::Connecting);
        }
        let addr = format!("{}:{}", self.host, self.port);
        let tcp = tokio::time::timeout(
            CONNECT_TIMEOUT,
            TcpStream::connect((self.host.as_str(), self.port)),
        )
        .await
        .map_err(|_| {
            let msg = format!("连接 {addr} 超时");
            self.diag.warn("transport.direct", &msg);
            self.state_tx.send_replace(ConnectionState::Reconnecting {
                attempt: 1,
                last_error: msg.clone(),
            });
            MuhoClientError::Timeout(msg)
        })?
        .map_err(|e| {
            let msg = format!("连接 {addr} 失败: {e}");
            self.diag.warn("transport.direct", &msg);
            self.state_tx.send_replace(ConnectionState::Reconnecting {
                attempt: 1,
                last_error: msg.clone(),
            });
            MuhoClientError::Network(msg)
        })?;

        let _ = tcp.set_nodelay(true);

        if self.is_https {
            let connector = self
                .tls_connector
                .as_ref()
                .ok_or_else(|| MuhoClientError::Tls("TLS connector 未初始化".to_string()))?;
            let server_name = ServerName::try_from(self.host.clone()).map_err(|_| {
                let msg = format!("无效 TLS 主机名: {}", self.host);
                self.state_tx.send_replace(ConnectionState::Disconnected);
                MuhoClientError::Tls(msg)
            })?;
            let tls = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(server_name, tcp))
                .await
                .map_err(|_| {
                    let msg = format!("TLS 握手超时 ({addr})");
                    self.diag.warn("transport.direct", &msg);
                    self.state_tx.send_replace(ConnectionState::Reconnecting {
                        attempt: 1,
                        last_error: msg.clone(),
                    });
                    MuhoClientError::Timeout(msg)
                })?
                .map_err(|e| {
                    let msg = format!("TLS 握手失败 ({addr}): {e}");
                    self.diag.warn("transport.direct", &msg);
                    self.state_tx.send_replace(ConnectionState::Disconnected);
                    MuhoClientError::Tls(msg)
                })?;
            self.state_tx.send_replace(ConnectionState::Connected);
            Ok(Box::new(tls))
        } else {
            self.state_tx.send_replace(ConnectionState::Connected);
            Ok(Box::new(tcp))
        }
    }
}

impl MuhoTransport for DirectTransport {
    fn open_stream(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>>> {
        Box::pin(async move { self.dial_stream().await })
    }

    fn host_header(&self) -> String {
        self.host_header.clone()
    }

    fn base_path(&self) -> &str {
        &self.base_path
    }

    fn ws_scheme(&self) -> &'static str {
        if self.is_https {
            "wss"
        } else {
            "ws"
        }
    }

    fn state(&self) -> ConnectionState {
        self.state_tx.borrow().clone()
    }

    fn subscribe_state(&self) -> watch::Receiver<ConnectionState> {
        self.state_tx.subscribe()
    }

    fn mark_auth_revoked(&self) {
        self.state_tx.send_replace(ConnectionState::AuthRevoked);
    }

    fn poke_reconnect(&self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
                return Err(MuhoClientError::TokenRevoked);
            }
            let stream = self.dial_stream().await?;
            drop(stream);
            Ok(())
        })
    }

    fn disconnect(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.state_tx.send_replace(ConnectionState::Disconnected);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_tls_pin_on_plain_http() {
        let res = DirectTransport::new(
            "http://100.64.0.1:3721".to_string(),
            Some("a".repeat(64)),
            DiagLog::default(),
        );
        assert!(matches!(res, Err(MuhoClientError::InvalidInput(_))));
    }

    #[test]
    fn parses_ipv6_host_without_brackets_for_tls() {
        let t = DirectTransport::new(
            "https://[::1]:3721/sub/".to_string(),
            None,
            DiagLog::default(),
        )
        .expect("valid ipv6 url");
        assert_eq!(t.host, "::1");
        assert_eq!(t.host_header(), "[::1]:3721");
        assert_eq!(t.base_path(), "/sub");
    }

    #[test]
    fn rejects_plaintext_http_for_public_hosts_but_allows_loopback_and_tailscale() {
        assert!(DirectTransport::new(
            "http://example.com:3721".to_string(),
            None,
            DiagLog::default(),
        )
        .is_err());
        assert!(DirectTransport::new(
            "http://8.8.8.8:3721".to_string(),
            None,
            DiagLog::default(),
        )
        .is_err());
        assert!(DirectTransport::new(
            "http://127.0.0.1:3721".to_string(),
            None,
            DiagLog::default(),
        )
        .is_ok());
        assert!(DirectTransport::new(
            "http://100.64.1.2:3721".to_string(),
            None,
            DiagLog::default(),
        )
        .is_ok());
        assert!(DirectTransport::new(
            "http://mac.tail1234.ts.net:3721".to_string(),
            None,
            DiagLog::default(),
        )
        .is_ok());
    }
}
