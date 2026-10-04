//! LE certs for every host, DNS-01 via cloudflare. runs on the controller

use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow, bail};
use chrono::Utc;
use futures::future::BoxFuture;
use hickory_proto::op::{Message, MessageType, OpCode, Query};
use hickory_proto::rr::{Name, RData, RecordType};
use http_body_util::BodyExt;
use instant_acme::{
    Account, AuthorizationStatus, BodyWrapper, BytesResponse, CertificateIdentifier, ChallengeType,
    HttpClient, Identifier, LetsEncrypt, NewAccount, NewOrder, OrderStatus, RetryPolicy,
    RevocationReason, RevocationRequest,
};
use parking_lot::Mutex;
use rustls::pki_types::CertificateDer;
use rustls::pki_types::pem::PemObject;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Notify;

use crate::certs::{Certs, Csr};
use crate::cluster::{Membership, Registry};
use crate::db::Db;
use crate::model::{HostCert, Time};

const SECRET: &str = "acme";
const REVOKE_SECRET: &str = "acme_revocations";
// LE profile, ~6 day certs
const SHORT_LIVED: &str = "shortlived";

fn yes() -> bool {
    true
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Config {
    pub enabled: bool,
    // the one shared cert of old versions, moved to tls_names.shared on start
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub domains: Vec<String>,
    #[serde(default)]
    pub email: String,
    pub cloudflare_token: String,
    #[serde(default)]
    pub staging: bool,
    #[serde(default = "yes")]
    pub short_lived: bool,
    // AccountCredentials for account_directory
    #[serde(default)]
    account: Option<Value>,
    #[serde(default)]
    account_directory: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    retired: Vec<RetiredAccount>,
}

#[derive(Clone, Serialize, Deserialize)]
struct RetiredAccount {
    directory: String,
    account: Value,
    retired_at: Time,
}

impl Config {
    // certs live 90 days max so older ones can go
    fn retire_account(&mut self) {
        let cutoff = Utc::now() - chrono::Duration::days(100);
        self.retired.retain(|a| a.retired_at > cutoff);
        if let Some(account) = self.account.take() {
            self.retired.push(RetiredAccount {
                directory: std::mem::take(&mut self.account_directory),
                account,
                retired_at: Utc::now(),
            });
        }
    }

    fn accounts_for(&self, directory: &str) -> Vec<Value> {
        let mut v: Vec<Value> = self
            .account
            .iter()
            .filter(|_| self.account_directory == directory)
            .cloned()
            .collect();
        v.extend(
            self.retired
                .iter()
                .rev()
                .filter(|a| a.directory == directory)
                .map(|a| a.account.clone()),
        );
        v
    }
}

#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

fn revoke_backoff(attempts: u32) -> chrono::Duration {
    let mins = 1i64 << attempts.saturating_sub(1).min(9);
    chrono::Duration::minutes(mins.min(360))
}

// node that keeps making new keys would run into LE limits for everyone
const NEW_KEY_EVERY: chrono::TimeDelta = chrono::TimeDelta::hours(24);

#[derive(Clone, Default, Serialize)]
pub struct Status {
    pub running: bool,
    pub last_attempt: Option<Time>,
    pub last_error: Option<String>,
    pub last_success: Option<Time>,
    pub waiting: Option<String>,
    #[serde(skip)]
    retry_after: Option<Time>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Revocation {
    pub host: String,
    pub fingerprint: String,
    pub cert_pem: String,
    pub not_after: Time,
    // "removed" or "superseded"
    pub reason: String,
    pub directory: String,
    pub queued_at: Time,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub next_attempt: Option<Time>,
    #[serde(default)]
    pub gave_up: bool,
}

#[derive(Default)]
pub struct Removed {
    pub cert: Option<HostCert>,
    pub legacy: Option<crate::model::CertInfo>,
}

pub trait Ca: Send + Sync {
    fn issue<'a>(
        &'a self,
        acme: &'a Acme,
        cfg: &'a Config,
        csr: &'a Csr,
        replaces: Option<&'a str>,
    ) -> BoxFuture<'a, anyhow::Result<String>>;

    fn revoke<'a>(
        &'a self,
        acme: &'a Acme,
        cfg: &'a Config,
        r: &'a Revocation,
    ) -> BoxFuture<'a, anyhow::Result<()>>;
}

pub struct Acme {
    db: Arc<Db>,
    certs: Arc<Certs>,
    members: Arc<Membership>,
    registry: Arc<Registry>,
    name: String,
    ca: Box<dyn Ca>,
    status: Mutex<BTreeMap<String, Status>>,
    forced: Mutex<BTreeSet<String>>,
    revoking: Mutex<()>,
    kick: Notify,
}

#[derive(Deserialize)]
pub struct ConfigUpdate {
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub staging: bool,
    #[serde(default = "yes")]
    pub short_lived: bool,
    #[serde(default)]
    pub cloudflare_token: Option<String>,
}

impl Acme {
    pub fn new(
        db: Arc<Db>,
        certs: Arc<Certs>,
        members: Arc<Membership>,
        registry: Arc<Registry>,
        name: &str,
        ca: Box<dyn Ca>,
    ) -> Arc<Acme> {
        let a = Arc::new(Acme {
            db,
            certs,
            members,
            registry,
            name: name.into(),
            ca,
            status: Mutex::new(BTreeMap::new()),
            forced: Mutex::new(BTreeSet::new()),
            revoking: Mutex::new(()),
            kick: Notify::new(),
        });
        if let Err(e) = a.migrate() {
            tracing::warn!("moving the Let's Encrypt names: {e}");
        }
        a
    }

    pub fn lets_encrypt() -> Box<dyn Ca> {
        Box::new(LetsEncryptCa {
            http: reqwest::Client::builder()
                .tls_backend_preconfigured(crate::dns::upstream::tls_client_config(&[
                    b"h2",
                    b"http/1.1",
                ]))
                .timeout(Duration::from_secs(60))
                .user_agent(concat!("warrendns/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("http client"),
        })
    }

    fn migrate(&self) -> Result<(), String> {
        let mut c = self.config();
        let store = self.certs.store();
        let names = &store.get().settings.tls_names;
        let empty = names.shared.is_empty() && names.hosts.is_empty();
        let mut shared = std::mem::take(&mut c.domains);
        if shared.is_empty()
            && empty
            && let Some(legacy) = &store.get().settings.tls_certificate
        {
            shared = legacy
                .names
                .iter()
                .filter_map(|n| crate::model::cert_name(n).ok())
                .collect();
        }
        if !shared.is_empty() && empty {
            tracing::info!(
                "every host gets its own certificate now, for {} (change the names per host on the TLS certificate page)",
                shared.join(", ")
            );
            store.update(|s| {
                s.settings.tls_names.shared = shared;
                Ok(())
            })?;
        }
        if c.domains.is_empty() && !self.config().domains.is_empty() {
            self.save(&c)?;
        }
        Ok(())
    }

    pub fn config(&self) -> Config {
        self.db.secret(SECRET).ok().flatten().unwrap_or_default()
    }

    fn save(&self, c: &Config) -> Result<(), String> {
        self.db
            .set_secret(SECRET, Some(c))
            .map_err(|e| format!("saving the Let's Encrypt settings: {e:#}"))
    }

    pub fn revocations(&self) -> Vec<Revocation> {
        self.db
            .secret(REVOKE_SECRET)
            .ok()
            .flatten()
            .unwrap_or_default()
    }

    pub fn public(&self) -> Value {
        let c = self.config();
        json!({
            "enabled": c.enabled,
            "email": c.email,
            "staging": c.staging,
            "short_lived": c.short_lived,
            "token_set": !c.cloudflare_token.is_empty(),
            "hosts": self.status.lock().clone(),
            "revocations": self.revocations().iter().map(|r| json!({
                "host": r.host,
                "fingerprint": r.fingerprint,
                "reason": r.reason,
                "queued_at": r.queued_at,
                "last_error": r.last_error,
                "attempts": r.attempts,
                "next_attempt": r.next_attempt,
                "gave_up": r.gave_up,
            })).collect::<Vec<_>>(),
        })
    }

    pub fn status(&self, host: &str) -> Option<Status> {
        self.status.lock().get(host).cloned()
    }

    pub fn configure(&self, u: ConfigUpdate) -> Result<(), String> {
        let mut c = self.config();
        if let Some(t) = u.cloudflare_token.map(|t| t.trim().to_string())
            && !t.is_empty()
        {
            c.cloudflare_token = t;
        }
        if c.cloudflare_token.is_empty() {
            return Err("a Cloudflare API token is required".into());
        }
        let email = u.email.trim().to_string();
        if !email.is_empty() && !email.contains('@') {
            return Err(format!("{email} is not an email address"));
        }
        let names = &self.certs.store().get().settings.tls_names;
        if names.shared.is_empty() && names.hosts.is_empty() {
            return Err("enter the names for the certificates first".into());
        }
        if email != c.email {
            // account has the contact address. old one stays around to revoke its certs
            c.retire_account();
        }
        c.email = email;
        c.staging = u.staging;
        c.short_lived = u.short_lived;
        c.enabled = true;
        self.save(&c)?;
        for s in self.status.lock().values_mut() {
            s.last_error = None;
            s.retry_after = None;
        }
        self.renew_all();
        Ok(())
    }

    pub fn disable(&self) -> Result<(), String> {
        let mut c = self.config();
        if !c.enabled {
            return Ok(());
        }
        c.enabled = false;
        self.save(&c)
    }

    fn renew_all(&self) {
        let mut f = self.forced.lock();
        f.extend(self.hosts());
        drop(f);
        self.kick.notify_one();
    }

    pub fn renew_now(&self, host: Option<&str>) -> Result<(), String> {
        if !self.config().enabled {
            return Err("Let's Encrypt is not set up".into());
        }
        match host {
            Some(h) => {
                if !self.hosts().iter().any(|x| x == h) {
                    return Err(format!("{h} is not in the cluster"));
                }
                if self.status(h).is_some_and(|s| s.running) {
                    return Err(format!("a certificate request for {h} is already running"));
                }
                self.forced.lock().insert(h.into());
                self.kick.notify_one();
            }
            None => self.renew_all(),
        }
        Ok(())
    }

    pub fn hosts(&self) -> Vec<String> {
        let mut seen = BTreeSet::from([self.name.clone()]);
        let mut v = vec![self.name.clone()];
        for m in self.members.members() {
            if seen.insert(m.name.clone()) {
                v.push(m.name);
            }
        }
        v
    }

    // the node also had the key of the old shared cert, so that goes too
    pub fn host_removed(&self, host: &str) -> Result<Removed, String> {
        if host == self.name {
            // old versions could admit a node under the controller's name
            return Ok(Removed::default());
        }
        let cert = self.certs.forget(host)?;
        self.status.lock().remove(host);
        self.forced.lock().remove(host);
        if let Some(c) = &cert {
            if c.info.source == "acme" {
                self.queue_revoke(host, c, "removed");
            } else {
                tracing::warn!(
                    "{host} left the cluster, revoke its certificate {} at the CA that issued it",
                    c.info.fingerprint
                );
            }
        }
        let legacy = match self.certs.drop_legacy()? {
            Some((info, pem)) => {
                if info.source == "acme" {
                    tracing::info!(
                        "{host} left the cluster with the key of the old shared certificate, revoking it"
                    );
                } else {
                    tracing::warn!(
                        "{host} left the cluster with the key of the old shared certificate {}, revoke it at the CA that issued it",
                        info.fingerprint
                    );
                }
                self.queue_legacy(info.clone(), pem);
                Some(info)
            }
            None => None,
        };
        Ok(Removed { cert, legacy })
    }

    pub fn install_upload(
        &self,
        host: &str,
        chain_pem: &str,
    ) -> Result<(HostCert, Option<String>), String> {
        if !self.hosts().iter().any(|x| x == host) {
            return Err(format!("{host} is not in the cluster"));
        }
        let (cert, before) = self.certs.install(host, chain_pem, "upload", |_| Ok(()))?;
        self.replaced(host, before, &cert);
        let want = self.certs.store().get().settings.tls_names.for_host(host);
        let mut have: Vec<String> = cert.info.names.iter().map(|n| n.to_lowercase()).collect();
        have.sort();
        have.dedup();
        let warning = (have != want).then(|| {
            let msg = format!(
                "the certificate is for {}, but {host} should have {}",
                have.join(", "),
                if want.is_empty() {
                    "no names".to_string()
                } else {
                    want.join(", ")
                }
            );
            tracing::warn!("uploaded certificate: {msg}");
            msg
        });
        Ok((cert, warning))
    }

    pub fn drop_legacy(&self) -> Result<(), String> {
        if let Some((info, pem)) = self.certs.drop_legacy()? {
            self.queue_legacy(info, pem);
        }
        Ok(())
    }

    fn queue_legacy(&self, info: crate::model::CertInfo, pem: String) {
        if info.source == "acme" && !pem.is_empty() {
            let c = HostCert {
                info,
                chain_pem: pem,
            };
            self.queue_revoke("all hosts (shared certificate)", &c, "superseded");
        }
    }

    fn replaced(&self, host: &str, old: Option<HostCert>, new: &HostCert) {
        let Some(old) = old else { return };
        if old.info.source != "acme" || old.info.fingerprint == new.info.fingerprint {
            return;
        }
        let spki = |c: &HostCert| crate::certs::parse_chain(&c.chain_pem, "").map(|c| c.spki);
        if spki(&old).ok() != spki(new).ok() {
            self.queue_revoke(host, &old, "superseded");
        }
    }

    fn revoke_unused(&self, host: &str, chain_pem: &str) {
        match crate::certs::parse_chain(chain_pem, "acme") {
            Ok(c) => self.queue_revoke(
                host,
                &HostCert {
                    info: c.info,
                    chain_pem: chain_pem.into(),
                },
                "superseded",
            ),
            Err(e) => tracing::error!(
                "a certificate issued for {host} wasn't installed and can't be revoked: {e}"
            ),
        }
    }

    fn queue_revoke(&self, host: &str, c: &HostCert, reason: &str) {
        let _g = self.revoking.lock();
        let mut q = self.revocations();
        if q.iter().any(|r| r.fingerprint == c.info.fingerprint) {
            return;
        }
        let leaf = CertificateDer::pem_slice_iter(c.chain_pem.as_bytes())
            .next()
            .and_then(|r| r.ok());
        let Some(leaf) = leaf else { return };
        let cfg = self.config();
        let directory = if cfg.account_directory.is_empty() {
            directory_url(&cfg).to_string()
        } else {
            cfg.account_directory.clone()
        };
        tracing::info!(
            "revoking the certificate of {host} ({}, {reason})",
            c.info.fingerprint
        );
        q.push(Revocation {
            host: host.into(),
            fingerprint: c.info.fingerprint.clone(),
            cert_pem: pem_of(leaf.as_ref()),
            not_after: c.info.not_after,
            reason: reason.into(),
            directory,
            queued_at: Utc::now(),
            last_error: None,
            attempts: 0,
            next_attempt: None,
            gave_up: false,
        });
        if let Err(e) = self.db.set_secret(REVOKE_SECRET, Some(&q)) {
            tracing::error!("saving the revocation of {}: {e:#}", c.info.fingerprint);
        }
        self.kick.notify_one();
    }

    pub async fn run(self: Arc<Self>) {
        tokio::time::sleep(Duration::from_secs(10)).await;
        loop {
            self.tick().await;
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                _ = self.kick.notified() => {}
                _ = self.certs.csr_changed.notified() => {}
            }
        }
    }

    pub async fn tick(&self) {
        let cfg = self.config();
        for host in self.hosts() {
            let forced = self.forced.lock().remove(&host);
            if !cfg.enabled {
                continue;
            }
            let Some(csr) = self.due(&host, forced) else {
                continue;
            };
            self.issue_for(&host, &cfg, csr).await;
        }
        self.finish_migration();
        self.process_revocations(&cfg).await;
    }

    fn set_waiting(&self, host: &str, why: Option<String>) {
        let mut st = self.status.lock();
        let s = st.entry(host.into()).or_default();
        if s.waiting != why
            && let Some(w) = &why
        {
            tracing::info!("certificate for {host}: {w}");
        }
        s.waiting = why;
    }

    fn due(&self, host: &str, forced: bool) -> Option<Csr> {
        let want = self.certs.store().get().settings.tls_names.for_host(host);
        if want.is_empty() {
            self.set_waiting(host, Some("no names for this host".into()));
            return None;
        }
        let current = self.certs.get(host);
        if let Some(c) = &current
            && c.info.source != "acme"
        {
            self.set_waiting(host, Some("has an uploaded certificate".into()));
            return None;
        }
        let Some(csr) = self.certs.csr(host) else {
            self.set_waiting(host, Some("waiting for the host's signing request".into()));
            return None;
        };
        if csr.names != want {
            self.set_waiting(
                host,
                Some("waiting for the host's signing request for the new names".into()),
            );
            return None;
        }
        let new_key = current.as_ref().is_some_and(|c| {
            crate::certs::parse_chain(&c.chain_pem, "")
                .map(|x| x.spki)
                .ok()
                .as_deref()
                != Some(csr.spki.as_str())
        });
        if let Some(c) = &current
            && new_key
            && !forced
            && c.info.not_before + NEW_KEY_EVERY > Utc::now()
        {
            self.set_waiting(
                host,
                Some(format!(
                    "the host has a new key, but its certificate is less than a day old: a certificate for the new key is requested from {} on (Renew requests it now)",
                    (c.info.not_before + NEW_KEY_EVERY).format("%Y-%m-%d %H:%M UTC")
                )),
            );
            return None;
        }
        self.set_waiting(host, None);
        if !forced
            && self
                .status(host)
                .and_then(|s| s.retry_after)
                .is_some_and(|t| t > Utc::now())
        {
            return None;
        }
        let due = match &current {
            None => true,
            Some(c) => {
                let mut names = c.info.names.clone();
                names.sort();
                names.dedup();
                let lifetime = c.info.not_after - c.info.not_before;
                names != want || new_key || c.info.not_after - Utc::now() < lifetime / 3
            }
        };
        (forced || due).then_some(csr)
    }

    async fn issue_for(&self, host: &str, cfg: &Config, csr: Csr) {
        {
            let mut st = self.status.lock();
            let s = st.entry(host.into()).or_default();
            s.running = true;
            s.last_attempt = Some(Utc::now());
        }
        tracing::info!(
            "requesting a certificate for {host} ({}) from Let's Encrypt{}",
            csr.names.join(", "),
            if cfg.staging { " (staging)" } else { "" }
        );
        let before = self.certs.get(host);
        let replaces = before
            .as_ref()
            .filter(|c| c.info.source == "acme")
            .map(|c| c.chain_pem.clone());
        let res = async {
            let chain = self.ca.issue(self, cfg, &csr, replaces.as_deref()).await?;
            let installed = self.certs.install(host, &chain, "acme", |current| {
                self.still_wanted(host, cfg, &csr, &before, current)
            });
            match installed {
                Ok((cert, old)) => {
                    self.replaced(host, old, &cert);
                    anyhow::Ok(())
                }
                Err(e) => {
                    // issued anyway and it's in the CT logs, so revoke
                    self.revoke_unused(host, &chain);
                    Err(anyhow!(e))
                }
            }
        }
        .await;
        let mut st = self.status.lock();
        let s = st.entry(host.into()).or_default();
        s.running = false;
        match res {
            Ok(()) => {
                s.last_error = None;
                s.retry_after = None;
                s.last_success = Some(Utc::now());
            }
            Err(e) => {
                let e = format!("{e:#}");
                tracing::warn!("Let's Encrypt for {host}: {e}");
                s.last_error = Some(e);
                // LE failed validation limit
                s.retry_after = Some(Utc::now() + chrono::Duration::hours(6));
            }
        }
    }

    fn still_wanted(
        &self,
        host: &str,
        cfg: &Config,
        csr: &Csr,
        before: &Option<HostCert>,
        current: Option<&HostCert>,
    ) -> Result<(), String> {
        let now = self.config();
        let names = self.certs.store().get().settings.tls_names.for_host(host);
        if !now.enabled || now.staging != cfg.staging || names != csr.names {
            return Err(
                "the Let's Encrypt settings changed during the request, the certificate was not installed"
                    .into(),
            );
        }
        if self.certs.csr(host).as_ref() != Some(csr) {
            return Err(format!(
                "{host} sent a new signing request during the request, the certificate was not installed"
            ));
        }
        if before.as_ref().map(|c| &c.info.fingerprint) != current.map(|c| &c.info.fingerprint) {
            return Err(
                "the certificate was changed during the request, the new one was not installed"
                    .into(),
            );
        }
        if !self.hosts().iter().any(|h| h == host) {
            return Err(format!("{host} left the cluster during the request"));
        }
        Ok(())
    }

    // offline nodes drop their copy once they're back
    fn finish_migration(&self) {
        if self.certs.store().get().settings.tls_certificate.is_none() {
            return;
        }
        let online = Utc::now() - chrono::Duration::seconds(60);
        let hosts: Vec<(String, Option<String>)> = self
            .hosts()
            .into_iter()
            .filter_map(|h| {
                let n = self.registry.get(&h)?;
                (n.last_seen > online).then(|| (h, n.dot.and_then(|d| d.fingerprint)))
            })
            .collect();
        match self.certs.finish_migration(&hosts) {
            Ok(Some((info, pem))) => self.queue_legacy(info, pem),
            Ok(None) => {}
            Err(e) => tracing::warn!("{e}"),
        }
    }

    async fn process_revocations(&self, cfg: &Config) {
        enum Outcome {
            Done,
            Retry(String),
            GaveUp(String),
        }
        let queue = self.revocations();
        let now = Utc::now();
        let mut results = Vec::new();
        for r in &queue {
            if r.not_after < now {
                tracing::info!(
                    "the certificate of {} expired, no need to revoke it anymore",
                    r.host
                );
                results.push((r.fingerprint.clone(), Outcome::Done));
                continue;
            }
            if r.gave_up || r.next_attempt.is_some_and(|t| t > now) {
                continue;
            }
            let res = tokio::time::timeout(Duration::from_secs(60), self.ca.revoke(self, cfg, r))
                .await
                .map_err(|_| anyhow!("timed out"))
                .and_then(|r| r);
            let outcome = match res {
                Ok(()) => {
                    tracing::info!("revoked the certificate of {} ({})", r.host, r.fingerprint);
                    Outcome::Done
                }
                Err(e) if e.downcast_ref::<Refused>().is_some() => {
                    tracing::error!(
                        "Let's Encrypt refused to revoke the certificate of {} ({}): {e:#}; it stays valid until {}",
                        r.host,
                        r.fingerprint,
                        r.not_after.format("%Y-%m-%d %H:%M UTC")
                    );
                    Outcome::GaveUp(format!("{e:#}"))
                }
                Err(e) => {
                    tracing::warn!(
                        "revoking the certificate of {} failed, trying again later: {e:#}",
                        r.host
                    );
                    Outcome::Retry(format!("{e:#}"))
                }
            };
            results.push((r.fingerprint.clone(), outcome));
        }
        if results.is_empty() {
            return;
        }
        let _g = self.revoking.lock();
        let mut q = self.revocations();
        q.retain_mut(
            |r| match results.iter().find(|(fp, _)| fp == &r.fingerprint) {
                Some((_, Outcome::Done)) => false,
                Some((_, Outcome::Retry(e))) => {
                    r.last_error = Some(e.clone());
                    r.attempts += 1;
                    r.next_attempt = Some(now + revoke_backoff(r.attempts));
                    true
                }
                Some((_, Outcome::GaveUp(e))) => {
                    r.last_error = Some(e.clone());
                    r.gave_up = true;
                    true
                }
                None => true,
            },
        );
        if let Err(e) = self.db.set_secret(REVOKE_SECRET, Some(&q)) {
            tracing::error!("saving the revocations: {e:#}");
        }
    }

    // current cfg, not the snapshot, or changes made meanwhile get lost
    fn save_account(&self, cfg: &Config, creds: Value, dir: &str) -> Result<(), String> {
        let mut now = self.config();
        if now.email != cfg.email {
            return Ok(());
        }
        if now.account.as_ref() != Some(&creds) {
            now.retire_account();
        }
        now.account = Some(creds);
        now.account_directory = dir.to_string();
        self.save(&now)
    }

    async fn account(
        &self,
        http: &reqwest::Client,
        cfg: &Config,
        dir: &str,
    ) -> anyhow::Result<Account> {
        let builder = || Account::builder_with_http(Box::new(Reqwest(http.clone())));
        match &cfg.account {
            Some(creds) if cfg.account_directory == dir => builder()
                .from_credentials(serde_json::from_value(creds.clone())?)
                .await
                .context("loading the Let's Encrypt account"),
            _ => {
                let contact = format!("mailto:{}", cfg.email);
                let contacts: Vec<&str> = if cfg.email.is_empty() {
                    vec![]
                } else {
                    vec![contact.as_str()]
                };
                let (account, creds) = builder()
                    .create(
                        &NewAccount {
                            contact: &contacts,
                            terms_of_service_agreed: true,
                            only_return_existing: false,
                        },
                        dir.to_string(),
                        None,
                    )
                    .await
                    .context("creating the Let's Encrypt account")?;
                self.save_account(cfg, serde_json::to_value(&creds)?, dir)
                    .map_err(|e| anyhow!(e))?;
                Ok(account)
            }
        }
    }
}

fn directory_url(cfg: &Config) -> &'static str {
    if cfg.staging {
        LetsEncrypt::Staging
    } else {
        LetsEncrypt::Production
    }
    .url()
}

fn pem_of(der: &[u8]) -> String {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: String = b64
        .as_bytes()
        .chunks(64)
        .map(|c| format!("{}\n", String::from_utf8_lossy(c)))
        .collect();
    format!("-----BEGIN CERTIFICATE-----\n{lines}-----END CERTIFICATE-----\n")
}

struct LetsEncryptCa {
    http: reqwest::Client,
}

impl Ca for LetsEncryptCa {
    fn issue<'a>(
        &'a self,
        acme: &'a Acme,
        cfg: &'a Config,
        csr: &'a Csr,
        replaces: Option<&'a str>,
    ) -> BoxFuture<'a, anyhow::Result<String>> {
        Box::pin(async move {
            let cf = Cloudflare {
                http: self.http.clone(),
                token: cfg.cloudflare_token.clone(),
            };
            let mut created: Vec<(String, String)> = Vec::new();
            let res = tokio::time::timeout(
                Duration::from_secs(600),
                self.order(acme, cfg, csr, replaces, &cf, &mut created),
            )
            .await;
            // outside the timeout so the TXT records always get cleaned up
            for (zone, id) in created {
                if let Err(e) = cf.delete(&zone, &id).await {
                    tracing::warn!("removing the challenge TXT record: {e:#}");
                }
            }
            res.map_err(|_| anyhow!("timed out after 10 minutes"))?
        })
    }

    fn revoke<'a>(
        &'a self,
        _acme: &'a Acme,
        cfg: &'a Config,
        r: &'a Revocation,
    ) -> BoxFuture<'a, anyhow::Result<()>> {
        Box::pin(async move {
            let accounts = cfg.accounts_for(&r.directory);
            if accounts.is_empty() {
                return Err(Refused(format!(
                    "no Let's Encrypt account for {} to revoke it with",
                    r.directory
                ))
                .into());
            }
            let der = CertificateDer::from_pem_slice(r.cert_pem.as_bytes())
                .map_err(|e| Refused(format!("reading the certificate: {e}")))?;
            let reason = if r.reason == "removed" {
                RevocationReason::CessationOfOperation
            } else {
                RevocationReason::Superseded
            };
            // might have been issued by an older account
            let mut retry = None;
            let mut refused = None;
            for creds in accounts {
                let account = Account::builder_with_http(Box::new(Reqwest(self.http.clone())))
                    .from_credentials(serde_json::from_value(creds)?)
                    .await
                    .context("loading the Let's Encrypt account")?;
                let res = account
                    .revoke(&RevocationRequest {
                        certificate: &der,
                        reason: Some(reason.clone()),
                    })
                    .await;
                match res {
                    Ok(()) => return Ok(()),
                    Err(e) => match revoke_problem(&e) {
                        Some("alreadyRevoked") => return Ok(()),
                        Some("unauthorized" | "malformed" | "badRevocationReason") => {
                            refused = Some(e.to_string())
                        }
                        _ => retry = Some(e),
                    },
                }
            }
            match (retry, refused) {
                (Some(e), _) => Err(anyhow!(e).context("revoking")),
                (None, Some(e)) => Err(Refused(e).into()),
                (None, None) => Ok(()),
            }
        })
    }
}

fn revoke_problem(e: &instant_acme::Error) -> Option<&str> {
    match e {
        instant_acme::Error::Api(p) => p
            .r#type
            .as_deref()
            .and_then(|t| t.strip_prefix("urn:ietf:params:acme:error:")),
        _ => None,
    }
}

impl LetsEncryptCa {
    async fn order(
        &self,
        acme: &Acme,
        cfg: &Config,
        csr: &Csr,
        replaces: Option<&str>,
        cf: &Cloudflare,
        created: &mut Vec<(String, String)>,
    ) -> anyhow::Result<String> {
        let dir = directory_url(cfg);
        let account = acme.account(&self.http, cfg, dir).await?;
        let ids: Vec<Identifier> = csr
            .names
            .iter()
            .map(|d| Identifier::Dns(d.clone()))
            .collect();
        let profile = (cfg.short_lived && account.profiles().any(|p| p.name == SHORT_LIVED))
            .then_some(SHORT_LIVED);
        if cfg.short_lived && profile.is_none() {
            tracing::info!("the ACME server has no short-lived profile, using its default");
        }
        let old = replaces.and_then(|pem| CertificateDer::from_pem_slice(pem.as_bytes()).ok());
        let old_id: Option<CertificateIdentifier<'static>> = old
            .as_ref()
            .and_then(|d| CertificateIdentifier::try_from(d).ok());
        let new_order = |with: Option<&CertificateIdentifier<'static>>| {
            let mut n = NewOrder::new(&ids);
            if let Some(p) = profile {
                n = n.profile(p);
            }
            if let Some(id) = with {
                n = n.replaces(id.clone());
            }
            n
        };
        let mut order = match &old_id {
            Some(id) => match account.new_order(&new_order(Some(id))).await {
                Ok(o) => o,
                // already replaced, or another server
                Err(e) => {
                    tracing::info!("renewing as a new order ({e})");
                    account
                        .new_order(&new_order(None))
                        .await
                        .context("creating the order")?
                }
            },
            None => account
                .new_order(&new_order(None))
                .await
                .context("creating the order")?,
        };
        let mut auths = order.authorizations();
        while let Some(a) = auths.next().await {
            let mut a = a?;
            match a.status {
                AuthorizationStatus::Pending => {}
                AuthorizationStatus::Valid => continue,
                s => bail!("authorization is {s:?}"),
            }
            let mut ch = a
                .challenge(ChallengeType::Dns01)
                .ok_or_else(|| anyhow!("Let's Encrypt offered no DNS-01 challenge"))?;
            let domain = ch.identifier().to_string();
            let host = domain.trim_start_matches("*.");
            let name = format!("_acme-challenge.{host}");
            let value = ch.key_authorization().dns_value();
            let zone = cf.zone_for(host).await?;
            let id = cf.add_txt(&zone.id, &name, &value).await?;
            created.push((zone.id.clone(), id));
            wait_for_txt(&zone.name_servers, &name, &value).await;
            ch.set_ready().await?;
        }
        let ready = RetryPolicy::new()
            .initial_delay(Duration::from_secs(2))
            .timeout(Duration::from_secs(180));
        match order.poll_ready(&ready).await? {
            OrderStatus::Ready => {}
            s => bail!("Let's Encrypt couldn't validate the TXT records (order {s:?})"),
        }
        order
            .finalize_csr(&csr.der().map_err(|e| anyhow!(e))?)
            .await
            .context("finalizing the order")?;
        order
            .poll_certificate(&RetryPolicy::new().timeout(Duration::from_secs(120)))
            .await
            .context("downloading the certificate")
    }
}

// own reqwest client, webpki roots so it works in minimal images
struct Reqwest(reqwest::Client);

impl HttpClient for Reqwest {
    fn request(
        &self,
        req: http::Request<BodyWrapper<bytes::Bytes>>,
    ) -> Pin<Box<dyn Future<Output = Result<BytesResponse, instant_acme::Error>> + Send>> {
        let http = self.0.clone();
        Box::pin(async move {
            let (parts, body) = req.into_parts();
            let body = body
                .collect()
                .await
                .map(|c| c.to_bytes())
                .unwrap_or_default();
            let resp = http
                .request(parts.method, parts.uri.to_string())
                .headers(parts.headers)
                .body(body)
                .send()
                .await
                .map_err(|e| instant_acme::Error::Other(Box::new(e)))?;
            let mut out = http::Response::builder().status(resp.status());
            if let Some(h) = out.headers_mut() {
                *h = resp.headers().clone();
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| instant_acme::Error::Other(Box::new(e)))?;
            let out = out
                .body(http_body_util::Full::new(bytes))
                .map_err(|e| instant_acme::Error::Other(Box::new(e)))?;
            Ok(BytesResponse::from(out))
        })
    }
}

struct Cloudflare {
    http: reqwest::Client,
    token: String,
}

struct CfZone {
    id: String,
    name_servers: Vec<String>,
}

impl Cloudflare {
    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> anyhow::Result<Value> {
        let mut req = self
            .http
            .request(
                method,
                format!("https://api.cloudflare.com/client/v4{path}"),
            )
            .bearer_auth(&self.token);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await.context("Cloudflare API")?;
        let status = resp.status();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if v["success"].as_bool() != Some(true) {
            let msgs: Vec<String> = v["errors"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|e| e["message"].as_str().map(String::from))
                .collect();
            if status == reqwest::StatusCode::BAD_REQUEST && path.starts_with("/zones?")
                || status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                bail!(
                    "Cloudflare rejected the API token ({}); it needs Zone → DNS → Edit and Zone → Zone → Read",
                    msgs.join("; ")
                );
            }
            bail!(
                "Cloudflare API: {}",
                if msgs.is_empty() {
                    status.to_string()
                } else {
                    msgs.join("; ")
                }
            );
        }
        Ok(v)
    }

    async fn zone_for(&self, host: &str) -> anyhow::Result<CfZone> {
        let labels: Vec<&str> = host.split('.').collect();
        for i in 0..labels.len().saturating_sub(1) {
            let candidate = labels[i..].join(".");
            let v = self
                .call(
                    reqwest::Method::GET,
                    &format!("/zones?name={candidate}"),
                    None,
                )
                .await?;
            if let Some(z) = v["result"].as_array().and_then(|a| a.first()) {
                return Ok(CfZone {
                    id: z["id"].as_str().unwrap_or_default().to_string(),
                    name_servers: z["name_servers"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|n| n.as_str().map(String::from))
                        .collect(),
                });
            }
        }
        bail!("no Cloudflare zone for {host} that this API token can access")
    }

    async fn add_txt(&self, zone: &str, name: &str, value: &str) -> anyhow::Result<String> {
        let v = self
            .call(
                reqwest::Method::POST,
                &format!("/zones/{zone}/dns_records"),
                Some(json!({
                    "type": "TXT",
                    "name": name,
                    "content": value,
                    "ttl": 60,
                    "comment": "WarrenDNS ACME challenge, removed automatically",
                })),
            )
            .await
            .with_context(|| format!("creating TXT {name}"))?;
        Ok(v["result"]["id"].as_str().unwrap_or_default().to_string())
    }

    async fn delete(&self, zone: &str, id: &str) -> anyhow::Result<()> {
        self.call(
            reqwest::Method::DELETE,
            &format!("/zones/{zone}/dns_records/{id}"),
            None,
        )
        .await?;
        Ok(())
    }
}

// ask the zone's own NS directly so no caches in the way. 2 min max
async fn wait_for_txt(name_servers: &[String], name: &str, value: &str) {
    let mut ips = Vec::new();
    for ns in name_servers {
        if let Ok(ans) = query(IpAddr::from([1, 1, 1, 1]), ns, RecordType::A, true).await {
            ips.extend(ans.iter().filter_map(|r| match r {
                RData::A(a) => Some(IpAddr::V4(a.0)),
                _ => None,
            }));
        }
    }
    if ips.is_empty() {
        tokio::time::sleep(Duration::from_secs(30)).await;
        return;
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    while tokio::time::Instant::now() < deadline {
        let mut all = true;
        for ip in &ips {
            let found = query(*ip, name, RecordType::TXT, false)
                .await
                .map(|ans| {
                    ans.iter().any(|r| match r {
                        RData::TXT(t) => t.txt_data.iter().any(|d| &**d == value.as_bytes()),
                        _ => false,
                    })
                })
                .unwrap_or(false);
            all &= found;
        }
        if all {
            return;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

async fn query(
    server: IpAddr,
    name: &str,
    t: RecordType,
    recurse: bool,
) -> anyhow::Result<Vec<RData>> {
    let id: u16 = rand::random();
    let mut m = Message::new(id, MessageType::Query, OpCode::Query);
    m.metadata.recursion_desired = recurse;
    let q = Query::query(Name::from_ascii(name)?, t);
    m.add_query(q.clone());
    let sock = tokio::net::UdpSocket::bind(if server.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .await?;
    sock.connect(SocketAddr::new(server, 53)).await?;
    sock.send(&m.to_vec()?).await?;
    let mut buf = vec![0u8; 4096];
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let n = tokio::time::timeout_at(deadline, sock.recv(&mut buf)).await??;
        let Ok(r) = Message::from_vec(&buf[..n]) else {
            continue;
        };
        if answers(&r, id, &q) {
            return Ok(r.answers.iter().map(|a| a.data.clone()).collect());
        }
    }
}

fn answers(r: &Message, id: u16, q: &Query) -> bool {
    r.metadata.id == id
        && r.metadata.message_type == MessageType::Response
        && r.queries.len() == 1
        && r.queries[0].name() == q.name()
        && r.queries[0].query_type() == q.query_type()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::certs::{Dot, HostTls, ServiceKey};
    use crate::store::Store;

    #[derive(Default)]
    struct FakeCa {
        issued: Mutex<Vec<String>>,
        revoked: Mutex<Vec<(String, String)>>,
        fail_for: Mutex<Vec<String>>,
        fail_revoke: Mutex<bool>,
        refuse_revoke: Mutex<bool>,
        today: Mutex<bool>,
        days: Mutex<Option<i64>>,
        during: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }

    impl FakeCa {
        fn sign(&self, csr_pem: &str) -> String {
            use chrono::Datelike;
            let mut p = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
            p.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
            p.distinguished_name
                .push(rcgen::DnType::OrganizationName, "Fake CA");
            let key = rcgen::KeyPair::generate().unwrap();
            let ca = p.self_signed(&key).unwrap();
            let issuer = rcgen::Issuer::from_params(&p, &key);
            let mut req = rcgen::CertificateSigningRequestParams::from_pem(csr_pem).unwrap();
            let days = self.days.lock().unwrap_or(90);
            let start = if *self.today.lock() {
                Utc::now()
            } else {
                Utc::now() - chrono::Duration::days(1)
            };
            let end = Utc::now() + chrono::Duration::days(days);
            req.params.not_before =
                rcgen::date_time_ymd(start.year(), start.month() as u8, start.day() as u8);
            req.params.not_after =
                rcgen::date_time_ymd(end.year(), end.month() as u8, end.day() as u8);
            let cert = req.signed_by(&issuer).unwrap();
            format!("{}{}", cert.pem(), ca.pem())
        }
    }

    impl Ca for Arc<FakeCa> {
        fn issue<'a>(
            &'a self,
            _acme: &'a Acme,
            _cfg: &'a Config,
            csr: &'a Csr,
            _replaces: Option<&'a str>,
        ) -> BoxFuture<'a, anyhow::Result<String>> {
            Box::pin(async move {
                if csr.names.iter().any(|n| self.fail_for.lock().contains(n)) {
                    bail!("validation failed for {}", csr.names.join(", "));
                }
                self.issued.lock().push(csr.names.join(","));
                let chain = self.sign(&csr.pem);
                if let Some(f) = self.during.lock().take() {
                    f();
                }
                Ok(chain)
            })
        }

        fn revoke<'a>(
            &'a self,
            _acme: &'a Acme,
            _cfg: &'a Config,
            r: &'a Revocation,
        ) -> BoxFuture<'a, anyhow::Result<()>> {
            Box::pin(async move {
                if *self.fail_revoke.lock() {
                    bail!("the CA is down");
                }
                if *self.refuse_revoke.lock() {
                    return Err(Refused("unauthorized".into()).into());
                }
                self.revoked
                    .lock()
                    .push((r.fingerprint.clone(), r.reason.clone()));
                Ok(())
            })
        }
    }

    struct World {
        acme: Arc<Acme>,
        ca: Arc<FakeCa>,
        store: Arc<Store>,
        members: Arc<Membership>,
        hosts: Vec<Arc<HostTls>>,
    }

    impl World {
        fn new() -> World {
            let db = Db::memory();
            let store = Arc::new(Store::open(db.clone()).unwrap());
            let certs = Certs::load(db.clone(), store.clone()).unwrap();
            let members = Membership::open(db.clone(), None, "dns1").unwrap();
            members.enroll("dns2", "ab", "test").unwrap();
            let registry = Registry::new();
            let ca = Arc::new(FakeCa::default());
            let acme = Acme::new(
                db,
                certs,
                members.clone(),
                registry.clone(),
                "dns1",
                Box::new(ca.clone()),
            );
            store
                .update(|s| {
                    s.settings.tls_names.shared = vec!["dns.example.com".into()];
                    s.settings
                        .tls_names
                        .hosts
                        .insert("dns2".into(), vec!["dns2.example.com".into()]);
                    Ok(())
                })
                .unwrap();
            let mut w = World {
                acme,
                ca,
                store,
                members,
                hosts: Vec::new(),
            };
            w.hosts = vec![w.host("dns1"), w.host("dns2")];
            w
        }

        fn host(&self, name: &str) -> Arc<HostTls> {
            let (_, fallback) = crate::certs::parse(&self_signed(&["host.lan"]), "").unwrap();
            let h = HostTls::new(
                name,
                ServiceKey::generate().unwrap(),
                Dot::new(fallback),
                None,
                None,
            );
            h.apply(&self.store.get());
            h
        }

        fn sync(&self) {
            for h in &self.hosts {
                h.apply(&self.store.get());
                if let Some(csr) = h.csr() {
                    self.acme.certs.set_csr(h.name(), &csr).unwrap();
                }
            }
        }

        fn configure(&self) {
            self.acme.configure(update(Some("t"))).unwrap();
        }

        fn cert(&self, host: &str) -> Option<HostCert> {
            self.acme.certs.get(host)
        }
    }

    fn self_signed(names: &[&str]) -> crate::certs::Bundle {
        let key = rcgen::KeyPair::generate().unwrap();
        let p =
            rcgen::CertificateParams::new(names.iter().map(|s| s.to_string()).collect::<Vec<_>>())
                .unwrap();
        crate::certs::Bundle {
            cert_pem: p.self_signed(&key).unwrap().pem(),
            key_pem: key.serialize_pem(),
        }
    }

    fn update(token: Option<&str>) -> ConfigUpdate {
        ConfigUpdate {
            email: String::new(),
            staging: false,
            short_lived: true,
            cloudflare_token: token.map(String::from),
        }
    }

    #[tokio::test]
    async fn every_host_gets_its_own_certificate() {
        let w = World::new();
        w.configure();
        w.acme.tick().await;
        assert!(w.cert("dns1").is_none());
        assert_eq!(
            w.acme.status("dns2").unwrap().waiting.as_deref(),
            Some("waiting for the host's signing request")
        );

        w.sync();
        w.acme.tick().await;
        let c1 = w.cert("dns1").unwrap();
        let c2 = w.cert("dns2").unwrap();
        assert_eq!(c1.info.names, vec!["dns.example.com"]);
        let mut n2 = c2.info.names.clone();
        n2.sort();
        assert_eq!(n2, vec!["dns.example.com", "dns2.example.com"]);
        assert_ne!(c1.info.fingerprint, c2.info.fingerprint);
        w.sync();
        assert_eq!(
            w.hosts[0].dot.fingerprint(),
            Some(c1.info.fingerprint.clone())
        );
        assert_eq!(
            w.hosts[1].dot.fingerprint(),
            Some(c2.info.fingerprint.clone())
        );

        w.acme.tick().await;
        assert_eq!(w.ca.issued.lock().len(), 2);
        w.acme.renew_now(Some("dns2")).unwrap();
        w.acme.tick().await;
        assert_eq!(w.ca.issued.lock().len(), 3);
        assert_ne!(
            w.cert("dns2").unwrap().info.fingerprint,
            c2.info.fingerprint
        );
        w.acme.tick().await;
        assert!(w.ca.revoked.lock().is_empty());
        assert!(w.acme.renew_now(Some("dns9")).is_err());
    }

    #[tokio::test]
    async fn one_failing_host_doesnt_block_the_others() {
        let w = World::new();
        w.configure();
        w.ca.fail_for.lock().push("dns2.example.com".into());
        w.sync();
        w.acme.tick().await;
        assert!(w.cert("dns1").is_some());
        assert!(w.cert("dns2").is_none());
        let s = w.acme.status("dns2").unwrap();
        assert!(s.last_error.unwrap().contains("validation failed"));
        w.ca.fail_for.lock().clear();
        w.acme.tick().await;
        assert!(w.cert("dns2").is_none());
        w.acme.renew_now(Some("dns2")).unwrap();
        w.acme.tick().await;
        assert!(w.cert("dns2").is_some());
    }

    #[tokio::test]
    async fn renewed_when_a_third_of_the_lifetime_is_left() {
        let w = World::new();
        w.configure();
        *w.ca.days.lock() = Some(1);
        w.sync();
        w.acme.tick().await;
        let first = w.cert("dns1").unwrap();
        w.acme.tick().await;
        assert_ne!(
            w.cert("dns1").unwrap().info.fingerprint,
            first.info.fingerprint
        );
        *w.ca.days.lock() = Some(90);
        w.acme.tick().await;
        let long = w.cert("dns1").unwrap();
        w.acme.tick().await;
        assert_eq!(
            w.cert("dns1").unwrap().info.fingerprint,
            long.info.fingerprint
        );
    }

    #[tokio::test]
    async fn removing_a_node_revokes_its_certificate() {
        let w = World::new();
        w.configure();
        w.sync();
        w.acme.tick().await;
        let c2 = w.cert("dns2").unwrap();

        // CA down, removal still has to work
        *w.ca.fail_revoke.lock() = true;
        w.members.revoke("dns2").unwrap();
        let gone = w.acme.host_removed("dns2").unwrap().cert.unwrap();
        assert_eq!(gone.info.fingerprint, c2.info.fingerprint);
        assert!(w.cert("dns2").is_none());
        assert!(w.acme.certs.csr("dns2").is_none());
        assert!(!w.store.get().settings.tls_certificates.contains_key("dns2"));
        w.acme.tick().await;
        let q = w.acme.revocations();
        assert_eq!(q.len(), 1);
        assert!(
            q[0].last_error
                .as_deref()
                .unwrap()
                .contains("the CA is down")
        );

        assert_eq!(q[0].attempts, 1);
        assert!(q[0].next_attempt.unwrap() > Utc::now());
        w.acme.tick().await;
        assert_eq!(w.acme.revocations()[0].attempts, 1);

        *w.ca.fail_revoke.lock() = false;
        retry_revocations_now(&w);
        w.acme.tick().await;
        assert_eq!(
            *w.ca.revoked.lock(),
            vec![(c2.info.fingerprint.clone(), "removed".to_string())]
        );
        assert!(w.acme.revocations().is_empty());
        w.hosts[1].apply(&w.store.get());
        assert!(w.hosts[1].dot.fingerprint().is_none());
        w.acme.tick().await;
        assert!(w.cert("dns2").is_none());
    }

    fn retry_revocations_now(w: &World) {
        let mut q = w.acme.revocations();
        for r in &mut q {
            r.next_attempt = None;
        }
        w.acme.db.set_secret(REVOKE_SECRET, Some(&q)).unwrap();
    }

    #[test]
    fn revocations_back_off() {
        let m = |n| revoke_backoff(n).num_minutes();
        assert_eq!((m(1), m(2), m(3), m(10)), (1, 2, 4, 360));
        assert_eq!(m(100), 360);
    }

    #[tokio::test]
    async fn refused_revocations_are_not_retried() {
        let w = World::new();
        w.configure();
        w.sync();
        w.acme.tick().await;
        *w.ca.refuse_revoke.lock() = true;
        w.members.revoke("dns2").unwrap();
        w.acme.host_removed("dns2").unwrap();
        w.acme.tick().await;
        let q = w.acme.revocations();
        assert!(q[0].gave_up);
        assert_eq!(q[0].attempts, 0);
        assert!(
            w.acme.public()["revocations"][0]["gave_up"]
                .as_bool()
                .unwrap()
        );
        *w.ca.refuse_revoke.lock() = false;
        retry_revocations_now(&w);
        w.acme.tick().await;
        assert!(w.ca.revoked.lock().is_empty());
    }

    #[tokio::test]
    async fn new_keys_get_a_certificate_once_a_day() {
        let mut w = World::new();
        w.configure();
        *w.ca.today.lock() = true;
        w.sync();
        w.acme.tick().await;
        let first = w.cert("dns2").unwrap();
        w.hosts[1] = w.host("dns2");
        w.sync();
        w.acme.tick().await;
        assert_eq!(
            w.cert("dns2").unwrap().info.fingerprint,
            first.info.fingerprint
        );
        assert!(
            w.acme
                .status("dns2")
                .unwrap()
                .waiting
                .unwrap()
                .contains("new key")
        );
        w.acme.renew_now(Some("dns2")).unwrap();
        w.acme.tick().await;
        assert_ne!(
            w.cert("dns2").unwrap().info.fingerprint,
            first.info.fingerprint
        );
    }

    #[test]
    fn old_accounts_are_kept_for_revocations() {
        let w = World::new();
        let a = &w.acme;
        a.configure(update(Some("t"))).unwrap();
        a.save_account(&a.config(), json!({ "id": "one" }), "https://acme")
            .unwrap();
        let mut u = update(None);
        u.email = "ops@example.com".into();
        a.configure(u).unwrap();
        let c = a.config();
        assert!(c.account.is_none());
        assert_eq!(c.accounts_for("https://acme"), vec![json!({ "id": "one" })]);
        a.save_account(&c, json!({ "id": "two" }), "https://acme")
            .unwrap();
        a.save_account(&a.config(), json!({ "id": "three" }), "https://staging")
            .unwrap();
        let c = a.config();
        assert_eq!(
            c.accounts_for("https://acme"),
            vec![json!({ "id": "two" }), json!({ "id": "one" })]
        );
        assert_eq!(
            c.accounts_for("https://staging"),
            vec![json!({ "id": "three" })]
        );
        assert!(c.accounts_for("https://other").is_empty());
        assert!(!a.public().to_string().contains("\"one\""));
    }

    #[tokio::test]
    async fn a_new_key_revokes_the_old_certificate() {
        let mut w = World::new();
        w.configure();
        w.sync();
        w.acme.tick().await;
        let old = w.cert("dns2").unwrap();
        // node reinstalled, new key
        w.hosts[1] = w.host("dns2");
        w.sync();
        w.acme.tick().await;
        let new = w.cert("dns2").unwrap();
        assert_ne!(new.info.fingerprint, old.info.fingerprint);
        w.acme.tick().await;
        assert_eq!(
            *w.ca.revoked.lock(),
            vec![(old.info.fingerprint.clone(), "superseded".to_string())]
        );
    }

    #[tokio::test]
    async fn uploaded_certificates_stay() {
        let w = World::new();
        w.sync();
        let ca = Arc::new(FakeCa::default());
        let chain = ca.sign(&w.hosts[1].csr().unwrap());
        let (up, warning) = w.acme.install_upload("dns2", &chain).unwrap();
        assert_eq!(up.info.source, "upload");
        assert!(warning.is_none(), "{warning:?}");
        assert!(w.acme.install_upload("dns9", &chain).is_err());
        let foreign = ca.sign(&w.hosts[0].csr().unwrap());
        assert!(w.acme.install_upload("dns2", &foreign).is_err());

        w.configure();
        w.acme.tick().await;
        assert_eq!(
            w.cert("dns2").unwrap().info.fingerprint,
            up.info.fingerprint
        );
        assert!(w.cert("dns1").is_some());
        w.members.revoke("dns2").unwrap();
        w.acme.host_removed("dns2").unwrap();
        w.acme.tick().await;
        assert!(w.ca.revoked.lock().is_empty());
    }

    #[tokio::test]
    async fn names_changed_during_the_request() {
        let w = World::new();
        w.configure();
        w.sync();
        let csr = w.acme.certs.csr("dns2").unwrap();
        let cfg = w.acme.config();
        let before = w.cert("dns2");
        w.store
            .update(|s| {
                s.settings
                    .tls_names
                    .hosts
                    .insert("dns2".into(), vec!["other.example.com".into()]);
                Ok(())
            })
            .unwrap();
        let e = w
            .acme
            .still_wanted("dns2", &cfg, &csr, &before, before.as_ref())
            .unwrap_err();
        assert!(e.contains("settings changed"), "{e}");
        w.acme.tick().await;
        assert!(w.cert("dns2").is_none());
        assert!(
            w.acme
                .status("dns2")
                .unwrap()
                .waiting
                .unwrap()
                .contains("new names")
        );
        w.sync();
        w.acme.tick().await;
        assert!(
            w.cert("dns2")
                .unwrap()
                .info
                .names
                .contains(&"other.example.com".to_string())
        );
    }

    #[tokio::test]
    async fn a_certificate_that_isnt_installed_is_revoked() {
        let w = World::new();
        w.configure();
        w.sync();
        w.acme.tick().await;
        let installed = w.cert("dns2").unwrap();
        // new key from dns2 while the renewal is still open
        let other = w.host("dns2").csr().unwrap();
        let certs = w.acme.certs.clone();
        *w.ca.during.lock() = Some(Box::new(move || {
            certs.set_csr("dns2", &other).unwrap();
        }));
        w.acme.renew_now(Some("dns2")).unwrap();
        w.acme.tick().await;
        assert_eq!(
            w.cert("dns2").unwrap().info.fingerprint,
            installed.info.fingerprint
        );
        assert!(
            w.acme
                .status("dns2")
                .unwrap()
                .last_error
                .unwrap()
                .contains("new signing request")
        );
        let revoked = w.ca.revoked.lock().clone();
        assert_eq!(revoked.len(), 1, "{revoked:?}");
        assert_ne!(revoked[0].0, installed.info.fingerprint);
        assert_eq!(revoked[0].1, "superseded");
        assert!(w.acme.revocations().is_empty());
    }

    #[tokio::test]
    async fn a_node_with_the_controllers_name_changes_nothing() {
        let w = World::new();
        w.configure();
        w.sync();
        w.acme.tick().await;
        let own = w.cert("dns1").unwrap();
        // older versions could admit a node under the controller's name
        w.acme
            .db
            .write(|tx| {
                tx.execute(
                    "INSERT INTO members (name, fingerprint, enrolled_at, enrolled_by) VALUES ('dns1', 'cc', ?1, 'old')",
                    [Utc::now()],
                )?;
                Ok(())
            })
            .unwrap();
        let members = Membership::open(w.acme.db.clone(), None, "dns1").unwrap();
        assert_eq!(members.members().len(), 2);
        let acme = Acme::new(
            w.acme.db.clone(),
            w.acme.certs.clone(),
            members,
            Registry::new(),
            "dns1",
            Box::new(w.ca.clone()),
        );
        assert_eq!(acme.hosts(), vec!["dns1", "dns2"]);
        assert!(acme.host_removed("dns1").unwrap().cert.is_none());
        assert_eq!(
            w.cert("dns1").unwrap().info.fingerprint,
            own.info.fingerprint
        );
        assert!(w.acme.certs.csr("dns1").is_some());
        acme.tick().await;
        assert!(w.ca.revoked.lock().is_empty());
    }

    fn with_legacy(source: &str) -> (World, crate::model::CertInfo) {
        let w = World::new();
        let shared = self_signed(&["dns.example.com"]);
        let (mut info, _) = crate::certs::parse(&shared, source).unwrap();
        info.source = source.into();
        w.acme
            .db
            .set_secret("tls_certificate", Some(&shared))
            .unwrap();
        w.store
            .update(|s| {
                s.settings.tls_certificate = Some(info.clone());
                Ok(())
            })
            .unwrap();
        (w, info)
    }

    #[tokio::test]
    async fn removing_a_node_ends_the_shared_certificate() {
        let (w, info) = with_legacy("acme");
        w.members.revoke("dns2").unwrap();
        let r = w.acme.host_removed("dns2").unwrap();
        assert_eq!(r.legacy.unwrap().fingerprint, info.fingerprint);
        assert!(w.store.get().settings.tls_certificate.is_none());
        assert!(w.acme.certs.legacy_bundle().is_none());
        w.acme.tick().await;
        assert_eq!(
            *w.ca.revoked.lock(),
            vec![(info.fingerprint.clone(), "superseded".to_string())]
        );

        let (w, info) = with_legacy("upload");
        w.members.revoke("dns2").unwrap();
        let r = w.acme.host_removed("dns2").unwrap();
        let legacy = r.legacy.unwrap();
        assert_eq!(legacy.fingerprint, info.fingerprint);
        assert_eq!(legacy.source, "upload");
        assert!(w.store.get().settings.tls_certificate.is_none());
        w.acme.tick().await;
        assert!(w.ca.revoked.lock().is_empty());
        assert!(w.acme.revocations().is_empty());
        assert!(w.acme.host_removed("dns3").unwrap().legacy.is_none());
    }

    #[test]
    fn uploads_are_checked() {
        let w = World::new();
        w.sync();
        let ca = Arc::new(FakeCa::default());
        let csr = w.hosts[1].csr().unwrap();
        let chain = ca.sign(&csr);
        let ca_pem = chain[chain.find("-----BEGIN CERTIFICATE-----\n").unwrap()..]
            .rsplit("-----BEGIN CERTIFICATE-----")
            .next()
            .map(|c| format!("-----BEGIN CERTIFICATE-----{c}"))
            .unwrap();
        let long = format!("{chain}{}", ca_pem.repeat(5));
        assert!(
            w.acme
                .install_upload("dns2", &long)
                .unwrap_err()
                .contains("at most 5")
        );
        let huge = format!("{chain}{}", " ".repeat(70 * 1024));
        assert!(
            w.acme
                .install_upload("dns2", &huge)
                .unwrap_err()
                .contains("larger than")
        );
        let broken =
            format!("{chain}-----BEGIN CERTIFICATE-----\nMAMCAQA=\n-----END CERTIFICATE-----\n");
        assert!(
            w.acme
                .install_upload("dns2", &broken)
                .unwrap_err()
                .contains("certificate 3")
        );
        let mut req = rcgen::CertificateSigningRequestParams::from_pem(&csr).unwrap();
        let later = Utc::now() + chrono::Duration::days(3);
        use chrono::Datelike;
        req.params.not_before =
            rcgen::date_time_ymd(later.year(), later.month() as u8, later.day() as u8);
        let key = rcgen::KeyPair::generate().unwrap();
        let p = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        let issuer = rcgen::Issuer::from_params(&p, &key);
        let future = req.signed_by(&issuer).unwrap().pem();
        assert!(
            w.acme
                .install_upload("dns2", &future)
                .unwrap_err()
                .contains("only valid from")
        );
        assert!(w.cert("dns2").is_none());

        w.store
            .update(|s| {
                s.settings.tls_names.shared = vec!["new.example.com".into()];
                Ok(())
            })
            .unwrap();
        let (_, warning) = w.acme.install_upload("dns2", &chain).unwrap();
        assert!(warning.unwrap().contains("new.example.com"));
    }

    #[test]
    fn signing_requests_are_limited() {
        let key = ServiceKey::generate().unwrap();
        let names: Vec<String> = (0..21).map(|i| format!("n{i}.example.com")).collect();
        let csr = key.csr(&names).unwrap();
        assert!(
            crate::certs::parse_csr(&csr)
                .unwrap_err()
                .contains("at most 20")
        );
        assert!(crate::certs::parse_csr(&key.csr(&names[..20]).unwrap()).is_ok());
        let huge = format!("{csr}{}", " ".repeat(17 * 1024));
        assert!(
            crate::certs::parse_csr(&huge)
                .unwrap_err()
                .contains("larger than")
        );
    }

    #[tokio::test]
    async fn migration_from_the_shared_certificate() {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        // Old controller with one cert for all, names in the acme cfg
        let shared = self_signed(&["dns.example.com", "dns01.example.com"]);
        db.set_secret("tls_certificate", Some(&shared)).unwrap();
        let (mut info, _) = crate::certs::parse(&shared, "acme").unwrap();
        info.source = "acme".into();
        store
            .update(|s| {
                s.settings.tls_certificate = Some(info.clone());
                Ok(())
            })
            .unwrap();
        db.set_secret(
            SECRET,
            Some(&json!({
                "enabled": true,
                "domains": ["dns.example.com", "dns01.example.com"],
                "cloudflare_token": "t",
                "account": { "id": "acct" },
                "account_directory": LetsEncrypt::Production.url(),
            })),
        )
        .unwrap();
        let certs = Certs::load(db.clone(), store.clone()).unwrap();
        let members = Membership::open(db.clone(), None, "dns1").unwrap();
        members.enroll("dns2", "ab", "test").unwrap();
        let registry = Registry::new();
        let ca = Arc::new(FakeCa::default());
        let acme = Acme::new(
            db.clone(),
            certs.clone(),
            members,
            registry.clone(),
            "dns1",
            Box::new(ca.clone()),
        );
        assert_eq!(
            store.get().settings.tls_names.shared,
            vec!["dns.example.com", "dns01.example.com"]
        );
        let cfg = acme.config();
        assert!(cfg.domains.is_empty());
        assert!(cfg.enabled);
        assert!(cfg.account.is_some());
        assert!(cfg.short_lived);

        let (_, fallback) = crate::certs::parse(&self_signed(&["host.lan"]), "").unwrap();
        let ctl = HostTls::new(
            "dns1",
            ServiceKey::generate().unwrap(),
            Dot::new(fallback.clone()),
            certs.legacy_bundle(),
            None,
        );
        let node = HostTls::new(
            "dns2",
            ServiceKey::generate().unwrap(),
            Dot::new(fallback),
            Some(shared.clone()),
            None,
        );
        let report = |h: &HostTls, name: &str| {
            h.apply(&store.get());
            if let Some(c) = h.csr() {
                certs.set_csr(name, &c).unwrap();
            }
            let mut n = crate::cluster::NodeStatus::offline(name);
            n.last_seen = Utc::now();
            n.dot = Some(h.dot.status());
            registry.update(n);
        };
        report(&ctl, "dns1");
        report(&node, "dns2");
        assert_eq!(ctl.dot.fingerprint(), Some(info.fingerprint.clone()));
        assert_eq!(node.dot.fingerprint(), Some(info.fingerprint.clone()));

        ca.fail_for.lock().push("dns01.example.com".into());
        acme.tick().await;
        report(&ctl, "dns1");
        report(&node, "dns2");
        acme.tick().await;
        assert!(store.get().settings.tls_certificate.is_some());
        assert_eq!(node.dot.fingerprint(), Some(info.fingerprint.clone()));

        ca.fail_for.lock().clear();
        acme.renew_now(None).unwrap();
        acme.tick().await;
        assert!(store.get().settings.tls_certificate.is_some());
        report(&ctl, "dns1");
        report(&node, "dns2");
        acme.tick().await;
        assert!(store.get().settings.tls_certificate.is_none());
        assert!(certs.legacy_bundle().is_none());
        assert_ne!(node.dot.fingerprint(), Some(info.fingerprint.clone()));
        assert!(node.dot.fingerprint().is_some());
        acme.tick().await;
        assert_eq!(
            *ca.revoked.lock(),
            vec![(info.fingerprint.clone(), "superseded".to_string())]
        );
    }

    #[test]
    fn token_is_required_and_kept() {
        let w = World::new();
        for t in [None, Some(""), Some("   ")] {
            assert!(
                w.acme
                    .configure(update(t))
                    .unwrap_err()
                    .contains("token is required")
            );
        }
        w.acme.configure(update(Some(" first "))).unwrap();
        assert_eq!(w.acme.config().cloudflare_token, "first");
        for t in [None, Some(""), Some("  ")] {
            w.acme.configure(update(t)).unwrap();
            assert_eq!(w.acme.config().cloudflare_token, "first");
        }
        let p = w.acme.public();
        assert_eq!(p["token_set"], true);
        assert!(!p.to_string().contains("first"));
    }

    #[test]
    fn names_are_required() {
        let w = World::new();
        w.store
            .update(|s| {
                s.settings.tls_names = Default::default();
                Ok(())
            })
            .unwrap();
        assert!(
            w.acme
                .configure(update(Some("t")))
                .unwrap_err()
                .contains("names")
        );
    }

    #[test]
    fn email_is_checked_and_resets_the_account() {
        let w = World::new();
        let a = &w.acme;
        let mut u = update(Some("t"));
        u.email = "not-an-email".into();
        assert!(a.configure(u).unwrap_err().contains("not an email address"));

        let mut u = update(Some("t"));
        u.email = " admin@example.com ".into();
        u.staging = true;
        a.configure(u).unwrap();
        let mut c = a.config();
        assert_eq!(c.email, "admin@example.com");
        assert!(c.staging);

        c.account = Some(json!({ "id": "acct" }));
        a.save(&c).unwrap();
        let mut same = update(None);
        same.email = "admin@example.com".into();
        a.configure(same).unwrap();
        assert!(a.config().account.is_some());
        let mut other = update(None);
        other.email = "ops@example.com".into();
        a.configure(other).unwrap();
        assert!(a.config().account.is_none());
    }

    #[test]
    fn new_account_keeps_changes_made_meanwhile() {
        let w = World::new();
        let a = &w.acme;
        a.configure(update(Some("first"))).unwrap();
        let snapshot = a.config();
        a.configure(update(Some("second"))).unwrap();
        a.disable().unwrap();
        a.save_account(&snapshot, json!({ "id": "acct" }), "https://acme")
            .unwrap();
        let c = a.config();
        assert_eq!(c.cloudflare_token, "second");
        assert!(!c.enabled);
        assert_eq!(c.account, Some(json!({ "id": "acct" })));
    }

    #[test]
    fn disable_and_renew_now() {
        let w = World::new();
        assert!(w.acme.renew_now(None).is_err());
        w.configure();
        w.acme.renew_now(None).unwrap();
        w.acme.disable().unwrap();
        assert!(!w.acme.config().enabled);
        assert_eq!(w.acme.config().cloudflare_token, "t");
        assert!(w.acme.renew_now(None).is_err());
    }

    #[test]
    fn only_the_matching_response_counts() {
        let q = Query::query(
            Name::from_ascii("_acme-challenge.example.com").unwrap(),
            RecordType::TXT,
        );
        let resp = |id: u16, ty: MessageType, q: Query| {
            let mut m = Message::new(id, ty, OpCode::Query);
            m.add_query(q);
            m
        };
        assert!(answers(&resp(7, MessageType::Response, q.clone()), 7, &q));
        assert!(!answers(&resp(8, MessageType::Response, q.clone()), 7, &q));
        assert!(!answers(&resp(7, MessageType::Query, q.clone()), 7, &q));
        let other = Query::query(Name::from_ascii("example.com").unwrap(), RecordType::TXT);
        assert!(!answers(&resp(7, MessageType::Response, other), 7, &q));
        let a = Query::query(q.name().clone(), RecordType::A);
        assert!(!answers(&resp(7, MessageType::Response, a), 7, &q));
    }
}
