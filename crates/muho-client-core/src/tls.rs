use crate::error::{MuhoClientError, Result};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme};
use sha2::{Digest, Sha256};
use std::sync::Arc;

/// Normalizes a SHA-256 hex fingerprint (strips colons/spaces/prefix, lowercases) and validates 64 hex chars.
pub fn normalize_sha256_hex(raw: &str) -> Result<String> {
    let trimmed = raw
        .trim()
        .strip_prefix("sha256:")
        .or_else(|| raw.trim().strip_prefix("SHA256:"))
        .unwrap_or(raw.trim());
    let clean: String = trimmed
        .chars()
        .filter(|c| !matches!(c, ':' | ' ' | '-'))
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if clean.len() != 64 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(MuhoClientError::InvalidInput(
            "TLS SHA-256 指纹必须为 64 位十六进制字符串".to_string(),
        ));
    }
    Ok(clean)
}

#[derive(Debug)]
struct PinnedSha256Verifier {
    expected_hex: String,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl ServerCertVerifier for PinnedSha256Verifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, RustlsError> {
        let digest = Sha256::digest(end_entity.as_ref());
        let actual: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        if constant_time_eq(actual.as_bytes(), self.expected_hex.as_bytes()) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(RustlsError::General(format!(
                "TLS certificate SHA-256 mismatch: expected {}, got {actual}",
                self.expected_hex
            )))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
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

/// Builds a platform-independent `rustls::ClientConfig` backed by `ring` + `webpki-roots`
/// (works identically on macOS, Linux, Android, and iOS without JNI setup), or strict leaf SHA-256 pinning
/// when `tls_sha256` is configured.
pub fn build_tls_client_config(tls_sha256: Option<&str>) -> Result<Arc<rustls::ClientConfig>> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = if let Some(pin_raw) = tls_sha256.filter(|s| !s.trim().is_empty()) {
        let expected_hex = normalize_sha256_hex(pin_raw)?;
        rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| MuhoClientError::Tls(format!("TLS 协议配置错误: {e}")))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedSha256Verifier {
                expected_hex,
                provider,
            }))
            .with_no_client_auth()
    } else {
        let mut root_store = RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| MuhoClientError::Tls(format!("TLS 协议配置错误: {e}")))?
            .with_root_certificates(root_store)
            .with_no_client_auth()
    };
    Ok(Arc::new(config))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_sha256_hex() {
        let raw = "SHA256:AA:BB:CC:DD:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:01:23:45:67:89:ab:cd:ef:00:11:22:33";
        let norm = normalize_sha256_hex(raw).expect("valid");
        assert_eq!(norm.len(), 64);
        assert!(norm.starts_with("aabbccdd"));
        assert!(normalize_sha256_hex("too-short").is_err());
        assert!(normalize_sha256_hex(&"z".repeat(64)).is_err());
    }

    #[test]
    fn builds_default_and_pinned_tls_configs() {
        assert!(build_tls_client_config(None).is_ok());
        assert!(build_tls_client_config(Some(&"a".repeat(64))).is_ok());
        assert!(build_tls_client_config(Some("invalid")).is_err());
    }
}
