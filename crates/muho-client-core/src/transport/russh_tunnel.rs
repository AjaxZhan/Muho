use crate::diag::DiagLog;
use crate::error::{MuhoClientError, Result};
use crate::model::SshAuthMethod;
use crate::pairing::validate_ssh_host;
use crate::transport::{AsyncStream, BoxFuture, ConnectionState, MuhoTransport};
use russh::client::{self, Config, Handle, Handler, KeyboardInteractiveAuthResponse};
use russh::keys::{decode_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{watch, Mutex};

const SSH_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const SSH_EXEC_TIMEOUT: Duration = Duration::from_secs(15);
const SSH_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(1);
const SSH_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
const SSH_KEEPALIVE_MAX: usize = 2;

#[derive(Debug, Clone)]
pub struct ObservedHostKey {
    pub key_type: String,
    pub fingerprint_sha256: String,
}

struct MuhoSshHandler {
    expected_sha256: Option<String>,
    observed: Arc<StdMutex<Option<ObservedHostKey>>>,
    diag: DiagLog,
    host: String,
    port: u16,
}

impl Handler for MuhoSshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let (key_type, fp) = extract_host_key_fingerprint(server_public_key);
        if let Ok(mut guard) = self.observed.lock() {
            *guard = Some(ObservedHostKey {
                key_type: key_type.clone(),
                fingerprint_sha256: fp.clone(),
            });
        }
        match &self.expected_sha256 {
            Some(expected) => {
                let norm_expected = normalize_ssh_fp(expected);
                let norm_actual = normalize_ssh_fp(&fp);
                if constant_time_eq(norm_expected.as_bytes(), norm_actual.as_bytes()) {
                    Ok(true)
                } else {
                    self.diag.warn(
                        "transport.ssh",
                        format!(
                            "SSH 主机指纹不匹配 ({}:{}): expected={}, got={}",
                            self.host, self.port, norm_expected, norm_actual
                        ),
                    );
                    Ok(false)
                }
            }
            None => {
                // Strict TOFU: never blindly accept an unknown host key.
                self.diag.info(
                    "transport.ssh",
                    format!(
                        "首次发现 SSH 主机指纹 ({}:{}, {}): SHA256:{}",
                        self.host, self.port, key_type, fp
                    ),
                );
                Ok(false)
            }
        }
    }
}

fn extract_host_key_fingerprint(key: &PublicKeyOrCertificate) -> (String, String) {
    match key {
        PublicKeyOrCertificate::PublicKey { key, .. } => {
            let alg = key.algorithm().as_str().to_string();
            let fp = key.fingerprint(HashAlg::Sha256).to_string();
            let stripped = fp.strip_prefix("SHA256:").unwrap_or(&fp).to_string();
            (alg, stripped)
        }
        PublicKeyOrCertificate::Certificate(cert) => {
            let alg = cert.algorithm().as_str().to_string();
            let fp = cert.public_key().fingerprint(HashAlg::Sha256).to_string();
            let stripped = fp.strip_prefix("SHA256:").unwrap_or(&fp).to_string();
            (alg, stripped)
        }
    }
}

pub fn normalize_ssh_fp(raw: &str) -> String {
    raw.trim()
        .strip_prefix("SHA256:")
        .or_else(|| raw.trim().strip_prefix("sha256:"))
        .unwrap_or(raw.trim())
        .trim_end_matches('=')
        .to_string()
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

/// Pure-Rust in-process SSH transport (`russh`) that tunnels HTTP & WebSocket streams directly
/// over `direct-tcpip` channels in memory without spawning OS `ssh` binaries or binding local ports.
pub struct SshTunnelTransport {
    host: String,
    port: u16,
    username: String,
    remote_port: u16,
    auth: SshAuthMethod,
    expected_host_key_sha256: Option<String>,
    handle: Mutex<Option<Arc<Handle<MuhoSshHandler>>>>,
    state_tx: watch::Sender<ConnectionState>,
    diag: DiagLog,
}

impl SshTunnelTransport {
    pub fn new(
        host: String,
        port: u16,
        username: String,
        remote_port: u16,
        auth: SshAuthMethod,
        host_key_sha256: Option<String>,
        diag: DiagLog,
    ) -> Result<Self> {
        let host = validate_ssh_host(&host)?;
        let username = username.trim().to_string();
        if username.is_empty() {
            return Err(MuhoClientError::InvalidInput("SSH 用户名不能为空".to_string()));
        }
        if port == 0 || remote_port == 0 {
            return Err(MuhoClientError::InvalidInput("端口号必须大于 0".to_string()));
        }
        let (state_tx, _) = watch::channel(ConnectionState::Disconnected);
        Ok(Self {
            host,
            port,
            username,
            remote_port,
            auth,
            expected_host_key_sha256: host_key_sha256.filter(|s| !s.trim().is_empty()),
            handle: Mutex::new(None),
            state_tx,
            diag,
        })
    }

    async fn connect_fresh(&self) -> Result<Arc<Handle<MuhoSshHandler>>> {
        if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
            return Err(MuhoClientError::TokenRevoked);
        }
        self.state_tx.send_replace(ConnectionState::Connecting);
        self.diag.info(
            "transport.ssh",
            format!("正在建立进程内 SSH 连接 {}@{}:{}", self.username, self.host, self.port),
        );

        let config = Arc::new(Config {
            keepalive_interval: Some(SSH_KEEPALIVE_INTERVAL),
            keepalive_max: SSH_KEEPALIVE_MAX,
            nodelay: true,
            ..Default::default()
        });
        let observed = Arc::new(StdMutex::new(None));
        let handler = MuhoSshHandler {
            expected_sha256: self.expected_host_key_sha256.clone(),
            observed: observed.clone(),
            diag: self.diag.clone(),
            host: self.host.clone(),
            port: self.port,
        };

        let connect_res = tokio::time::timeout(
            SSH_CONNECT_TIMEOUT,
            client::connect(config, (self.host.as_str(), self.port), handler),
        )
        .await;

        let mut session = match connect_res {
            Err(_) => {
                let msg = format!("SSH 连接 {}:{} 超时", self.host, self.port);
                self.diag.warn("transport.ssh", &msg);
                self.state_tx.send_replace(ConnectionState::Reconnecting {
                    attempt: 1,
                    last_error: msg.clone(),
                });
                return Err(MuhoClientError::Timeout(msg));
            }
            Ok(Err(e)) => {
                if let Some(obs) = observed.lock().ok().and_then(|g| g.clone()) {
                    let mismatch = match &self.expected_host_key_sha256 {
                        None => true,
                        Some(exp) => {
                            normalize_ssh_fp(exp) != normalize_ssh_fp(&obs.fingerprint_sha256)
                        }
                    };
                    if mismatch {
                        self.state_tx.send_replace(ConnectionState::Disconnected);
                        return Err(MuhoClientError::HostKeyUntrusted {
                            host: self.host.clone(),
                            port: self.port,
                            key_type: obs.key_type,
                            fingerprint_sha256: obs.fingerprint_sha256,
                            expected_sha256: self.expected_host_key_sha256.clone(),
                        });
                    }
                }
                let msg = format!("SSH 握手失败 ({}:{}): {e}", self.host, self.port);
                self.diag.warn("transport.ssh", &msg);
                self.state_tx.send_replace(ConnectionState::Reconnecting {
                    attempt: 1,
                    last_error: msg.clone(),
                });
                return Err(MuhoClientError::Ssh(msg));
            }
            Ok(Ok(s)) => s,
        };

        // Authenticate via public key or password (+ keyboard-interactive fallback for macOS PAM sshd)
        let auth_ok = match &self.auth {
            SshAuthMethod::PrivateKeyPem { pem, passphrase } => {
                let key = match decode_secret_key(pem, passphrase.as_deref()) {
                    Ok(k) => k,
                    Err(e) => {
                        self.state_tx.send_replace(ConnectionState::Disconnected);
                        return Err(MuhoClientError::SshAuthFailed(format!(
                            "SSH 私钥解析失败: {e}"
                        )));
                    }
                };
                let hash_alg = if key.algorithm().is_rsa() {
                    session
                        .best_supported_rsa_hash()
                        .await
                        .ok()
                        .flatten()
                        .flatten()
                } else {
                    None
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg);
                let res = tokio::time::timeout(
                    SSH_CONNECT_TIMEOUT,
                    session.authenticate_publickey(&self.username, key_with_alg),
                )
                .await;
                match res {
                    Err(_) => {
                        self.state_tx.send_replace(ConnectionState::Reconnecting {
                            attempt: 1,
                            last_error: "SSH 公钥认证超时".to_string(),
                        });
                        return Err(MuhoClientError::Timeout("SSH 公钥认证超时".to_string()));
                    }
                    Ok(Err(e)) => {
                        self.state_tx.send_replace(ConnectionState::Disconnected);
                        return Err(MuhoClientError::Ssh(format!("SSH 公钥认证出错: {e}")));
                    }
                    Ok(Ok(a)) => a.success(),
                }
            }
            SshAuthMethod::Password { password } => {
                let pw_res = tokio::time::timeout(
                    SSH_CONNECT_TIMEOUT,
                    session.authenticate_password(&self.username, password),
                )
                .await;
                match pw_res {
                    Err(_) => {
                        self.state_tx.send_replace(ConnectionState::Reconnecting {
                            attempt: 1,
                            last_error: "SSH 密码认证超时".to_string(),
                        });
                        return Err(MuhoClientError::Timeout("SSH 密码认证超时".to_string()));
                    }
                    Ok(Err(e)) => {
                        self.state_tx.send_replace(ConnectionState::Disconnected);
                        return Err(MuhoClientError::Ssh(format!("SSH 密码认证出错: {e}")));
                    }
                    Ok(Ok(a)) if a.success() => true,
                    Ok(Ok(_)) => {
                        // Fallback for macOS default sshd (KbdInteractiveAuthentication yes)
                        self.try_keyboard_interactive(&mut session, password).await?
                    }
                }
            }
        };

        if !auth_ok {
            self.state_tx.send_replace(ConnectionState::Disconnected);
            return Err(MuhoClientError::SshAuthFailed(format!(
                "SSH 认证被拒绝 ({}@{}:{})",
                self.username, self.host, self.port
            )));
        }

        self.state_tx.send_replace(ConnectionState::Connected);
        self.diag.info(
            "transport.ssh",
            format!("SSH 连接已就绪 ({}@{}:{})", self.username, self.host, self.port),
        );
        Ok(Arc::new(session))
    }

    async fn try_keyboard_interactive(
        &self,
        session: &mut Handle<MuhoSshHandler>,
        password: &str,
    ) -> Result<bool> {
        let mut resp = match tokio::time::timeout(
            SSH_CONNECT_TIMEOUT,
            session.authenticate_keyboard_interactive_start(&self.username, None),
        )
        .await
        {
            Ok(Ok(r)) => r,
            _ => return Ok(false),
        };
        for _ in 0..3 {
            match resp {
                KeyboardInteractiveAuthResponse::Success => return Ok(true),
                KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
                KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                    // Only submit the password to a single non-echo password prompt so a malicious
                    // server cannot probe or harvest secrets via arbitrary/echoed multi-prompts (STRIDE L-05).
                    let answers = if prompts.is_empty() {
                        Vec::new()
                    } else if prompts.len() == 1 && !prompts[0].echo {
                        vec![password.to_string()]
                    } else {
                        return Ok(false);
                    };
                    match tokio::time::timeout(
                        SSH_CONNECT_TIMEOUT,
                        session.authenticate_keyboard_interactive_respond(answers),
                    )
                    .await
                    {
                        Ok(Ok(next)) => resp = next,
                        _ => return Ok(false),
                    }
                }
            }
        }
        Ok(false)
    }

    async fn get_or_connect(&self) -> Result<Arc<Handle<MuhoSshHandler>>> {
        if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
            return Err(MuhoClientError::TokenRevoked);
        }
        let mut guard = self.handle.lock().await;
        if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
            return Err(MuhoClientError::TokenRevoked);
        }
        if let Some(existing) = guard.as_ref() {
            if !existing.is_closed() {
                return Ok(existing.clone());
            }
            *guard = None;
        }
        let fresh = self.connect_fresh().await?;
        *guard = Some(fresh.clone());
        Ok(fresh)
    }

    async fn invalidate_handle(&self) {
        let old = {
            let mut guard = self.handle.lock().await;
            guard.take()
        };
        if let Some(h) = old {
            spawn_bounded_disconnect(h);
        }
    }

    /// Compares pointer identity before invalidating so concurrent callers never tear down
    /// a freshly re-established SSH handle created by a sibling task.
    async fn invalidate_if_same(&self, stale: &Arc<Handle<MuhoSshHandler>>) {
        let old = {
            let mut guard = self.handle.lock().await;
            if guard.as_ref().map(|cur| Arc::ptr_eq(cur, stale)).unwrap_or(false) {
                guard.take()
            } else {
                None
            }
        };
        if let Some(h) = old {
            spawn_bounded_disconnect(h);
        }
    }

    /// Executes a single shell command over an SSH exec channel and returns `(exit_status, stdout, stderr)`.
    pub async fn exec_command(&self, command: &str) -> Result<(u32, String, String)> {
        let handle = self.get_or_connect().await?;
        let mut channel = tokio::time::timeout(SSH_CONNECT_TIMEOUT, handle.channel_open_session())
            .await
            .map_err(|_| MuhoClientError::Timeout("打开 SSH 会话通道超时".to_string()))?
            .map_err(|e| MuhoClientError::Ssh(format!("打开 SSH 会话通道失败: {e}")))?;

        tokio::time::timeout(SSH_CONNECT_TIMEOUT, channel.exec(true, command))
            .await
            .map_err(|_| MuhoClientError::Timeout("发送 SSH exec 请求超时".to_string()))?
            .map_err(|e| MuhoClientError::Ssh(format!("SSH exec 失败: {e}")))?;

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_status: Option<u32> = None;

        let read_fut = async {
            while let Some(msg) = channel.wait().await {
                match msg {
                    ChannelMsg::Data { data } => {
                        if stdout.len() < 1024 * 1024 {
                            stdout.extend_from_slice(&data);
                        }
                    }
                    ChannelMsg::ExtendedData { data, ext } => {
                        if ext == 1 && stderr.len() < 256 * 1024 {
                            stderr.extend_from_slice(&data);
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status: code } => {
                        exit_status = Some(code);
                    }
                    // Do NOT break on Eof: OpenSSH frequently sends ExitStatus after Eof and before Close
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
        };

        tokio::time::timeout(SSH_EXEC_TIMEOUT, read_fut)
            .await
            .map_err(|_| MuhoClientError::Timeout("SSH 命令执行超时".to_string()))?;

        Ok((
            exit_status.unwrap_or(0),
            String::from_utf8_lossy(&stdout).to_string(),
            String::from_utf8_lossy(&stderr).to_string(),
        ))
    }
}

fn spawn_bounded_disconnect(h: Arc<Handle<MuhoSshHandler>>) {
    tokio::spawn(async move {
        let _ = tokio::time::timeout(
            SSH_DISCONNECT_TIMEOUT,
            h.disconnect(Disconnect::ByApplication, "reconnect", "en"),
        )
        .await;
    });
}

impl MuhoTransport for SshTunnelTransport {
    fn open_stream(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>>> {
        Box::pin(async move {
            if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
                return Err(MuhoClientError::TokenRevoked);
            }
            let handle = self.get_or_connect().await?;
            let open_res = tokio::time::timeout(
                SSH_CONNECT_TIMEOUT,
                handle.channel_open_direct_tcpip(
                    "127.0.0.1",
                    u32::from(self.remote_port),
                    "127.0.0.1",
                    0,
                ),
            )
            .await;

            match open_res {
                Ok(Ok(ch)) => Ok(Box::new(ch.into_stream()) as Box<dyn AsyncStream>),
                first_err => {
                    if *self.state_tx.borrow() == ConnectionState::AuthRevoked {
                        return Err(MuhoClientError::TokenRevoked);
                    }
                    let reason = match first_err {
                        Err(_) => "打开 SSH 隧道通道超时".to_string(),
                        Ok(Err(e)) => format!("打开 SSH 隧道通道失败: {e}"),
                        Ok(Ok(_)) => unreachable!(),
                    };
                    self.diag
                        .warn("transport.ssh", format!("{reason}，尝试重建 SSH 连接"));
                    self.invalidate_if_same(&handle).await;
                    let fresh = self.get_or_connect().await?;
                    let ch = tokio::time::timeout(
                        SSH_CONNECT_TIMEOUT,
                        fresh.channel_open_direct_tcpip(
                            "127.0.0.1",
                            u32::from(self.remote_port),
                            "127.0.0.1",
                            0,
                        ),
                    )
                    .await
                    .map_err(|_| {
                        MuhoClientError::Timeout("重建后打开 SSH 隧道通道超时".to_string())
                    })?
                    .map_err(|e| {
                        MuhoClientError::Ssh(format!("重建后打开 SSH 隧道通道失败: {e}"))
                    })?;
                    Ok(Box::new(ch.into_stream()) as Box<dyn AsyncStream>)
                }
            }
        })
    }

    fn host_header(&self) -> String {
        format!("127.0.0.1:{}", self.remote_port)
    }

    fn base_path(&self) -> &str {
        ""
    }

    fn ws_scheme(&self) -> &'static str {
        "ws"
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
            self.invalidate_handle().await;
            let _ = self.get_or_connect().await?;
            Ok(())
        })
    }

    fn disconnect(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.invalidate_handle().await;
            self.state_tx.send_replace(ConnectionState::Disconnected);
        })
    }
}
