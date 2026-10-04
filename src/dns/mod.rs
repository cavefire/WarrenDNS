//! ACL -> rate limit -> local zones -> blocking -> forwarders -> cache -> upstreams

pub mod cache;
pub mod transfer;
pub mod upstream;
pub mod zones;

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::Utc;
use hickory_proto::op::{Edns, Message, MessageType, OpCode, Query, ResponseCode};
use hickory_proto::rr::rdata::{A, AAAA};
use hickory_proto::rr::{DNSClass, Name, RData, Record, RecordType};
use ipnet::IpNet;
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};

use crate::blocking::{Blocker, Verdict};
use crate::model::{ClientRule, State, parse_net};
use crate::telemetry::{Entry, Telemetry};
use cache::{Cache, Key};
use upstream::Group;
use zones::{Index, Local};

struct ClientPolicy {
    net: IpNet,
    rule: ClientRule,
    mask: u64,
}

struct Runtime {
    state: Arc<State>,
    index: Index,
    acl: Vec<IpNet>,
    clients: Vec<ClientPolicy>,
    all_lists_mask: u64,
    upstreams: Arc<Group>,
    upstream_key: String,
    forwarders: Vec<(Name, Arc<Group>, String)>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Step {
    pub stage: String,
    pub detail: String,
}

pub struct Engine {
    rt: RwLock<Arc<Runtime>>,
    cache: Cache,
    pub blocker: Arc<Blocker>,
    pub telemetry: Arc<Telemetry>,
    limiter: Mutex<HashMap<IpAddr, (f64, Instant)>>,
    streams: Arc<Streams>,
}

// shared by all stream listeners so idle clients can't eat all the fds
const STREAMS_TOTAL: usize = 256;
const STREAMS_PER_CLIENT: usize = 16;

struct Streams {
    total: usize,
    per_client: usize,
    open: Mutex<(usize, HashMap<IpAddr, usize>)>,
}

struct StreamSlot {
    streams: Arc<Streams>,
    ip: IpAddr,
}

impl Streams {
    fn new(total: usize, per_client: usize) -> Arc<Streams> {
        Arc::new(Streams {
            total,
            per_client,
            open: Mutex::new((0, HashMap::new())),
        })
    }

    fn acquire(self: &Arc<Self>, ip: IpAddr) -> Option<StreamSlot> {
        let mut open = self.open.lock();
        let (all, per) = &mut *open;
        let mine = per.get(&ip).copied().unwrap_or(0);
        if *all >= self.total || mine >= self.per_client {
            return None;
        }
        *all += 1;
        per.insert(ip, mine + 1);
        Some(StreamSlot {
            streams: self.clone(),
            ip,
        })
    }
}

impl Drop for StreamSlot {
    fn drop(&mut self) {
        let mut open = self.streams.open.lock();
        let (all, per) = &mut *open;
        *all -= 1;
        if let Some(n) = per.get_mut(&self.ip) {
            *n -= 1;
            if *n == 0 {
                per.remove(&self.ip);
            }
        }
    }
}

// ACL is written with plain v4
fn canonical(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        v4 => v4,
    }
}

struct Outcome {
    msg: Message,
    status: &'static str,
    reason: String,
    upstream: String,
}

impl Outcome {
    fn new(msg: Message, status: &'static str, reason: impl Into<String>) -> Outcome {
        Outcome {
            msg,
            status,
            reason: reason.into(),
            upstream: String::new(),
        }
    }
}

fn lists_mask(state: &State, ids: &[String]) -> u64 {
    let mut mask = 0u64;
    for (i, b) in state
        .blocklists
        .iter()
        .filter(|b| b.enabled)
        .enumerate()
        .take(64)
    {
        if ids.is_empty() || ids.contains(&b.id) {
            mask |= 1 << i;
        }
    }
    mask
}

impl Engine {
    pub fn new(state: Arc<State>, blocker: Arc<Blocker>, telemetry: Arc<Telemetry>) -> Arc<Engine> {
        let cache = Cache::new(state.settings.cache_size);
        let rt = Engine::compile(state, None);
        Arc::new(Engine {
            rt: RwLock::new(Arc::new(rt)),
            cache,
            blocker,
            telemetry,
            limiter: Mutex::new(HashMap::new()),
            streams: Streams::new(STREAMS_TOTAL, STREAMS_PER_CLIENT),
        })
    }

    fn compile(state: Arc<State>, prev: Option<&Runtime>) -> Runtime {
        let acl = state
            .settings
            .allowed_networks
            .iter()
            .filter_map(|n| parse_net(n).ok())
            .collect();
        let mut clients: Vec<ClientPolicy> = state
            .client_rules
            .iter()
            .filter_map(|c| {
                Some(ClientPolicy {
                    net: parse_net(&c.matches).ok()?,
                    mask: lists_mask(&state, &c.blocklists),
                    rule: c.clone(),
                })
            })
            .collect();
        clients.sort_by_key(|c| std::cmp::Reverse(c.net.prefix_len()));

        // Reuse unchanged clients, keeps health state + open conns
        let upstream_key = serde_json::to_string(&state.upstreams).unwrap_or_default();
        let upstreams = match prev {
            Some(p) if p.upstream_key == upstream_key => p.upstreams.clone(),
            _ => Arc::new(Group::upstreams(&state.upstreams)),
        };
        let mut forwarders: Vec<(Name, Arc<Group>, String)> = state
            .forwarders
            .iter()
            .filter(|f| f.enabled)
            .map(|f| {
                let key = serde_json::to_string(f).unwrap_or_default();
                let group = prev
                    .and_then(|p| p.forwarders.iter().find(|(_, _, k)| *k == key))
                    .map(|(_, g, _)| g.clone())
                    .unwrap_or_else(|| Arc::new(Group::forwarder(f)));
                (zones::fqdn(&f.domain), group, key)
            })
            .collect();
        forwarders.sort_by_key(|f| std::cmp::Reverse(f.0.num_labels()));

        Runtime {
            index: Index::build(&state),
            acl,
            clients,
            all_lists_mask: lists_mask(&state, &[]),
            upstreams,
            upstream_key,
            forwarders,
            state,
        }
    }

    pub fn apply(&self, state: Arc<State>) {
        let prev = self.rt.read().clone();
        let size_changed = prev.state.settings.cache_size != state.settings.cache_size;
        let version = state.version;
        let rt = Engine::compile(state, Some(&prev));
        *self.rt.write() = Arc::new(rt);
        if size_changed {
            self.cache.resize(self.rt.read().state.settings.cache_size);
        }
        self.cache.clear();
        self.telemetry.metrics.config_version.set(version as i64);
        tracing::info!("configuration version {version} active");
    }

    pub async fn follow(self: Arc<Self>, mut rx: tokio::sync::watch::Receiver<Arc<State>>) {
        while rx.changed().await.is_ok() {
            let s = rx.borrow_and_update().clone();
            self.apply(s);
        }
    }

    fn allows(&self, ip: IpAddr) -> bool {
        let ip = canonical(ip);
        self.rt.read().acl.iter().any(|n| n.contains(&ip))
    }

    pub fn version(&self) -> u64 {
        self.rt.read().state.version
    }

    pub fn cache_len(&self) -> usize {
        self.cache.len()
    }

    pub fn upstream_status(&self) -> Vec<upstream::ClientStatus> {
        let rt = self.rt.read().clone();
        let mut v = rt.upstreams.status();
        for (name, g, _) in &rt.forwarders {
            for mut s in g.status() {
                s.name = format!("{} -> {}", name.to_ascii().trim_end_matches('.'), s.name);
                v.push(s);
            }
        }
        v
    }

    fn rate_limited(&self, ip: IpAddr, s: &crate::model::Settings) -> bool {
        if s.rate_limit_qps == 0 || ip.is_loopback() {
            return false;
        }
        let now = Instant::now();
        let mut m = self.limiter.lock();
        if m.len() > 50_000 {
            m.retain(|_, (_, t)| now.duration_since(*t) < Duration::from_secs(60));
        }
        let burst = s.rate_limit_burst.max(s.rate_limit_qps) as f64;
        let (tokens, last) = m.entry(ip).or_insert((burst, now));
        *tokens = (*tokens + now.duration_since(*last).as_secs_f64() * s.rate_limit_qps as f64)
            .min(burst);
        *last = now;
        if *tokens < 1.0 {
            return true;
        }
        *tokens -= 1.0;
        false
    }

    // None = drop
    pub async fn handle(&self, data: &[u8], client: IpAddr, udp: bool) -> Option<Vec<u8>> {
        let start = Instant::now();
        let req = match Message::from_vec(data) {
            Ok(m) => m,
            Err(_) => {
                if data.len() < 12 {
                    return None;
                }
                let id = u16::from_be_bytes([data[0], data[1]]);
                return Message::error_msg(id, OpCode::Query, ResponseCode::FormErr)
                    .to_vec()
                    .ok();
            }
        };
        if req.metadata.message_type != MessageType::Query {
            return None;
        }
        let rt = self.rt.read().clone();
        if self.rate_limited(client, &rt.state.settings) {
            if udp {
                return None;
            }
            return Message::error_msg(
                req.metadata.id,
                req.metadata.op_code,
                ResponseCode::Refused,
            )
            .to_vec()
            .ok();
        }
        let Some(q) = req
            .queries
            .first()
            .cloned()
            .filter(|_| req.queries.len() == 1 && req.metadata.op_code == OpCode::Query)
        else {
            let code = if req.metadata.op_code == OpCode::Query {
                ResponseCode::FormErr
            } else {
                ResponseCode::NotImp
            };
            return Message::error_msg(req.metadata.id, req.metadata.op_code, code)
                .to_vec()
                .ok();
        };
        let do_bit = req.edns.as_ref().is_some_and(|e| e.flags().dnssec_ok);
        let out = self.resolve(&rt, &q, client, do_bit, None).await;

        let mut resp = out.msg;
        resp.metadata.id = req.metadata.id;
        resp.metadata.message_type = MessageType::Response;
        resp.metadata.op_code = OpCode::Query;
        resp.metadata.recursion_desired = req.metadata.recursion_desired;
        resp.metadata.recursion_available = true;
        resp.metadata.checking_disabled = req.metadata.checking_disabled;
        resp.queries = vec![q.clone()];
        if !do_bit {
            // RFC 4035 3.2.1, no DNSSEC records unless DO is set
            let dnssec = |r: &Record| {
                matches!(
                    r.record_type(),
                    RecordType::RRSIG | RecordType::NSEC | RecordType::NSEC3
                ) && r.record_type() != q.query_type
            };
            resp.answers.retain(|r| !dnssec(r));
            resp.authorities.retain(|r| !dnssec(r));
            resp.additionals.retain(|r| !dnssec(r));
            if !req.metadata.authentic_data {
                resp.metadata.authentic_data = false;
            }
        }
        let max = match &req.edns {
            Some(e) => {
                let mut edns = Edns::new();
                edns.set_max_payload(1232);
                edns.set_dnssec_ok(do_bit);
                resp.edns = Some(edns);
                e.max_payload().clamp(512, 1232) as usize
            }
            None => {
                resp.edns = None;
                512
            }
        };

        self.telemetry.record(Entry {
            time: Utc::now(),
            node: self.telemetry.node.clone(),
            client: client.to_string(),
            name: q.name.to_ascii().trim_end_matches('.').to_lowercase(),
            qtype: q.query_type.to_string(),
            status: out.status.into(),
            rcode: resp.metadata.response_code.to_string(),
            answer: summarize(&resp),
            reason: out.reason,
            upstream: out.upstream,
            duration_us: start.elapsed().as_micros() as u64,
        });

        let mut wire = resp.to_vec().ok()?;
        if udp && wire.len() > max {
            let mut t = resp.truncate();
            t.metadata.truncation = true;
            wire = t.to_vec().ok()?;
        }
        Some(wire)
    }

    pub async fn trace(
        &self,
        name: &str,
        qtype: RecordType,
        client: IpAddr,
    ) -> (Vec<Step>, Message, String) {
        let rt = self.rt.read().clone();
        let q = Query::query(zones::fqdn(name), qtype);
        let mut steps = Vec::new();
        let out = self.resolve(&rt, &q, client, false, Some(&mut steps)).await;
        (steps, out.msg, out.status.to_string())
    }

    async fn resolve(
        &self,
        rt: &Runtime,
        q: &Query,
        client: IpAddr,
        do_bit: bool,
        mut trace: Option<&mut Vec<Step>>,
    ) -> Outcome {
        macro_rules! step {
            ($stage:expr, $($arg:tt)*) => {
                if let Some(t) = trace.as_deref_mut() {
                    t.push(Step { stage: $stage.into(), detail: format!($($arg)*) });
                }
            };
        }
        let qname = q.name.to_lowercase();
        let qtype = q.query_type;
        let s = &rt.state.settings;

        let client = canonical(client);
        if q.query_class != DNSClass::IN {
            return Outcome::new(
                rcode_msg(ResponseCode::NotImp),
                "error",
                "class not supported",
            );
        }
        if !rt.acl.iter().any(|n| n.contains(&client)) {
            step!("acl", "{client} is not in an allowed network: REFUSED");
            return Outcome::new(
                rcode_msg(ResponseCode::Refused),
                "refused",
                "client not allowed",
            );
        }
        step!("acl", "{client} is in an allowed network");

        // unless a forwarder for a subdomain covers the name
        let forwarded_below = rt
            .forwarders
            .iter()
            .find(|(d, _, _)| d.zone_of(&qname))
            .zip(rt.index.zone_for(&qname))
            .filter(|((d, _, _), z)| d.num_labels() > z.apex.num_labels())
            .map(|((d, _, _), z)| (d.to_ascii(), z.name.clone()));
        let local = match &forwarded_below {
            Some((domain, zone)) => {
                step!(
                    "local",
                    "zone {zone} skipped, {} has its own forwarder",
                    domain.trim_end_matches('.')
                );
                None
            }
            None => rt.index.lookup(&qname, qtype),
        };
        let mut passed = forwarded_below.is_some();
        let local = match local {
            Some(Local::Pass { zone, forced }) => {
                passed = true;
                if forced {
                    step!(
                        "local",
                        "zone {zone} has an UPSTREAM record for this name, resolving it upstream"
                    );
                } else {
                    step!(
                        "local",
                        "override zone {zone} has no {qtype} record for this name, resolving it normally"
                    );
                }
                None
            }
            l => l,
        };
        if let Some(local) = local {
            let mut msg = rcode_msg(ResponseCode::NoError);
            msg.metadata.authoritative = true;
            match local {
                Local::Answer {
                    zone,
                    records,
                    chase,
                } => {
                    step!(
                        "local",
                        "answered from zone {zone} ({} record(s))",
                        records.len()
                    );
                    msg.answers = records;
                    if let Some(target) = chase {
                        step!(
                            "local",
                            "following the CNAME upstream, resolving {}",
                            target.to_ascii()
                        );
                        let cq = Query::query(target, qtype);
                        let ext =
                            Box::pin(self.recurse(rt, &cq, do_bit, trace.as_deref_mut())).await;
                        msg.metadata.response_code = ext.msg.metadata.response_code;
                        msg.answers.extend(ext.msg.answers);
                    }
                }
                Local::NoData { zone, soa, records } => {
                    step!(
                        "local",
                        "zone {zone}: name exists, no {qtype} record (NODATA)"
                    );
                    msg.answers = records;
                    msg.authorities = vec![soa];
                }
                Local::NxDomain { zone, soa, records } => {
                    step!("local", "zone {zone}: name does not exist (NXDOMAIN)");
                    msg.metadata.response_code = ResponseCode::NXDomain;
                    msg.answers = records;
                    msg.authorities = vec![soa];
                }
                Local::Pass { .. } => unreachable!("handled above"),
            }
            return Outcome::new(msg, "local", "");
        }
        if !passed {
            step!("local", "not in a local zone");
        }

        let (blocking, mask, policy) = self.policy(rt, client);
        step!("policy", "{policy}");
        let matcher = self.blocker.matcher();
        let name_str = qname.to_ascii();
        if blocking {
            match matcher.check(&name_str, mask) {
                Verdict::Blocked(reason) => {
                    step!("blocking", "blocked by {reason}");
                    return Outcome::new(blocked_msg(&qname, qtype, s), "blocked", reason);
                }
                Verdict::Allowed(reason) => step!("blocking", "allowed by {reason}"),
                Verdict::Pass => step!("blocking", "not on any blocklist"),
            }
        }

        let mut out = self.recurse(rt, q, do_bit, trace.as_deref_mut()).await;

        // CNAME cloaking, trackers hiding behind a CNAME on the site's own domain
        if blocking && out.msg.metadata.response_code == ResponseCode::NoError {
            for r in &out.msg.answers {
                if let RData::CNAME(t) = &r.data
                    && let Verdict::Blocked(reason) = matcher.check(&t.0.to_ascii(), mask)
                {
                    step!(
                        "blocking",
                        "CNAME target {} blocked by {reason}",
                        t.0.to_ascii()
                    );
                    out = Outcome::new(
                        blocked_msg(&qname, qtype, s),
                        "blocked",
                        format!("CNAME {}: {reason}", t.0.to_ascii()),
                    );
                    break;
                }
            }
        }
        out
    }

    // (enabled, list mask, reason)
    fn policy(&self, rt: &Runtime, client: IpAddr) -> (bool, u64, String) {
        let s = &rt.state.settings;
        let now = Utc::now();
        if !s.blocking_enabled {
            return (false, 0, "blocking is disabled globally".into());
        }
        if s.blocking_paused_until.is_some_and(|t| t > now) {
            return (false, 0, "blocking is paused globally".into());
        }
        match rt.clients.iter().find(|c| c.net.contains(&client)) {
            Some(c) if !c.rule.blocking_enabled => (
                false,
                0,
                format!(
                    "client rule \"{}\" ({}) disables blocking",
                    c.rule.name, c.net
                ),
            ),
            Some(c) if c.rule.paused_until.is_some_and(|t| t > now) => (
                false,
                0,
                format!("client rule \"{}\" has blocking paused", c.rule.name),
            ),
            Some(c) => (
                true,
                c.mask,
                format!("client rule \"{}\" ({}) applies", c.rule.name, c.net),
            ),
            None => (
                true,
                rt.all_lists_mask,
                "default policy: blocking with all lists".into(),
            ),
        }
    }

    async fn recurse(
        &self,
        rt: &Runtime,
        q: &Query,
        do_bit: bool,
        mut trace: Option<&mut Vec<Step>>,
    ) -> Outcome {
        macro_rules! step {
            ($stage:expr, $($arg:tt)*) => {
                if let Some(t) = trace.as_deref_mut() {
                    t.push(Step { stage: $stage.into(), detail: format!($($arg)*) });
                }
            };
        }
        let s = &rt.state.settings;
        let qname = q.name.to_lowercase();
        let key = Key {
            name: qname.clone(),
            qtype: q.query_type,
        };
        let fwd = rt.forwarders.iter().find(|(d, _, _)| d.zone_of(&qname));

        if let Some(mut msg) = self.cache.get(&key) {
            step!("cache", "answered from cache");
            msg.metadata.authoritative = false;
            return Outcome::new(msg, "cached", "");
        }
        step!("cache", "not cached");

        let mut req = Message::query();
        req.metadata.recursion_desired = true;
        req.add_query(Query::query(qname.clone(), q.query_type));
        let mut edns = Edns::new();
        edns.set_max_payload(1232);
        edns.set_dnssec_ok(s.dnssec || do_bit);
        req.edns = Some(edns);
        let timeout = Duration::from_millis(s.upstream_timeout_ms);

        let (group, status, neg_cap) = match fwd {
            Some((domain, g, _)) => {
                step!(
                    "forwarder",
                    "conditional forwarder for {} ({} server(s))",
                    domain.to_ascii(),
                    g.clients.len()
                );
                (g.clone(), "forwarded", Some(s.forwarder_negative_ttl))
            }
            None => (rt.upstreams.clone(), "upstream", None),
        };
        let start = Instant::now();
        match group.exchange(&req, timeout).await {
            Ok((mut msg, via)) => {
                let secs = start.elapsed().as_secs_f64();
                self.telemetry
                    .metrics
                    .upstream_duration
                    .with_label_values(&[via.name.as_str()])
                    .observe(secs);
                step!(
                    status,
                    "{} answered {} in {:.1} ms",
                    via.name,
                    msg.metadata.response_code,
                    secs * 1000.0
                );
                msg.metadata.authoritative = false;
                if !s.dnssec {
                    msg.metadata.authentic_data = false;
                }
                self.cache.put(key, &msg, neg_cap);
                let mut out = rcode_msg(msg.metadata.response_code);
                out.metadata.authentic_data = msg.metadata.authentic_data;
                out.answers = msg.answers;
                out.authorities = msg.authorities;
                out.additionals = msg.additionals;
                Outcome {
                    upstream: via.name.clone(),
                    ..Outcome::new(out, status, "")
                }
            }
            Err(e) => {
                for c in &group.clients {
                    if !c.is_up() {
                        self.telemetry
                            .metrics
                            .upstream_errors
                            .with_label_values(&[c.name.as_str()])
                            .inc();
                    }
                }
                step!(status, "all servers failed: {e:#}");
                Outcome::new(rcode_msg(ResponseCode::ServFail), "error", format!("{e:#}"))
            }
        }
    }
}

fn rcode_msg(code: ResponseCode) -> Message {
    let mut m = Message::new(0, MessageType::Response, OpCode::Query);
    m.metadata.response_code = code;
    m
}

fn blocked_msg(qname: &Name, qtype: RecordType, s: &crate::model::Settings) -> Message {
    if s.block_mode == "nxdomain" {
        return rcode_msg(ResponseCode::NXDomain);
    }
    let mut m = rcode_msg(ResponseCode::NoError);
    match qtype {
        RecordType::A => m.answers.push(Record::from_rdata(
            qname.clone(),
            s.blocked_ttl,
            RData::A(A(Ipv4Addr::UNSPECIFIED)),
        )),
        RecordType::AAAA => m.answers.push(Record::from_rdata(
            qname.clone(),
            s.blocked_ttl,
            RData::AAAA(AAAA(Ipv6Addr::UNSPECIFIED)),
        )),
        _ => {}
    }
    m
}

pub fn summarize(m: &Message) -> String {
    let parts: Vec<String> = m
        .answers
        .iter()
        .map(|r| match r.record_type() {
            RecordType::A | RecordType::AAAA | RecordType::CNAME | RecordType::PTR => {
                r.data.to_string()
            }
            t => format!("{t} {}", r.data),
        })
        .take(6)
        .collect();
    if parts.is_empty() {
        String::new()
    } else {
        parts.join(", ")
    }
}

#[derive(Default)]
pub struct Serving {
    listening: Mutex<Vec<SocketAddr>>,
    error: Mutex<Option<String>>,
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize)]
pub struct ServingStatus {
    pub listening: Vec<String>,
    pub error: Option<String>,
}

impl Serving {
    pub fn new() -> Arc<Serving> {
        Arc::new(Serving::default())
    }

    pub fn status(&self) -> ServingStatus {
        ServingStatus {
            listening: self
                .listening
                .lock()
                .iter()
                .map(|a| a.to_string())
                .collect(),
            error: self.error.lock().clone(),
        }
    }
}

type Started = Result<Vec<tokio::task::JoinHandle<()>>, String>;

// failed bind gets retried every minute or on next cfg change
async fn switched<F, Fut>(
    what: &'static str,
    addrs: Vec<SocketAddr>,
    store: Arc<crate::store::Store>,
    serving: Arc<Serving>,
    on: impl Fn(&State) -> bool,
    mut start: F,
) where
    F: FnMut(Vec<SocketAddr>) -> Fut,
    Fut: std::future::Future<Output = Started>,
{
    let mut rx = store.subscribe();
    loop {
        if !on(&store.get()) {
            serving.listening.lock().clear();
            *serving.error.lock() = None;
            tracing::info!("{what} off on this host");
            if rx.wait_for(|s| on(s)).await.is_err() {
                return;
            }
            continue;
        }
        let tasks = match start(addrs.clone()).await {
            Ok(t) => t,
            Err(e) => {
                tracing::error!("{what}: {e}");
                *serving.error.lock() = Some(e);
                serving.listening.lock().clear();
                let _ = tokio::time::timeout(Duration::from_secs(60), rx.changed()).await;
                continue;
            }
        };
        *serving.error.lock() = None;
        *serving.listening.lock() = addrs.clone();
        let alive = rx.wait_for(|s| !on(s)).await.is_ok();
        for t in tasks {
            t.abort();
        }
        if !alive {
            return;
        }
    }
}

pub async fn serve(
    engine: Arc<Engine>,
    addrs: Vec<SocketAddr>,
    serving: Arc<Serving>,
    store: Arc<crate::store::Store>,
    host: String,
) {
    let on = move |s: &State| s.settings.listeners_for(&host).dns;
    switched("DNS", addrs, store, serving, on, |addrs| {
        let engine = engine.clone();
        async move {
            // Bind everything first so a failure leaves nothing half open
            let mut bound = Vec::new();
            for addr in addrs {
                let udp = UdpSocket::bind(addr)
                    .await
                    .map_err(|e| format!("binding UDP {addr}: {e}"))?;
                let tcp = TcpListener::bind(addr)
                    .await
                    .map_err(|e| format!("binding TCP {addr}: {e}"))?;
                bound.push((addr, Arc::new(udp), tcp));
            }
            let mut tasks = Vec::new();
            for (addr, udp, tcp) in bound {
                tracing::info!("DNS listening on {addr} (UDP and TCP)");
                let e = engine.clone();
                tasks.push(tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    loop {
                        let Ok((n, peer)) = udp.recv_from(&mut buf).await else {
                            continue;
                        };
                        let data = buf[..n].to_vec();
                        let (e, udp) = (e.clone(), udp.clone());
                        tokio::spawn(async move {
                            if let Some(resp) = e.handle(&data, peer.ip(), true).await {
                                let _ = udp.send_to(&resp, peer).await;
                            }
                        });
                    }
                }));
                let e = engine.clone();
                tasks.push(tokio::spawn(accept_loop(
                    tcp,
                    e.clone(),
                    move |stream, peer| serve_stream(e.clone(), stream, peer),
                )));
            }
            Ok(tasks)
        }
    })
    .await
}

// conns live in the JoinSet, aborting the task closes all of them
async fn accept_loop<F, Fut>(l: TcpListener, e: Arc<Engine>, serve: F)
where
    F: Fn(tokio::net::TcpStream, IpAddr) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let mut conns = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            r = l.accept() => match r {
                Ok((stream, peer)) => {
                    let ip = peer.ip();
                    if !e.allows(ip) {
                        tracing::debug!("closing connection from {ip}: not in an allowed network");
                        continue;
                    }
                    let Some(slot) = e.streams.acquire(canonical(ip)) else {
                        tracing::debug!("closing connection from {ip}: too many open");
                        continue;
                    };
                    let conn = serve(stream, ip);
                    conns.spawn(async move {
                        conn.await;
                        drop(slot);
                    });
                }
                // out of fds etc, don't spin
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            },
            Some(_) = conns.join_next(), if !conns.is_empty() => {}
        }
    }
}

const STREAM_IDLE: Duration = Duration::from_secs(10);
// incl the write, otherwise a client that never reads holds the conn forever
const STREAM_ANSWER: Duration = Duration::from_secs(30);
const STREAM_LIFETIME: Duration = Duration::from_secs(300);

async fn serve_stream<S>(e: Arc<Engine>, stream: S, ip: IpAddr)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let _ = tokio::time::timeout(STREAM_LIFETIME, serve_messages(e, stream, ip)).await;
}

async fn serve_messages<S>(e: Arc<Engine>, mut stream: S, ip: IpAddr)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        let read = async {
            let len = stream.read_u16().await?;
            // don't trust the length prefix
            let mut buf = Vec::with_capacity(usize::from(len).min(512));
            (&mut stream).take(len.into()).read_to_end(&mut buf).await?;
            if buf.len() < usize::from(len) {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            Ok::<_, std::io::Error>(buf)
        };
        let Ok(Ok(buf)) = tokio::time::timeout(STREAM_IDLE, read).await else {
            return;
        };
        let answer = async {
            let resp = e.handle(&buf, ip, false).await?;
            let mut out = (resp.len() as u16).to_be_bytes().to_vec();
            out.extend_from_slice(&resp);
            stream.write_all(&out).await.ok()
        };
        let Ok(Some(())) = tokio::time::timeout(STREAM_ANSWER, answer).await else {
            return;
        };
    }
}

// cert is fetched per connection, new one needs no restart
pub async fn serve_dot(
    engine: Arc<Engine>,
    addrs: Vec<SocketAddr>,
    dot: Arc<crate::certs::Dot>,
    serving: Arc<Serving>,
    store: Arc<crate::store::Store>,
    host: String,
) {
    let mut cfg = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_cert_resolver(dot);
    cfg.alpn_protocols = vec![b"dot".to_vec()];
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
    let on = move |s: &State| s.settings.listeners_for(&host).dot;
    switched("DNS over TLS", addrs, store, serving, on, |addrs| {
        let (engine, acceptor) = (engine.clone(), acceptor.clone());
        async move {
            let mut bound = Vec::new();
            for addr in addrs {
                let l = TcpListener::bind(addr)
                    .await
                    .map_err(|e| format!("binding {addr}: {e}"))?;
                bound.push((addr, l));
            }
            let mut tasks = Vec::new();
            for (addr, l) in bound {
                tracing::info!("DNS over TLS listening on {addr}");
                let (e, acceptor) = (engine.clone(), acceptor.clone());
                tasks.push(tokio::spawn(accept_loop(
                    l,
                    e.clone(),
                    move |stream, peer| {
                        let (e, acceptor) = (e.clone(), acceptor.clone());
                        async move {
                            let tls = tokio::time::timeout(
                                Duration::from_secs(10),
                                acceptor.accept(stream),
                            )
                            .await;
                            if let Ok(Ok(tls)) = tls {
                                serve_stream(e, tls, peer).await;
                            }
                        }
                    },
                )));
            }
            Ok(tasks)
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::model::{Listeners, Record as MRecord, Zone, normalize_record};
    use crate::store::Store;

    fn free_addr() -> SocketAddr {
        loop {
            let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = tcp.local_addr().unwrap();
            if std::net::UdpSocket::bind(addr).is_ok() {
                return addr;
            }
        }
    }

    fn setup() -> (Arc<Store>, Arc<Engine>) {
        let store = Arc::new(Store::open(Db::memory()).unwrap());
        store
            .update(|s| {
                let mut z = Zone::new("home.lan").unwrap();
                let mut r = MRecord {
                    name: "nas".into(),
                    rtype: "A".into(),
                    content: "192.168.1.10".into(),
                    ..Default::default()
                };
                normalize_record(&z, &mut r)?;
                z.records.push(r);
                s.zones.push(z);
                Ok(())
            })
            .unwrap();
        let dir = std::env::temp_dir().join(format!("warren-dns-{}", rand::random::<u64>()));
        let engine = Engine::new(
            store.get(),
            Blocker::new(dir),
            Arc::new(Telemetry::new("dns1", false, 100)),
        );
        (store, engine)
    }

    async fn eventually<F, Fut>(what: &str, mut f: F)
    where
        F: FnMut() -> Fut,
        Fut: std::future::Future<Output = bool>,
    {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !f().await {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn tcp_open(addr: SocketAddr) -> bool {
        tokio::net::TcpStream::connect(addr).await.is_ok()
    }

    fn set_host(store: &Store, host: &str, l: Option<Listeners>) {
        let host = host.to_string();
        store
            .update(|s| {
                match l {
                    Some(l) => s.settings.host_listeners.insert(host, l),
                    None => s.settings.host_listeners.remove(&host),
                };
                Ok(())
            })
            .unwrap();
    }

    async fn udp_query(addr: SocketAddr, name: &str) -> Option<Message> {
        let mut m = Message::new(7, MessageType::Query, OpCode::Query);
        m.add_query(Query::query(Name::from_ascii(name).unwrap(), RecordType::A));
        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        sock.send_to(&m.to_vec().unwrap(), addr).await.unwrap();
        let mut buf = vec![0u8; 4096];
        let n = tokio::time::timeout(Duration::from_millis(500), sock.recv(&mut buf))
            .await
            .ok()?
            .ok()?;
        Message::from_vec(&buf[..n]).ok()
    }

    async fn tcp_query(stream: &mut tokio::net::TcpStream, name: &str) -> Option<Message> {
        let mut m = Message::new(9, MessageType::Query, OpCode::Query);
        m.add_query(Query::query(Name::from_ascii(name).unwrap(), RecordType::A));
        let wire = m.to_vec().unwrap();
        let mut out = (wire.len() as u16).to_be_bytes().to_vec();
        out.extend_from_slice(&wire);
        stream.write_all(&out).await.ok()?;
        let read = async {
            let len = stream.read_u16().await? as usize;
            let mut buf = vec![0u8; len];
            stream.read_exact(&mut buf).await?;
            Ok::<_, std::io::Error>(buf)
        };
        let buf = tokio::time::timeout(Duration::from_millis(500), read)
            .await
            .ok()?
            .ok()?;
        Message::from_vec(&buf).ok()
    }

    async fn closed_by_server(stream: &mut tokio::net::TcpStream) -> bool {
        let mut b = [0u8; 1];
        matches!(
            tokio::time::timeout(Duration::from_secs(2), stream.read(&mut b)).await,
            Ok(Ok(0) | Err(_))
        )
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn turning_dns_off_closes_open_connections() {
        let (store, engine) = setup();
        let addr = free_addr();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            Serving::new(),
            store.clone(),
            "dns1".into(),
        ));
        eventually("DNS to open", || tcp_open(addr)).await;
        let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
        let resp = tcp_query(&mut conn, "nas.home.lan.")
            .await
            .expect("TCP answer");
        assert_eq!(resp.answers.len(), 1);

        let off = Listeners {
            dns: false,
            ..Listeners::default()
        };
        set_host(&store, "dns1", Some(off));
        assert!(closed_by_server(&mut conn).await);
        task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn clients_outside_the_acl_are_closed_at_once() {
        let (store, engine) = setup();
        store
            .update(|s| {
                s.settings.allowed_networks = vec!["10.0.0.0/8".into()];
                Ok(())
            })
            .unwrap();
        engine.apply(store.get());
        let addr = free_addr();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            Serving::new(),
            store.clone(),
            "dns1".into(),
        ));
        eventually("DNS to open", || tcp_open(addr)).await;
        let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(closed_by_server(&mut conn).await);
        let resp = udp_query(addr, "nas.home.lan.").await.expect("UDP answer");
        assert_eq!(resp.metadata.response_code, ResponseCode::Refused);
        task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn connections_per_client_are_limited() {
        let (store, engine) = setup();
        let addr = free_addr();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            Serving::new(),
            store.clone(),
            "dns1".into(),
        ));
        eventually("DNS to open", || tcp_open(addr)).await;
        let mut conns = Vec::new();
        for _ in 0..STREAMS_PER_CLIENT {
            let mut c = tokio::net::TcpStream::connect(addr).await.unwrap();
            assert!(tcp_query(&mut c, "nas.home.lan.").await.is_some());
            conns.push(c);
        }
        let mut over = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(closed_by_server(&mut over).await);

        drop(conns.pop());
        eventually("a free slot", || async {
            let mut c = tokio::net::TcpStream::connect(addr).await.unwrap();
            tcp_query(&mut c, "nas.home.lan.").await.is_some()
        })
        .await;
        task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tcp_message_may_arrive_in_pieces() {
        let (store, engine) = setup();
        let addr = free_addr();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            Serving::new(),
            store.clone(),
            "dns1".into(),
        ));
        eventually("DNS to open", || tcp_open(addr)).await;
        let mut m = Message::new(11, MessageType::Query, OpCode::Query);
        m.add_query(Query::query(
            Name::from_ascii("nas.home.lan.").unwrap(),
            RecordType::A,
        ));
        let wire = m.to_vec().unwrap();
        let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
        conn.write_all(&(wire.len() as u16).to_be_bytes())
            .await
            .unwrap();
        let (a, b) = wire.split_at(wire.len() / 2);
        conn.write_all(a).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        conn.write_all(b).await.unwrap();
        let len = conn.read_u16().await.unwrap() as usize;
        let mut buf = vec![0u8; len];
        conn.read_exact(&mut buf).await.unwrap();
        let resp = Message::from_vec(&buf).unwrap();
        assert_eq!(resp.metadata.id, 11);
        assert_eq!(resp.answers.len(), 1);

        conn.write_all(&100u16.to_be_bytes()).await.unwrap();
        conn.write_all(&wire[..10]).await.unwrap();
        conn.shutdown().await.unwrap();
        assert!(closed_by_server(&mut conn).await);
        task.abort();
    }

    #[test]
    fn stream_slots_are_counted() {
        let streams = Streams::new(3, 2);
        let a: IpAddr = "10.0.0.1".parse().unwrap();
        let b: IpAddr = "10.0.0.2".parse().unwrap();
        let a1 = streams.acquire(a).unwrap();
        let _a2 = streams.acquire(a).unwrap();
        assert!(streams.acquire(a).is_none(), "per client");
        let b1 = streams.acquire(b).unwrap();
        assert!(streams.acquire(b).is_none(), "in total");
        drop(a1);
        let _b2 = streams.acquire(b).unwrap();
        drop(b1);
        assert!(streams.acquire(a).is_some());
        assert_eq!(streams.open.lock().1.len(), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn plain_dns_follows_the_host_setting() {
        let (store, engine) = setup();
        let addr = free_addr();
        let serving = Serving::new();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            serving.clone(),
            store.clone(),
            "dns1".into(),
        ));

        eventually("DNS to open", || tcp_open(addr)).await;
        assert_eq!(serving.status().listening, vec![addr.to_string()]);
        let resp = udp_query(addr, "nas.home.lan.").await.expect("UDP answer");
        assert_eq!(resp.metadata.id, 7);
        assert_eq!(resp.answers.len(), 1);

        let off = Listeners {
            dns: false,
            ..Listeners::default()
        };
        set_host(&store, "dns2", Some(off));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(tcp_open(addr).await);

        set_host(&store, "dns1", Some(off));
        eventually("DNS to close", || async { !tcp_open(addr).await }).await;
        eventually("UDP to be released", || async {
            std::net::UdpSocket::bind(addr).is_ok()
        })
        .await;
        assert!(serving.status().listening.is_empty());
        assert!(serving.status().error.is_none());

        set_host(&store, "dns1", None);
        eventually("DNS to open again", || tcp_open(addr)).await;
        assert!(udp_query(addr, "nas.home.lan.").await.is_some());
        task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn dot_follows_the_default_setting() {
        let (store, engine) = setup();
        let addr = free_addr();
        let b = {
            let key = rcgen::KeyPair::generate().unwrap();
            let cert = rcgen::CertificateParams::new(vec!["dns1.lan".to_string()])
                .unwrap()
                .self_signed(&key)
                .unwrap();
            crate::certs::Bundle {
                cert_pem: cert.pem(),
                key_pem: key.serialize_pem(),
            }
        };
        let (_, key) = crate::certs::parse(&b, "").unwrap();
        let dot = crate::certs::Dot::new(key);
        let serving = dot.serving.clone();
        let task = tokio::spawn(serve_dot(
            engine,
            vec![addr],
            dot,
            serving.clone(),
            store.clone(),
            "dns1".into(),
        ));

        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!tcp_open(addr).await);
        assert!(serving.status().listening.is_empty());

        store
            .update(|s| {
                s.settings.listeners.dot = true;
                Ok(())
            })
            .unwrap();
        eventually("DoT to open", || tcp_open(addr)).await;
        assert_eq!(serving.status().listening, vec![addr.to_string()]);

        // a client in the middle of the handshake
        let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();

        set_host(&store, "dns1", Some(Listeners::default()));
        eventually("DoT to close", || async { !tcp_open(addr).await }).await;
        assert!(closed_by_server(&mut conn).await);
        assert!(serving.status().listening.is_empty());
        task.abort();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_bind_is_reported() {
        let (store, engine) = setup();
        let addr = free_addr();
        // someone else has the TCP port
        let _taken = std::net::TcpListener::bind(addr).unwrap();
        let serving = Serving::new();
        let task = tokio::spawn(serve(
            engine,
            vec![addr],
            serving.clone(),
            store.clone(),
            "dns1".into(),
        ));
        let s = serving.clone();
        eventually("the bind error", move || {
            let s = s.clone();
            async move { s.status().error.is_some() }
        })
        .await;
        assert!(serving.status().listening.is_empty());
        assert!(std::net::UdpSocket::bind(addr).is_ok());
        task.abort();
    }
}
