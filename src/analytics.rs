use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::cluster::{NodeStatus, Registry};
use crate::db::Db;
use crate::store::Store;

pub const HOST: &str = "https://tele.warrendns.net";
pub const APP_KEY: &str = "A-SH-8278924581";

const SDK_VERSION: &str = concat!("warrendns@", env!("CARGO_PKG_VERSION"));
const FIRST_AFTER: Duration = Duration::from_secs(60);
const EVERY: Duration = Duration::from_secs(24 * 3600);
// retry sooner after a failed report, an outage shouldn't cost a whole day
const RETRY: Duration = Duration::from_secs(3600);
// aptabase max per request
const BATCH: usize = 25;
const CLUSTER_ID: &str = "analytics_cluster_id";
const ONLINE_SECS: i64 = 60;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub timestamp: String,
    pub session_id: String,
    pub event_name: String,
    pub system_props: SystemProps,
    // strings and numbers only
    pub props: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemProps {
    pub is_debug: bool,
    pub locale: String,
    pub os_name: String,
    pub os_version: String,
    pub app_version: String,
    pub sdk_version: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Status {
    pub last_sent: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
}

pub struct Analytics {
    store: Arc<Store>,
    registry: Arc<Registry>,
    http: reqwest::Client,
    url: String,
    env_off: bool,
    cluster_id: String,
    status: Mutex<Status>,
}

impl Analytics {
    pub fn new(
        db: &Db,
        store: Arc<Store>,
        registry: Arc<Registry>,
        env_off: bool,
    ) -> anyhow::Result<Arc<Analytics>> {
        Analytics::with_host(db, store, registry, env_off, HOST)
    }

    fn with_host(
        db: &Db,
        store: Arc<Store>,
        registry: Arc<Registry>,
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
            url: format!("{}/api/v0/events", host.trim_end_matches('/')),
            env_off,
            cluster_id,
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
        let now = Utc::now();
        let hosts: Vec<NodeStatus> = self
            .registry
            .list()
            .into_iter()
            .filter(|n| (now - n.last_seen).num_seconds() < ONLINE_SECS)
            .collect();
        events(&hosts, &self.cluster_id, now)
    }

    pub async fn send(&self) -> anyhow::Result<usize> {
        if !self.enabled() {
            return Ok(0);
        }
        let events = self.preview();
        for chunk in events.chunks(BATCH) {
            self.http
                .post(&self.url)
                .header("App-Key", APP_KEY)
                .json(chunk)
                .send()
                .await?
                .error_for_status()?;
        }
        Ok(events.len())
    }

    pub async fn run(self: Arc<Self>) {
        tokio::time::sleep(FIRST_AFTER).await;
        loop {
            let mut wait = EVERY;
            if self.enabled() {
                match self.send().await {
                    Ok(n) => {
                        tracing::debug!("usage statistics: sent {n} events");
                        *self.status.lock() = Status {
                            last_sent: Some(Utc::now()),
                            last_error: None,
                        };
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

// cluster is the same on every host so controllers and nodes can be matched
pub fn events(hosts: &[NodeStatus], cluster_id: &str, now: DateTime<Utc>) -> Vec<Event> {
    let day = now.format("%Y-%m-%d").to_string();
    let cluster = anonymous_cluster(cluster_id);
    hosts
        .iter()
        .map(|n| {
            let sys = n.system.clone().unwrap_or_default();
            let or_unknown = |s: &str| {
                if s.is_empty() {
                    "unknown".to_string()
                } else {
                    s.to_string()
                }
            };
            let props = BTreeMap::from([
                ("role".into(), json!(n.role)),
                ("version".into(), json!(n.software_version)),
                ("cluster".into(), json!(cluster)),
                ("host".into(), json!(anonymous_host(cluster_id, &n.name))),
                ("os".into(), json!(or_unknown(&sys.os_name))),
                ("os_version".into(), json!(or_unknown(&sys.os_version))),
                ("kernel".into(), json!(or_unknown(&cut(&sys.kernel, 100)))),
                ("nodes".into(), json!(hosts.len())),
            ]);
            Event {
                timestamp: now.to_rfc3339_opts(SecondsFormat::Millis, true),
                session_id: session_id(cluster_id, &n.name, &day),
                event_name: "heartbeat".into(),
                system_props: SystemProps {
                    is_debug: cfg!(debug_assertions),
                    locale: "en".into(),
                    os_name: cut(&or_unknown(&sys.os_name), 30),
                    os_version: cut(&sys.os_version, 100),
                    app_version: cut(&n.software_version, 50),
                    sdk_version: SDK_VERSION.into(),
                },
                props,
            }
        })
        .collect()
}

fn anonymous_cluster(cluster_id: &str) -> String {
    hex::encode(&Sha256::digest(format!("warrendns cluster\n{cluster_id}"))[..8])
}

// stable per host, unlike the session id which changes daily
fn anonymous_host(cluster_id: &str, host: &str) -> String {
    hex::encode(&Sha256::digest(format!("warrendns host\n{cluster_id}\n{host}"))[..8])
}

// UUID-shaped or aptabase reads it as a numeric session id
fn session_id(cluster_id: &str, host: &str, day: &str) -> String {
    let h = hex::encode(&Sha256::digest(format!("{cluster_id}\n{host}\n{day}"))[..16]);
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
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
        let ev = events(&hosts, "secret-cluster-id", Utc::now());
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
        let p = &ev[0].props;
        assert_eq!(p["role"], "controller");
        let keys: Vec<&str> = p.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "cluster",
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
        assert_eq!(ev[1].props["cluster"], cluster);
        assert_eq!(cluster, anonymous_cluster("secret-cluster-id"));
        assert_ne!(cluster, anonymous_cluster("another-cluster-id"));
        let host = p["host"].as_str().unwrap();
        assert_eq!(host.len(), 16);
        assert_ne!(ev[1].props["host"], host);
        assert_ne!(host, cluster);
        assert_eq!(host, anonymous_host("secret-cluster-id", "dns-primary"));
        assert_ne!(host, anonymous_host("another-cluster-id", "dns-primary"));
        let later = events(
            &hosts,
            "secret-cluster-id",
            Utc::now() + chrono::Duration::days(3),
        );
        assert_eq!(later[0].props["host"], host);
        for v in ev.iter().flat_map(|e| e.props.values()) {
            assert!(v.is_string() || v.is_number(), "{v}");
        }
    }

    #[test]
    fn session_ids_differ_per_host_and_day() {
        let a = session_id("c", "dns1", "2026-10-02");
        assert_eq!(a.len(), 36);
        assert_eq!(a, session_id("c", "dns1", "2026-10-02"));
        assert_ne!(a, session_id("c", "dns2", "2026-10-02"));
        assert_ne!(a, session_id("c", "dns1", "2026-10-03"));
        assert_ne!(a, session_id("other", "dns1", "2026-10-02"));
    }

    #[test]
    fn json_matches_the_aptabase_api() {
        let ev = events(&[host("dns1", "node")], "c", Utc::now());
        let v = serde_json::to_value(&ev).unwrap();
        let e = &v[0];
        for k in [
            "timestamp",
            "sessionId",
            "eventName",
            "systemProps",
            "props",
        ] {
            assert!(e.get(k).is_some(), "{k} missing in {e}");
        }
        for k in [
            "isDebug",
            "locale",
            "osName",
            "osVersion",
            "appVersion",
            "sdkVersion",
        ] {
            assert!(e["systemProps"].get(k).is_some(), "{k} missing in {e}");
        }
        assert_eq!(e["eventName"], "heartbeat");
        assert!(e["timestamp"].as_str().unwrap().ends_with('Z'));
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
            "/api/v0/events",
            axum::routing::post(
                move |headers: axum::http::HeaderMap, axum::Json(body): axum::Json<Value>| {
                    let g = g.clone();
                    async move {
                        let key = headers
                            .get("App-Key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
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
        Analytics::with_host(&db, store, registry, env_off, url).unwrap()
    }

    #[tokio::test]
    async fn sends_one_heartbeat_per_host() {
        let (url, got) = mock().await;
        let a = setup(true, false, &url).await;
        assert_eq!(a.send().await.unwrap(), 2);
        let got = got.lock();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0, APP_KEY);
        assert_eq!(got[0].1.as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn sends_nothing_when_turned_off() {
        let (url, got) = mock().await;
        let a = setup(false, false, &url).await;
        assert!(!a.enabled());
        assert_eq!(a.send().await.unwrap(), 0);
        let b = setup(true, true, &url).await;
        assert!(!b.enabled());
        assert_eq!(b.send().await.unwrap(), 0);
        assert!(got.lock().is_empty());
    }

    #[tokio::test]
    async fn keeps_the_cluster_id() {
        let db = Db::memory();
        let store = Arc::new(Store::open(db.clone()).unwrap());
        let a =
            Analytics::with_host(&db, store.clone(), Registry::new(), false, "http://x").unwrap();
        let b = Analytics::with_host(&db, store, Registry::new(), false, "http://x").unwrap();
        assert_eq!(a.cluster_id, b.cluster_id);
        assert_eq!(a.cluster_id.len(), 32);
    }
}
