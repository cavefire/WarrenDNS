use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use parking_lot::Mutex;
use rusqlite::{Connection, Transaction};

pub struct Db {
    conn: Mutex<Connection>,
}

// only ever append! user_version counts how many ran
const MIGRATIONS: &[&str] = &[
    // model changes too often for real columns, rows are just serde json
    "CREATE TABLE meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    CREATE TABLE zones (
        name     TEXT PRIMARY KEY,
        position INTEGER NOT NULL,
        data     TEXT NOT NULL
    );
    CREATE TABLE records (
        zone     TEXT NOT NULL,
        position INTEGER NOT NULL,
        data     TEXT NOT NULL,
        PRIMARY KEY (zone, position)
    );
    CREATE TABLE forwarders   (position INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE upstreams    (position INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE blocklists   (position INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE rules        (position INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE client_rules (position INTEGER PRIMARY KEY, data TEXT NOT NULL);",
    "CREATE TABLE query_log (
        id          INTEGER PRIMARY KEY,
        time        TEXT NOT NULL,
        node        TEXT NOT NULL,
        client      TEXT NOT NULL,
        name        TEXT NOT NULL,
        type        TEXT NOT NULL,
        status      TEXT NOT NULL,
        rcode       TEXT NOT NULL,
        answer      TEXT NOT NULL,
        reason      TEXT NOT NULL,
        upstream    TEXT NOT NULL,
        duration_us INTEGER NOT NULL
    );
    CREATE TABLE query_stats (
        minute    INTEGER PRIMARY KEY,
        total     INTEGER NOT NULL,
        blocked   INTEGER NOT NULL,
        cached    INTEGER NOT NULL,
        local     INTEGER NOT NULL,
        forwarded INTEGER NOT NULL,
        upstream  INTEGER NOT NULL,
        errors    INTEGER NOT NULL
    );",
    "CREATE TABLE users (
        username      TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL,
        created_at    TEXT
    );
    CREATE TABLE api_tokens (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        hash       TEXT NOT NULL UNIQUE,
        role       TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used  TEXT
    );
    CREATE TABLE audit_log (
        id     INTEGER PRIMARY KEY,
        time   TEXT NOT NULL,
        user   TEXT NOT NULL,
        action TEXT NOT NULL,
        object TEXT NOT NULL,
        name   TEXT NOT NULL,
        before TEXT,
        after  TEXT
    );
    CREATE INDEX audit_log_object ON audit_log(object);",
    "CREATE TABLE members (
        fingerprint TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        enrolled_at TEXT NOT NULL,
        enrolled_by TEXT NOT NULL
    );",
    "CREATE TABLE node_config (
        id                 INTEGER PRIMARY KEY CHECK (id = 1),
        role               TEXT NOT NULL,
        node_name          TEXT NOT NULL,
        controller_url         TEXT,
        controller_fingerprint TEXT,
        created_at         TEXT NOT NULL
    );",
    // Controller only, never replicated. cluster cert, ACME account
    "CREATE TABLE secrets (
        name       TEXT PRIMARY KEY,
        data       TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );",
    // roles become permissions (perms.rs): admin gets cluster, user and zone admin,
    // viewer gets cluster viewer. Groups grant zone levels, zones is {zone id: level}
    r#"ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]';
    UPDATE users SET permissions = CASE role
        WHEN 'admin' THEN '["cluster_admin","user_admin","zone_admin"]'
        ELSE '["cluster_viewer"]' END;
    ALTER TABLE users DROP COLUMN role;
    ALTER TABLE api_tokens ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]';
    UPDATE api_tokens SET permissions = CASE role
        WHEN 'admin' THEN '["cluster_admin","user_admin","zone_admin"]'
        ELSE '["cluster_viewer"]' END;
    ALTER TABLE api_tokens DROP COLUMN role;
    CREATE TABLE groups (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        sso_groups  TEXT NOT NULL DEFAULT '[]',
        zones       TEXT NOT NULL DEFAULT '{}',
        created_at  TEXT NOT NULL
    );
    CREATE TABLE group_members (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        kind     TEXT NOT NULL CHECK (kind IN ('user', 'token')),
        member   TEXT NOT NULL,
        PRIMARY KEY (group_id, kind, member)
    );
    CREATE INDEX group_members_member ON group_members(kind, member);"#,
];

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Arc<Db>> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // has password hashes, create it 0600 before sqlite does
        #[cfg(unix)]
        if !path.exists() {
            use std::os::unix::fs::OpenOptionsExt;
            let _ = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path);
        }
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        let _ = crate::store::restrict(path);
        let db = Db::setup(conn).with_context(|| format!("opening {}", path.display()))?;
        Ok(Arc::new(db))
    }

    #[cfg(test)]
    pub fn memory() -> Arc<Db> {
        Arc::new(Db::setup(Connection::open_in_memory().unwrap()).unwrap())
    }

    fn setup(mut conn: Connection) -> anyhow::Result<Db> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let done: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let done = done as usize;
        if done > MIGRATIONS.len() {
            anyhow::bail!(
                "database is from a newer version (schema {done}, this version knows {})",
                MIGRATIONS.len()
            );
        }
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(done) {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)
                .with_context(|| format!("migration {}", i + 1))?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(Db {
            conn: Mutex::new(conn),
        })
    }

    pub fn read<T>(&self, f: impl FnOnce(&Connection) -> anyhow::Result<T>) -> anyhow::Result<T> {
        f(&self.conn.lock())
    }

    pub fn secret<T: serde::de::DeserializeOwned>(&self, name: &str) -> anyhow::Result<Option<T>> {
        use rusqlite::OptionalExtension;
        let data: Option<String> = self.read(|c| {
            Ok(
                c.query_row("SELECT data FROM secrets WHERE name = ?1", [name], |r| {
                    r.get(0)
                })
                .optional()?,
            )
        })?;
        Ok(match data {
            Some(d) => Some(serde_json::from_str(&d)?),
            None => None,
        })
    }

    pub fn set_secret<T: serde::Serialize>(&self, name: &str, v: Option<&T>) -> anyhow::Result<()> {
        let data = v.map(serde_json::to_string).transpose()?;
        self.write(|tx| {
            match data {
                Some(d) => tx.execute(
                    "INSERT INTO secrets (name, data, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT(name) DO UPDATE SET data = ?2, updated_at = ?3",
                    (name, d, chrono::Utc::now()),
                )?,
                None => tx.execute("DELETE FROM secrets WHERE name = ?1", [name])?,
            };
            Ok(())
        })
    }

    pub fn write<T>(&self, f: impl FnOnce(&Transaction) -> anyhow::Result<T>) -> anyhow::Result<T> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_run_once() {
        let dir = std::env::temp_dir().join(format!("warren-db-{}", rand::random::<u64>()));
        let path = dir.join("warren.db");
        let db = Db::open(&path).unwrap();
        db.write(|tx| {
            tx.execute("INSERT INTO meta (key, value) VALUES ('x', '1')", [])?;
            Ok(())
        })
        .unwrap();
        drop(db);
        let db = Db::open(&path).unwrap();
        let v: String = db
            .read(|c| Ok(c.query_row("SELECT value FROM meta WHERE key = 'x'", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(v, "1");
        let version: i64 = db
            .read(|c| Ok(c.pragma_query_value(None, "user_version", |r| r.get(0))?))
            .unwrap();
        assert_eq!(version as usize, MIGRATIONS.len());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn roles_become_permissions() {
        let conn = Connection::open_in_memory().unwrap();
        let before = MIGRATIONS.len() - 1;
        for sql in &MIGRATIONS[..before] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", before as i64)
            .unwrap();
        conn.execute_batch(
            "INSERT INTO users VALUES ('admin', 'h', 'admin', NULL), ('maria', 'h', 'viewer', NULL);
             INSERT INTO api_tokens VALUES ('t1', 'ci', 'x', 'admin', '2025-01-01T00:00:00Z', NULL);",
        )
        .unwrap();
        let db = Db::setup(conn).unwrap();
        let perms = |sql: &str| -> String {
            db.read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
                .unwrap()
        };
        let admin = r#"["cluster_admin","user_admin","zone_admin"]"#;
        assert_eq!(
            perms("SELECT permissions FROM users WHERE username = 'admin'"),
            admin
        );
        assert_eq!(
            perms("SELECT permissions FROM users WHERE username = 'maria'"),
            r#"["cluster_viewer"]"#
        );
        assert_eq!(perms("SELECT permissions FROM api_tokens"), admin);
        let n: i64 = db
            .read(|c| Ok(c.query_row("SELECT COUNT(*) FROM groups", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(n, 0);
    }

    #[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
    struct Secret {
        token: String,
        n: u32,
    }

    #[test]
    fn secrets_round_trip() {
        let db = Db::memory();
        assert_eq!(db.secret::<Secret>("a").unwrap(), None);

        let one = Secret {
            token: "t1".into(),
            n: 1,
        };
        db.set_secret("a", Some(&one)).unwrap();
        assert_eq!(db.secret::<Secret>("a").unwrap(), Some(one));
        assert_eq!(db.secret::<Secret>("b").unwrap(), None);

        let two = Secret {
            token: "t2".into(),
            n: 2,
        };
        db.set_secret("a", Some(&two)).unwrap();
        assert_eq!(db.secret::<Secret>("a").unwrap(), Some(two));
        let rows: i64 = db
            .read(|c| Ok(c.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(rows, 1);

        db.set_secret::<Secret>("a", None).unwrap();
        assert_eq!(db.secret::<Secret>("a").unwrap(), None);
        db.set_secret::<Secret>("a", None).unwrap();
    }

    #[test]
    fn secret_of_another_shape_is_an_error() {
        let db = Db::memory();
        db.set_secret("a", Some(&"just a string")).unwrap();
        assert!(db.secret::<Secret>("a").is_err());
        assert_eq!(
            db.secret::<String>("a").unwrap().as_deref(),
            Some("just a string")
        );
    }

    #[test]
    fn secrets_survive_reopening() {
        let dir = std::env::temp_dir().join(format!("warren-db-{}", rand::random::<u64>()));
        let path = dir.join("warren.db");
        let db = Db::open(&path).unwrap();
        db.set_secret("acme", Some(&vec!["x".to_string()])).unwrap();
        drop(db);
        let db = Db::open(&path).unwrap();
        assert_eq!(
            db.secret::<Vec<String>>("acme").unwrap(),
            Some(vec!["x".to_string()])
        );
        std::fs::remove_dir_all(dir).ok();
    }
}
