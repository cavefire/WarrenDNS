use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};

use crate::model::{Rule, State};

#[derive(Default)]
pub struct List {
    pub id: String,
    pub name: String,
    exact: HashSet<Box<str>>,
    suffix: HashSet<Box<str>>,
    allow: HashSet<Box<str>>,
    pub rules: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ListStatus {
    pub id: String,
    pub name: String,
    pub rules: usize,
    pub updated_at: Option<DateTime<Utc>>,
    pub error: Option<String>,
}

pub enum Verdict {
    Pass,
    Allowed(String),
    Blocked(String),
}

fn strip_comment(line: &str) -> &str {
    let line = line.trim();
    if line.starts_with('#') || line.starts_with('!') || line.starts_with('[') {
        return "";
    }
    match line.find(" #") {
        Some(i) => line[..i].trim(),
        None => line,
    }
}

fn clean_domain(s: &str) -> Option<Box<str>> {
    let s = s.trim().trim_end_matches('.').to_ascii_lowercase();
    if s.is_empty() || s.len() > 253 || !s.contains('.') && s != "localhost" {
        return None;
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_')
    {
        return None;
    }
    if matches!(
        s.as_str(),
        "localhost"
            | "localhost.localdomain"
            | "local"
            | "broadcasthost"
            | "ip6-localhost"
            | "ip6-loopback"
    ) {
        return None;
    }
    Some(s.into_boxed_str())
}

impl List {
    pub fn parse(id: &str, name: &str, text: &str) -> List {
        let mut l = List {
            id: id.into(),
            name: name.into(),
            ..Default::default()
        };
        for raw in text.lines() {
            let line = strip_comment(raw);
            if line.is_empty() {
                continue;
            }
            // adblock. skip $modifiers and paths, those are for browsers and don't map to DNS
            if let Some(rest) = line.strip_prefix("@@||") {
                if let Some(d) = rest.strip_suffix('^').and_then(clean_domain) {
                    l.allow.insert(d);
                    l.rules += 1;
                }
                continue;
            }
            if let Some(rest) = line.strip_prefix("||") {
                let rest = rest.strip_suffix("$important").unwrap_or(rest);
                if let Some(d) = rest.strip_suffix('^').and_then(clean_domain) {
                    l.suffix.insert(d);
                    l.rules += 1;
                }
                continue;
            }
            if line.starts_with('/') || line.starts_with('@') || line.contains('$') {
                continue;
            }
            let mut parts = line.split_whitespace();
            let first = parts.next().unwrap_or("");
            if first.parse::<std::net::IpAddr>().is_ok() {
                // hosts file, ip name [name...]
                for d in parts.filter_map(clean_domain) {
                    l.exact.insert(d);
                    l.rules += 1;
                }
            } else if parts.next().is_none()
                && let Some(d) = clean_domain(first)
            {
                l.exact.insert(d);
                l.rules += 1;
            }
        }
        l
    }

    fn blocks(&self, name: &str) -> Option<String> {
        if self.exact.contains(name) {
            return Some(name.to_string());
        }
        for suffix in suffixes(name) {
            if self.suffix.contains(suffix) {
                return Some(format!("||{suffix}^"));
            }
        }
        None
    }

    fn allows(&self, name: &str) -> Option<String> {
        suffixes(name)
            .find(|s| self.allow.contains(*s))
            .map(|s| format!("@@||{s}^"))
    }
}

fn suffixes(name: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(name), |n| n.find('.').map(|i| &n[i + 1..]))
}

#[derive(Default)]
struct Custom {
    allow_exact: HashMap<String, String>,
    allow_suffix: HashMap<String, String>,
    block_exact: HashMap<String, String>,
    block_suffix: HashMap<String, String>,
}

impl Custom {
    fn build(rules: &[Rule]) -> Custom {
        let mut c = Custom::default();
        for r in rules.iter().filter(|r| r.enabled) {
            let (exact, domain) = match r.pattern.strip_prefix('|') {
                Some(d) => (true, d.to_string()),
                None => (false, r.pattern.clone()),
            };
            let map = match (r.action.as_str(), exact) {
                ("allow", true) => &mut c.allow_exact,
                ("allow", false) => &mut c.allow_suffix,
                (_, true) => &mut c.block_exact,
                (_, false) => &mut c.block_suffix,
            };
            map.insert(domain, r.pattern.clone());
        }
        c
    }

    fn find(
        exact: &HashMap<String, String>,
        suffix: &HashMap<String, String>,
        name: &str,
    ) -> Option<String> {
        if let Some(p) = exact.get(name) {
            return Some(p.clone());
        }
        suffixes(name).find_map(|s| suffix.get(s).cloned())
    }
}

#[derive(Default)]
pub struct Matcher {
    // same order as state.blocklists, index = bit in client mask
    lists: Vec<Arc<List>>,
    custom: Custom,
}

impl Matcher {
    pub fn check(&self, name: &str, mask: u64) -> Verdict {
        let name = name.trim_end_matches('.');
        if let Some(p) = Custom::find(&self.custom.allow_exact, &self.custom.allow_suffix, name) {
            return Verdict::Allowed(format!("custom allow rule \"{p}\""));
        }
        if let Some(p) = Custom::find(&self.custom.block_exact, &self.custom.block_suffix, name) {
            return Verdict::Blocked(format!("custom block rule \"{p}\""));
        }
        let active = || {
            self.lists
                .iter()
                .enumerate()
                .filter(|(i, _)| *i >= 64 || mask & (1 << i) != 0)
                .map(|(_, l)| l)
        };
        for l in active() {
            if let Some(r) = l.allows(name) {
                return Verdict::Allowed(format!("exception \"{r}\" in list \"{}\"", l.name));
            }
        }
        for l in active() {
            if let Some(r) = l.blocks(name) {
                return Verdict::Blocked(format!("rule \"{r}\" in list \"{}\"", l.name));
            }
        }
        Verdict::Pass
    }
}

pub struct Blocker {
    dir: PathBuf,
    matcher: RwLock<Arc<Matcher>>,
    parsed: Mutex<HashMap<String, (String, Arc<List>)>>, // id -> (url, list)
    status: Mutex<HashMap<String, ListStatus>>,
    http: reqwest::Client,
    refresh_now: tokio::sync::Notify,
}

impl Blocker {
    pub fn new(dir: PathBuf) -> Arc<Blocker> {
        std::fs::create_dir_all(&dir).ok();
        Arc::new(Blocker {
            dir,
            matcher: RwLock::new(Arc::new(Matcher::default())),
            parsed: Mutex::new(HashMap::new()),
            status: Mutex::new(HashMap::new()),
            http: reqwest::Client::builder()
                .tls_backend_preconfigured(crate::dns::upstream::tls_client_config(&[
                    b"h2",
                    b"http/1.1",
                ]))
                .timeout(Duration::from_secs(120))
                .user_agent(concat!("warrendns/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("http client"),
            refresh_now: tokio::sync::Notify::new(),
        })
    }

    pub fn matcher(&self) -> Arc<Matcher> {
        self.matcher.read().clone()
    }

    pub fn status(&self) -> Vec<ListStatus> {
        let mut v: Vec<ListStatus> = self.status.lock().values().cloned().collect();
        v.sort_by(|a, b| a.name.cmp(&b.name));
        v
    }

    pub fn refresh(&self) {
        self.refresh_now.notify_one();
    }

    pub async fn run(self: Arc<Self>, mut rx: tokio::sync::watch::Receiver<Arc<State>>) {
        let mut force = false;
        loop {
            let state = rx.borrow_and_update().clone();
            self.sync(&state, force).await;
            force = false;
            tokio::select! {
                r = rx.changed() => if r.is_err() { return },
                _ = tokio::time::sleep(Duration::from_secs(3600)) => {},
                _ = self.refresh_now.notified() => force = true,
            }
        }
    }

    async fn sync(&self, state: &State, force: bool) {
        let max_age = Duration::from_secs(state.settings.blocklist_refresh_hours as u64 * 3600);
        let enabled: Vec<_> = state
            .blocklists
            .iter()
            .filter(|b| b.enabled)
            .cloned()
            .collect();
        let mut parsed = self.parsed.lock().clone();
        parsed.retain(|id, _| enabled.iter().any(|b| &b.id == id));
        self.status
            .lock()
            .retain(|id, _| enabled.iter().any(|b| &b.id == id));

        for b in &enabled {
            let path = self.dir.join(format!("{}.txt", b.id));
            let url_path = self.dir.join(format!("{}.url", b.id));
            let cached_url = std::fs::read_to_string(&url_path).unwrap_or_default();
            let age = std::fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| SystemTime::now().duration_since(t).ok());
            let fresh = cached_url == b.url && age.is_some_and(|a| a < max_age);
            let mut error = None;
            if force || !fresh {
                tracing::info!("downloading blocklist {} ({})", b.name, b.url);
                match self.download(&b.url).await {
                    Ok(text) => {
                        let _ = crate::store::write_atomic(&path, text.as_bytes());
                        let _ = std::fs::write(&url_path, &b.url);
                        parsed.remove(&b.id);
                    }
                    Err(e) => {
                        tracing::warn!("blocklist {}: {e:#}", b.name);
                        error = Some(format!("{e:#}"));
                    }
                }
            }
            let need_parse = parsed.get(&b.id).is_none_or(|(u, _)| u != &b.url);
            if need_parse
                && std::fs::read_to_string(&url_path).unwrap_or_default() == b.url
                && let Ok(text) = tokio::fs::read_to_string(&path).await
            {
                let (id, name) = (b.id.clone(), b.name.clone());
                let list = tokio::task::spawn_blocking(move || List::parse(&id, &name, &text))
                    .await
                    .unwrap_or_default();
                parsed.insert(b.id.clone(), (b.url.clone(), Arc::new(list)));
            }
            let updated_at = std::fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .map(DateTime::<Utc>::from);
            let rules = parsed.get(&b.id).map(|(_, l)| l.rules).unwrap_or(0);
            self.status.lock().insert(
                b.id.clone(),
                ListStatus {
                    id: b.id.clone(),
                    name: b.name.clone(),
                    rules,
                    updated_at,
                    error,
                },
            );
        }

        let lists = enabled
            .iter()
            .map(|b| {
                parsed
                    .get(&b.id)
                    .map(|(_, l)| {
                        if l.name == b.name {
                            l.clone()
                        } else {
                            Arc::new(List {
                                id: l.id.clone(),
                                name: b.name.clone(),
                                exact: l.exact.clone(),
                                suffix: l.suffix.clone(),
                                allow: l.allow.clone(),
                                rules: l.rules,
                            })
                        }
                    })
                    .unwrap_or_else(|| {
                        Arc::new(List {
                            id: b.id.clone(),
                            name: b.name.clone(),
                            ..Default::default()
                        })
                    })
            })
            .collect();
        *self.parsed.lock() = parsed;
        *self.matcher.write() = Arc::new(Matcher {
            lists,
            custom: Custom::build(&state.rules),
        });
    }

    async fn download(&self, url: &str) -> anyhow::Result<String> {
        let resp = self.http.get(url).send().await?.error_for_status()?;
        let text = resp.text().await?;
        if text.len() > 200 * 1024 * 1024 {
            anyhow::bail!("list is larger than 200 MB");
        }
        Ok(text)
    }

    #[cfg(test)]
    pub fn matcher_from(lists: Vec<List>, rules: &[Rule]) -> Matcher {
        Matcher {
            lists: lists.into_iter().map(Arc::new).collect(),
            custom: Custom::build(rules),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_formats() {
        let text = "# comment\n0.0.0.0 ads.example.com tracker.example.com\n127.0.0.1 localhost\n||doubleclick.net^\n@@||good.doubleclick.net^\nplain.example.org\n||path.example/foo^\n/regex/\nexample.net$third-party\n";
        let l = List::parse("1", "test", text);
        assert_eq!(l.rules, 5);
        let m = Blocker::matcher_from(vec![l], &[]);
        assert!(matches!(
            m.check("ads.example.com.", 1),
            Verdict::Blocked(_)
        ));
        assert!(matches!(m.check("sub.ads.example.com", 1), Verdict::Pass));
        assert!(matches!(
            m.check("x.y.doubleclick.net", 1),
            Verdict::Blocked(_)
        ));
        assert!(matches!(
            m.check("good.doubleclick.net", 1),
            Verdict::Allowed(_)
        ));
        assert!(matches!(
            m.check("plain.example.org", 1),
            Verdict::Blocked(_)
        ));
        assert!(matches!(m.check("ads.example.com", 0), Verdict::Pass));
    }

    #[test]
    fn custom_rules_win() {
        let l = List::parse("1", "test", "||ads.com^\n");
        let rules = vec![
            Rule {
                id: "a".into(),
                action: "allow".into(),
                pattern: "ok.ads.com".into(),
                enabled: true,
                comment: String::new(),
            },
            Rule {
                id: "b".into(),
                action: "block".into(),
                pattern: "|exact.org".into(),
                enabled: true,
                comment: String::new(),
            },
        ];
        let m = Blocker::matcher_from(vec![l], &rules);
        assert!(matches!(m.check("ok.ads.com", 1), Verdict::Allowed(_)));
        assert!(matches!(m.check("x.ok.ads.com", 1), Verdict::Allowed(_)));
        assert!(matches!(m.check("other.ads.com", 1), Verdict::Blocked(_)));
        assert!(matches!(m.check("exact.org", 0), Verdict::Blocked(_)));
        assert!(matches!(m.check("sub.exact.org", 0), Verdict::Pass));
    }
}
