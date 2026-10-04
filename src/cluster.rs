//! nodes long-poll the controller for config and push reports every 5s, auth is mTLS with host certs

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::Extension;
use axum::extract::{Query, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::blocking::ListStatus;
use crate::db::Db;
use crate::dns::Engine;
use crate::dns::upstream::ClientStatus;
use crate::model::State;
use crate::store::Store;
use crate::telemetry::{Bucket, Entry};
use crate::tls::{Identity, PeerCert};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NodeStatus {
    pub name: String,
    pub role: String,
    #[serde(default)]
    pub address: String,
    pub software_version: String,
    pub config_version: u64,
    pub started_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub last_seen: DateTime<Utc>,
    pub total_queries: u64,
    pub qps: f64,
    pub cache_entries: usize,
    pub blocklists: Vec<ListStatus>,
    pub upstreams: Vec<ClientStatus>,
    #[serde(default)]
    pub sync_error: Option<String>,
    // None from nodes older than the updater
    #[serde(default)]
    pub update: Option<crate::update::Status>,
    #[serde(default)]
    pub dns: Option<crate::dns::ServingStatus>,
    #[serde(default)]
    pub dot: Option<crate::certs::DotStatus>,
    #[serde(default)]
    pub system: Option<crate::system::SystemInfo>,
    // CSR PEM, None without names or from older nodes
    #[serde(default)]
    pub csr: Option<String>,
}

impl NodeStatus {
    pub fn offline(name: &str) -> NodeStatus {
        NodeStatus {
            name: name.into(),
            role: "node".into(),
            address: String::new(),
            software_version: String::new(),
            config_version: 0,
            started_at: DateTime::<Utc>::default(),
            last_seen: DateTime::<Utc>::default(),
            total_queries: 0,
            qps: 0.0,
            cache_entries: 0,
            blocklists: Vec::new(),
            upstreams: Vec::new(),
            sync_error: None,
            update: None,
            dns: None,
            dot: None,
            system: None,
            csr: None,
        }
    }
}

// older nodes ignore this
#[derive(Default, Serialize, Deserialize)]
pub struct ReportReply {
    #[serde(default)]
    pub update: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Report {
    pub node: NodeStatus,
    pub logs: Vec<Entry>,
    pub buckets: Vec<Bucket>,
}

// qps = diff between two calls
pub struct LocalStatus {
    pub name: String,
    pub role: String,
    pub started_at: DateTime<Utc>,
    last: Mutex<(u64, std::time::Instant)>,
    pub sync_error: Mutex<Option<String>>,
    pub updater: Arc<crate::update::Updater>,
    pub tls: Arc<crate::certs::HostTls>,
    pub dns: Arc<crate::dns::Serving>,
    host: crate::system::Host,
}

impl LocalStatus {
    pub fn new(
        name: &str,
        role: &str,
        updater: Arc<crate::update::Updater>,
        tls: Arc<crate::certs::HostTls>,
        dns: Arc<crate::dns::Serving>,
    ) -> Arc<LocalStatus> {
        let host = crate::system::Host::read(crate::system::install_type(updater.status().method));
        Arc::new(LocalStatus {
            name: name.into(),
            role: role.into(),
            updater,
            tls,
            dns,
            host,
            started_at: Utc::now(),
            last: Mutex::new((0, std::time::Instant::now())),
            sync_error: Mutex::new(None),
        })
    }

    pub fn snapshot(&self, engine: &Engine) -> NodeStatus {
        let total = engine
            .telemetry
            .total
            .load(std::sync::atomic::Ordering::Relaxed);
        let qps = {
            let mut l = self.last.lock();
            let secs = l.1.elapsed().as_secs_f64();
            let qps = if secs > 0.5 {
                (total - l.0) as f64 / secs
            } else {
                0.0
            };
            *l = (total, std::time::Instant::now());
            qps
        };
        let blocklists = engine.blocker.status();
        engine
            .telemetry
            .metrics
            .blocklist_rules
            .set(blocklists.iter().map(|b| b.rules as i64).sum());
        engine
            .telemetry
            .metrics
            .cache_entries
            .set(engine.cache_len() as i64);
        NodeStatus {
            name: self.name.clone(),
            role: self.role.clone(),
            address: String::new(),
            software_version: env!("CARGO_PKG_VERSION").into(),
            config_version: engine.version(),
            started_at: self.started_at,
            last_seen: Utc::now(),
            total_queries: total,
            qps: (qps * 10.0).round() / 10.0,
            cache_entries: engine.cache_len(),
            blocklists,
            upstreams: engine.upstream_status(),
            sync_error: self.sync_error.lock().clone(),
            update: Some(self.updater.status()),
            dns: Some(self.dns.status()),
            dot: Some(self.tls.dot.status()),
            system: Some(self.host.info()),
            csr: self.tls.csr(),
        }
    }
}

// controller side

pub struct Registry {
    nodes: Mutex<HashMap<String, NodeStatus>>,
    updates: Mutex<HashMap<String, String>>,
}

impl Registry {
    pub fn new() -> Arc<Registry> {
        Arc::new(Registry {
            nodes: Mutex::new(HashMap::new()),
            updates: Mutex::new(HashMap::new()),
        })
    }

    pub fn get(&self, name: &str) -> Option<NodeStatus> {
        self.nodes.lock().get(name).cloned()
    }

    pub fn request_update(&self, name: &str, version: &str) {
        self.updates.lock().insert(name.into(), version.into());
    }

    pub fn update(&self, n: NodeStatus) {
        self.nodes.lock().insert(n.name.clone(), n);
    }

    pub fn list(&self) -> Vec<NodeStatus> {
        let mut v: Vec<NodeStatus> = self.nodes.lock().values().cloned().collect();
        v.sort_by(|a, b| (a.role != "controller", &a.name).cmp(&(b.role != "controller", &b.name)));
        v
    }

    pub fn remove(&self, name: &str) -> bool {
        self.updates.lock().remove(name);
        self.nodes.lock().remove(name).is_some()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Member {
    pub name: String,
    pub fingerprint: String,
    pub enrolled_at: DateTime<Utc>,
    pub enrolled_by: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JoinStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Clone, Debug, Serialize)]
pub struct JoinRequest {
    pub id: String,
    pub name: String,
    pub fingerprint: String,
    pub code: String,
    pub address: String,
    pub requested_at: DateTime<Utc>,
    pub status: JoinStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaces: Option<String>,
}

const REQUEST_TTL_SECS: i64 = 3600;
const MAX_REQUESTS: usize = 50;

// join requests are memory only
pub struct Membership {
    db: Arc<Db>,
    members: Mutex<Vec<Member>>,
    requests: Mutex<Vec<JoinRequest>>,
    join_token: Option<String>,
    controller: String,
}

impl Membership {
    pub fn open(
        db: Arc<Db>,
        join_token: Option<String>,
        controller: &str,
    ) -> anyhow::Result<Arc<Membership>> {
        let members = db.read(|c| {
            let mut stmt = c.prepare(
                "SELECT name, fingerprint, enrolled_at, enrolled_by FROM members ORDER BY enrolled_at",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(Member {
                    name: r.get(0)?,
                    fingerprint: r.get(1)?,
                    enrolled_at: r.get(2)?,
                    enrolled_by: r.get(3)?,
                })
            })?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })?;
        Ok(Arc::new(Membership {
            db,
            members: Mutex::new(members),
            requests: Mutex::new(Vec::new()),
            join_token,
            controller: controller.into(),
        }))
    }

    // node with the controller's name would get the controller's cert, and lose it again on remove
    pub fn check_name(&self, name: &str) -> Result<(), String> {
        if name.eq_ignore_ascii_case(&self.controller) {
            return Err(format!(
                "\"{name}\" is the controller's name, give the node another one (WARREN_NODE_NAME)"
            ));
        }
        Ok(())
    }

    pub fn member(&self, fingerprint: &str) -> Option<Member> {
        self.members
            .lock()
            .iter()
            .find(|m| m.fingerprint == fingerprint)
            .cloned()
    }

    pub fn members(&self) -> Vec<Member> {
        self.members.lock().clone()
    }

    pub fn token_ok(&self, token: &str) -> bool {
        self.join_token
            .as_deref()
            .is_some_and(|t| crate::auth::constant_eq(t.as_bytes(), token.trim().as_bytes()))
    }

    pub fn request(&self, name: &str, fingerprint: &str, address: &str) -> (JoinRequest, bool) {
        let mut reqs = self.requests.lock();
        let cutoff = Utc::now() - chrono::Duration::seconds(REQUEST_TTL_SECS);
        reqs.retain(|r| r.requested_at > cutoff);
        if let Some(r) = reqs.iter_mut().find(|r| r.fingerprint == fingerprint) {
            if r.status == JoinStatus::Pending {
                r.name = name.into();
                r.address = address.into();
            }
            return (r.clone(), false);
        }
        if reqs.len() >= MAX_REQUESTS {
            reqs.remove(0);
        }
        let r = JoinRequest {
            id: crate::auth::random_token(9),
            name: name.into(),
            fingerprint: fingerprint.into(),
            code: crate::tls::short_code(fingerprint),
            address: address.into(),
            requested_at: Utc::now(),
            status: JoinStatus::Pending,
            replaces: None,
        };
        reqs.push(r.clone());
        (r, true)
    }

    pub fn request_by_fingerprint(&self, fingerprint: &str) -> Option<JoinRequest> {
        self.requests
            .lock()
            .iter()
            .find(|r| r.fingerprint == fingerprint)
            .cloned()
    }

    pub fn get_request(&self, id: &str) -> Option<JoinRequest> {
        let cutoff = Utc::now() - chrono::Duration::seconds(REQUEST_TTL_SECS);
        let r = self
            .requests
            .lock()
            .iter()
            .find(|r| r.id == id && r.requested_at > cutoff)
            .cloned();
        r.map(|r| self.with_replaces(r))
    }

    pub fn pending(&self) -> Vec<JoinRequest> {
        let cutoff = Utc::now() - chrono::Duration::seconds(REQUEST_TTL_SECS);
        let reqs: Vec<JoinRequest> = self
            .requests
            .lock()
            .iter()
            .filter(|r| r.status == JoinStatus::Pending && r.requested_at > cutoff)
            .cloned()
            .collect();
        reqs.into_iter().map(|r| self.with_replaces(r)).collect()
    }

    fn with_replaces(&self, mut r: JoinRequest) -> JoinRequest {
        if r.status == JoinStatus::Pending {
            r.replaces = self.taken(&r.name, &r.fingerprint);
        }
        r
    }

    pub fn taken(&self, name: &str, fingerprint: &str) -> Option<String> {
        self.members
            .lock()
            .iter()
            .find(|m| m.name == name && m.fingerprint != fingerprint)
            .map(|m| m.name.clone())
    }

    pub fn decide(
        &self,
        id: &str,
        approve: bool,
        by: &str,
    ) -> Result<(JoinRequest, Vec<Member>), String> {
        let r = {
            let mut reqs = self.requests.lock();
            let r = reqs
                .iter_mut()
                .find(|r| r.id == id)
                .ok_or("this join request does not exist or has expired")?;
            if r.status != JoinStatus::Pending {
                return Err(format!(
                    "this request was already {}",
                    if r.status == JoinStatus::Approved {
                        "approved"
                    } else {
                        "rejected"
                    }
                ));
            }
            if approve {
                self.check_name(&r.name)?;
            }
            r.status = if approve {
                JoinStatus::Approved
            } else {
                JoinStatus::Rejected
            };
            r.clone()
        };
        let replaced = if approve {
            self.enroll(&r.name, &r.fingerprint, by)
                .map_err(|e| e.to_string())?
        } else {
            Vec::new()
        };
        Ok((r, replaced))
    }

    // same name = reinstalled host, replaces the old member
    pub fn enroll(&self, name: &str, fingerprint: &str, by: &str) -> anyhow::Result<Vec<Member>> {
        self.check_name(name).map_err(anyhow::Error::msg)?;
        let mut m = self.members.lock();
        let replaced: Vec<Member> = m
            .iter()
            .filter(|x| (x.fingerprint == fingerprint) != (x.name == name))
            .cloned()
            .collect();
        let member = Member {
            name: name.into(),
            fingerprint: fingerprint.into(),
            enrolled_at: Utc::now(),
            enrolled_by: by.into(),
        };
        self.db.write(|tx| {
            tx.execute(
                "DELETE FROM members WHERE fingerprint = ?1 OR name = ?2",
                (fingerprint, name),
            )?;
            tx.execute(
                "INSERT INTO members (name, fingerprint, enrolled_at, enrolled_by) VALUES (?1, ?2, ?3, ?4)",
                (&member.name, &member.fingerprint, member.enrolled_at, &member.enrolled_by),
            )?;
            Ok(())
        })
        .map_err(|e| {
            tracing::error!("saving the node {name}: {e:#}");
            anyhow::anyhow!("saving the node failed, see the server log")
        })?;
        m.retain(|x| x.fingerprint != fingerprint && x.name != name);
        m.push(member);
        Ok(replaced)
    }

    pub fn revoke(&self, name: &str) -> anyhow::Result<bool> {
        let mut m = self.members.lock();
        if !m.iter().any(|x| x.name == name) {
            return Ok(false);
        }
        self.db.write(|tx| {
            tx.execute("DELETE FROM members WHERE name = ?1", [name])?;
            Ok(())
        })?;
        let gone: Vec<String> = m
            .iter()
            .filter(|x| x.name == name)
            .map(|x| x.fingerprint.clone())
            .collect();
        self.requests
            .lock()
            .retain(|r| !gone.contains(&r.fingerprint));
        m.retain(|x| x.name != name);
        Ok(true)
    }
}

#[derive(Clone)]
pub struct ControllerCtx {
    pub store: Arc<Store>,
    pub engine: Arc<Engine>,
    pub registry: Arc<Registry>,
    pub members: Arc<Membership>,
    pub name: String,
    pub certs: Arc<crate::certs::Certs>,
}

pub fn controller_routes(ctx: ControllerCtx) -> Router {
    Router::new()
        .route("/cluster/v1/join", post(join).get(join_status))
        .route("/cluster/v1/state", get(state_poll))
        .route("/cluster/v1/report", post(report))
        .with_state(ctx)
}

#[derive(Serialize, Deserialize)]
pub struct JoinReq {
    pub name: String,
    #[serde(default)]
    pub token: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct JoinResp {
    pub status: JoinStatus,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub controller: String,
}

pub fn valid_node_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty()
        || n.len() > 63
        || !n
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    {
        return Err("use 1-63 letters, digits, dots, dashes or underscores for the name".into());
    }
    Ok(n.to_string())
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        "this host is not a member of the cluster",
    )
        .into_response()
}

async fn join(
    AxState(ctx): AxState<ControllerCtx>,
    Extension(peer): Extension<PeerCert>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Json(req): Json<JoinReq>,
) -> Response {
    let Some(fp) = peer.0 else {
        return (StatusCode::UNAUTHORIZED, "a client certificate is required").into_response();
    };
    let name = match valid_node_name(&req.name) {
        Ok(n) => n,
        Err(e) => return (StatusCode::BAD_REQUEST, e).into_response(),
    };
    let controller = ctx.name.clone();
    if let Err(e) = ctx.members.check_name(&name) {
        tracing::warn!("a node at {} tried to join: {e}", addr.ip());
        return (StatusCode::CONFLICT, e).into_response();
    }
    if ctx.members.member(&fp).is_some() {
        return Json(JoinResp {
            status: JoinStatus::Approved,
            id: String::new(),
            controller,
        })
        .into_response();
    }
    let taken = ctx.members.taken(&name, &fp);
    if let Some(t) = &taken
        && req.token.is_some()
    {
        // Join token alone doesn't replace a node, needs an admin
        tracing::warn!(
            "a node at {} wants to join as \"{t}\", which is taken by another node; approve it on the Nodes page to replace that one",
            addr.ip()
        );
    }
    if taken.is_none()
        && req
            .token
            .as_deref()
            .is_some_and(|t| ctx.members.token_ok(t))
    {
        return match ctx.members.enroll(&name, &fp, "join token") {
            Ok(_) => {
                tracing::info!(
                    "node \"{name}\" at {} joined with the join token",
                    addr.ip()
                );
                Json(JoinResp {
                    status: JoinStatus::Approved,
                    id: String::new(),
                    controller,
                })
                .into_response()
            }
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
    }
    let (r, new) = ctx.members.request(&name, &fp, &addr.ip().to_string());
    if new {
        tracing::info!(
            "node \"{name}\" at {} asks to join (code {}); approve it on the Nodes page",
            addr.ip(),
            r.code
        );
    }
    Json(JoinResp {
        status: r.status,
        id: r.id,
        controller,
    })
    .into_response()
}

async fn join_status(
    AxState(ctx): AxState<ControllerCtx>,
    Extension(peer): Extension<PeerCert>,
) -> Response {
    let Some(fp) = peer.0 else {
        return unauthorized();
    };
    let controller = ctx.name.clone();
    if ctx.members.member(&fp).is_some() {
        return Json(JoinResp {
            status: JoinStatus::Approved,
            id: String::new(),
            controller,
        })
        .into_response();
    }
    match ctx.members.request_by_fingerprint(&fp) {
        Some(r) => Json(JoinResp {
            status: r.status,
            id: r.id,
            controller,
        })
        .into_response(),
        None => (StatusCode::NOT_FOUND, "no join request from this host").into_response(),
    }
}

fn member(ctx: &ControllerCtx, peer: &PeerCert) -> Option<Member> {
    peer.0.as_deref().and_then(|fp| ctx.members.member(fp))
}

#[derive(Deserialize)]
struct After {
    after: Option<u64>,
}

async fn state_poll(
    AxState(ctx): AxState<ControllerCtx>,
    Extension(peer): Extension<PeerCert>,
    Query(q): Query<After>,
) -> Response {
    if member(&ctx, &peer).is_none() {
        return unauthorized();
    }
    let after = q.after.unwrap_or(0);
    let mut rx = ctx.store.subscribe();
    let wait = async {
        loop {
            let s = rx.borrow_and_update().clone();
            if s.version != after {
                return s;
            }
            if rx.changed().await.is_err() {
                return s;
            }
        }
    };
    match tokio::time::timeout(Duration::from_secs(25), wait).await {
        Ok(s) => Json(&*s).into_response(),
        Err(_) => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn report(
    AxState(ctx): AxState<ControllerCtx>,
    Extension(peer): Extension<PeerCert>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    Json(mut r): Json<Report>,
) -> Response {
    let Some(m) = member(&ctx, &peer) else {
        return unauthorized();
    };
    if let Err(e) = ctx.members.check_name(&m.name) {
        tracing::warn!("ignoring the report of a node: {e}; remove it on the Nodes page");
        return (StatusCode::CONFLICT, e).into_response();
    }
    // Name from admission, not whatever the node says
    r.node.name = m.name;
    r.node.address = addr.ip().to_string();
    r.node.last_seen = Utc::now();
    r.node.role = "node".into();
    for e in r.logs.iter_mut() {
        e.node = r.node.name.clone();
    }
    if let Some(csr) = &r.node.csr
        && let Err(e) = ctx.certs.set_csr(&r.node.name, csr)
    {
        tracing::warn!("signing request from {}: {e}", r.node.name);
    }
    ctx.engine.telemetry.ingest(r.logs, r.buckets);
    let update = ctx.registry.updates.lock().remove(&r.node.name);
    ctx.registry.update(r.node);
    match update {
        Some(v) => Json(ReportReply { update: Some(v) }).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

pub async fn controller_self_report(
    local: Arc<LocalStatus>,
    engine: Arc<Engine>,
    registry: Arc<Registry>,
    certs: Arc<crate::certs::Certs>,
    address: String,
) {
    loop {
        let mut s = local.snapshot(&engine);
        s.address = address.clone();
        if let Some(csr) = &s.csr
            && let Err(e) = certs.set_csr(&s.name, csr)
        {
            tracing::warn!("this host's signing request: {e}");
        }
        registry.update(s);
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

// node side

pub struct NodeClient {
    pub controller: String,
    name: String,
    code: String,
    join_token: Option<String>,
    http: reqwest::Client,
}

enum Sync {
    Ok,
    Retry(String),
    Waiting(String),
}

impl NodeClient {
    pub fn new(
        controller: &str,
        name: &str,
        join_token: Option<String>,
        identity: &Identity,
        verifier: Arc<crate::tls::PinVerifier>,
    ) -> anyhow::Result<NodeClient> {
        Ok(NodeClient {
            controller: controller.trim_end_matches('/').to_string(),
            name: name.into(),
            code: identity.code(),
            join_token,
            http: crate::tls::cluster_client(identity, verifier)?,
        })
    }

    pub async fn join(&self) -> anyhow::Result<JoinResp> {
        let r = self
            .http
            .post(format!("{}/cluster/v1/join", self.controller))
            .timeout(Duration::from_secs(15))
            .json(&JoinReq {
                name: self.name.clone(),
                token: self.join_token.clone(),
            })
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("cannot reach the controller: {}", error_chain(&e)))?;
        if !r.status().is_success() {
            let status = r.status();
            anyhow::bail!(
                "the controller answered {status}: {}",
                r.text().await.unwrap_or_default()
            );
        }
        Ok(r.json().await?)
    }

    pub async fn join_status(&self) -> anyhow::Result<Option<JoinResp>> {
        let r = self
            .http
            .get(format!("{}/cluster/v1/join", self.controller))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("cannot reach the controller: {}", error_chain(&e)))?;
        match r.status() {
            reqwest::StatusCode::NOT_FOUND => Ok(None),
            s if s.is_success() => Ok(Some(r.json().await?)),
            s => anyhow::bail!("the controller answered {s}"),
        }
    }

    async fn sync_once(&self, store: &Store, synced: bool) -> Sync {
        let version = if synced { store.get().version } else { 0 };
        let res = self
            .http
            .get(format!(
                "{}/cluster/v1/state?after={version}",
                self.controller
            ))
            .timeout(Duration::from_secs(40))
            .send()
            .await;
        match res {
            Ok(r) if r.status() == reqwest::StatusCode::NO_CONTENT => Sync::Ok,
            Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => match self.join().await {
                Ok(j) if j.status == JoinStatus::Approved => {
                    tracing::info!("admitted to the cluster by controller \"{}\"", j.controller);
                    Sync::Retry(String::new())
                }
                Ok(j) if j.status == JoinStatus::Pending => Sync::Waiting(format!(
                    "waiting for approval: open {}/nodes/join/{} and approve code {}",
                    self.controller, j.id, self.code
                )),
                Ok(_) => Sync::Retry("the controller rejected this node".into()),
                Err(e) => Sync::Retry(e.to_string()),
            },
            Ok(r) if r.status().is_success() => match r.json::<State>().await {
                Ok(s) => {
                    let v = s.version;
                    match store.replace(s, true) {
                        Ok(_) => {
                            tracing::info!("received configuration version {v} from controller");
                            Sync::Ok
                        }
                        Err(e) => {
                            Sync::Retry(format!("invalid configuration from controller: {e}"))
                        }
                    }
                }
                Err(e) => Sync::Retry(format!("decoding configuration: {e}")),
            },
            Ok(r) => Sync::Retry(format!("controller answered {}", r.status())),
            Err(e) => Sync::Retry(format!("cannot reach controller: {}", error_chain(&e))),
        }
    }

    pub async fn sync_loop(self: Arc<Self>, store: Arc<Store>, local: Arc<LocalStatus>) {
        let mut backoff = 1u64;
        // full config first, local file can have the same version but different content
        let mut synced = false;
        loop {
            match self.sync_once(&store, synced).await {
                Sync::Ok => {
                    synced = true;
                    if local.sync_error.lock().take().is_some() {
                        tracing::info!("connected to controller {}", self.controller);
                    }
                    backoff = 1;
                }
                Sync::Retry(e) if e.is_empty() => {}
                Sync::Waiting(e) => {
                    if local.sync_error.lock().as_deref() != Some(e.as_str()) {
                        tracing::warn!("{e}");
                    }
                    *local.sync_error.lock() = Some(e);
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
                Sync::Retry(e) => {
                    if local.sync_error.lock().as_deref() != Some(e.as_str()) {
                        tracing::warn!("{e} (serving DNS from the last known configuration)");
                    }
                    *local.sync_error.lock() = Some(e);
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    backoff = (backoff * 2).min(30);
                }
            }
        }
    }

    pub async fn report_loop(self: Arc<Self>, engine: Arc<Engine>, local: Arc<LocalStatus>) {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let (logs, buckets) = engine.telemetry.drain_outbox();
            let report = Report {
                node: local.snapshot(&engine),
                logs,
                buckets,
            };
            let res = self
                .http
                .post(format!("{}/cluster/v1/report", self.controller))
                .timeout(Duration::from_secs(15))
                .json(&report)
                .send()
                .await;
            match res {
                Ok(r) if r.status().is_success() => {
                    if r.status() == reqwest::StatusCode::OK
                        && let Ok(ReportReply { update: Some(v) }) = r.json::<ReportReply>().await
                    {
                        tracing::info!("controller asks to update to {v}");
                        if let Err(e) = local.updater.start(&v) {
                            tracing::warn!("can't update to {v}: {e}");
                        }
                    }
                }
                _ => engine.telemetry.requeue(report.logs, report.buckets),
            }
        }
    }
}

fn error_chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        s.push_str(": ");
        s.push_str(&c.to_string());
        cur = c.source();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_from_older_nodes_have_no_system_info() {
        let mut v = serde_json::to_value(NodeStatus::offline("dns2")).unwrap();
        v.as_object_mut().unwrap().remove("system");
        let n: NodeStatus = serde_json::from_value(v).unwrap();
        assert!(n.system.is_none());
    }

    #[test]
    fn no_node_gets_the_controllers_name() {
        let m = Membership::open(Db::memory(), Some("tok".into()), "dns1").unwrap();
        for n in ["dns1", "DNS1"] {
            assert!(m.check_name(n).unwrap_err().contains("controller's name"));
            assert!(m.enroll(n, "aa", "test").is_err());
        }
        let (r, _) = m.request("dns1", "aa", "10.0.0.2");
        assert!(m.decide(&r.id, true, "admin").is_err());
        assert!(m.members().is_empty());
        assert_eq!(m.pending().len(), 1);
        m.decide(&r.id, false, "admin").unwrap();
        m.enroll("dns2", "bb", "test").unwrap();
        assert_eq!(m.members().len(), 1);
    }

    #[test]
    fn taking_a_members_name_needs_approval() {
        let m = Membership::open(Db::memory(), Some("tok".into()), "dns1").unwrap();
        assert!(m.enroll("dns2", "bb", "token").unwrap().is_empty());
        assert!(m.enroll("dns2", "bb", "token").unwrap().is_empty());
        assert_eq!(m.taken("dns2", "bb"), None);
        assert_eq!(m.taken("dns2", "cc").as_deref(), Some("dns2"));
        assert_eq!(m.taken("dns3", "cc"), None);

        let (r, _) = m.request("dns2", "cc", "10.0.0.3");
        assert_eq!(m.pending()[0].replaces.as_deref(), Some("dns2"));
        assert_eq!(
            m.get_request(&r.id).unwrap().replaces.as_deref(),
            Some("dns2")
        );
        let (_, replaced) = m.decide(&r.id, true, "admin").unwrap();
        assert_eq!(replaced.len(), 1);
        assert_eq!(replaced[0].fingerprint, "bb");
        let members = m.members();
        assert_eq!(members.len(), 1);
        assert_eq!(members[0].fingerprint, "cc");
        assert!(m.get_request(&r.id).unwrap().replaces.is_none());

        let replaced = m.enroll("dns3", "cc", "admin").unwrap();
        assert_eq!(replaced[0].name, "dns2");
        assert_eq!(m.members()[0].name, "dns3");
    }
}
