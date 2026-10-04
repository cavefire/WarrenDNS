use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use parking_lot::Mutex;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, ServerConfig};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tower_layer::Layer;

// only these conns get asked for a client cert, browsers would show a cert prompt otherwise
pub const CLUSTER_ALPN: &[u8] = b"warrendns-cluster/1";

// ring not aws-lc, cross compiling for the raspi needs no C toolchain then
pub fn provider() -> Arc<CryptoProvider> {
    #[allow(deprecated)]
    Arc::new(rustls::crypto::ring::default_provider())
}

pub struct Identity {
    pub cert: CertificateDer<'static>,
    key: PrivateKeyDer<'static>,
    pub fingerprint: String,
}

impl Identity {
    pub fn certified_key(&self) -> anyhow::Result<Arc<rustls::sign::CertifiedKey>> {
        let key = provider()
            .key_provider
            .load_private_key(self.key.clone_key())
            .context("host key")?;
        Ok(Arc::new(rustls::sign::CertifiedKey::new(
            vec![self.cert.clone()],
            key,
        )))
    }

    pub fn load_or_create(data_dir: &Path, extra_sans: &[String]) -> anyhow::Result<Arc<Identity>> {
        let dir = data_dir.join("tls");
        let (cert_path, key_path) = (dir.join("cert.pem"), dir.join("key.pem"));
        if !(cert_path.exists() && key_path.exists()) {
            std::fs::create_dir_all(&dir)?;
            let mut sans = vec![
                "localhost".to_string(),
                "127.0.0.1".to_string(),
                "::1".to_string(),
            ];
            if let Ok(h) = std::fs::read_to_string("/etc/hostname") {
                sans.push(h.trim().to_string());
            }
            sans.extend(extra_sans.iter().cloned());
            sans.retain(|s| !s.is_empty());
            sans.dedup();
            let key_pair = rcgen::KeyPair::generate().context("generating key")?;
            let mut params = rcgen::CertificateParams::new(sans).context("certificate params")?;
            params
                .distinguished_name
                .push(rcgen::DnType::CommonName, "WarrenDNS");
            params.not_after = rcgen::date_time_ymd(2099, 12, 31);
            let cert = params.self_signed(&key_pair)?;
            crate::store::write_atomic_private(&key_path, key_pair.serialize_pem().as_bytes())?;
            crate::store::write_atomic(&cert_path, cert.pem().as_bytes())?;
            tracing::info!(
                "created this host's key and certificate in {}",
                dir.display()
            );
        }
        let cert = CertificateDer::from_pem_file(&cert_path)
            .with_context(|| format!("reading {}", cert_path.display()))?;
        let key = PrivateKeyDer::from_pem_file(&key_path)
            .with_context(|| format!("reading {}", key_path.display()))?;
        Ok(Arc::new(Identity {
            fingerprint: fingerprint_der(&cert),
            cert,
            key,
        }))
    }

    pub fn code(&self) -> String {
        short_code(&self.fingerprint)
    }
}

pub fn fingerprint_der(der: &[u8]) -> String {
    hex::encode(Sha256::digest(der))
}

pub fn normalize_fingerprint(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_lowercase()
}

pub fn short_code(fingerprint: &str) -> String {
    let f = fingerprint.to_uppercase();
    let f = &f[..f.len().min(12)];
    f.as_bytes()
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

// server side

// WARREN_TLS_CERT, else the host's issued cert (LE or uploaded) if web_certificate is on, else the host cert
pub struct WebCert {
    custom: Option<Arc<rustls::sign::CertifiedKey>>,
    host: Arc<rustls::sign::CertifiedKey>,
    cluster: Arc<crate::certs::Dot>,
    pub use_cluster: std::sync::atomic::AtomicBool,
}

impl std::fmt::Debug for WebCert {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebCert").finish_non_exhaustive()
    }
}

impl rustls::server::ResolvesServerCert for WebCert {
    fn resolve(
        &self,
        _hello: rustls::server::ClientHello<'_>,
    ) -> Option<Arc<rustls::sign::CertifiedKey>> {
        if let Some(c) = &self.custom {
            return Some(c.clone());
        }
        if self.use_cluster.load(std::sync::atomic::Ordering::Relaxed)
            && let Some(c) = self.cluster.current_key()
        {
            return Some(c);
        }
        Some(self.host.clone())
    }
}

impl WebCert {
    // the cert itself gets swapped in cluster
    pub async fn follow(
        self: Arc<Self>,
        mut rx: tokio::sync::watch::Receiver<Arc<crate::model::State>>,
    ) {
        loop {
            let on = rx.borrow_and_update().settings.web_certificate;
            self.use_cluster
                .store(on, std::sync::atomic::Ordering::Relaxed);
            if rx.changed().await.is_err() {
                return;
            }
        }
    }
}

pub fn web_config(
    id: &Identity,
    custom: Option<(PathBuf, PathBuf)>,
    cluster: Arc<crate::certs::Dot>,
) -> anyhow::Result<(Arc<ServerConfig>, Arc<WebCert>)> {
    let custom = match custom {
        Some((c, k)) => {
            let certs = CertificateDer::pem_file_iter(&c)
                .with_context(|| format!("reading {}", c.display()))?
                .collect::<Result<Vec<_>, _>>()?;
            let key = PrivateKeyDer::from_pem_file(&k)
                .with_context(|| format!("reading {}", k.display()))?;
            let key = provider()
                .key_provider
                .load_private_key(key)
                .context("TLS key")?;
            let ck = rustls::sign::CertifiedKey::new(certs, key);
            ck.keys_match()
                .context("WARREN_TLS_KEY doesn't belong to WARREN_TLS_CERT")?;
            Some(Arc::new(ck))
        }
        None => None,
    };
    let web = Arc::new(WebCert {
        custom,
        host: id.certified_key()?,
        cluster,
        use_cluster: std::sync::atomic::AtomicBool::new(false),
    });
    let mut cfg = ServerConfig::builder()
        .with_no_client_auth()
        .with_cert_resolver(web.clone());
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok((Arc::new(cfg), web))
}

pub fn cluster_config(id: &Identity) -> anyhow::Result<Arc<ServerConfig>> {
    let cfg = ServerConfig::builder()
        .with_client_cert_verifier(Arc::new(AnyClientCert(provider())))
        .with_single_cert(vec![id.cert.clone()], id.key.clone_key())
        .context("TLS certificate")?;
    Ok(Arc::new(cfg))
}

// Authz happens per request, see PeerCert
#[derive(Debug)]
struct AnyClientCert(Arc<CryptoProvider>);

impl ClientCertVerifier for AnyClientCert {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

// None for browsers
#[derive(Clone, Debug)]
pub struct PeerCert(pub Option<String>);

#[derive(Clone)]
pub struct Acceptor {
    web: Arc<ServerConfig>,
    cluster: Option<Arc<ServerConfig>>,
}

impl Acceptor {
    pub fn new(web: Arc<ServerConfig>, cluster: Option<Arc<ServerConfig>>) -> Acceptor {
        Acceptor { web, cluster }
    }
}

impl<S: Send + 'static> axum_server::accept::Accept<TcpStream, S> for Acceptor {
    type Stream = tokio_rustls::server::TlsStream<TcpStream>;
    type Service = axum::middleware::AddExtension<S, PeerCert>;
    type Future =
        futures::future::BoxFuture<'static, std::io::Result<(Self::Stream, Self::Service)>>;

    fn accept(&self, stream: TcpStream, service: S) -> Self::Future {
        let this = self.clone();
        Box::pin(async move {
            let handshake = async {
                let start = tokio_rustls::LazyConfigAcceptor::new(
                    rustls::server::Acceptor::default(),
                    stream,
                )
                .await?;
                let wants_cluster = start
                    .client_hello()
                    .alpn()
                    .is_some_and(|mut a| a.any(|p| p == CLUSTER_ALPN));
                let cfg = match (&this.cluster, wants_cluster) {
                    (Some(c), true) => c.clone(),
                    _ => this.web.clone(),
                };
                start.into_stream(cfg).await
            };
            let tls = tokio::time::timeout(Duration::from_secs(10), handshake)
                .await
                .map_err(|_| {
                    std::io::Error::new(std::io::ErrorKind::TimedOut, "TLS handshake timed out")
                })??;
            let peer = tls
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|c| c.first())
                .map(|c| fingerprint_der(c));
            Ok((tls, axum::Extension(PeerCert(peer)).layer(service)))
        })
    }
}

// client side

// pinned, TOFU (first cert goes to pin_file) or probe
// probe accepts anything, only for first contact in the wizard where the user compares codes
#[derive(Debug)]
pub struct PinVerifier {
    pin: Mutex<Option<String>>,
    pin_file: Option<PathBuf>,
    probe: bool,
    seen: Mutex<Option<String>>,
    provider: Arc<CryptoProvider>,
}

impl PinVerifier {
    pub fn new(configured: Option<String>, pin_file: Option<PathBuf>) -> Arc<PinVerifier> {
        let pin = configured
            .map(|s| normalize_fingerprint(&s))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                pin_file
                    .as_ref()
                    .and_then(|f| std::fs::read_to_string(f).ok())
                    .map(|s| normalize_fingerprint(&s))
                    .filter(|s| !s.is_empty())
            });
        Arc::new(PinVerifier {
            pin: Mutex::new(pin),
            pin_file,
            probe: false,
            seen: Mutex::new(None),
            provider: provider(),
        })
    }

    pub fn probe() -> Arc<PinVerifier> {
        Arc::new(PinVerifier {
            pin: Mutex::new(None),
            pin_file: None,
            probe: true,
            seen: Mutex::new(None),
            provider: provider(),
        })
    }

    pub fn seen(&self) -> Option<String> {
        self.seen.lock().clone()
    }
}

impl ServerCertVerifier for PinVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let fp = fingerprint_der(end_entity);
        *self.seen.lock() = Some(fp.clone());
        if self.probe {
            return Ok(ServerCertVerified::assertion());
        }
        let mut pin = self.pin.lock();
        match pin.as_deref() {
            Some(p) if p == fp => Ok(ServerCertVerified::assertion()),
            Some(p) => {
                tracing::error!("controller certificate {fp} does not match the pinned {p}");
                Err(rustls::Error::General(
                    "controller certificate does not match the pinned fingerprint".into(),
                ))
            }
            None => {
                if let Some(f) = &self.pin_file {
                    tracing::warn!(
                        "trusting controller certificate {fp} on first use (pinned in {})",
                        f.display()
                    );
                    let _ = crate::store::write_atomic(f, fp.as_bytes());
                }
                *pin = Some(fp);
                Ok(ServerCertVerified::assertion())
            }
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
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
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub fn cluster_client(
    id: &Identity,
    verifier: Arc<PinVerifier>,
) -> anyhow::Result<reqwest::Client> {
    let mut cfg = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(vec![id.cert.clone()], id.key.clone_key())
        .context("client certificate")?;
    cfg.alpn_protocols = vec![CLUSTER_ALPN.to_vec()];
    Ok(reqwest::Client::builder()
        .tls_backend_preconfigured(cfg)
        .connect_timeout(Duration::from_secs(5))
        .build()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code() {
        assert_eq!(short_code("0ce2decb6847f36a70d5"), "0CE2-DECB-6847");
    }
}
