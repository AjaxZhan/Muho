use thiserror::Error;

pub type Result<T> = std::result::Result<T, MuhoClientError>;

#[derive(Debug, Error)]
pub enum MuhoClientError {
    #[error("参数无效: {0}")]
    InvalidInput(String),

    #[error("未授权或令牌无效 (HTTP 401): {0}")]
    Unauthorized(String),

    #[error("客户端令牌已被服务端吊销，请重新配对")]
    TokenRevoked,

    #[error("网络连接失败: {0}")]
    Network(String),

    #[error("连接或请求超时: {0}")]
    Timeout(String),

    #[error("TLS 校验或握手失败: {0}")]
    Tls(String),

    #[error("SSH 连接失败: {0}")]
    Ssh(String),

    #[error("SSH 认证失败: {0}")]
    SshAuthFailed(String),

    #[error("SSH 主机指纹未受信任 ({host}:{port}, {key_type}, SHA256:{fingerprint_sha256})")]
    HostKeyUntrusted {
        host: String,
        port: u16,
        key_type: String,
        fingerprint_sha256: String,
        expected_sha256: Option<String>,
    },

    #[error("服务端返回错误 (HTTP {status}, {kind}): {message}")]
    ServerError {
        status: u16,
        kind: String,
        message: String,
    },

    #[error("协议或数据解析失败: {0}")]
    Protocol(String),

    #[error("操作已取消: {0}")]
    Cancelled(String),
}

impl MuhoClientError {
    pub fn is_auth_revoked(&self) -> bool {
        matches!(self, Self::TokenRevoked | Self::Unauthorized(_))
    }

    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Network(_) | Self::Timeout(_) | Self::Ssh(_))
    }
}
