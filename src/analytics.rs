use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::cluster::{NodeStatus, Registry};
use crate::db::Db;
use crate::store::Store;
use crate::system::SystemInfo;

pub const HOST: &str = "https://opapi.cavefire.net";
pub const CLIENT_ID: &str = "26b8b6bb-9ede-4e1a-95fc-cfa7082e969d";
// no client secret, OpenPanel checks the origin against the project's CORS list instead
const ORIGIN: &str = "https://warrendns.net";

// give the controller's own first status report time to reach the registry
const HELLO_AFTER: Duration = Duration::from_secs(10);
const EVERY: Duration = Duration::from_secs(24 * 3600);
// Retry after an hour, not a day
const RETRY: Duration = Duration::from_secs(3600);
const BYE_TIMEOUT: Duration = Duration::from_secs(5);
const CLUSTER_ID: &str = "analytics_cluster_id";
const HOSTS: &str = "analytics_hosts";
const ONLINE_SECS: i64 = 60;

#[derive(Clone, Debug, Serialize)]
pub struct Event {
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Payload,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    pub name: String,
    pub profile_id: String,
    pub properties: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Status {
    pub last_sent: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HostInfo {
    pub name: String,
    pub role: String,
    pub version: String,
    pub system: SystemInfo,
}

impl From<&NodeStatus> for HostInfo {
    fn from(n: &NodeStatus) -> HostInfo {
        HostInfo {
            name: n.name.clone(),
            role: n.role.clone(),
            version: n.software_version.clone(),
            system: n.system.clone().unwrap_or_default(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Report {
    Hello,
    Heartbeat,
}

pub struct Analytics {
    db: Arc<Db>,
    store: Arc<Store>,
    registry: Arc<Registry>,
    http: reqwest::Client,
    url: String,
    env_off: bool,
    name: String,
    cluster_id: String,
    started: Instant,
    status: Mutex<Status>,
}

impl Analytics {
    pub fn new(
        db: &Arc<Db>,
        store: Arc<Store>,
        registry: Arc<Registry>,
        name: &str,
        env_off: bool,
    ) -> anyhow::Result<Arc<Analytics>> {
        Analytics::with_host(db, store, registry, name, env_off, HOST)
    }

    fn with_host(
        db: &Arc<Db>,
        store: Arc<Store>,
        registry: Arc<Registry>,
        name: &str,
        env_off: bool,
        host: &str,
    ) -> anyhow::Result<Arc<Analytics>> {
        let cluster_id = match db.secret::<String>(CLUSTER_ID)? {
            Some(id) => id,
            None => {
                let id = hex::encode(rand::random::<[u8; 16]>());
                db.set_secret(CLUSTER_ID, Some(&id))?;
                id
            }
        };
        if env_off {
            tracing::info!("usage statistics: off (WARREN_TELEMETRY)");
        }
        Ok(Arc::new(Analytics {
            db: db.clone(),
            store,
            registry,
            http: reqwest::Client::builder()
                .tls_backend_preconfigured(crate::dns::upstream::tls_client_config(&[
                    b"h2",
                    b"http/1.1",
                ]))
                .timeout(Duration::from_secs(30))
                .user_agent(concat!("warrendns/", env!("CARGO_PKG_VERSION")))
                .build()?,
            url: format!("{}/track", host.trim_end_matches('/')),
            env_off,
            name: name.into(),
            cluster_id,
            started: Instant::now(),
            status: Mutex::new(Status::default()),
        }))
    }

    pub fn env_off(&self) -> bool {
        self.env_off
    }

    pub fn enabled(&self) -> bool {
        !self.env_off && self.store.get().settings.telemetry
    }

    pub fn status(&self) -> Status {
        self.status.lock().clone()
    }

    pub fn preview(&self) -> Vec<Event> {
        let mut v = self.hello_events();
        v.truncate(1);
        v.extend(self.heartbeat_events());
        v.push(self.bye_event());
        v
    }

    fn online(&self) -> Vec<HostInfo> {
        let now = Utc::now();
        self.registry
            .list()
            .iter()
            .filter(|n| (now - n.last_seen).num_seconds() < ONLINE_SECS)
            .map(HostInfo::from)
            .collect()
    }

    fn known(&self) -> Vec<HostInfo> {
        let mut hosts: BTreeMap<String, HostInfo> = self
            .cached()
            .into_iter()
            .map(|h| (h.name.clone(), h))
            .collect();
        for n in self.registry.list() {
            hosts.insert(n.name.clone(), HostInfo::from(&n));
        }
        let mut v: Vec<HostInfo> = hosts.into_values().collect();
        v.sort_by(|a, b| (a.role != "controller", &a.name).cmp(&(b.role != "controller", &b.name)));
        v
    }

    fn cached(&self) -> Vec<HostInfo> {
        match self.db.secret::<Vec<HostInfo>>(HOSTS) {
            Ok(v) => v.unwrap_or_default(),
            Err(e) => {
                tracing::debug!("usage statistics: cached hosts: {e}");
                Vec::new()
            }
        }
    }

    fn save(&self) {
        let hosts: Vec<HostInfo> = self.registry.list().iter().map(HostInfo::from).collect();
        if hosts.is_empty() {
            return;
        }
        if let Err(e) = self.db.set_secret(HOSTS, Some(&hosts)) {
            tracing::debug!("usage statistics: saving hosts: {e}");
        }
    }

    fn hello_events(&self) -> Vec<Event> {
        events("hello", &self.known(), &self.cluster_id)
    }

    fn heartbeat_events(&self) -> Vec<Event> {
        events("heartbeat", &self.online(), &self.cluster_id)
    }

    fn bye_event(&self) -> Event {
        bye(
            &self.cluster_id,
            &self.name,
            self.started.elapsed().as_secs(),
        )
    }

    async fn post(&self, events: &[Event]) -> anyhow::Result<usize> {
        // OpenPanel takes one event per request
        for event in events {
            self.http
                .post(&self.url)
                .header("openpanel-client-id", CLIENT_ID)
                .header("origin", ORIGIN)
                .json(event)
                .send()
                .await?
                .error_for_status()?;
        }
        Ok(events.len())
    }

    async fn report(&self, kind: Report) -> anyhow::Result<usize> {
        if !self.enabled() {
            return Ok(0);
        }
        let events = match kind {
            Report::Hello => self.hello_events(),
            Report::Heartbeat => {
                self.save();
                self.heartbeat_events()
            }
        };
        self.post(&events).await
    }

    pub async fn bye(&self) {
        self.save();
        if !self.enabled() {
            return;
        }
        let ev = [self.bye_event()];
        match tokio::time::timeout(BYE_TIMEOUT, self.post(&ev)).await {
            Ok(Ok(_)) => tracing::debug!("usage statistics: sent bye"),
            Ok(Err(e)) => tracing::debug!("usage statistics: bye: {e}"),
            Err(_) => tracing::debug!("usage statistics: bye timed out"),
        }
    }

    pub async fn run(self: Arc<Self>) {
        tokio::time::sleep(HELLO_AFTER).await;
        let mut next = Report::Hello;
        loop {
            let mut wait = EVERY;
            if self.enabled() {
                match self.report(next).await {
                    Ok(n) => {
                        tracing::debug!("usage statistics: sent {n} {next:?} events");
                        *self.status.lock() = Status {
                            last_sent: Some(Utc::now()),
                            last_error: None,
                        };
                        next = Report::Heartbeat;
                    }
                    Err(e) => {
                        tracing::debug!("usage statistics: {e}");
                        self.status.lock().last_error = Some(e.to_string());
                        wait = RETRY;
                    }
                }
            }
            tokio::time::sleep(wait).await;
        }
    }
}

pub fn events(name: &str, hosts: &[HostInfo], cluster_id: &str) -> Vec<Event> {
    let cluster = anonymous_cluster(cluster_id);
    hosts
        .iter()
        .map(|h| {
            let sys = &h.system;
            let or_unknown = |s: &str| {
                if s.is_empty() {
                    "unknown".to_string()
                } else {
                    s.to_string()
                }
            };
            let host = anonymous_host(cluster_id, &h.name);
            let properties = BTreeMap::from([
                ("role".into(), json!(h.role)),
                ("version".into(), json!(cut(&h.version, 50))),
                ("cluster".into(), json!(cluster)),
                ("host".into(), json!(host)),
                ("os".into(), json!(cut(&or_unknown(&sys.os_name), 30))),
                (
                    "os_version".into(),
                    json!(cut(&or_unknown(&sys.os_version), 100)),
                ),
                ("kernel".into(), json!(or_unknown(&cut(&sys.kernel, 100)))),
                ("nodes".into(), json!(hosts.len())),
                ("debug".into(), json!(cfg!(debug_assertions))),
            ]);
            Event {
                kind: "track".into(),
                payload: Payload {
                    name: name.into(),
                    profile_id: host,
                    properties,
                },
            }
        })
        .collect()
}

pub fn bye(cluster_id: &str, controller: &str, uptime_secs: u64) -> Event {
    Event {
        kind: "track".into(),
        payload: Payload {
            name: "bye".into(),
            profile_id: anonymous_host(cluster_id, controller),
            properties: BTreeMap::from([("uptime_secs".into(), json!(uptime_secs))]),
        },
    }
}

fn anonymous_cluster(cluster_id: &str) -> String {
    hex::encode(&Sha256::digest(format!("warrendns cluster\n{cluster_id}"))[..8])
}

fn anonymous_host(cluster_id: &str, host: &str) -> String {
    hex::encode(&Sha256::digest(format!("warrendns host\n{cluster_id}\n{host}"))[..8])
}

fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Settings;
    use crate::system::SystemInfo;

    fn host(name: &str, role: &str) -> NodeStatus {
        let mut n = NodeStatus::offline(name);
        n.role = role.into();
        n.address = "10.1.2.3:53".into();
        n.software_version = "1.4.0".into();
        n.last_seen = Utc::now();
        n.system = Some(SystemInfo {
            os_name: "Debian GNU/Linux".into(),
            os_version: "12".into(),
            kernel: "Linux 6.1.0-28-amd64".into(),
            arch: "x86_64".into(),
            cpus: 4,
            memory_bytes: 8 << 30,
            uptime_secs: 3600,
            install: "package".into(),
        });
        n
    }

    #[test]
    fn heartbeat_has_no_names_or_addresses() {
        let hosts = [
            host("dns-primary", "controller"),
            host("dns-branch", "node"),
        ];
        let infos: Vec<HostInfo> = hosts.iter().map(HostInfo::from).collect();
        let ev = events("heartbeat", &infos, "secret-cluster-id");
        assert_eq!(ev.len(), 2);
        let text = serde_json::to_string(&ev).unwrap();
        for leak in [
            "dns-primary",
            "dns-branch",
            "10.1.2.3",
            "192.168.7.20",
            "9.9.9.9",
            "corp.example.lan",
            "www",
            "Quad9",
            "secret-cluster-id",
        ] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
        let p = &ev[0].payload.properties;
        assert_eq!(p["role"], "controller");
        let keys: Vec<&str> = p.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "cluster",
                "debug",
                "host",
                "kernel",
                "nodes",
                "os",
                "os_version",
                "role",
                "version"
            ]
        );
        assert_eq!(p["nodes"], 2);
        assert_eq!(p["kernel"], "Linux 6.1.0-28-amd64");
        let cluster = p["cluster"].as_str().unwrap();
        assert_eq!(cluster.len(), 16);
        assert_eq!(ev[1].payload.properties["cluster"], cluster);
        assert_eq!(cluster, anonymous_cluster("secret-cluster-id"));
        assert_ne!(cluster, anonymous_cluster("another-cluster-id"));
        let host = p["host"].as_str().unwrap();
        assert_eq!(host.len(), 16);
        assert_ne!(ev[1].payload.properties["host"], host);
        assert_eq!(ev[0].payload.profile_id, host);
        assert_ne!(host, cluster);
        assert_eq!(host, anonymous_host("secret-cluster-id", "dns-primary"));
        assert_ne!(host, anonymous_host("another-cluster-id", "dns-primary"));
        for v in ev.iter().flat_map(|e| e.payload.properties.values()) {
            assert!(v.is_string() || v.is_number() || v.is_boolean(), "{v}");
        }
    }

    #[test]
    fn json_matches_the_openpanel_api() {
        let ev = events("heartbeat", &[HostInfo::from(&host("dns1", "node"))], "c");
        let v = serde_json::to_value(&ev).unwrap();
        let e = &v[0];
        assert_eq!(e["type"], "track");
        assert_eq!(e["payload"]["name"], "heartbeat");
        assert_eq!(e["payload"]["profileId"], anonymous_host("c", "dns1"));
        assert!(e["payload"]["properties"].is_object(), "{e}");
    }

    #[test]
    fn settings_without_the_field_keep_telemetry_on() {
        let s: Settings = serde_json::from_str("{\"dnssec\": false}").unwrap();
        assert!(s.telemetry);
        assert!(Settings::default().telemetry);
    }

    async fn mock() -> (String, Arc<Mutex<Vec<(String, Value)>>>) {
        let got: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let g = got.clone();
        let app = axum::Router::new().route(
            "/track",
            axum::routing::post(
                move |headers: axum::http::HeaderMap, axum::Json(body): axum::Json<Value>| {
                    let g = g.clone();
                    async move {
                        let key = headers
                            .get("openpanel-client-id")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
                        assert_eq!(headers["origin"], ORIGIN);
                        g.lock().push((key, body));
                        axum::Json(json!({}))
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });
        (format!("http://{addr}"), got)
    }

    async fn setup(telemetry: bool, env_off: bool, url: &str) -> Arc<Analytics> {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        store
            .update(|s| {
                s.settings.telemetry = telemetry;
                Ok(())
            })
            .unwrap();
        let registry = Registry::new();
        registry.update(host("dns1", "controller"));
        registry.update(host("dns2", "node"));
        Analytics::with_host(&db, store, registry, "dns1", env_off, url).unwrap()
    }

    #[tokio::test]
    async fn sends_one_heartbeat_per_host() {
        let (url, got) = mock().await;
        let a = setup(true, false, &url).await;
        assert_eq!(a.report(Report::Heartbeat).await.unwrap(), 2);
        let got = got.lock();
        assert_eq!(got.len(), 2);
        for (client, body) in got.iter() {
            assert_eq!(client, CLIENT_ID);
            assert_eq!(body["type"], "track");
        }
    }

    #[tokio::test]
    async fn sends_nothing_when_turned_off() {
        let (url, got) = mock().await;
        let a = setup(false, false, &url).await;
        assert!(!a.enabled());
        assert_eq!(a.report(Report::Heartbeat).await.unwrap(), 0);
        let b = setup(true, true, &url).await;
        assert!(!b.enabled());
        assert_eq!(b.report(Report::Hello).await.unwrap(), 0);
        b.bye().await;
        assert!(got.lock().is_empty());
    }

    #[tokio::test]
    async fn keeps_the_cluster_id() {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        let a = Analytics::with_host(
            &db,
            store.clone(),
            Registry::new(),
            "dns1",
            false,
            "http://x",
        )
        .unwrap();
        let b =
            Analytics::with_host(&db, store, Registry::new(), "dns1", false, "http://x").unwrap();
        assert_eq!(a.cluster_id, b.cluster_id);
        assert_eq!(a.cluster_id.len(), 32);
    }

    fn names(events: &[Event]) -> Vec<(String, String)> {
        events
            .iter()
            .map(|e| {
                (
                    e.payload.name.clone(),
                    e.payload.properties["host"].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn hello_uses_the_hosts_saved_before_the_restart() {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        let before = Registry::new();
        before.update(host("dns1", "controller"));
        before.update(host("dns2", "node"));
        let mut gone = host("dns3", "node");
        gone.last_seen = Utc::now() - chrono::Duration::hours(2);
        before.update(gone);
        let a =
            Analytics::with_host(&db, store.clone(), before, "dns1", false, "http://x").unwrap();
        a.save();

        let after = Registry::new();
        let mut ctl = host("dns1", "controller");
        ctl.software_version = "1.5.0".into();
        after.update(ctl);
        let b = Analytics::with_host(&db, store, after, "dns1", false, "http://x").unwrap();
        let hello = b.hello_events();
        let h = |n: &str| anonymous_host(&b.cluster_id, n);
        assert_eq!(
            names(&hello),
            [
                ("hello".to_string(), h("dns1")),
                ("hello".to_string(), h("dns2")),
                ("hello".to_string(), h("dns3")),
            ]
        );
        assert_eq!(hello[0].payload.properties["version"], "1.5.0");
        assert_eq!(hello[1].payload.properties["version"], "1.4.0");
        assert_eq!(hello[0].payload.properties["nodes"], 3);
        assert_eq!(
            names(&b.heartbeat_events()),
            [("heartbeat".to_string(), h("dns1"))]
        );
    }

    #[test]
    fn bye_has_only_the_uptime() {
        let ev = bye("c", "dns1", 3600);
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["type"], "track");
        assert_eq!(v["payload"]["name"], "bye");
        assert_eq!(v["payload"]["profileId"], anonymous_host("c", "dns1"));
        assert_eq!(v["payload"]["properties"], json!({ "uptime_secs": 3600 }));
    }

    #[tokio::test]
    async fn sends_hello_and_bye() {
        let (url, got) = mock().await;
        let a = setup(true, false, &url).await;
        assert_eq!(a.report(Report::Hello).await.unwrap(), 2);
        a.bye().await;
        let got = got.lock();
        let sent: Vec<&str> = got
            .iter()
            .map(|(_, b)| b["payload"]["name"].as_str().unwrap())
            .collect();
        assert_eq!(sent, ["hello", "hello", "bye"]);
    }
}
