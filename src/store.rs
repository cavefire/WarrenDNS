use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use anyhow::Context;
use chrono::Utc;
use parking_lot::Mutex;
use rusqlite::{OptionalExtension, Transaction};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::sync::watch;

use crate::db::Db;
use crate::model::{self, Record, State, Zone};

pub const SAVE_FAILED: &str = "saving the configuration failed, see the server log";

pub struct Store {
    db: Arc<Db>,
    tx: watch::Sender<Arc<State>>,
    write_lock: Mutex<()>,
}

impl Store {
    pub fn open(db: Arc<Db>) -> anyhow::Result<Store> {
        let state = match db.read(load).context("reading configuration")? {
            Some(mut s) => {
                model::fix_reverse_override(&mut s);
                model::validate_state(&mut s)
                    .map_err(|e| anyhow::anyhow!("configuration in database: {e}"))?;
                s
            }
            None => {
                let s = State::initial();
                db.write(|tx| save(tx, None, &s))?;
                s
            }
        };
        let (tx, _) = watch::channel(Arc::new(state));
        Ok(Store {
            db,
            tx,
            write_lock: Mutex::new(()),
        })
    }

    pub fn exists(db: &Db) -> anyhow::Result<bool> {
        db.read(|c| {
            Ok(
                c.query_row("SELECT 1 FROM meta WHERE key = 'version'", [], |_| Ok(()))
                    .optional()?
                    .is_some(),
            )
        })
    }

    pub fn get(&self) -> Arc<State> {
        self.tx.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<Arc<State>> {
        self.tx.subscribe()
    }

    pub fn update<T>(
        &self,
        f: impl FnOnce(&mut State) -> Result<T, String>,
    ) -> Result<(T, Arc<State>), String> {
        let _guard = self.write_lock.lock();
        let prev = self.get();
        let mut next = (*prev).clone();
        let out = f(&mut next)?;
        model::validate_state(&mut next)?;
        next.version += 1;
        next.updated_at = Utc::now();
        self.db
            .write(|tx| save(tx, Some(&prev), &next))
            .map_err(|e| {
                tracing::error!("saving the configuration: {e:#}");
                SAVE_FAILED.to_string()
            })?;
        let next = Arc::new(next);
        self.tx.send_replace(next.clone());
        Ok((out, next))
    }

    // node snapshots + backup restore
    pub fn replace(&self, mut s: State, keep_version: bool) -> Result<Arc<State>, String> {
        let _guard = self.write_lock.lock();
        // Older controller or backup
        model::fix_reverse_override(&mut s);
        model::validate_state(&mut s)?;
        let prev = self.get();
        if !keep_version {
            s.version = prev.version + 1;
            s.updated_at = Utc::now();
        }
        self.db
            .write(|tx| save(tx, Some(&prev), &s))
            .map_err(|e| format!("saving configuration: {e:#}"))?;
        let s = Arc::new(s);
        self.tx.send_replace(s.clone());
        Ok(s)
    }
}

fn load(c: &rusqlite::Connection) -> anyhow::Result<Option<State>> {
    let meta = |key: &str| -> anyhow::Result<Option<String>> {
        Ok(
            c.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
                .optional()?,
        )
    };
    let Some(version) = meta("version")? else {
        return Ok(None);
    };
    fn list<T: DeserializeOwned>(c: &rusqlite::Connection, sql: &str) -> anyhow::Result<Vec<T>> {
        let mut stmt = c.prepare(sql)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for data in rows {
            out.push(serde_json::from_str(&data?)?);
        }
        Ok(out)
    }

    let mut records: HashMap<String, Vec<Record>> = HashMap::new();
    let mut stmt = c.prepare("SELECT zone, data FROM records ORDER BY zone, position")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let zone: String = r.get(0)?;
        let data: String = r.get(1)?;
        records
            .entry(zone)
            .or_default()
            .push(serde_json::from_str(&data)?);
    }
    let mut zones: Vec<Zone> = list(c, "SELECT data FROM zones ORDER BY position")?;
    for z in zones.iter_mut() {
        z.records = records.remove(&z.name).unwrap_or_default();
    }

    Ok(Some(State {
        version: version.parse().context("version")?,
        updated_at: serde_json::from_str(&meta("updated_at")?.unwrap_or_default())
            .context("updated_at")?,
        settings: serde_json::from_str(&meta("settings")?.unwrap_or_else(|| "{}".into()))
            .context("settings")?,
        zones,
        forwarders: list(c, "SELECT data FROM forwarders ORDER BY position")?,
        upstreams: list(c, "SELECT data FROM upstreams ORDER BY position")?,
        blocklists: list(c, "SELECT data FROM blocklists ORDER BY position")?,
        rules: list(c, "SELECT data FROM rules ORDER BY position")?,
        client_rules: list(c, "SELECT data FROM client_rules ORDER BY position")?,
    }))
}

fn rows<T: Serialize>(items: &[T]) -> serde_json::Result<Vec<String>> {
    items.iter().map(serde_json::to_string).collect()
}

fn zone_row(z: &Zone) -> serde_json::Result<String> {
    let mut v = serde_json::to_value(z)?;
    if let Some(o) = v.as_object_mut() {
        o.remove("records");
    }
    serde_json::to_string(&v)
}

// changed lists get rewritten completely, only a few rows anyway
fn save(tx: &Transaction, prev: Option<&State>, next: &State) -> anyhow::Result<()> {
    let set_meta = |key: &str, value: String| {
        tx.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
    };
    set_meta("version", next.version.to_string())?;
    set_meta("updated_at", serde_json::to_string(&next.updated_at)?)?;
    set_meta("settings", serde_json::to_string(&next.settings)?)?;

    let zones = next
        .zones
        .iter()
        .map(zone_row)
        .collect::<Result<Vec<_>, _>>()?;
    let prev_zones = match prev {
        Some(p) => p
            .zones
            .iter()
            .map(zone_row)
            .collect::<Result<Vec<_>, _>>()?,
        None => Vec::new(),
    };
    if prev.is_none() || zones != prev_zones {
        tx.execute("DELETE FROM zones", [])?;
        let mut ins = tx.prepare("INSERT INTO zones (name, position, data) VALUES (?1, ?2, ?3)")?;
        for (i, (z, data)) in next.zones.iter().zip(&zones).enumerate() {
            ins.execute((&z.name, i as i64, data))?;
        }
    }

    let before: HashMap<&str, &Vec<Record>> = prev
        .map(|p| {
            p.zones
                .iter()
                .map(|z| (z.name.as_str(), &z.records))
                .collect()
        })
        .unwrap_or_default();
    for z in &next.zones {
        let old = match before.get(z.name.as_str()) {
            Some(r) => rows(r)?,
            None => Vec::new(),
        };
        let new = rows(&z.records)?;
        if prev.is_some() && old == new && before.contains_key(z.name.as_str()) {
            continue;
        }
        tx.execute("DELETE FROM records WHERE zone = ?1", [&z.name])?;
        let mut ins =
            tx.prepare_cached("INSERT INTO records (zone, position, data) VALUES (?1, ?2, ?3)")?;
        for (i, data) in new.iter().enumerate() {
            ins.execute((&z.name, i as i64, data))?;
        }
    }
    for name in before.keys() {
        if !next.zones.iter().any(|z| z.name == *name) {
            tx.execute("DELETE FROM records WHERE zone = ?1", [name])?;
        }
    }

    fn list<T: Serialize>(
        tx: &Transaction,
        table: &str,
        old: Option<&[T]>,
        new: &[T],
    ) -> anyhow::Result<()> {
        let new = rows(new)?;
        if old.map(rows).transpose()?.as_ref() == Some(&new) {
            return Ok(());
        }
        tx.execute(&format!("DELETE FROM {table}"), [])?;
        let mut ins = tx.prepare(&format!(
            "INSERT INTO {table} (position, data) VALUES (?1, ?2)"
        ))?;
        for (i, data) in new.iter().enumerate() {
            ins.execute((i as i64, data))?;
        }
        Ok(())
    }
    list(
        tx,
        "forwarders",
        prev.map(|p| &p.forwarders[..]),
        &next.forwarders,
    )?;
    list(
        tx,
        "upstreams",
        prev.map(|p| &p.upstreams[..]),
        &next.upstreams,
    )?;
    list(
        tx,
        "blocklists",
        prev.map(|p| &p.blocklists[..]),
        &next.blocklists,
    )?;
    list(tx, "rules", prev.map(|p| &p.rules[..]), &next.rules)?;
    list(
        tx,
        "client_rules",
        prev.map(|p| &p.client_rules[..]),
        &next.client_rules,
    )?;
    Ok(())
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write_atomic_mode(path, bytes, 0o666)
}

// 0600 from the start, not only after the rename
pub fn write_atomic_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write_atomic_mode(path, bytes, 0o600)
}

fn write_atomic_mode(path: &Path, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    // never write through a leftover tmp
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(mode);
        }
        #[cfg(not(unix))]
        let _ = mode;
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

pub fn restrict(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn private_files_are_owner_only_and_links_are_not_followed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("warrendns-write-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("secret.json");
        let victim = dir.join("victim");
        std::fs::write(&victim, b"keep").unwrap();
        std::os::unix::fs::symlink(&victim, path.with_extension("tmp")).unwrap();
        write_atomic_private(&path, b"secret").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"secret");
        assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        write_atomic_private(&path, b"new").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_and_loads() {
        let db = Db::memory();
        let store = Store::open(db.clone()).unwrap();
        store
            .update(|s| {
                let mut z = Zone::new("home.lan")?;
                z.records.push(Record {
                    name: "nas".into(),
                    rtype: "A".into(),
                    content: "10.0.0.10".into(),
                    ..Default::default()
                });
                s.zones.push(z);
                s.zones.push(Zone::new("lab.lan")?);
                Ok(())
            })
            .unwrap();
        store
            .update(|s| {
                s.zones.retain(|z| z.name != "lab.lan");
                s.zones[0].records[0].content = "10.0.0.11".into();
                Ok(())
            })
            .unwrap();

        let again = Store::open(db.clone()).unwrap().get();
        assert_eq!(again.version, store.get().version);
        assert_eq!(again.zones.len(), 1);
        assert_eq!(again.zones[0].records[0].content, "10.0.0.11");
        let left: i64 = db
            .read(|c| Ok(c.query_row("SELECT count(*) FROM records", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(left, 1);
    }
}
