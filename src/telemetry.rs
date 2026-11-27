use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use prometheus::{
    Encoder, HistogramOpts, HistogramVec, IntCounterVec, IntGauge, Opts, Registry, TextEncoder,
};
use serde::{Deserialize, Serialize};

use crate::db::Db;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub time: DateTime<Utc>,
    pub node: String,
    pub client: String,
    pub name: String,
    #[serde(rename = "type")]
    pub qtype: String,
    pub status: String,
    pub rcode: String,
    pub answer: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub upstream: String,
    pub duration_us: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Bucket {
    // unix minutes
    pub minute: i64,
    pub total: u64,
    pub blocked: u64,
    pub cached: u64,
    pub local: u64,
    pub forwarded: u64,
    pub upstream: u64,
    pub errors: u64,
}

impl Bucket {
    fn add(&mut self, o: &Bucket) {
        self.total += o.total;
        self.blocked += o.blocked;
        self.cached += o.cached;
        self.local += o.local;
        self.forwarded += o.forwarded;
        self.upstream += o.upstream;
        self.errors += o.errors;
    }

    fn count(&mut self, status: &str) {
        self.total += 1;
        match status {
            "blocked" => self.blocked += 1,
            "cached" => self.cached += 1,
            "local" => self.local += 1,
            "forwarded" => self.forwarded += 1,
            "upstream" => self.upstream += 1,
            "error" | "refused" => self.errors += 1,
            _ => {}
        }
    }
}

pub struct Metrics {
    pub registry: Registry,
    pub queries: IntCounterVec,
    pub upstream_duration: HistogramVec,
    pub upstream_errors: IntCounterVec,
    pub config_version: IntGauge,
    pub blocklist_rules: IntGauge,
    pub cache_entries: IntGauge,
}

impl Metrics {
    fn new() -> Metrics {
        let registry = Registry::new();
        let queries = IntCounterVec::new(
            Opts::new("warrendns_queries_total", "DNS queries by type and result"),
            &["type", "status"],
        )
        .unwrap();
        let upstream_duration = HistogramVec::new(
            HistogramOpts::new(
                "warrendns_upstream_duration_seconds",
                "Upstream and forwarder response time",
            )
            .buckets(vec![
                0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5,
            ]),
            &["upstream"],
        )
        .unwrap();
        let upstream_errors = IntCounterVec::new(
            Opts::new(
                "warrendns_upstream_errors_total",
                "Failed upstream exchanges",
            ),
            &["upstream"],
        )
        .unwrap();
        let config_version = IntGauge::new(
            "warrendns_config_version",
            "Version of the active configuration",
        )
        .unwrap();
        let blocklist_rules =
            IntGauge::new("warrendns_blocklist_rules", "Rules loaded from blocklists").unwrap();
        let cache_entries =
            IntGauge::new("warrendns_cache_entries", "Entries in the response cache").unwrap();
        for c in [
            Box::new(queries.clone()) as Box<dyn prometheus::core::Collector>,
            Box::new(upstream_duration.clone()),
            Box::new(upstream_errors.clone()),
            Box::new(config_version.clone()),
            Box::new(blocklist_rules.clone()),
            Box::new(cache_entries.clone()),
        ] {
            registry.register(c).unwrap();
        }
        Metrics {
            registry,
            queries,
            upstream_duration,
            upstream_errors,
            config_version,
            blocklist_rules,
            cache_entries,
        }
    }

    pub fn render(&self) -> String {
        let mut buf = Vec::new();
        TextEncoder::new()
            .encode(&self.registry.gather(), &mut buf)
            .ok();
        String::from_utf8(buf).unwrap_or_default()
    }
}

pub struct Telemetry {
    pub node: String,
    aggregate: bool,
    log: Mutex<VecDeque<Entry>>,
    log_cap: usize,
    series: Mutex<BTreeMap<i64, Bucket>>,
    outbox_log: Mutex<Vec<Entry>>,
    outbox_series: Mutex<BTreeMap<i64, Bucket>>,
    // Set by load(), nothing gets queued for the db before that
    persist: AtomicBool,
    unsaved_log: Mutex<Vec<Entry>>,
    unsaved_minutes: Mutex<BTreeSet<i64>>,
    pub total: AtomicU64,
    pub metrics: Metrics,
}

const OUTBOX_CAP: usize = 20_000;
const SERIES_MINUTES: i64 = 24 * 60;

impl Telemetry {
    pub fn new(node: &str, aggregate: bool, log_cap: usize) -> Telemetry {
        Telemetry {
            node: node.into(),
            aggregate,
            log: Mutex::new(VecDeque::with_capacity(1024)),
            log_cap,
            series: Mutex::new(BTreeMap::new()),
            outbox_log: Mutex::new(Vec::new()),
            outbox_series: Mutex::new(BTreeMap::new()),
            persist: AtomicBool::new(false),
            unsaved_log: Mutex::new(Vec::new()),
            unsaved_minutes: Mutex::new(BTreeSet::new()),
            total: AtomicU64::new(0),
            metrics: Metrics::new(),
        }
    }

    pub fn record(&self, e: Entry) {
        self.total.fetch_add(1, Ordering::Relaxed);
        self.metrics
            .queries
            .with_label_values(&[e.qtype.as_str(), e.status.as_str()])
            .inc();
        let minute = e.time.timestamp() / 60;
        {
            let mut s = self.series.lock();
            s.entry(minute)
                .or_insert_with(|| Bucket {
                    minute,
                    ..Default::default()
                })
                .count(&e.status);
            trim_series(&mut s, minute);
        }
        if self.persist.load(Ordering::Relaxed) {
            self.unsaved_minutes.lock().insert(minute);
        }
        if !self.aggregate {
            self.outbox_series
                .lock()
                .entry(minute)
                .or_insert_with(|| Bucket {
                    minute,
                    ..Default::default()
                })
                .count(&e.status);
            let mut ob = self.outbox_log.lock();
            if ob.len() >= OUTBOX_CAP {
                ob.remove(0);
            }
            ob.push(e.clone());
        }
        self.push_log(e);
    }

    fn push_log(&self, e: Entry) {
        if self.persist.load(Ordering::Relaxed) {
            self.unsaved_log.lock().push(e.clone());
        }
        let mut log = self.log.lock();
        if log.len() >= self.log_cap {
            log.pop_front();
        }
        log.push_back(e);
    }

    pub fn drain_outbox(&self) -> (Vec<Entry>, Vec<Bucket>) {
        let logs = std::mem::take(&mut *self.outbox_log.lock());
        let buckets = std::mem::take(&mut *self.outbox_series.lock())
            .into_values()
            .collect();
        (logs, buckets)
    }

    pub fn requeue(&self, logs: Vec<Entry>, buckets: Vec<Bucket>) {
        let mut ob = self.outbox_log.lock();
        let mut merged = logs;
        merged.append(&mut ob);
        let skip = merged.len().saturating_sub(OUTBOX_CAP);
        *ob = merged.into_iter().skip(skip).collect();
        let mut os = self.outbox_series.lock();
        for b in buckets {
            os.entry(b.minute)
                .or_insert_with(|| Bucket {
                    minute: b.minute,
                    ..Default::default()
                })
                .add(&b);
        }
    }

    pub fn ingest(&self, logs: Vec<Entry>, buckets: Vec<Bucket>) {
        let now = Utc::now().timestamp() / 60;
        {
            let mut s = self.series.lock();
            let mut unsaved = self.unsaved_minutes.lock();
            for b in buckets {
                if b.minute > now - SERIES_MINUTES {
                    if self.persist.load(Ordering::Relaxed) {
                        unsaved.insert(b.minute);
                    }
                    s.entry(b.minute)
                        .or_insert_with(|| Bucket {
                            minute: b.minute,
                            ..Default::default()
                        })
                        .add(&b);
                }
            }
            trim_series(&mut s, now);
        }
        if self.persist.load(Ordering::Relaxed) {
            self.unsaved_log.lock().extend(logs.iter().cloned());
        }
        let mut log = self.log.lock();
        for e in logs {
            if log.len() >= self.log_cap {
                log.pop_front();
            }
            log.push_back(e);
        }
        // reports come in batches
        if log.len() > 1
            && !log
                .iter()
                .zip(log.iter().skip(1))
                .all(|(a, b)| a.time <= b.time)
        {
            log.make_contiguous().sort_by_key(|e| e.time);
        }
    }

    pub fn load(&self, db: &Db) -> anyhow::Result<()> {
        let since = Utc::now().timestamp() / 60 - SERIES_MINUTES;
        let (entries, buckets) = db.read(|c| {
            let mut stmt = c.prepare(
                "SELECT time, node, client, name, type, status, rcode, answer, reason, upstream, duration_us
                 FROM query_log ORDER BY id DESC LIMIT ?1",
            )?;
            let entries = stmt
                .query_map([self.log_cap as i64], |r| {
                    Ok(Entry {
                        time: r.get(0)?,
                        node: r.get(1)?,
                        client: r.get(2)?,
                        name: r.get(3)?,
                        qtype: r.get(4)?,
                        status: r.get(5)?,
                        rcode: r.get(6)?,
                        answer: r.get(7)?,
                        reason: r.get(8)?,
                        upstream: r.get(9)?,
                        duration_us: r.get::<_, i64>(10)? as u64,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let mut stmt = c.prepare(
                "SELECT minute, total, blocked, cached, local, forwarded, upstream, errors
                 FROM query_stats WHERE minute > ?1",
            )?;
            let buckets = stmt
                .query_map([since], |r| {
                    Ok(Bucket {
                        minute: r.get(0)?,
                        total: r.get::<_, i64>(1)? as u64,
                        blocked: r.get::<_, i64>(2)? as u64,
                        cached: r.get::<_, i64>(3)? as u64,
                        local: r.get::<_, i64>(4)? as u64,
                        forwarded: r.get::<_, i64>(5)? as u64,
                        upstream: r.get::<_, i64>(6)? as u64,
                        errors: r.get::<_, i64>(7)? as u64,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((entries, buckets))
        })?;
        {
            let mut log = self.log.lock();
            log.extend(entries.into_iter().rev());
        }
        {
            let mut s = self.series.lock();
            for b in buckets {
                s.entry(b.minute)
                    .or_insert_with(|| Bucket {
                        minute: b.minute,
                        ..Default::default()
                    })
                    .add(&b);
            }
        }
        self.persist.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub async fn persist(self: Arc<Self>, db: Arc<Db>) {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let this = self.clone();
            let db = db.clone();
            match tokio::task::spawn_blocking(move || this.flush(&db)).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => tracing::warn!("saving query log: {e:#}"),
                Err(e) => tracing::warn!("saving query log: {e}"),
            }
        }
    }

    pub fn flush(&self, db: &Db) -> anyhow::Result<()> {
        let entries = std::mem::take(&mut *self.unsaved_log.lock());
        let minutes = std::mem::take(&mut *self.unsaved_minutes.lock());
        if entries.is_empty() && minutes.is_empty() {
            return Ok(());
        }
        let buckets: Vec<Bucket> = {
            let s = self.series.lock();
            minutes.iter().filter_map(|m| s.get(m).cloned()).collect()
        };
        let oldest = Utc::now().timestamp() / 60 - SERIES_MINUTES;
        db.write(|tx| {
            let mut ins = tx.prepare_cached(
                "INSERT INTO query_log (time, node, client, name, type, status, rcode, answer, reason, upstream, duration_us)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            )?;
            for e in &entries {
                ins.execute(rusqlite::params![
                    e.time,
                    e.node,
                    e.client,
                    e.name,
                    e.qtype,
                    e.status,
                    e.rcode,
                    e.answer,
                    e.reason,
                    e.upstream,
                    e.duration_us as i64
                ])?;
            }
            let mut up = tx.prepare_cached(
                "INSERT OR REPLACE INTO query_stats (minute, total, blocked, cached, local, forwarded, upstream, errors)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for b in &buckets {
                up.execute(rusqlite::params![
                    b.minute,
                    b.total as i64,
                    b.blocked as i64,
                    b.cached as i64,
                    b.local as i64,
                    b.forwarded as i64,
                    b.upstream as i64,
                    b.errors as i64
                ])?;
            }
            if !entries.is_empty() {
                tx.execute(
                    "DELETE FROM query_log WHERE id <= (SELECT max(id) FROM query_log) - ?1",
                    [self.log_cap as i64],
                )?;
            }
            tx.execute("DELETE FROM query_stats WHERE minute <= ?1", [oldest])?;
            Ok(())
        })
    }

    pub fn series(&self, minutes: i64) -> Vec<Bucket> {
        let now = Utc::now().timestamp() / 60;
        let s = self.series.lock();
        (now - minutes + 1..=now)
            .map(|m| {
                s.get(&m).cloned().unwrap_or(Bucket {
                    minute: m,
                    ..Default::default()
                })
            })
            .collect()
    }

    pub fn query(&self, f: &LogFilter) -> Vec<Entry> {
        let log = self.log.lock();
        let q = f.q.as_deref().map(str::to_lowercase);
        log.iter()
            .rev()
            .filter(|e| f.before.is_none_or(|b| e.time < b))
            .filter(|e| {
                q.as_deref().is_none_or(|q| {
                    e.name.contains(q)
                        || e.client.contains(q)
                        || e.answer.to_lowercase().contains(q)
                })
            })
            .filter(|e| f.client.as_deref().is_none_or(|c| e.client == c))
            .filter(|e| {
                f.qtype
                    .as_deref()
                    .is_none_or(|t| e.qtype.eq_ignore_ascii_case(t))
            })
            .filter(|e| f.status.as_deref().is_none_or(|s| e.status == s))
            .filter(|e| f.node.as_deref().is_none_or(|n| e.node == n))
            .skip(f.offset.unwrap_or(0))
            .take(f.limit.unwrap_or(200).min(2000))
            .cloned()
            .collect()
    }

    pub fn top(&self, since: DateTime<Utc>, n: usize) -> Tops {
        let log = self.log.lock();
        let mut clients: HashMap<&str, u64> = HashMap::new();
        let mut domains: HashMap<&str, u64> = HashMap::new();
        let mut blocked: HashMap<&str, u64> = HashMap::new();
        for e in log.iter().rev().take_while(|e| e.time >= since) {
            *clients.entry(&e.client).or_default() += 1;
            if e.status == "blocked" {
                *blocked.entry(&e.name).or_default() += 1;
            } else {
                *domains.entry(&e.name).or_default() += 1;
            }
        }
        let top = |m: HashMap<&str, u64>| {
            let mut v: Vec<(String, u64)> =
                m.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
            v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            v.truncate(n);
            v
        };
        Tops {
            clients: top(clients),
            domains: top(domains),
            blocked: top(blocked),
        }
    }
}

fn trim_series(s: &mut BTreeMap<i64, Bucket>, now: i64) {
    while s
        .first_key_value()
        .is_some_and(|(k, _)| *k <= now - SERIES_MINUTES)
    {
        s.pop_first();
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct LogFilter {
    pub q: Option<String>,
    pub client: Option<String>,
    #[serde(rename = "type")]
    pub qtype: Option<String>,
    pub status: Option<String>,
    pub node: Option<String>,
    pub before: Option<DateTime<Utc>>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Serialize)]
pub struct Tops {
    pub clients: Vec<(String, u64)>,
    pub domains: Vec<(String, u64)>,
    pub blocked: Vec<(String, u64)>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, status: &str) -> Entry {
        Entry {
            time: Utc::now(),
            node: "dns1".into(),
            client: "10.0.0.5".into(),
            name: name.into(),
            qtype: "A".into(),
            status: status.into(),
            rcode: "NoError".into(),
            answer: String::new(),
            reason: String::new(),
            upstream: String::new(),
            duration_us: 120,
        }
    }

    #[test]
    fn survives_restart() {
        let db = Db::memory();
        let t = Telemetry::new("dns1", true, 2);
        t.load(&db).unwrap();
        t.record(entry("a.example", "upstream"));
        t.record(entry("b.example", "blocked"));
        t.record(entry("c.example", "cached"));
        t.flush(&db).unwrap();

        let again = Telemetry::new("dns1", true, 2);
        again.load(&db).unwrap();
        let names: Vec<String> = again
            .query(&LogFilter::default())
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["c.example", "b.example"]);
        let total: u64 = again.series(5).iter().map(|b| b.total).sum();
        assert_eq!(total, 3);
    }

    #[test]
    fn query_pages_with_offset() {
        let t = Telemetry::new("dns1", true, 100);
        for i in 0..5 {
            t.record(entry(&format!("q{i}.example"), "upstream"));
        }
        t.record(entry("ad.example", "blocked"));
        let names = |f: LogFilter| t.query(&f).into_iter().map(|e| e.name).collect::<Vec<_>>();
        let page = |limit, offset| LogFilter {
            status: Some("upstream".into()),
            limit: Some(limit),
            offset: Some(offset),
            ..Default::default()
        };
        assert_eq!(names(page(2, 0)), ["q4.example", "q3.example"]);
        assert_eq!(names(page(2, 2)), ["q2.example", "q1.example"]);
        assert_eq!(names(page(10, 4)), ["q0.example"]);
        assert!(names(page(10, 5)).is_empty());
        let all = LogFilter {
            offset: Some(1),
            ..Default::default()
        };
        assert_eq!(names(all).len(), 5);
    }
}
