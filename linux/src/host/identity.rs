//! The kiosk's certificate. Phones and TVs pin it when they pair, so it is made
//! once and never replaced.
use super::{Result, storage::{private_file_exists, write_private}};
use ::aws_lc_rs::digest::{SHA256, digest};
use base64::{Engine, prelude::BASE64_STANDARD};
use rustls::{
    NamedGroup, ServerConfig,
    crypto::{CryptoProvider, aws_lc_rs::{self, kx_group}},
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
    server::{ClientHello, NoServerSessionStorage},
};
use std::{fs, os::unix::fs::DirBuilderExt, path::Path, sync::Arc};

const SYMBOLS: &str = "🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕";

pub fn sha256(bytes: &[u8]) -> Vec<u8> {
    digest(&SHA256, bytes).as_ref().to_vec()
}
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The five symbols people compare. Every Service Timer app works them out the
/// same way from the certificate and the pairing's nonce.
pub fn symbols(certificate: &[u8], nonce: &[u8]) -> String {
    let mut pool: Vec<char> = SYMBOLS.chars().collect();
    let hash = sha256(&[certificate, nonce].concat());
    hash[..5].iter().map(|byte| pool.remove(usize::from(*byte) % pool.len()).to_string()).collect::<Vec<_>>().join(" ")
}

/// The post-quantum key exchange first, then the two that every phone sends a
/// key for. With a larger one, rustls would ask for a second round trip.
pub fn provider() -> CryptoProvider {
    CryptoProvider { kx_groups: vec![kx_group::X25519MLKEM768, kx_group::X25519, kx_group::SECP256R1], ..aws_lc_rs::default_provider() }
}

pub fn server_config(certificate: &CertificateDer<'static>, key: &PrivateKeyDer<'static>, provider: CryptoProvider) -> Result<Arc<ServerConfig>> {
    let mut config = ServerConfig::builder_with_provider(provider.into())
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![certificate.clone()], key.clone_key())?;
    // Every connection makes its own keys. Nothing is resumed.
    config.session_storage = Arc::new(NoServerSessionStorage {});
    config.send_tls13_tickets = 0;
    Ok(Arc::new(config))
}

pub struct Identity {
    certificate: CertificateDer<'static>,
    any: Arc<ServerConfig>,
    post_quantum: Arc<ServerConfig>,
}

impl Identity {
    pub fn load(data: &Path) -> Result<Self> {
        let dir = data.join("tls");
        let (certificate_file, key_file) = (dir.join("kiosk-cert.pem"), dir.join("kiosk-key.pem"));
        if dir.is_symlink() {
            return Err("The kiosk tls folder must not be a symbolic link.".into());
        }
        match (private_file_exists(&certificate_file)?, private_file_exists(&key_file)?) {
            (false, false) => {
                fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
                let host = fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default();
                let host = host.trim();
                let names = [format!("{host}.local"), "localhost".into(), "127.0.0.1".into()];
                // Every phone and TV can check this kind of key, also with TLS 1.2.
                let made_key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)?;
                let names = names.into_iter().filter(|name| name.len() > 6).collect::<Vec<_>>();
                let made = rcgen::CertificateParams::new(names)?.self_signed(&made_key)?;
                // The key comes last: a start that stops half way leaves a
                // certificate without a key, which is reported below.
                write_private(&certificate_file, made.pem().as_bytes())?;
                write_private(&key_file, made_key.serialize_pem().as_bytes())?;
            }
            (true, true) => {}
            _ => return Err("Incomplete kiosk identity. Restore the matching certificate and key.".into()),
        }
        Self::new(CertificateDer::from_pem_file(certificate_file)?, PrivateKeyDer::from_pem_file(key_file)?)
    }

    fn new(certificate: CertificateDer<'static>, key: PrivateKeyDer<'static>) -> Result<Self> {
        let mut only = provider();
        only.kx_groups.retain(|group| group.name() == NamedGroup::X25519MLKEM768);
        let any = server_config(&certificate, &key, provider())?;
        let post_quantum = server_config(&certificate, &key, only)?;
        Ok(Self { certificate, any, post_quantum })
    }

    /// Uses the post-quantum key exchange whenever the other side offers it,
    /// even if it would rather have something older.
    pub fn config(&self, hello: &ClientHello) -> Arc<ServerConfig> {
        let offered = hello.named_groups().is_some_and(|groups| groups.contains(&NamedGroup::X25519MLKEM768));
        let modern = hello.cipher_suites().iter().any(|suite| {
            aws_lc_rs::DEFAULT_CIPHER_SUITES.iter().any(|ours| ours.suite() == *suite && ours.tls13().is_some())
        });
        if offered && modern { self.post_quantum.clone() } else { self.any.clone() }
    }

    pub fn fingerprint(&self) -> String {
        BASE64_STANDARD.encode(sha256(&self.certificate))
    }
    pub fn fingerprint_hex(&self) -> String {
        hex(&sha256(&self.certificate))
    }
    pub fn symbols(&self, nonce: &[u8]) -> String {
        symbols(&self.certificate, nonce)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::tests::folder;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn symbols_match_the_other_apps() {
        assert_eq!(symbols(b"certificate", &[7; 32]), "🦊 🎩 🍇 🍉 🍩");
    }

    #[test]
    fn the_certificate_stays_and_a_partial_pair_is_refused() {
        let dir = folder("identity");
        let first = Identity::load(&dir).unwrap().fingerprint();
        assert_eq!(Identity::load(&dir).unwrap().fingerprint(), first);
        assert_ne!(Identity::load(&folder("other-identity")).unwrap().fingerprint(), first);
        let key = dir.join("tls/kiosk-key.pem");
        assert_eq!(fs::metadata(&key).unwrap().permissions().mode() & 0o777, 0o600);
        fs::remove_file(key).unwrap();
        assert!(Identity::load(&dir).err().unwrap().to_string().contains("Incomplete kiosk identity"));
    }

    #[test]
    fn broken_links_do_not_trigger_a_new_identity() {
        let dir = folder("linked-identity");
        fs::create_dir(dir.join("tls")).unwrap();
        let cert = dir.join("tls/kiosk-cert.pem");
        std::os::unix::fs::symlink("missing", &cert).unwrap();
        assert!(Identity::load(&dir).is_err());
        assert!(cert.is_symlink());
        assert!(!dir.join("tls/kiosk-key.pem").exists());
    }

    #[test]
    fn a_certificate_from_an_older_kiosk_loads() {
        let dir = folder("older-identity");
        fs::create_dir_all(dir.join("tls")).unwrap();
        // Public test data, made by the program that older kiosks used.
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../mobile/test/fixtures");
        for file in ["cert", "key"] {
            fs::copy(fixtures.join(format!("kiosk1-{file}.pem")), dir.join(format!("tls/kiosk-{file}.pem"))).unwrap();
        }
        let key = dir.join("tls/kiosk-key.pem");
        fs::set_permissions(&key, fs::Permissions::from_mode(0o644)).unwrap();
        let expected = CertificateDer::from_pem_file(fixtures.join("kiosk1-cert.pem")).unwrap();
        assert_eq!(Identity::load(&dir).unwrap().fingerprint_hex(), hex(&sha256(&expected)));
        assert_eq!(fs::metadata(key).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
