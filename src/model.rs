//! Pushed to every node, no secrets in here

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::IpAddr;
use std::str::FromStr;

use chrono::{DateTime, Utc};
use hickory_proto::rr::{Name, RData, RecordType};
use ipnet::IpNet;
use serde::{Deserialize, Serialize};

pub type Time = DateTime<Utc>;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct State {
    pub version: u64,
    pub updated_at: Time,
    pub settings: Settings,
    #[serde(default)]
    pub zones: Vec<Zone>,
    #[serde(default)]
    pub forwarders: Vec<Forwarder>,
    #[serde(default)]
    pub upstreams: Vec<Upstream>,
    #[serde(default)]
    pub blocklists: Vec<Blocklist>,
    #[serde(default)]
    pub rules: Vec<Rule>,
    #[serde(default)]
    pub client_rules: Vec<ClientRule>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    // everything else gets REFUSED
    pub allowed_networks: Vec<String>,
    pub blocking_enabled: bool,
    pub blocking_paused_until: Option<Time>,
    // null = 0.0.0.0 / ::, or nxdomain
    pub block_mode: String,
    pub blocked_ttl: u32,
    pub cache_size: usize,
    // Max negative TTL for forwarder answers, AD join breaks otherwise
    pub forwarder_negative_ttl: u32,
    pub rate_limit_qps: u32,
    pub rate_limit_burst: u32,
    pub blocklist_refresh_hours: u32,
    pub upstream_timeout_ms: u64,
    // DO bit upstream, pass AD through
    pub dnssec: bool,
    pub default_ttl: u32,
    pub listeners: Listeners,
    pub host_listeners: BTreeMap<String, Listeners>,
    // Old shared cert from before per-host certs, controller revokes it once every host has its own
    pub tls_certificate: Option<CertInfo>,
    pub tls_certificates: BTreeMap<String, HostCert>,
    pub tls_names: TlsNames,
    // WARREN_TLS_CERT on a host wins
    pub web_certificate: bool,
    // Empty = controller URL the node joined with
    pub web_url: String,
    // WARREN_TELEMETRY=off on the controller wins
    pub telemetry: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Listeners {
    pub dns: bool,
    pub dot: bool,
    pub web: NodeWeb,
}

impl Default for Listeners {
    fn default() -> Self {
        Listeners {
            dns: true,
            dot: false,
            web: NodeWeb::Redirect,
        }
    }
}

impl Settings {
    pub fn listeners_for(&self, host: &str) -> Listeners {
        self.host_listeners
            .get(host)
            .copied()
            .unwrap_or(self.listeners)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CertInfo {
    pub fingerprint: String,
    pub names: Vec<String>,
    pub issuer: String,
    pub not_before: Time,
    pub not_after: Time,
    // acme or upload
    pub source: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostCert {
    #[serde(flatten)]
    pub info: CertInfo,
    pub chain_pem: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TlsNames {
    pub shared: Vec<String>,
    pub hosts: BTreeMap<String, Vec<String>>,
}

impl TlsNames {
    pub fn for_host(&self, host: &str) -> Vec<String> {
        let mut v: Vec<String> = self
            .shared
            .iter()
            .chain(self.hosts.get(host).into_iter().flatten())
            .cloned()
            .collect();
        v.sort();
        v.dedup();
        v
    }
}

pub const MAX_CERT_NAMES: usize = 20;

pub fn cert_name(input: &str) -> Result<String, String> {
    let d = input.trim().trim_end_matches('.').to_lowercase();
    let host = d.strip_prefix("*.").unwrap_or(&d);
    if host.split('.').count() < 2
        || !host.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        })
    {
        return Err(format!("{d} is not a valid domain name"));
    }
    Ok(d)
}

fn cert_names(list: &mut Vec<String>) -> Result<(), String> {
    let mut out = Vec::new();
    for n in list.iter() {
        if n.trim().is_empty() {
            continue;
        }
        out.push(cert_name(n)?);
    }
    out.sort();
    out.dedup();
    *list = out;
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeWeb {
    #[default]
    Redirect,
    Warn,
    Off,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            allowed_networks: [
                "127.0.0.0/8",
                "::1/128",
                "10.0.0.0/8",
                "172.16.0.0/12",
                "192.168.0.0/16",
                "100.64.0.0/10",
                "fc00::/7",
                "fe80::/10",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect(),
            blocking_enabled: true,
            blocking_paused_until: None,
            block_mode: "null".into(),
            blocked_ttl: 60,
            cache_size: 20_000,
            forwarder_negative_ttl: 60,
            rate_limit_qps: 100,
            rate_limit_burst: 300,
            blocklist_refresh_hours: 24,
            upstream_timeout_ms: 2000,
            dnssec: true,
            default_ttl: 300,
            listeners: Listeners::default(),
            host_listeners: BTreeMap::new(),
            tls_certificate: None,
            tls_certificates: BTreeMap::new(),
            tls_names: TlsNames::default(),
            web_certificate: false,
            web_url: String::new(),
            telemetry: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Zone {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub comment: String,
    pub primary_ns: String,
    pub admin_email: String,
    pub serial: u32,
    pub refresh: u32,
    pub retry: u32,
    pub expire: u32,
    pub minimum_ttl: u32,
    #[serde(default)]
    pub mode: ZoneMode,
    #[serde(default)]
    pub records: Vec<Record>,
    pub created_at: Time,
    pub updated_at: Time,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ZoneMode {
    #[default]
    Authoritative,
    // only what the zone has records for, the rest incl. SOA/NS goes upstream
    Override,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Record {
    pub id: String,
    // relative, @ = apex
    pub name: String,
    #[serde(rename = "type")]
    pub rtype: String,
    // 0 = auto, uses settings.default_ttl
    pub ttl: u32,
    pub content: String,
    pub priority: u16,
    pub weight: u16,
    pub port: u16,
    pub flags: u8,
    pub tag: String,
    pub no_ptr: bool,
    pub comment: String,
    pub created_at: Option<Time>,
    pub updated_at: Option<Time>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Forwarder {
    #[serde(default)]
    pub id: String,
    pub domain: String,
    pub servers: Vec<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub comment: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Upstream {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub address: String,
    #[serde(default)]
    pub server_name: String,
    pub priority: i32,
    pub enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Blocklist {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub url: String,
    pub enabled: bool,
}

// "|example.com" = exact name only, without the pipe subdomains match too
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rule {
    #[serde(default)]
    pub id: String,
    pub action: String,
    pub pattern: String,
    pub enabled: bool,
    #[serde(default)]
    pub comment: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClientRule {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(rename = "match")]
    pub matches: String,
    pub blocking_enabled: bool,
    // Empty = all lists
    #[serde(default)]
    pub blocklists: Vec<String>,
    #[serde(default)]
    pub paused_until: Option<Time>,
    #[serde(default)]
    pub comment: String,
}

fn yes() -> bool {
    true
}

pub fn new_id() -> String {
    let b: [u8; 8] = rand::random();
    hex::encode(b)
}

impl State {
    pub fn initial() -> State {
        State {
            version: 1,
            updated_at: Utc::now(),
            settings: Settings::default(),
            zones: vec![],
            forwarders: vec![],
            upstreams: vec![
                Upstream {
                    id: new_id(),
                    name: "Cloudflare (DoH)".into(),
                    protocol: "https".into(),
                    address: "https://1.1.1.1/dns-query".into(),
                    server_name: String::new(),
                    priority: 10,
                    enabled: true,
                },
                Upstream {
                    id: new_id(),
                    name: "Quad9 (DoT)".into(),
                    protocol: "tls".into(),
                    address: "9.9.9.9:853".into(),
                    server_name: "dns.quad9.net".into(),
                    priority: 20,
                    enabled: true,
                },
            ],
            blocklists: vec![],
            rules: vec![],
            client_rules: vec![],
        }
    }

    pub fn zone(&self, id: &str) -> Option<&Zone> {
        self.zones.iter().find(|z| z.id == id)
    }

    pub fn zone_mut(&mut self, id: &str) -> Option<&mut Zone> {
        self.zones.iter_mut().find(|z| z.id == id)
    }
}

pub const RECORD_TYPES: &[&str] = &[
    "A", "AAAA", "CNAME", "MX", "TXT", "SRV", "NS", "PTR", "CAA", UPSTREAM,
];

// Pseudo type, not a real record. name always goes upstream, must be alone on its name
pub const UPSTREAM: &str = "UPSTREAM";

pub fn normalize_domain(s: &str) -> Result<String, String> {
    let s = s.trim().trim_end_matches('.').to_lowercase();
    if s.is_empty() {
        return Err("domain must not be empty".into());
    }
    let name = Name::from_utf8(&s).map_err(|e| format!("invalid domain {s:?}: {e}"))?;
    let mut out = name.to_ascii();
    if out.ends_with('.') {
        out.pop();
    }
    for label in out.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err(format!("invalid domain {s:?}: bad label length"));
        }
        if !label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '*')
        {
            return Err(format!(
                "invalid domain {s:?}: label {label:?} has invalid characters"
            ));
        }
    }
    Ok(out)
}

impl Zone {
    pub fn new(name: &str) -> Result<Zone, String> {
        let name = normalize_domain(name)?;
        let now = Utc::now();
        Ok(Zone {
            id: new_id(),
            primary_ns: format!("ns1.{name}"),
            admin_email: format!("hostmaster.{name}"),
            name,
            comment: String::new(),
            serial: now.format("%Y%m%d01").to_string().parse().unwrap_or(1),
            refresh: 3600,
            retry: 600,
            expire: 604800,
            minimum_ttl: 300,
            mode: ZoneMode::Authoritative,
            records: vec![],
            created_at: now,
            updated_at: now,
        })
    }

    pub fn is_reverse(&self) -> bool {
        self.name.ends_with("in-addr.arpa") || self.name.ends_with("ip6.arpa")
    }

    pub fn fqdn(&self, rel: &str) -> String {
        if rel == "@" || rel.is_empty() {
            format!("{}.", self.name)
        } else {
            format!("{}.{}.", rel, self.name)
        }
    }

    pub fn relative_name(&self, input: &str) -> Result<String, String> {
        let s = input.trim().trim_end_matches('.').to_lowercase();
        if s.is_empty() || s == "@" || s == self.name {
            return Ok("@".into());
        }
        let rel = s
            .strip_suffix(&format!(".{}", self.name))
            .unwrap_or(&s)
            .to_string();
        let full = normalize_domain(&format!("{rel}.{}", self.name))?;
        let rel = full
            .strip_suffix(&format!(".{}", self.name))
            .unwrap_or(&full)
            .to_string();
        if rel.contains('*') && !(rel == "*" || (rel.starts_with("*.") && !rel[2..].contains('*')))
        {
            return Err("a wildcard (*) is only allowed as the left-most label".into());
        }
        Ok(rel)
    }

    // YYYYMMDDnn
    pub fn bump_serial(&mut self) {
        let today: u32 = Utc::now()
            .format("%Y%m%d00")
            .to_string()
            .parse()
            .unwrap_or(0);
        self.serial = if self.serial < today {
            today + 1
        } else {
            self.serial.wrapping_add(1)
        };
        self.updated_at = Utc::now();
    }
}

impl Record {
    pub fn rdata_text(&self) -> String {
        match self.rtype.as_str() {
            "MX" => format!("{} {}", self.priority, abs(&self.content)),
            "SRV" => format!(
                "{} {} {} {}",
                self.priority,
                self.weight,
                self.port,
                abs(&self.content)
            ),
            "CNAME" | "NS" | "PTR" => abs(&self.content),
            "TXT" => txt_quote(&self.content),
            "CAA" => format!(
                "{} {} \"{}\"",
                self.flags,
                self.tag,
                self.content.replace('"', "\\\"")
            ),
            _ => self.content.trim().to_string(),
        }
    }

    pub fn record_type(&self) -> Result<RecordType, String> {
        RecordType::from_str(&self.rtype)
            .map_err(|_| format!("unsupported record type {}", self.rtype))
    }

    pub fn to_rdata(&self) -> Result<RData, String> {
        let rt = self.record_type()?;
        if self.rtype == "TXT" {
            // TXT strings max 255 bytes, split
            let bytes = self.content.as_bytes();
            let chunks: Vec<Vec<u8>> = if bytes.is_empty() {
                vec![Vec::new()]
            } else {
                bytes.chunks(255).map(<[u8]>::to_vec).collect()
            };
            return hickory_proto::rr::rdata::TXT::try_new(chunks.into_iter())
                .map(RData::TXT)
                .map_err(|e| format!("invalid TXT content: {e}"));
        }
        RData::try_from_str(rt, &self.rdata_text())
            .map_err(|e| format!("invalid {} content: {e}", self.rtype))
    }

    fn identity(&self) -> String {
        format!(
            "{}|{}|{}",
            self.name,
            self.rtype,
            self.rdata_text().to_lowercase()
        )
    }
}

fn abs(s: &str) -> String {
    let s = s.trim();
    if s.ends_with('.') {
        s.to_string()
    } else {
        format!("{s}.")
    }
}

fn txt_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

pub const NAME_TARGETS: &[&str] = &["CNAME", "NS", "PTR", "MX", "SRV"];

// zone file style, www -> www.<zone>, @ -> zone
// has to run before normalize_record, that one drops the trailing dot
pub fn qualify_target(zone: &Zone, r: &mut Record) {
    if !NAME_TARGETS.contains(&r.rtype.trim().to_uppercase().as_str()) {
        return;
    }
    let c = r.content.trim();
    if c == "@" {
        r.content = zone.name.clone();
    } else if !c.is_empty() && !c.contains('.') {
        r.content = format!("{c}.{}", zone.name);
    }
}

pub fn normalize_record(zone: &Zone, r: &mut Record) -> Result<(), String> {
    r.rtype = r.rtype.trim().to_uppercase();
    if !RECORD_TYPES.contains(&r.rtype.as_str()) {
        return Err(format!("unsupported record type {:?}", r.rtype));
    }
    r.name = zone.relative_name(&r.name)?;
    r.content = r.content.trim().to_string();
    // UPSTREAM ttl gets dropped anyway
    if r.rtype != UPSTREAM && r.ttl != 0 && !(30..=604_800).contains(&r.ttl) {
        return Err("TTL must be Auto or between 30 and 604800 seconds".into());
    }
    if r.rtype == UPSTREAM {
        r.content.clear();
        r.ttl = 0;
        r.no_ptr = false;
        if r.id.is_empty() {
            r.id = new_id();
        }
        return Ok(());
    }
    match r.rtype.as_str() {
        "A" => {
            r.content
                .parse::<std::net::Ipv4Addr>()
                .map_err(|_| format!("{:?} is not an IPv4 address", r.content))?;
        }
        "AAAA" => {
            let ip = r
                .content
                .parse::<std::net::Ipv6Addr>()
                .map_err(|_| format!("{:?} is not an IPv6 address", r.content))?;
            r.content = ip.to_string();
        }
        "CNAME" | "NS" | "PTR" | "MX" | "SRV" => {
            if r.content.is_empty() {
                return Err("target must not be empty".into());
            }
            if r.content != "." {
                r.content = normalize_domain(&r.content)?;
            }
            if r.rtype == "CNAME" && r.name == "@" {
                return Err("a CNAME record is not allowed at the zone apex".into());
            }
        }
        "CAA" => {
            r.tag = r.tag.trim().to_lowercase();
            if !["issue", "issuewild", "iodef"].contains(&r.tag.as_str()) {
                return Err("CAA tag must be issue, issuewild or iodef".into());
            }
        }
        "TXT" if r.content.len() > 4000 => {
            return Err("TXT content is too long".into());
        }
        _ => {}
    }
    if !matches!(r.rtype.as_str(), "A" | "AAAA") {
        r.no_ptr = false;
    }
    r.to_rdata()?;
    if r.id.is_empty() {
        r.id = new_id();
    }
    Ok(())
}

pub fn validate_zone(zone: &Zone) -> Result<(), String> {
    let mut seen = HashSet::new();
    let mut types_by_name: HashMap<&str, Vec<&str>> = HashMap::new();
    for r in &zone.records {
        if !seen.insert(r.identity()) {
            return Err(format!(
                "duplicate record: {} {} {}",
                r.name, r.rtype, r.content
            ));
        }
        types_by_name
            .entry(r.name.as_str())
            .or_default()
            .push(r.rtype.as_str());
    }
    for (name, types) in types_by_name {
        let cnames = types.iter().filter(|t| **t == "CNAME").count();
        if cnames > 1 {
            return Err(format!("{name}: only one CNAME record is allowed per name"));
        }
        let upstream = types.iter().filter(|t| **t == UPSTREAM).count();
        if upstream > 0 && types.len() > 1 {
            return Err(format!(
                "{name}: an UPSTREAM record cannot coexist with other records on the same name"
            ));
        }
        if cnames == 1 && types.len() > 1 {
            return Err(format!(
                "{name}: a CNAME record cannot coexist with other records on the same name"
            ));
        }
    }
    Ok(())
}

pub fn parse_net(s: &str) -> Result<IpNet, String> {
    let s = s.trim();
    if let Ok(n) = IpNet::from_str(s) {
        return Ok(n.trunc());
    }
    IpAddr::from_str(s)
        .map(IpNet::from)
        .map_err(|_| format!("{s:?} is not an IP address or CIDR"))
}

pub fn normalize_server(s: &str) -> Result<String, String> {
    let s = s.trim();
    if let Ok(sa) = s.parse::<std::net::SocketAddr>() {
        return Ok(sa.to_string());
    }
    if let Ok(ip) = s.parse::<IpAddr>() {
        return Ok(std::net::SocketAddr::new(ip, 53).to_string());
    }
    Err(format!(
        "{s:?} is not an IP address (optionally with :port)"
    ))
}

pub fn fix_reverse_override(s: &mut State) {
    for z in s.zones.iter_mut() {
        if z.mode == ZoneMode::Override && z.is_reverse() {
            tracing::warn!(
                "reverse zone {} was in override mode, it is authoritative now",
                z.name
            );
            z.mode = ZoneMode::Authoritative;
        }
    }
}

pub fn validate_state(s: &mut State) -> Result<(), String> {
    let set = &mut s.settings;
    for n in set.allowed_networks.iter_mut() {
        *n = parse_net(n)?.to_string();
    }
    if !["null", "nxdomain"].contains(&set.block_mode.as_str()) {
        return Err("block mode must be null or nxdomain".into());
    }
    let web_url = set.web_url.trim().trim_end_matches('/').to_string();
    if !web_url.is_empty() {
        // Url parser silently drops tabs and newlines
        if web_url.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("the controller address must not contain spaces".into());
        }
        let u = url::Url::parse(&web_url).map_err(|_| format!("{web_url} is not a URL"))?;
        if u.scheme() != "https"
            || u.host_str().is_none()
            || u.path() != "/"
            || u.query().is_some()
            || u.fragment().is_some()
            || !u.username().is_empty()
            || u.password().is_some()
        {
            return Err("the controller address must look like https://name[:port]".into());
        }
    }
    set.web_url = web_url;
    cert_names(&mut set.tls_names.shared)?;
    for (host, names) in set.tls_names.hosts.iter_mut() {
        cert_names(names)?;
        let all = set.tls_names.shared.len() + names.len();
        if all > MAX_CERT_NAMES {
            return Err(format!(
                "at most {MAX_CERT_NAMES} names per certificate, {host} has {all}"
            ));
        }
    }
    set.tls_names.hosts.retain(|_, n| !n.is_empty());
    if set.tls_names.shared.len() > MAX_CERT_NAMES {
        return Err(format!("at most {MAX_CERT_NAMES} names per certificate"));
    }
    set.cache_size = set.cache_size.clamp(0, 1_000_000);
    set.upstream_timeout_ms = set.upstream_timeout_ms.clamp(200, 10_000);
    set.blocklist_refresh_hours = set.blocklist_refresh_hours.clamp(1, 24 * 30);
    if set.default_ttl == 0 {
        set.default_ttl = 300;
    }

    let mut zone_names = HashSet::new();
    for z in s.zones.iter_mut() {
        z.name = normalize_domain(&z.name)?;
        if !zone_names.insert(z.name.clone()) {
            return Err(format!("zone {} exists twice", z.name));
        }
        z.primary_ns = normalize_domain(&z.primary_ns)?;
        z.admin_email = normalize_domain(&z.admin_email.replacen('@', ".", 1))?;
        if z.mode == ZoneMode::Override && z.is_reverse() {
            return Err(format!(
                "{} is a reverse zone, it can't be in override mode",
                z.name
            ));
        }
        let zc = z.clone();
        for r in z.records.iter_mut() {
            normalize_record(&zc, r).map_err(|e| format!("{}: {e}", z.name))?;
        }
        validate_zone(z)?;
    }
    let mut fwd = HashSet::new();
    for f in s.forwarders.iter_mut() {
        f.domain = normalize_domain(&f.domain)?;
        if !fwd.insert(f.domain.clone()) {
            return Err(format!("forwarder for {} exists twice", f.domain));
        }
        f.servers.retain(|s| !s.trim().is_empty());
        if f.servers.is_empty() {
            return Err(format!("forwarder {} needs at least one server", f.domain));
        }
        for sv in f.servers.iter_mut() {
            *sv = normalize_server(sv)?;
        }
    }
    for u in s.upstreams.iter_mut() {
        u.address = u.address.trim().to_string();
        match u.protocol.as_str() {
            "udp" | "tcp" => u.address = normalize_server(&u.address)?,
            "tls" => {
                if u.address.parse::<std::net::SocketAddr>().is_err() {
                    let ip: IpAddr = u
                        .address
                        .parse()
                        .map_err(|_| "DoT address must be ip[:port]".to_string())?;
                    u.address = std::net::SocketAddr::new(ip, 853).to_string();
                }
                if u.server_name.trim().is_empty() {
                    return Err(format!("DoT upstream {} needs a TLS server name", u.name));
                }
            }
            "https" => {
                let url =
                    url::Url::parse(&u.address).map_err(|e| format!("invalid DoH URL: {e}"))?;
                if url.scheme() != "https" {
                    return Err("DoH URL must start with https://".into());
                }
            }
            p => return Err(format!("unknown upstream protocol {p:?}")),
        }
    }
    for b in s.blocklists.iter_mut() {
        let url =
            url::Url::parse(b.url.trim()).map_err(|e| format!("invalid blocklist URL: {e}"))?;
        if !["http", "https"].contains(&url.scheme()) {
            return Err("blocklist URL must be http(s)".into());
        }
        b.url = url.to_string();
    }
    for r in s.rules.iter_mut() {
        if !["allow", "block"].contains(&r.action.as_str()) {
            return Err("rule action must be allow or block".into());
        }
        let exact = r.pattern.trim().starts_with('|');
        let d = r
            .pattern
            .trim()
            .trim_start_matches('|')
            .trim_start_matches("*.");
        let d = normalize_domain(d)?;
        r.pattern = if exact { format!("|{d}") } else { d };
    }
    let list_ids: HashSet<&str> = s.blocklists.iter().map(|b| b.id.as_str()).collect();
    for c in s.client_rules.iter_mut() {
        c.matches = parse_net(&c.matches)?.to_string();
        c.blocklists.retain(|id| list_ids.contains(id.as_str()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_names() {
        let z = Zone::new("Home.Lan.").unwrap();
        assert_eq!(z.name, "home.lan");
        assert_eq!(z.relative_name("@").unwrap(), "@");
        assert_eq!(z.relative_name("home.lan").unwrap(), "@");
        assert_eq!(z.relative_name("WWW.home.lan.").unwrap(), "www");
        assert_eq!(z.relative_name("*.dev").unwrap(), "*.dev");
        assert!(z.relative_name("a.*.dev").is_err());
    }

    #[test]
    fn cname_conflicts() {
        let mut z = Zone::new("home.lan").unwrap();
        let mut a = Record {
            name: "www".into(),
            rtype: "A".into(),
            content: "10.0.0.1".into(),
            ..Default::default()
        };
        let mut c = Record {
            name: "www".into(),
            rtype: "CNAME".into(),
            content: "x.home.lan".into(),
            ..Default::default()
        };
        normalize_record(&z, &mut a).unwrap();
        normalize_record(&z, &mut c).unwrap();
        z.records = vec![a.clone(), c];
        assert!(validate_zone(&z).is_err());
        z.records = vec![a.clone(), a];
        assert!(validate_zone(&z).is_err());
    }

    #[test]
    fn rdata_for_all_types() {
        let z = Zone::new("home.lan").unwrap();
        let cases = [
            ("A", "10.0.0.1", 0, ""),
            ("AAAA", "fd00::1", 0, ""),
            ("CNAME", "nas.home.lan", 0, ""),
            ("MX", "mail.home.lan", 10, ""),
            ("TXT", "v=spf1 -all \"quoted\"", 0, ""),
            ("SRV", "dc1.home.lan", 0, ""),
            ("NS", "ns1.home.lan", 0, ""),
            ("PTR", "host.home.lan", 0, ""),
            ("CAA", "letsencrypt.org", 0, "issue"),
        ];
        for (t, c, p, tag) in cases {
            let mut r = Record {
                name: "x".into(),
                rtype: t.into(),
                content: c.into(),
                priority: p,
                port: 389,
                tag: tag.into(),
                ..Default::default()
            };
            normalize_record(&z, &mut r).unwrap_or_else(|e| panic!("{t}: {e}"));
        }
        let mut bad = Record {
            name: "x".into(),
            rtype: "A".into(),
            content: "300.1.1.1".into(),
            ..Default::default()
        };
        assert!(normalize_record(&z, &mut bad).is_err());
    }

    fn state_with_web_url(url: &str) -> State {
        let mut s = State::initial();
        s.settings.web_url = url.into();
        s
    }

    #[test]
    fn web_url_is_normalized() {
        for (input, want) in [
            ("", ""),
            ("   ", ""),
            ("https://dns.example.com", "https://dns.example.com"),
            ("https://dns.example.com/", "https://dns.example.com"),
            (
                " https://dns.example.com:8443// ",
                "https://dns.example.com:8443",
            ),
            ("https://10.0.0.2:8443/", "https://10.0.0.2:8443"),
            ("https://[fd00::2]:8443", "https://[fd00::2]:8443"),
        ] {
            let mut s = state_with_web_url(input);
            validate_state(&mut s).unwrap_or_else(|e| panic!("{input:?}: {e}"));
            assert_eq!(s.settings.web_url, want, "{input:?}");
        }
    }

    #[test]
    fn web_url_must_be_https_without_path() {
        for input in [
            "http://dns.example.com",
            "ftp://dns.example.com",
            "dns.example.com",
            "dns.example.com:8443",
            "https://",
            "https://dns.example.com/ui",
            "https://dns.example.com/ui/",
            "not a url",
        ] {
            let mut s = state_with_web_url(input);
            assert!(validate_state(&mut s).is_err(), "{input:?} was accepted");
        }
        let mut s = state_with_web_url("http://dns.example.com");
        let e = validate_state(&mut s).unwrap_err();
        assert!(e.contains("https://"), "{e}");
    }

    #[test]
    fn web_url_rejects_query_fragment_and_userinfo() {
        for input in [
            "https://dns.example.com?x=1",
            "https://dns.example.com/#top",
            "https://admin:secret@dns.example.com",
            "https://admin@dns.example.com",
            "https://dns.example.com?",
            "https://dns.example.com#",
            "https://dns.\texample.com",
            "https://dns.example.com\n:8443",
            "https://dns example.com",
        ] {
            let mut s = state_with_web_url(input);
            assert!(validate_state(&mut s).is_err(), "{input:?} was accepted");
        }
    }

    #[test]
    fn listeners_per_host_fall_back_to_the_default() {
        let mut set = Settings::default();
        assert_eq!(set.listeners_for("dns1"), Listeners::default());
        set.listeners = Listeners {
            dns: true,
            dot: true,
            web: NodeWeb::Warn,
        };
        let own = Listeners {
            dns: false,
            dot: true,
            web: NodeWeb::Off,
        };
        set.host_listeners.insert("dns2".into(), own);
        assert_eq!(set.listeners_for("dns2"), own);
        assert_eq!(set.listeners_for("dns1"), set.listeners);
        assert_eq!(set.listeners_for("DNS2"), set.listeners);
        assert_eq!(set.listeners_for(""), set.listeners);
    }

    #[test]
    fn default_listeners_serve_plain_dns_and_redirect() {
        let l = Listeners::default();
        assert!(l.dns);
        assert!(!l.dot);
        assert_eq!(l.web, NodeWeb::Redirect);
        assert_eq!(Settings::default().listeners, l);
    }

    #[test]
    fn settings_from_before_listeners_and_tls_still_load() {
        // what an older version saved
        let old = serde_json::json!({
            "allowed_networks": ["10.0.0.0/8"],
            "blocking_enabled": false,
            "blocking_paused_until": null,
            "block_mode": "nxdomain",
            "blocked_ttl": 30,
            "cache_size": 1000,
            "forwarder_negative_ttl": 60,
            "rate_limit_qps": 0,
            "rate_limit_burst": 300,
            "blocklist_refresh_hours": 24,
            "upstream_timeout_ms": 2000,
            "dnssec": true,
            "default_ttl": 300
        });
        let s: Settings = serde_json::from_value(old).unwrap();
        assert_eq!(s.allowed_networks, vec!["10.0.0.0/8"]);
        assert!(!s.blocking_enabled);
        assert_eq!(s.block_mode, "nxdomain");
        assert_eq!(s.cache_size, 1000);
        assert_eq!(s.listeners, Listeners::default());
        assert!(s.host_listeners.is_empty());
        assert_eq!(s.tls_certificate, None);
        assert!(!s.web_certificate);
        assert_eq!(s.web_url, "");
        assert_eq!(s.listeners_for("dns1"), Listeners::default());
    }

    #[test]
    fn empty_settings_object_gets_the_defaults() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(
            serde_json::to_value(&s).unwrap(),
            serde_json::to_value(Settings::default()).unwrap()
        );
    }

    #[test]
    fn listeners_without_web_default_to_redirect() {
        let l: Listeners = serde_json::from_str(r#"{"dns":false,"dot":true}"#).unwrap();
        assert_eq!(
            l,
            Listeners {
                dns: false,
                dot: true,
                web: NodeWeb::Redirect,
            }
        );
        let l: Listeners = serde_json::from_str("{}").unwrap();
        assert_eq!(l, Listeners::default());

        let set: Settings = serde_json::from_value(serde_json::json!({
            "host_listeners": { "dns2": { "dns": true, "dot": true } }
        }))
        .unwrap();
        assert_eq!(set.listeners_for("dns2").web, NodeWeb::Redirect);
        assert!(set.listeners_for("dns2").dot);
    }

    #[test]
    fn node_web_is_lowercase_in_json() {
        for (v, s) in [
            (NodeWeb::Redirect, "\"redirect\""),
            (NodeWeb::Warn, "\"warn\""),
            (NodeWeb::Off, "\"off\""),
        ] {
            assert_eq!(serde_json::to_string(&v).unwrap(), s);
            assert_eq!(serde_json::from_str::<NodeWeb>(s).unwrap(), v);
        }
        assert!(serde_json::from_str::<NodeWeb>("\"Warn\"").is_err());
    }

    #[test]
    fn new_settings_round_trip() {
        let mut s = Settings {
            web_url: "https://dns.example.com".into(),
            web_certificate: true,
            ..Settings::default()
        };
        s.host_listeners.insert(
            "dns2".into(),
            Listeners {
                dns: false,
                dot: true,
                web: NodeWeb::Off,
            },
        );
        s.tls_certificate = Some(CertInfo {
            fingerprint: "ab".into(),
            names: vec!["dns.example.com".into()],
            issuer: "Test".into(),
            not_before: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
            not_after: DateTime::from_timestamp(1_800_000_000, 0).unwrap(),
            source: "upload".into(),
        });
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.host_listeners, s.host_listeners);
        assert_eq!(back.tls_certificate, s.tls_certificate);
        assert_eq!(back.web_url, s.web_url);
        assert!(back.web_certificate);
    }

    fn upstream(name: &str) -> Record {
        Record {
            name: name.into(),
            rtype: "upstream".into(),
            ..Default::default()
        }
    }

    #[test]
    fn upstream_record_is_normalized() {
        let z = Zone::new("home.lan").unwrap();
        let mut r = Record {
            name: "CF.home.lan.".into(),
            rtype: " Upstream ".into(),
            content: "10.0.0.1".into(),
            ttl: 3600,
            no_ptr: true,
            ..Default::default()
        };
        normalize_record(&z, &mut r).unwrap();
        assert_eq!(r.rtype, UPSTREAM);
        assert_eq!(r.name, "cf");
        assert_eq!(r.content, "");
        assert_eq!(r.ttl, 0);
        assert!(!r.no_ptr);
        assert!(!r.id.is_empty());

        for ttl in [5, 10_000_000] {
            let mut r = upstream("cf");
            r.ttl = ttl;
            normalize_record(&z, &mut r).unwrap_or_else(|e| panic!("{ttl}: {e}"));
            assert_eq!(r.ttl, 0);
        }
        let mut a = Record {
            name: "x".into(),
            rtype: "A".into(),
            content: "10.0.0.1".into(),
            ttl: 5,
            ..Default::default()
        };
        assert!(normalize_record(&z, &mut a).is_err());

        for name in ["*.dev", "@"] {
            let mut r = upstream(name);
            normalize_record(&z, &mut r).unwrap();
            assert_eq!(r.name, name);
        }
        assert!(normalize_record(&z, &mut upstream("a.*.dev")).is_err());
    }

    #[test]
    fn upstream_record_keeps_its_id() {
        let z = Zone::new("home.lan").unwrap();
        let mut r = upstream("cf");
        r.id = "abc".into();
        normalize_record(&z, &mut r).unwrap();
        assert_eq!(r.id, "abc");
    }

    #[test]
    fn upstream_record_is_alone_on_its_name() {
        let mut z = Zone::new("home.lan").unwrap();
        let rec = |name: &str, t: &str, content: &str| {
            let mut r = Record {
                name: name.into(),
                rtype: t.into(),
                content: content.into(),
                tag: "issue".into(),
                ..Default::default()
            };
            normalize_record(&z, &mut r).unwrap();
            r
        };
        let up = rec("cf", UPSTREAM, "");
        let up_wild = rec("*.dev", UPSTREAM, "");
        let other = rec("nas", "A", "10.0.0.1");
        let wild_a = rec("x.dev", "A", "10.0.0.2");
        for clash in [
            rec("cf", "A", "10.0.0.1"),
            rec("cf", "AAAA", "fd00::1"),
            rec("cf", "TXT", "hello"),
            rec("cf", "CNAME", "nas.home.lan"),
            rec("cf", "CAA", "letsencrypt.org"),
        ] {
            let t = clash.rtype.clone();
            z.records = vec![up.clone(), clash];
            let e = validate_zone(&z).unwrap_err();
            assert!(e.contains("UPSTREAM"), "{t}: {e}");
        }
        z.records = vec![up.clone(), up.clone()];
        assert!(validate_zone(&z).is_err());
        z.records = vec![up, up_wild, other, wild_a];
        validate_zone(&z).unwrap();
    }

    #[test]
    fn upstream_records_are_cleaned_by_validate_state() {
        let mut s = State::initial();
        let mut z = Zone::new("home.lan").unwrap();
        z.records.push(Record {
            name: "cf".into(),
            rtype: "upstream".into(),
            content: "leftover".into(),
            ttl: 300,
            ..Default::default()
        });
        s.zones.push(z.clone());
        validate_state(&mut s).unwrap();
        let r = &s.zones[0].records[0];
        assert_eq!(
            (r.rtype.as_str(), r.content.as_str(), r.ttl),
            (UPSTREAM, "", 0)
        );

        z.records.push(Record {
            name: "cf".into(),
            rtype: "A".into(),
            content: "10.0.0.1".into(),
            ..Default::default()
        });
        let mut s = State::initial();
        s.zones.push(z);
        assert!(validate_state(&mut s).is_err());
    }

    #[test]
    fn zone_mode_defaults_to_authoritative() {
        let z = Zone::new("home.lan").unwrap();
        assert_eq!(z.mode, ZoneMode::Authoritative);
        let mut v = serde_json::to_value(&z).unwrap();
        assert_eq!(v["mode"], "authoritative");
        // Saved before override zones existed
        v.as_object_mut().unwrap().remove("mode");
        let old: Zone = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(old.mode, ZoneMode::Authoritative);

        v["mode"] = "override".into();
        let o: Zone = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(o.mode, ZoneMode::Override);
        assert_eq!(serde_json::to_value(&o).unwrap()["mode"], "override");

        v["mode"] = "Override".into();
        assert!(serde_json::from_value::<Zone>(v.clone()).is_err());
        v["mode"] = "forward".into();
        assert!(serde_json::from_value::<Zone>(v).is_err());
    }

    #[test]
    fn override_zone_survives_validate_state() {
        let mut s = State::initial();
        let mut z = Zone::new("example.com").unwrap();
        z.mode = ZoneMode::Override;
        s.zones.push(z);
        validate_state(&mut s).unwrap();
        assert_eq!(s.zones[0].mode, ZoneMode::Override);
    }

    #[test]
    fn reverse_zone_cant_be_override() {
        for name in ["10.in-addr.arpa", "8.b.d.0.1.0.0.2.ip6.arpa"] {
            let mut s = State::initial();
            let mut z = Zone::new(name).unwrap();
            z.mode = ZoneMode::Override;
            s.zones.push(z);
            let e = validate_state(&mut s).unwrap_err();
            assert!(e.contains("reverse zone"), "{e}");
            fix_reverse_override(&mut s);
            validate_state(&mut s).unwrap();
            assert_eq!(s.zones[0].mode, ZoneMode::Authoritative);
        }
    }

    #[test]
    fn targets_are_read_against_the_zone() {
        let z = Zone::new("e2e.test").unwrap();
        let entered = |rtype: &str, content: &str| {
            let mut r = Record {
                name: "rel".into(),
                rtype: rtype.into(),
                content: content.into(),
                ..Default::default()
            };
            qualify_target(&z, &mut r);
            normalize_record(&z, &mut r).unwrap_or_else(|e| panic!("{rtype} {content}: {e}"));
            r.content
        };
        for t in ["CNAME", "MX", "SRV", "NS", "PTR", "cname"] {
            assert_eq!(entered(t, "www"), "www.e2e.test", "{t}");
            assert_eq!(entered(t, " WWW "), "www.e2e.test", "{t}");
            assert_eq!(entered(t, "@"), "e2e.test", "{t}");
            assert_eq!(entered(t, "www.e2e.test"), "www.e2e.test", "{t}");
            assert_eq!(entered(t, "www.e2e.test."), "www.e2e.test", "{t}");
            assert_eq!(entered(t, "server.other.net"), "server.other.net", "{t}");
            // trailing dot keeps a single label absolute
            assert_eq!(entered(t, "nas."), "nas", "{t}");
        }
        assert_eq!(entered("SRV", "."), ".");
        assert_eq!(entered("TXT", "www"), "www");

        let mut s = State::initial();
        let mut zone = z.clone();
        zone.records.push(Record {
            name: "old".into(),
            rtype: "CNAME".into(),
            content: "nas".into(),
            ..Default::default()
        });
        s.zones.push(zone);
        validate_state(&mut s).unwrap();
        assert_eq!(s.zones[0].records[0].content, "nas");
    }

    #[test]
    fn certificate_names_are_normalized() {
        let mut s = State::initial();
        s.settings.tls_names.shared = vec![
            " Dns.Example.COM. ".into(),
            "dns.example.com".into(),
            "".into(),
            "*.Example.com".into(),
        ];
        s.settings
            .tls_names
            .hosts
            .insert("dns2".into(), vec!["DNS2.example.com".into()]);
        s.settings
            .tls_names
            .hosts
            .insert("dns3".into(), vec![" ".into()]);
        validate_state(&mut s).unwrap();
        let n = &s.settings.tls_names;
        assert_eq!(n.shared, vec!["*.example.com", "dns.example.com"]);
        assert_eq!(n.hosts.len(), 1);
        assert_eq!(
            n.for_host("dns2"),
            vec!["*.example.com", "dns.example.com", "dns2.example.com"]
        );
        assert_eq!(n.for_host("dns9"), n.shared);
    }

    #[test]
    fn invalid_certificate_names_are_rejected() {
        for d in [
            "localhost",
            "*.com",
            "*",
            "foo.*.example.com",
            "**.example.com",
            "a..example.com",
            ".example.com",
            "under_score.example.com",
            "space in.example.com",
            "bücher.example.com",
            "10.0.0.1:853",
            "-dns.example.com",
            "dns-.example.com",
            "*.-.example.com",
            &format!("{}.example.com", "a".repeat(64)),
        ] {
            let mut s = State::initial();
            s.settings.tls_names.shared = vec!["ok.example.com".into(), d.to_string()];
            let e = validate_state(&mut s).unwrap_err();
            assert!(e.contains("not a valid domain name"), "{d}: {e}");
        }
        assert!(cert_name(&format!("{}.example.com", "a".repeat(63))).is_ok());
        assert!(cert_name("dns-1.ex--ample.com").is_ok());

        let mut s = State::initial();
        s.settings.tls_names.shared = (0..15).map(|i| format!("h{i}.example.com")).collect();
        s.settings.tls_names.hosts.insert(
            "dns2".into(),
            (0..6).map(|i| format!("n{i}.example.com")).collect(),
        );
        assert!(validate_state(&mut s).unwrap_err().contains("at most 20"));
    }
}
