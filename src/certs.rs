//! Per-host TLS certs for DoT + web port. Key never leaves the host, controller only sees the CSR
//! older versions had one shared cert+key for all hosts, served until every host has its own

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use parking_lot::{Mutex, RwLock};
use rcgen::PublicKeyData;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::model::{CertInfo, HostCert, State};
use crate::store::Store;
use crate::tls::fingerprint_der;

const LEGACY_SECRET: &str = "tls_certificate";
const CSR_SECRET: &str = "tls_csrs";
pub const KEY_FILE: &str = "tls-key.pem";
pub const LEGACY_FILE: &str = "tls-cert.json";
const MAX_CSR_BYTES: usize = 16 * 1024;
const MAX_CHAIN_BYTES: usize = 64 * 1024;
const MAX_CHAIN_CERTS: usize = 5;
const CLOCK_SKEW: chrono::TimeDelta = chrono::TimeDelta::minutes(5);

#[derive(Clone, Serialize, Deserialize)]
pub struct Bundle {
    // leaf first
    pub cert_pem: String,
    pub key_pem: String,
}

pub fn parse(b: &Bundle, source: &str) -> Result<(CertInfo, Arc<CertifiedKey>), String> {
    let chain = parse_chain(&b.cert_pem, source)?;
    let key = PrivateKeyDer::from_pem_slice(b.key_pem.as_bytes())
        .map_err(|_| "no private key found, expected PEM (PKCS#8, RSA or EC)".to_string())?;
    let signing = crate::tls::provider()
        .key_provider
        .load_private_key(key)
        .map_err(|e| format!("unsupported private key: {e}"))?;
    let ck = CertifiedKey::new(chain.certs, signing);
    ck.keys_match()
        .map_err(|_| "the private key doesn't belong to the certificate".to_string())?;
    Ok((chain.info, Arc::new(ck)))
}

pub struct Chain {
    pub info: CertInfo,
    pub spki: String,
    pub certs: Vec<CertificateDer<'static>>,
}

pub fn parse_chain(pem: &str, source: &str) -> Result<Chain, String> {
    let certs = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("reading the certificate: {e}"))?;
    let Some(leaf) = certs.first() else {
        return Err("no certificate found, expected PEM (-----BEGIN CERTIFICATE-----)".into());
    };
    let (_, x) = x509_parser::parse_x509_certificate(leaf)
        .map_err(|e| format!("reading the certificate: {e}"))?;
    let mut names = Vec::new();
    if let Ok(Some(san)) = x.subject_alternative_name() {
        for n in &san.value.general_names {
            match n {
                x509_parser::extensions::GeneralName::DNSName(d) => names.push(d.to_string()),
                x509_parser::extensions::GeneralName::IPAddress(ip) => {
                    let ip = match ip.len() {
                        4 => <[u8; 4]>::try_from(*ip).ok().map(std::net::IpAddr::from),
                        16 => <[u8; 16]>::try_from(*ip).ok().map(std::net::IpAddr::from),
                        _ => None,
                    };
                    names.extend(ip.map(|i| i.to_string()));
                }
                _ => {}
            }
        }
    }
    if names.is_empty() {
        names.extend(
            x.subject()
                .iter_common_name()
                .filter_map(|c| c.as_str().ok())
                .map(String::from),
        );
    }
    let issuer = x
        .issuer()
        .iter_organization()
        .chain(x.issuer().iter_common_name())
        .filter_map(|c| c.as_str().ok())
        .collect::<Vec<_>>()
        .join(", ");
    let time = |t: x509_parser::time::ASN1Time| {
        DateTime::<Utc>::from_timestamp(t.timestamp(), 0).unwrap_or_default()
    };
    let info = CertInfo {
        fingerprint: fingerprint_der(leaf),
        names,
        issuer,
        not_before: time(x.validity().not_before),
        not_after: time(x.validity().not_after),
        source: source.into(),
    };
    let spki = hex::encode(Sha256::digest(x.tbs_certificate.subject_pki.raw));
    Ok(Chain { info, spki, certs })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Csr {
    pub pem: String,
    pub names: Vec<String>,
    pub spki: String,
}

impl Csr {
    pub fn der(&self) -> Result<Vec<u8>, String> {
        rustls::pki_types::CertificateSigningRequestDer::from_pem_slice(self.pem.as_bytes())
            .map(|d| d.as_ref().to_vec())
            .map_err(|e| format!("reading the signing request: {e}"))
    }
}

pub fn parse_csr(pem: &str) -> Result<Csr, String> {
    use x509_parser::extensions::{GeneralName, ParsedExtension};
    use x509_parser::prelude::FromDer;
    if pem.len() > MAX_CSR_BYTES {
        return Err(format!(
            "the signing request is larger than {} KB",
            MAX_CSR_BYTES / 1024
        ));
    }
    let der = rustls::pki_types::CertificateSigningRequestDer::from_pem_slice(pem.as_bytes())
        .map_err(|e| format!("reading the signing request: {e}"))?;
    let (_, req) =
        x509_parser::certification_request::X509CertificationRequest::from_der(der.as_ref())
            .map_err(|e| format!("reading the signing request: {e}"))?;
    req.verify_signature()
        .map_err(|e| format!("the signing request has an invalid signature: {e}"))?;
    let mut names = Vec::new();
    for ext in req.requested_extensions().into_iter().flatten() {
        if let ParsedExtension::SubjectAlternativeName(san) = ext {
            for n in &san.general_names {
                if let GeneralName::DNSName(d) = n {
                    names.push(d.to_lowercase());
                }
            }
        }
    }
    names.sort();
    names.dedup();
    if names.len() > crate::model::MAX_CERT_NAMES {
        return Err(format!(
            "the signing request has {} names, at most {} are allowed",
            names.len(),
            crate::model::MAX_CERT_NAMES
        ));
    }
    let spki = hex::encode(Sha256::digest(
        req.certification_request_info.subject_pki.raw,
    ));
    Ok(Csr {
        pem: pem.trim().to_string() + "\n",
        names,
        spki,
    })
}

pub struct ServiceKey {
    pair: rcgen::KeyPair,
    signing: Arc<dyn rustls::sign::SigningKey>,
    pub spki: String,
}

impl ServiceKey {
    pub fn load_or_create(path: &Path) -> anyhow::Result<ServiceKey> {
        use anyhow::Context;
        let pair = match std::fs::read_to_string(path) {
            Ok(pem) => rcgen::KeyPair::from_pem(&pem)
                .with_context(|| format!("reading {}", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let pair = rcgen::KeyPair::generate().context("generating the TLS key")?;
                crate::store::write_atomic_private(path, pair.serialize_pem().as_bytes())
                    .with_context(|| format!("saving {}", path.display()))?;
                tracing::info!("created this host's TLS key in {}", path.display());
                pair
            }
            Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
        };
        ServiceKey::from_pair(pair)
    }

    #[cfg(test)]
    pub fn generate() -> anyhow::Result<ServiceKey> {
        ServiceKey::from_pair(rcgen::KeyPair::generate()?)
    }

    fn from_pair(pair: rcgen::KeyPair) -> anyhow::Result<ServiceKey> {
        let der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(pair.serialize_der()));
        let signing = crate::tls::provider()
            .key_provider
            .load_private_key(der)
            .map_err(|e| anyhow::anyhow!("TLS key: {e}"))?;
        let spki = hex::encode(Sha256::digest(pair.subject_public_key_info()));
        Ok(ServiceKey {
            pair,
            signing,
            spki,
        })
    }

    pub fn csr(&self, names: &[String]) -> Result<String, String> {
        let mut p = rcgen::CertificateParams::new(names.to_vec()).map_err(|e| e.to_string())?;
        p.distinguished_name = rcgen::DistinguishedName::new();
        if let Some(first) = names.iter().find(|n| !n.starts_with("*.")) {
            p.distinguished_name
                .push(rcgen::DnType::CommonName, first.as_str());
        }
        p.serialize_request(&self.pair)
            .and_then(|r| r.pem())
            .map_err(|e| e.to_string())
    }

    pub fn certified(&self, chain_pem: &str) -> Result<(CertInfo, Arc<CertifiedKey>), String> {
        let chain = parse_chain(chain_pem, "")?;
        if chain.spki != self.spki {
            return Err("the certificate doesn't belong to this host's key".into());
        }
        let ck = CertifiedKey::new(chain.certs, self.signing.clone());
        Ok((chain.info, Arc::new(ck)))
    }
}

pub struct Dot {
    current: RwLock<Option<(String, Arc<CertifiedKey>)>>,
    fallback: Arc<CertifiedKey>,
    pub serving: Arc<crate::dns::Serving>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DotStatus {
    pub listening: Vec<String>,
    // None = self-signed host cert
    pub fingerprint: Option<String>,
    pub error: Option<String>,
}

impl std::fmt::Debug for Dot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Dot")
            .field("fingerprint", &self.fingerprint())
            .finish()
    }
}

impl Dot {
    pub fn new(fallback: Arc<CertifiedKey>) -> Arc<Dot> {
        Arc::new(Dot {
            current: RwLock::new(None),
            fallback,
            serving: crate::dns::Serving::new(),
        })
    }

    pub fn current_key(&self) -> Option<Arc<CertifiedKey>> {
        self.current.read().as_ref().map(|(_, k)| k.clone())
    }

    pub fn fingerprint(&self) -> Option<String> {
        self.current.read().as_ref().map(|(f, _)| f.clone())
    }

    pub fn set(&self, cert: Option<(String, Arc<CertifiedKey>)>) {
        *self.current.write() = cert;
    }

    pub fn status(&self) -> DotStatus {
        let s = self.serving.status();
        DotStatus {
            listening: s.listening,
            fingerprint: self.fingerprint(),
            error: s.error,
        }
    }
}

impl ResolvesServerCert for Dot {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        Some(
            self.current
                .read()
                .as_ref()
                .map(|(_, k)| k.clone())
                .unwrap_or_else(|| self.fallback.clone()),
        )
    }
}

pub struct HostTls {
    name: String,
    key: ServiceKey,
    pub dot: Arc<Dot>,
    legacy: Mutex<Option<(String, Arc<CertifiedKey>)>>,
    legacy_file: Option<PathBuf>,
    csr: Mutex<Option<(Vec<String>, String)>>,
}

impl HostTls {
    pub fn new(
        name: &str,
        key: ServiceKey,
        dot: Arc<Dot>,
        legacy: Option<Bundle>,
        legacy_file: Option<PathBuf>,
    ) -> Arc<HostTls> {
        let legacy = legacy.and_then(|b| match parse(&b, "") {
            Ok((info, key)) => Some((info.fingerprint, key)),
            Err(e) => {
                tracing::warn!("the old shared certificate is unusable: {e}");
                None
            }
        });
        Arc::new(HostTls {
            name: name.into(),
            key,
            dot,
            legacy: Mutex::new(legacy),
            legacy_file,
            csr: Mutex::new(None),
        })
    }

    pub fn read_legacy_file(path: &Path) -> Option<Bundle> {
        let data = std::fs::read(path).ok()?;
        serde_json::from_slice(&data).ok()
    }

    #[cfg(test)]
    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn csr(&self) -> Option<String> {
        self.csr.lock().as_ref().map(|(_, pem)| pem.clone())
    }

    pub fn apply(&self, s: &State) {
        let names = s.settings.tls_names.for_host(&self.name);
        {
            let mut csr = self.csr.lock();
            if names.is_empty() {
                *csr = None;
            } else if csr.as_ref().map(|(n, _)| n) != Some(&names) {
                match self.key.csr(&names) {
                    Ok(pem) => {
                        tracing::info!("certificate signing request for {}", names.join(", "));
                        *csr = Some((names, pem));
                    }
                    Err(e) => tracing::warn!("making the certificate signing request: {e}"),
                }
            }
        }

        let own = s.settings.tls_certificates.get(&self.name).and_then(|c| {
            match self.key.certified(&c.chain_pem) {
                Ok((info, key)) if info.not_after > Utc::now() => Some((info.fingerprint, key)),
                Ok(_) => None,
                Err(e) => {
                    tracing::warn!("certificate for {}: {e}", self.name);
                    None
                }
            }
        });
        let mut legacy = self.legacy.lock();
        let next = match own {
            Some(own) => {
                if legacy.take().is_some() {
                    self.drop_legacy_file();
                    tracing::info!(
                        "serving this host's own certificate, the old shared key is gone"
                    );
                }
                Some(own)
            }
            None => {
                let shared = s.settings.tls_certificate.as_ref().map(|c| &c.fingerprint);
                match legacy.as_ref() {
                    Some((fp, key)) if Some(fp) == shared => Some((fp.clone(), key.clone())),
                    Some(_) if shared.is_none() => {
                        // controller revoked and deleted it
                        *legacy = None;
                        self.drop_legacy_file();
                        tracing::info!("the old shared certificate is gone");
                        None
                    }
                    _ => None,
                }
            }
        };
        if next.as_ref().map(|(fp, _)| fp) != self.dot.fingerprint().as_ref() {
            match &next {
                Some((fp, _)) => tracing::info!("serving certificate {fp}"),
                None => tracing::info!("no certificate, serving the self-signed host certificate"),
            }
            self.dot.set(next);
        }
    }

    fn drop_legacy_file(&self) {
        if let Some(f) = &self.legacy_file {
            match std::fs::remove_file(f) {
                Ok(()) => tracing::info!("deleted {}", f.display()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => tracing::warn!("deleting {}: {e}", f.display()),
            }
        }
    }

    pub async fn follow(self: Arc<Self>, mut rx: tokio::sync::watch::Receiver<Arc<State>>) {
        loop {
            let s = rx.borrow_and_update().clone();
            self.apply(&s);
            if rx.changed().await.is_err() {
                return;
            }
        }
    }
}

pub struct Certs {
    db: Arc<Db>,
    store: Arc<Store>,
    changing: Mutex<()>,
    csrs: Mutex<BTreeMap<String, Csr>>,
    pub csr_changed: tokio::sync::Notify,
}

impl Certs {
    pub fn load(db: Arc<Db>, store: Arc<Store>) -> anyhow::Result<Arc<Certs>> {
        let csrs = db.secret(CSR_SECRET).ok().flatten().unwrap_or_default();
        let certs = Arc::new(Certs {
            db,
            store,
            changing: Mutex::new(()),
            csrs: Mutex::new(csrs),
            csr_changed: tokio::sync::Notify::new(),
        });
        // Config only describes the old shared cert while we still have it
        let legacy = certs.legacy_bundle().and_then(|b| match parse(&b, "") {
            Ok((info, _)) => Some(info),
            Err(e) => {
                tracing::warn!("the old shared certificate is unusable: {e}");
                None
            }
        });
        let described = certs.store.get().settings.tls_certificate.clone();
        let want = match (legacy, described) {
            (Some(mut l), d) => {
                l.source = d.map(|d| d.source).unwrap_or_else(|| "upload".into());
                Some(l)
            }
            (None, _) => None,
        };
        if certs.store.get().settings.tls_certificate != want {
            if want.is_none() {
                let _ = certs.db.set_secret::<Bundle>(LEGACY_SECRET, None);
            }
            certs
                .store
                .update(|s| {
                    s.settings.tls_certificate = want;
                    Ok(())
                })
                .map_err(anyhow::Error::msg)?;
        }
        Ok(certs)
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    pub fn legacy_bundle(&self) -> Option<Bundle> {
        self.db.secret(LEGACY_SECRET).ok().flatten()
    }

    pub fn get(&self, host: &str) -> Option<HostCert> {
        self.store
            .get()
            .settings
            .tls_certificates
            .get(host)
            .cloned()
    }

    pub fn csr(&self, host: &str) -> Option<Csr> {
        self.csrs.lock().get(host).cloned()
    }

    pub fn set_csr(&self, host: &str, pem: &str) -> Result<(), String> {
        let csr = parse_csr(pem)?;
        let mut csrs = self.csrs.lock();
        if csrs.get(host) == Some(&csr) {
            return Ok(());
        }
        tracing::info!(
            "new certificate signing request from {host} for {}",
            csr.names.join(", ")
        );
        csrs.insert(host.into(), csr);
        self.db
            .set_secret(CSR_SECRET, Some(&*csrs))
            .map_err(|e| format!("saving the signing request: {e:#}"))?;
        drop(csrs);
        self.csr_changed.notify_one();
        Ok(())
    }

    pub fn install(
        &self,
        host: &str,
        chain_pem: &str,
        source: &str,
        check: impl FnOnce(Option<&HostCert>) -> Result<(), String>,
    ) -> Result<(HostCert, Option<HostCert>), String> {
        let _changing = self.changing.lock();
        let before = self.get(host);
        check(before.as_ref())?;
        let csr = self
            .csr(host)
            .ok_or_else(|| format!("{host} hasn't sent a certificate signing request yet"))?;
        if chain_pem.len() > MAX_CHAIN_BYTES {
            return Err(format!(
                "the certificate chain is larger than {} KB",
                MAX_CHAIN_BYTES / 1024
            ));
        }
        let chain = parse_chain(chain_pem, source)?;
        if chain.certs.len() > MAX_CHAIN_CERTS {
            return Err(format!(
                "the chain has {} certificates, at most {MAX_CHAIN_CERTS} are allowed",
                chain.certs.len()
            ));
        }
        for (i, c) in chain.certs.iter().enumerate().skip(1) {
            x509_parser::parse_x509_certificate(c)
                .map_err(|e| format!("certificate {} of the chain: {e}", i + 1))?;
        }
        if chain.info.not_before > Utc::now() + CLOCK_SKEW {
            return Err(format!(
                "the certificate is only valid from {} on",
                chain.info.not_before.format("%Y-%m-%d %H:%M UTC")
            ));
        }
        if chain.spki != csr.spki {
            return Err(format!(
                "the certificate doesn't belong to the key of {host}, sign the host's current signing request"
            ));
        }
        if chain.info.not_after < Utc::now() {
            return Err(format!(
                "the certificate expired on {}",
                chain.info.not_after.format("%Y-%m-%d")
            ));
        }
        let pems: String = chain
            .certs
            .iter()
            .map(|c| {
                let b64 = base64_lines(c.as_ref());
                format!("-----BEGIN CERTIFICATE-----\n{b64}-----END CERTIFICATE-----\n")
            })
            .collect();
        let cert = HostCert {
            info: chain.info,
            chain_pem: pems,
        };
        let c = cert.clone();
        self.store.update(|s| {
            s.settings.tls_certificates.insert(host.into(), c);
            Ok(())
        })?;
        tracing::info!(
            "certificate for {host} ({}) installed ({source}, valid until {})",
            cert.info.names.join(", "),
            cert.info.not_after.format("%Y-%m-%d %H:%M")
        );
        Ok((cert, before))
    }

    pub fn remove(&self, host: &str) -> Result<Option<HostCert>, String> {
        let _changing = self.changing.lock();
        let (old, _) = self
            .store
            .update(|s| Ok(s.settings.tls_certificates.remove(host)))?;
        Ok(old)
    }

    pub fn forget(&self, host: &str) -> Result<Option<HostCert>, String> {
        let old = self.remove(host)?;
        let mut csrs = self.csrs.lock();
        if csrs.remove(host).is_some() {
            self.db
                .set_secret(CSR_SECRET, Some(&*csrs))
                .map_err(|e| format!("saving the signing requests: {e:#}"))?;
        }
        Ok(old)
    }

    pub fn finish_migration(
        &self,
        hosts: &[(String, Option<String>)],
    ) -> Result<Option<(CertInfo, String)>, String> {
        let _changing = self.changing.lock();
        let st = self.store.get();
        let Some(legacy) = st.settings.tls_certificate.clone() else {
            return Ok(None);
        };
        let done =
            hosts.iter().all(
                |(host, serving)| match st.settings.tls_certificates.get(host) {
                    Some(c) => serving.as_ref() == Some(&c.info.fingerprint),
                    None => st.settings.tls_names.for_host(host).is_empty(),
                },
            );
        if !done {
            return Ok(None);
        }
        let pem = self.legacy_bundle().map(|b| b.cert_pem).unwrap_or_default();
        self.db
            .set_secret::<Bundle>(LEGACY_SECRET, None)
            .map_err(|e| format!("deleting the old shared certificate: {e:#}"))?;
        self.store.update(|s| {
            s.settings.tls_certificate = None;
            Ok(())
        })?;
        tracing::info!(
            "every host serves its own certificate, deleted the old shared one ({})",
            legacy.names.join(", ")
        );
        Ok(Some((legacy, pem)))
    }

    pub fn drop_legacy(&self) -> Result<Option<(CertInfo, String)>, String> {
        let _changing = self.changing.lock();
        let legacy = self.store.get().settings.tls_certificate.clone();
        let pem = self.legacy_bundle().map(|b| b.cert_pem).unwrap_or_default();
        self.db
            .set_secret::<Bundle>(LEGACY_SECRET, None)
            .map_err(|e| format!("deleting the old shared certificate: {e:#}"))?;
        self.store.update(|s| {
            s.settings.tls_certificate = None;
            Ok(())
        })?;
        Ok(legacy.map(|l| (l, pem)))
    }
}

fn base64_lines(der: &[u8]) -> String {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(der);
    b64.as_bytes()
        .chunks(64)
        .map(|c| format!("{}\n", String::from_utf8_lossy(c)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn self_signed(names: &[&str]) -> Bundle {
        let key = rcgen::KeyPair::generate().unwrap();
        let params =
            rcgen::CertificateParams::new(names.iter().map(|s| s.to_string()).collect::<Vec<_>>())
                .unwrap();
        let cert = params.self_signed(&key).unwrap();
        Bundle {
            cert_pem: cert.pem(),
            key_pem: key.serialize_pem(),
        }
    }

    #[test]
    fn parses_and_checks_key() {
        let b = self_signed(&["dns.example.com", "10.0.0.1"]);
        let (info, _) = parse(&b, "upload").unwrap();
        assert_eq!(info.names, vec!["dns.example.com", "10.0.0.1"]);
        assert_eq!(info.source, "upload");
        assert!(info.not_after > Utc::now());

        let other = self_signed(&["other.example.com"]);
        let mixed = Bundle {
            cert_pem: b.cert_pem.clone(),
            key_pem: other.key_pem,
        };
        assert!(
            parse(&mixed, "upload")
                .unwrap_err()
                .contains("doesn't belong")
        );
        let garbage = Bundle {
            cert_pem: "nope".into(),
            key_pem: b.key_pem,
        };
        assert!(parse(&garbage, "upload").is_err());
    }

    type Ymd = (i32, u8, u8);

    struct Ca {
        params: rcgen::CertificateParams,
        key: rcgen::KeyPair,
        cert: rcgen::Certificate,
    }

    fn ca_params(org: &str, cn: &str) -> rcgen::CertificateParams {
        let mut p = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        p.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        p.distinguished_name = rcgen::DistinguishedName::new();
        p.distinguished_name
            .push(rcgen::DnType::OrganizationName, org);
        p.distinguished_name.push(rcgen::DnType::CommonName, cn);
        p
    }

    fn root() -> Ca {
        let params = ca_params("Test Root Org", "Test Root");
        let key = rcgen::KeyPair::generate().unwrap();
        let cert = params.self_signed(&key).unwrap();
        Ca { params, key, cert }
    }

    fn intermediate(by: &Ca) -> Ca {
        let params = ca_params("Test Org", "Test Intermediate");
        let key = rcgen::KeyPair::generate().unwrap();
        let issuer = rcgen::Issuer::from_params(&by.params, &by.key);
        let cert = params.signed_by(&key, &issuer).unwrap();
        Ca { params, key, cert }
    }

    fn leaf(by: &Ca, names: &[&str], valid: Option<(Ymd, Ymd)>) -> (rcgen::Certificate, String) {
        let mut params =
            rcgen::CertificateParams::new(names.iter().map(|s| s.to_string()).collect::<Vec<_>>())
                .unwrap();
        if let Some(((y1, m1, d1), (y2, m2, d2))) = valid {
            params.not_before = rcgen::date_time_ymd(y1, m1, d1);
            params.not_after = rcgen::date_time_ymd(y2, m2, d2);
        }
        let key = rcgen::KeyPair::generate().unwrap();
        let issuer = rcgen::Issuer::from_params(&by.params, &by.key);
        let cert = params.signed_by(&key, &issuer).unwrap();
        (cert, key.serialize_pem())
    }

    #[test]
    fn chain_with_intermediates() {
        let root = root();
        let inter = intermediate(&root);
        let (cert, key_pem) = leaf(&inter, &["dns.example.com", "*.dns.example.com"], None);
        let b = Bundle {
            cert_pem: format!("{}{}{}", cert.pem(), inter.cert.pem(), root.cert.pem()),
            key_pem,
        };
        let (info, ck) = parse(&b, "acme").unwrap();
        assert_eq!(info.names, vec!["dns.example.com", "*.dns.example.com"]);
        assert_eq!(info.fingerprint, fingerprint_der(cert.der()));
        assert_eq!(info.issuer, "Test Org, Test Intermediate");
        assert_eq!(info.source, "acme");
        assert_eq!(ck.cert.len(), 3);
        assert_eq!(ck.cert[0].as_ref(), cert.der().as_ref());
        assert_eq!(ck.cert[1].as_ref(), inter.cert.der().as_ref());

        let wrong_order = Bundle {
            cert_pem: format!("{}{}", inter.cert.pem(), cert.pem()),
            key_pem: b.key_pem.clone(),
        };
        assert!(
            parse(&wrong_order, "upload")
                .unwrap_err()
                .contains("doesn't belong")
        );
    }

    #[test]
    fn validity_is_read_from_the_leaf() {
        let root = root();
        let (cert, key_pem) = leaf(
            &root,
            &["old.example.com"],
            Some(((2019, 3, 1), (2020, 6, 30))),
        );
        let (info, _) = parse(
            &Bundle {
                cert_pem: cert.pem(),
                key_pem,
            },
            "upload",
        )
        .unwrap();
        assert_eq!(info.not_before.format("%Y-%m-%d").to_string(), "2019-03-01");
        assert_eq!(info.not_after.format("%Y-%m-%d").to_string(), "2020-06-30");
        assert_eq!(info.issuer, "Test Root Org, Test Root");
    }

    #[test]
    fn ip_sans_and_common_name_fallback() {
        let b = self_signed(&["fd00::53", "192.168.1.2", "dns.lan"]);
        let (info, _) = parse(&b, "upload").unwrap();
        assert_eq!(info.names, vec!["fd00::53", "192.168.1.2", "dns.lan"]);

        // no SANs, falls back to CN
        let key = rcgen::KeyPair::generate().unwrap();
        let mut p = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        p.distinguished_name = rcgen::DistinguishedName::new();
        p.distinguished_name
            .push(rcgen::DnType::CommonName, "legacy.example.com");
        let cert = p.self_signed(&key).unwrap();
        let b = Bundle {
            cert_pem: cert.pem(),
            key_pem: key.serialize_pem(),
        };
        let (info, _) = parse(&b, "upload").unwrap();
        assert_eq!(info.names, vec!["legacy.example.com"]);
    }

    #[test]
    fn other_key_types() {
        for alg in [&rcgen::PKCS_ECDSA_P384_SHA384, &rcgen::PKCS_ED25519] {
            let key = rcgen::KeyPair::generate_for(alg).unwrap();
            let cert = rcgen::CertificateParams::new(vec!["dns.lan".to_string()])
                .unwrap()
                .self_signed(&key)
                .unwrap();
            let b = Bundle {
                cert_pem: cert.pem(),
                key_pem: key.serialize_pem(),
            };
            parse(&b, "upload").unwrap_or_else(|e| panic!("{alg:?}: {e}"));
        }
    }

    #[test]
    fn missing_parts_are_reported() {
        let b = self_signed(&["dns.lan"]);
        let no_key = Bundle {
            cert_pem: b.cert_pem.clone(),
            key_pem: String::new(),
        };
        assert!(
            parse(&no_key, "upload")
                .unwrap_err()
                .contains("private key")
        );
        let cert_as_key = Bundle {
            cert_pem: b.cert_pem.clone(),
            key_pem: b.cert_pem.clone(),
        };
        assert!(parse(&cert_as_key, "upload").is_err());
        let no_cert = Bundle {
            cert_pem: String::new(),
            key_pem: b.key_pem.clone(),
        };
        assert!(
            parse(&no_cert, "upload")
                .unwrap_err()
                .contains("no certificate")
        );
    }

    fn sign_csr(ca: &Ca, csr_pem: &str, valid: Option<(Ymd, Ymd)>) -> String {
        let mut req = rcgen::CertificateSigningRequestParams::from_pem(csr_pem).unwrap();
        if let Some(((y1, m1, d1), (y2, m2, d2))) = valid {
            req.params.not_before = rcgen::date_time_ymd(y1, m1, d1);
            req.params.not_after = rcgen::date_time_ymd(y2, m2, d2);
        }
        let issuer = rcgen::Issuer::from_params(&ca.params, &ca.key);
        let cert = req.signed_by(&issuer).unwrap();
        format!("{}{}", cert.pem(), ca.cert.pem())
    }

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn csr_round_trip() {
        let key = ServiceKey::generate().unwrap();
        let pem = key
            .csr(&names(&[
                "dns.example.com",
                "*.dns.example.com",
                "dns1.example.com",
            ]))
            .unwrap();
        let csr = parse_csr(&pem).unwrap();
        assert_eq!(
            csr.names,
            vec!["*.dns.example.com", "dns.example.com", "dns1.example.com"]
        );
        assert_eq!(csr.spki, key.spki);
        assert!(!pem.contains("PRIVATE KEY"));

        let ca = root();
        let chain = sign_csr(&ca, &pem, None);
        let (info, ck) = key.certified(&chain).unwrap();
        assert_eq!(ck.cert.len(), 2);
        assert!(info.names.contains(&"dns1.example.com".to_string()));
        assert_eq!(parse_chain(&chain, "").unwrap().spki, key.spki);

        let other = ServiceKey::generate().unwrap();
        let foreign = sign_csr(&ca, &other.csr(&names(&["dns.example.com"])).unwrap(), None);
        assert!(
            key.certified(&foreign)
                .unwrap_err()
                .contains("doesn't belong")
        );

        let mut bad = pem.clone().into_bytes();
        let i = bad.len() / 2;
        bad[i] = if bad[i] == b'A' { b'B' } else { b'A' };
        assert!(parse_csr(&String::from_utf8(bad).unwrap()).is_err());
        assert!(parse_csr("nope").is_err());
    }

    #[test]
    fn service_key_is_private_and_kept() {
        let dir = std::env::temp_dir().join(format!("warrendns-key-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(KEY_FILE);
        let a = ServiceKey::load_or_create(&path).unwrap();
        let b = ServiceKey::load_or_create(&path).unwrap();
        assert_eq!(a.spki, b.spki);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn certs() -> (Arc<Db>, Arc<Store>, Arc<Certs>) {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        let certs = Certs::load(db.clone(), store.clone()).unwrap();
        (db, store, certs)
    }

    fn with_names(store: &Store, shared: &[&str], host: &str, own: &[&str]) {
        store
            .update(|s| {
                s.settings.tls_names.shared = names(shared);
                s.settings.tls_names.hosts.insert(host.into(), names(own));
                Ok(())
            })
            .unwrap();
    }

    fn host(name: &str, store: &Store) -> Arc<HostTls> {
        let (_, fallback) = parse(&self_signed(&["host.lan"]), "").unwrap();
        let h = HostTls::new(
            name,
            ServiceKey::generate().unwrap(),
            Dot::new(fallback),
            None,
            None,
        );
        h.apply(&store.get());
        h
    }

    #[test]
    fn host_gets_its_own_certificate() {
        let (_, store, certs) = certs();
        with_names(&store, &["dns.example.com"], "dns2", &["dns2.example.com"]);
        let h = host("dns2", &store);
        let csr = h.csr().unwrap();
        assert_eq!(
            parse_csr(&csr).unwrap().names,
            vec!["dns.example.com", "dns2.example.com"]
        );

        let ca = root();
        let chain = sign_csr(&ca, &csr, None);
        assert!(certs.install("dns2", &chain, "upload", |_| Ok(())).is_err());

        certs.set_csr("dns2", &csr).unwrap();
        let other = ServiceKey::generate().unwrap();
        let foreign = sign_csr(&ca, &other.csr(&names(&["dns.example.com"])).unwrap(), None);
        let e = certs
            .install("dns2", &foreign, "upload", |_| Ok(()))
            .unwrap_err();
        assert!(e.contains("doesn't belong"), "{e}");
        let old = sign_csr(&ca, &csr, Some(((2020, 1, 1), (2021, 1, 1))));
        assert!(
            certs
                .install("dns2", &old, "upload", |_| Ok(()))
                .unwrap_err()
                .contains("expired")
        );

        let (cert, before) = certs.install("dns2", &chain, "upload", |_| Ok(())).unwrap();
        assert!(before.is_none());
        assert_eq!(cert.info.source, "upload");
        h.apply(&store.get());
        assert_eq!(h.dot.fingerprint(), Some(cert.info.fingerprint.clone()));

        let json = serde_json::to_string(&*store.get()).unwrap();
        assert!(!json.contains("PRIVATE KEY"));
        assert!(json.contains("BEGIN CERTIFICATE"));

        let h3 = host("dns2", &store);
        assert!(h3.dot.fingerprint().is_none());

        with_names(
            &store,
            &["dns.example.com"],
            "dns2",
            &["dns2.lan.example.com"],
        );
        h.apply(&store.get());
        assert_ne!(h.csr().unwrap(), csr);
        assert_eq!(h.dot.fingerprint(), Some(cert.info.fingerprint.clone()));

        certs.forget("dns2").unwrap();
        assert!(certs.csr("dns2").is_none());
        h.apply(&store.get());
        assert!(h.dot.fingerprint().is_none());
    }

    #[test]
    fn no_names_no_request() {
        let (_, store, _) = certs();
        let h = host("dns1", &store);
        assert!(h.csr().is_none());
    }

    #[test]
    fn migration_from_the_shared_certificate() {
        let (db, store, _) = certs();
        // Old controller with one shared cert
        let shared = self_signed(&["dns.example.com"]);
        db.set_secret(LEGACY_SECRET, Some(&shared)).unwrap();
        let (mut info, _) = parse(&shared, "acme").unwrap();
        info.source = "acme".into();
        store
            .update(|s| {
                s.settings.tls_certificate = Some(info.clone());
                s.settings.tls_names.shared = names(&["dns.example.com"]);
                Ok(())
            })
            .unwrap();
        let certs = Certs::load(db.clone(), store.clone()).unwrap();
        assert_eq!(store.get().settings.tls_certificate, Some(info.clone()));

        let dir =
            std::env::temp_dir().join(format!("warrendns-legacy-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(LEGACY_FILE);
        std::fs::write(&file, serde_json::to_vec(&shared).unwrap()).unwrap();
        let (_, fallback) = parse(&self_signed(&["host.lan"]), "").unwrap();
        let node = HostTls::new(
            "dns2",
            ServiceKey::generate().unwrap(),
            Dot::new(fallback.clone()),
            HostTls::read_legacy_file(&file),
            Some(file.clone()),
        );
        node.apply(&store.get());
        assert_eq!(node.dot.fingerprint(), Some(info.fingerprint.clone()));
        let ctl = HostTls::new(
            "dns1",
            ServiceKey::generate().unwrap(),
            Dot::new(fallback),
            certs.legacy_bundle(),
            None,
        );
        ctl.apply(&store.get());
        assert_eq!(ctl.dot.fingerprint(), Some(info.fingerprint.clone()));

        let ca = root();
        certs.set_csr("dns2", &node.csr().unwrap()).unwrap();
        certs.set_csr("dns1", &ctl.csr().unwrap()).unwrap();
        let (c2, _) = certs
            .install(
                "dns2",
                &sign_csr(&ca, &node.csr().unwrap(), None),
                "acme",
                |_| Ok(()),
            )
            .unwrap();
        node.apply(&store.get());
        assert_eq!(node.dot.fingerprint(), Some(c2.info.fingerprint.clone()));
        assert!(!file.exists());

        let serving = |h: &HostTls| h.dot.fingerprint();
        let hosts = vec![
            ("dns1".to_string(), serving(&ctl)),
            ("dns2".to_string(), serving(&node)),
        ];
        assert!(certs.finish_migration(&hosts).unwrap().is_none());
        assert!(certs.legacy_bundle().is_some());

        let (c1, _) = certs
            .install(
                "dns1",
                &sign_csr(&ca, &ctl.csr().unwrap(), None),
                "acme",
                |_| Ok(()),
            )
            .unwrap();
        ctl.apply(&store.get());
        assert_eq!(ctl.dot.fingerprint(), Some(c1.info.fingerprint.clone()));
        let hosts = vec![
            ("dns1".to_string(), serving(&ctl)),
            ("dns2".to_string(), serving(&node)),
        ];
        let (gone, pem) = certs.finish_migration(&hosts).unwrap().unwrap();
        assert_eq!(gone.fingerprint, info.fingerprint);
        assert_eq!(pem, shared.cert_pem);
        assert!(certs.legacy_bundle().is_none());
        assert!(store.get().settings.tls_certificate.is_none());

        // node that was offline during the migration still has its copy
        std::fs::write(&file, serde_json::to_vec(&shared).unwrap()).unwrap();
        let late = HostTls::new(
            "dns3",
            ServiceKey::generate().unwrap(),
            Dot::new(parse(&self_signed(&["host.lan"]), "").unwrap().1),
            HostTls::read_legacy_file(&file),
            Some(file.clone()),
        );
        late.apply(&store.get());
        assert!(late.dot.fingerprint().is_none());
        assert!(!file.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_drops_an_unusable_shared_certificate() {
        let (db, store, _) = certs();
        db.set_secret(
            LEGACY_SECRET,
            Some(&Bundle {
                cert_pem: "garbage".into(),
                key_pem: "garbage".into(),
            }),
        )
        .unwrap();
        let (info, _) = parse(&self_signed(&["dns.example.com"]), "upload").unwrap();
        store
            .update(|s| {
                s.settings.tls_certificate = Some(info);
                Ok(())
            })
            .unwrap();
        let certs = Certs::load(db, store.clone()).unwrap();
        assert!(certs.legacy_bundle().is_none());
        assert!(store.get().settings.tls_certificate.is_none());
    }
}
