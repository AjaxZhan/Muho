pub mod api;
pub mod diag;
pub mod error;
pub mod model;
pub mod pairing;
pub mod stream;
pub mod tls;
pub mod transport;

pub use api::MuhoClient;
pub use diag::{redact_sensitive, DiagEntry, DiagLevel, DiagLog};
pub use error::{MuhoClientError, Result};
pub use model::*;
pub use pairing::{
    generate_ed25519_keypair, pair_direct, pair_via_ssh, parse_pairing_uri, posix_single_quote,
    validate_ssh_host,
};
pub use stream::{MissionEventStream, TerminalCommand, TerminalSession, TerminalWsEvent};
pub use tls::{build_tls_client_config, normalize_sha256_hex};
pub use transport::{ConnectionState, DirectTransport, MuhoTransport, SshTunnelTransport};
