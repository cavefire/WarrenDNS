//! Sessions only live in memory, a restart logs everyone out

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::perms::{Permission, Perms, ZoneLevel, admin_set};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ApiToken {
    pub id: String,
    pub name: String,
    // sha256, the token itself is only shown once
    pub hash: String,
    pub permissions: BTreeSet<Permission>,
    // ids of the groups it is in
    #[serde(default)]
    pub groups: Vec<String>,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub last_used: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct UserInfo {
    pub username: String,
    pub permissions: BTreeSet<Permission>,
    pub groups: Vec<String>,
    pub created_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Group {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    // groups in the identity provider whose members are in this group
    #[serde(default)]
    pub sso_groups: Vec<String>,
    #[serde(default)]
    pub zones: BTreeMap<String, ZoneLevel>,
    // usernames and token ids
    #[serde(default)]
    pub users: Vec<String>,
    #[serde(default)]
    pub tokens: Vec<String>,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
}

// Resolved again on every request, so changes to users and groups apply right away
#[derive(Clone, Debug, Serialize)]
pub struct Caller {
    pub name: String,
    pub via: String,
    #[serde(flatten)]
    pub perms: Perms,
    // what the identity provider said at sign-in, groups are matched against it
    #[serde(skip)]
    pub sso_groups: Vec<String>,
}

impl Caller {
    pub fn has(&self, p: Permission) -> bool {
        self.perms.has(p)
    }
}

struct Session {
    name: String,
    via: String,
    sso_groups: Vec<String>,
    expires: Instant,
}

fn json_col<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

fn from_json_col<T: serde::de::DeserializeOwned + Default>(s: String) -> T {
    serde_json::from_str(&s).unwrap_or_default()
}

fn clean_list(v: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for g in v.iter().map(|g| g.trim()).filter(|g| !g.is_empty()) {
        if !out.iter().any(|o| o == g) {
            out.push(g.to_string());
        }
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OidcSettings {
    pub enabled: bool,
    pub provider_name: String,
    pub issuer: String,
    pub client_id: String,
    pub redirect_url: String,
    pub groups_claim: String,
    // identity-provider groups that grant each global permission
    pub permission_groups: BTreeMap<Permission, Vec<String>>,
    // everyone who signs in gets Cluster viewer
    pub everyone_viewer: bool,
    // older versions had two roles, read once and turned into permission_groups
    #[serde(skip_serializing)]
    pub admin_groups: Vec<String>,
    #[serde(skip_serializing)]
    pub viewer_groups: Vec<String>,
    // can only be off while SSO is on
    pub local_login: bool,
}

impl Default for OidcSettings {
    fn default() -> Self {
        OidcSettings {
            enabled: false,
            provider_name: String::new(),
            issuer: String::new(),
            client_id: String::new(),
            redirect_url: String::new(),
            groups_claim: "groups".into(),
            permission_groups: BTreeMap::new(),
            everyone_viewer: false,
            admin_groups: Vec::new(),
            viewer_groups: Vec::new(),
            local_login: true,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct OidcUpdate {
    #[serde(flatten)]
    pub settings: OidcSettings,
    // empty/missing = keep the stored one
    #[serde(default)]
    pub client_secret: Option<String>,
}

impl OidcSettings {
    // moves admin_groups and viewer_groups of older versions into permission_groups
    fn upgrade(&mut self) -> bool {
        if self.admin_groups.is_empty() && self.viewer_groups.is_empty() {
            return false;
        }
        for p in admin_set() {
            self.permission_groups
                .entry(p)
                .or_default()
                .extend(self.admin_groups.iter().cloned());
        }
        self.permission_groups
            .entry(Permission::ClusterViewer)
            .or_default()
            .append(&mut self.viewer_groups);
        self.admin_groups.clear();
        true
    }

    pub fn normalized(mut self) -> Result<OidcSettings, String> {
        self.upgrade();
        self.provider_name = self.provider_name.trim().to_string();
        self.issuer = self.issuer.trim().to_string();
        self.client_id = self.client_id.trim().to_string();
        self.redirect_url = self.redirect_url.trim().to_string();
        self.groups_claim = self.groups_claim.trim().to_string();
        if self.groups_claim.is_empty() {
            self.groups_claim = "groups".into();
        }
        self.permission_groups = std::mem::take(&mut self.permission_groups)
            .into_iter()
            .map(|(p, g)| (p, clean_list(g)))
            .filter(|(_, g)| !g.is_empty())
            .collect();
        if self.provider_name.chars().count() > 40 {
            return Err("the provider name can have at most 40 characters".into());
        }
        if !self.enabled {
            self.local_login = true;
            return Ok(self);
        }
        check_url("issuer URL", &self.issuer)?;
        check_url("redirect URL", &self.redirect_url)?;
        if !self.redirect_url.ends_with(CALLBACK_PATH) {
            return Err(format!("the redirect URL must end with {CALLBACK_PATH}"));
        }
        Ok(self)
    }

    pub fn permissions_for(&self, groups: &[String]) -> BTreeSet<Permission> {
        let mut out: BTreeSet<Permission> = self
            .permission_groups
            .iter()
            .filter(|(_, g)| g.iter().any(|g| groups.contains(g)))
            .map(|(p, _)| *p)
            .collect();
        if self.everyone_viewer {
            out.insert(Permission::ClusterViewer);
        }
        out
    }
}

pub const CALLBACK_PATH: &str = "/api/auth/oidc/callback";

fn check_url(what: &str, s: &str) -> Result<(), String> {
    if s.is_empty() {
        return Err(format!("the {what} is required"));
    }
    let u = url::Url::parse(s).map_err(|e| format!("the {what} is not valid: {e}"))?;
    if !matches!(u.scheme(), "https" | "http") || u.host_str().is_none() {
        return Err(format!("the {what} must be an https:// or http:// URL"));
    }
    Ok(())
}

async fn discover(issuer: &str) -> anyhow::Result<openidconnect::core::CoreProviderMetadata> {
    let url = openidconnect::IssuerUrl::new(issuer.to_string())?;
    openidconnect::core::CoreProviderMetadata::discover_async(url, &Auth::oidc_http())
        .await
        .map_err(|e| anyhow::anyhow!("{:#}", anyhow::Error::new(e)))
}

struct PendingLogin {
    pkce_verifier: String,
    nonce: String,
    created: Instant,
}

pub struct Auth {
    db: Arc<Db>,
    sessions: Mutex<HashMap<String, Session>>,
    oidc: parking_lot::RwLock<OidcSettings>,
    oidc_secret: parking_lot::RwLock<String>,
    local_login_forced: bool,
    oidc_meta: tokio::sync::Mutex<Option<openidconnect::core::CoreProviderMetadata>>,
    pending: Mutex<HashMap<String, PendingLogin>>,
    pub limiter: crate::login_limit::LoginLimiter,
}

use crate::store::SAVE_FAILED;

fn db_failed(what: &'static str) -> impl FnOnce(anyhow::Error) -> String {
    move |e| {
        tracing::error!("{what}: {e:#}");
        SAVE_FAILED.into()
    }
}

const OIDC_SETTINGS: &str = "oidc";
const OIDC_SECRET: &str = "oidc_client_secret";
const SESSION_TTL: Duration = Duration::from_secs(12 * 3600);
const MAX_PENDING: usize = 1000;
pub const LOCAL_LOGIN_OFF: &str = "password sign-in is turned off, sign in with single sign-on";
pub const MIN_PASSWORD: usize = 10;

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

pub fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub fn random_token(bytes: usize) -> String {
    let b: Vec<u8> = (0..bytes).map(|_| rand::random::<u8>()).collect();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

impl Auth {
    pub fn open(
        db: Arc<Db>,
        admin_password: Option<String>,
        local_login_forced: bool,
    ) -> anyhow::Result<Auth> {
        let mut oidc = db
            .secret::<OidcSettings>(OIDC_SETTINGS)?
            .unwrap_or_default();
        if oidc.upgrade() {
            db.set_secret(OIDC_SETTINGS, Some(&oidc))?;
            tracing::info!("single sign-on: admin and viewer groups turned into permissions");
        }
        let oidc_secret = db.secret::<String>(OIDC_SECRET)?.unwrap_or_default();
        if local_login_forced {
            tracing::warn!(
                "WARREN_LOCAL_LOGIN=on: password sign-in works whatever the single sign-on settings say. Remove it once single sign-on works again"
            );
        }
        let auth = Auth {
            db,
            sessions: Mutex::new(HashMap::new()),
            oidc: parking_lot::RwLock::new(oidc),
            oidc_secret: parking_lot::RwLock::new(oidc_secret),
            local_login_forced,
            oidc_meta: tokio::sync::Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            limiter: Default::default(),
        };
        auth.ensure_admin(admin_password)?;
        Ok(auth)
    }

    // break-glass admin. password gets reset on every start if WARREN_ADMIN_PASSWORD is set
    fn ensure_admin(&self, password: Option<String>) -> anyhow::Result<()> {
        if let Some(pw) = password.filter(|p| !p.is_empty()) {
            let hash = bcrypt::hash(&pw, 11)?;
            self.db.write(|tx| {
                tx.execute(
                    "INSERT INTO users (username, password_hash, permissions, created_at) VALUES ('admin', ?1, ?2, ?3)
                     ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash, permissions = excluded.permissions",
                    (&hash, json_col(&admin_set()), Utc::now()),
                )?;
                Ok(())
            })?;
            tracing::info!("password of the break-glass account \"admin\" set");
            return Ok(());
        }
        let users: i64 = self
            .db
            .read(|c| Ok(c.query_row("SELECT count(*) FROM users", [], |r| r.get(0))?))?;
        if users == 0 {
            let pw = random_token(12);
            let hash = bcrypt::hash(&pw, 11)?;
            self.db.write(|tx| {
                tx.execute(
                    "INSERT INTO users (username, password_hash, permissions, created_at) VALUES ('admin', ?1, ?2, ?3)",
                    (&hash, json_col(&admin_set()), Utc::now()),
                )?;
                Ok(())
            })?;
            tracing::warn!(
                "created account \"admin\" with password: {pw}  (change it under Users & API tokens, or set WARREN_ADMIN_PASSWORD)"
            );
        }
        Ok(())
    }

    pub fn new_session(&self, caller: &Caller) -> String {
        let token = random_token(32);
        let mut s = self.sessions.lock();
        let now = Instant::now();
        s.retain(|_, v| v.expires > now);
        s.insert(
            sha256_hex(&token),
            Session {
                name: caller.name.clone(),
                via: caller.via.clone(),
                sso_groups: caller.sso_groups.clone(),
                expires: now + SESSION_TTL,
            },
        );
        token
    }

    // None once the session expired, the user was deleted or no longer may sign in
    pub fn session(&self, token: &str) -> Option<Caller> {
        let (name, via, sso_groups) = {
            let s = self.sessions.lock();
            let v = s
                .get(&sha256_hex(token))
                .filter(|v| v.expires > Instant::now())?;
            (v.name.clone(), v.via.clone(), v.sso_groups.clone())
        };
        match via.as_str() {
            "local" => self.local_caller(&name),
            "oidc" => self.sso_caller(name, sso_groups),
            _ => None,
        }
    }

    pub fn end_session(&self, token: &str) {
        self.sessions.lock().remove(&sha256_hex(token));
    }

    fn end_sessions_of(&self, username: &str) {
        self.sessions
            .lock()
            .retain(|_, v| !(v.via == "local" && v.name == username));
    }

    // zone levels of the groups a user or token is in
    fn group_zones(
        c: &rusqlite::Connection,
        kind: &str,
        member: &str,
    ) -> anyhow::Result<BTreeMap<String, ZoneLevel>> {
        let mut stmt = c.prepare_cached(
            "SELECT g.zones FROM groups g JOIN group_members m ON m.group_id = g.id
             WHERE m.kind = ?1 AND m.member = ?2",
        )?;
        let mut p = Perms::default();
        for zones in stmt.query_map((kind, member), |r| r.get::<_, String>(0))? {
            p.grant_zones(&from_json_col(zones?));
        }
        Ok(p.zones)
    }

    fn member_groups(
        c: &rusqlite::Connection,
        kind: &str,
        member: &str,
    ) -> anyhow::Result<Vec<String>> {
        let mut stmt = c.prepare_cached(
            "SELECT group_id FROM group_members WHERE kind = ?1 AND member = ?2 ORDER BY group_id",
        )?;
        let rows = stmt.query_map((kind, member), |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn set_member_groups(
        tx: &rusqlite::Transaction,
        kind: &str,
        member: &str,
        groups: &[String],
    ) -> anyhow::Result<()> {
        tx.execute(
            "DELETE FROM group_members WHERE kind = ?1 AND member = ?2",
            (kind, member),
        )?;
        for g in groups {
            let n = tx.execute(
                "INSERT INTO group_members (group_id, kind, member)
                 SELECT id, ?2, ?3 FROM groups WHERE id = ?1",
                (g, kind, member),
            )?;
            if n == 0 {
                anyhow::bail!("no such group");
            }
        }
        Ok(())
    }

    fn local_caller(&self, username: &str) -> Option<Caller> {
        self.db
            .read(|c| {
                let Some(perms) = c
                    .query_row(
                        "SELECT permissions FROM users WHERE username = ?1",
                        [username],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                else {
                    return Ok(None);
                };
                Ok(Some(Caller {
                    name: username.to_string(),
                    via: "local".into(),
                    perms: Perms {
                        global: from_json_col(perms),
                        zones: Self::group_zones(c, "user", username)?,
                    },
                    sso_groups: Vec::new(),
                }))
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading permissions of {username}: {e:#}");
                None
            })
    }

    // global permissions from the SSO settings, zone levels from groups with a matching SSO group
    fn sso_caller(&self, name: String, sso_groups: Vec<String>) -> Option<Caller> {
        let cfg = self.oidc_settings();
        if !cfg.enabled {
            return None;
        }
        let mut perms = Perms {
            global: cfg.permissions_for(&sso_groups),
            zones: BTreeMap::new(),
        };
        for g in self.groups() {
            if g.sso_groups.iter().any(|x| sso_groups.contains(x)) {
                perms.grant_zones(&g.zones);
            }
        }
        if perms.is_empty() {
            return None;
        }
        Some(Caller {
            name,
            via: "oidc".into(),
            perms,
            sso_groups,
        })
    }

    pub fn login(&self, username: &str, password: &str) -> Option<Caller> {
        if !self.local_login_allowed() {
            return None;
        }
        let hash: Option<String> = self
            .db
            .read(|c| {
                Ok(c.query_row(
                    "SELECT password_hash FROM users WHERE username = ?1",
                    [username],
                    |r| r.get(0),
                )
                .optional()?)
            })
            .ok()?;
        match hash {
            Some(hash) if bcrypt::verify(password, &hash).unwrap_or(false) => {
                self.local_caller(username)
            }
            Some(_) => None,
            None => {
                // hash anyway, otherwise timing leaks which usernames exist
                let _ = bcrypt::verify(
                    password,
                    "$2b$11$C6UzMDM.H6dfI/f/IKcEeO1hJ5bLzyXH4Q9g6nyXlfr5xWrbzlYSm",
                );
                None
            }
        }
    }

    // a local user's own password change. Ok(false): the current password is wrong
    pub fn change_password(
        &self,
        username: &str,
        current: &str,
        new: &str,
    ) -> Result<bool, String> {
        if !self.local_login_allowed() {
            return Err(LOCAL_LOGIN_OFF.into());
        }
        if self.login(username, current).is_none() {
            return Ok(false);
        }
        if new.chars().count() < MIN_PASSWORD {
            return Err(format!(
                "password must be at least {MIN_PASSWORD} characters"
            ));
        }
        if new == current {
            return Err("the new password is the same as the current one".into());
        }
        let hash = bcrypt::hash(new, 11).map_err(|e| e.to_string())?;
        self.db
            .write(|tx| {
                tx.execute(
                    "UPDATE users SET password_hash = ?2 WHERE username = ?1",
                    (username, hash),
                )?;
                Ok(())
            })
            .map_err(db_failed("saving the password"))?;
        // other browsers sign in again, the caller gets a new session
        self.end_sessions_of(username);
        Ok(true)
    }

    pub fn users(&self) -> Vec<UserInfo> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare(
                    "SELECT username, permissions, created_at FROM users ORDER BY created_at, username",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?))
                })?;
                let mut out = Vec::new();
                for row in rows {
                    let (username, perms, created_at) = row?;
                    out.push(UserInfo {
                        groups: Self::member_groups(c, "user", &username)?,
                        username,
                        permissions: from_json_col(perms),
                        created_at,
                    });
                }
                Ok(out)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading users: {e:#}");
                Vec::new()
            })
    }

    // groups: None keeps the current ones
    pub fn set_user(
        &self,
        username: &str,
        password: Option<&str>,
        permissions: &BTreeSet<Permission>,
        groups: Option<&[String]>,
        create: bool,
    ) -> Result<(), String> {
        let username = username.trim();
        if username.is_empty() || username.len() > 64 {
            return Err("invalid username".into());
        }
        if password.is_some() && !self.local_login_allowed() {
            return Err(LOCAL_LOGIN_OFF.into());
        }
        if let Some(pw) = password
            && pw.chars().count() < MIN_PASSWORD
        {
            return Err(format!(
                "password must be at least {MIN_PASSWORD} characters"
            ));
        }
        if username == "admin" && !admin_set().is_subset(permissions) {
            return Err(
                "the break-glass admin keeps Cluster admin, User admin and Zone admin".into(),
            );
        }
        let hash = password
            .map(|p| bcrypt::hash(p, 11).map_err(|e| e.to_string()))
            .transpose()?;
        self.db
            .write(|tx| {
                let exists = tx
                    .query_row("SELECT 1 FROM users WHERE username = ?1", [username], |_| Ok(()))
                    .optional()?
                    .is_some();
                match (exists, create) {
                    (true, true) => anyhow::bail!("user exists"),
                    (false, false) => anyhow::bail!("no such user"),
                    (true, false) => {
                        tx.execute(
                            "UPDATE users SET permissions = ?2 WHERE username = ?1",
                            (username, json_col(permissions)),
                        )?;
                        if let Some(h) = &hash {
                            tx.execute(
                                "UPDATE users SET password_hash = ?2 WHERE username = ?1",
                                (username, h),
                            )?;
                        }
                    }
                    (false, true) => {
                        let Some(h) = &hash else {
                            anyhow::bail!("password required");
                        };
                        tx.execute(
                            "INSERT INTO users (username, password_hash, permissions, created_at) VALUES (?1, ?2, ?3, ?4)",
                            (username, h, json_col(permissions), Utc::now()),
                        )?;
                    }
                }
                if let Some(g) = groups {
                    Self::set_member_groups(tx, "user", username, g)?;
                }
                Ok(())
            })
            .map_err(|e| {
                // "user exists" etc is for the client, db errors aren't
                if e.downcast_ref::<rusqlite::Error>().is_some() {
                    db_failed("saving user")(e)
                } else {
                    e.to_string()
                }
            })?;
        // a new password signs out everywhere, permissions apply on the next request anyway
        if password.is_some() && !create {
            self.end_sessions_of(username);
        }
        Ok(())
    }

    pub fn delete_user(&self, username: &str) -> Result<(), String> {
        if username == "admin" {
            return Err("the break-glass admin cannot be deleted".into());
        }
        let n = self
            .db
            .write(|tx| {
                tx.execute(
                    "DELETE FROM group_members WHERE kind = 'user' AND member = ?1",
                    [username],
                )?;
                Ok(tx.execute("DELETE FROM users WHERE username = ?1", [username])?)
            })
            .map_err(db_failed("deleting user"))?;
        if n == 0 {
            return Err("no such user".into());
        }
        self.end_sessions_of(username);
        Ok(())
    }

    pub fn tokens(&self) -> Vec<ApiToken> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare(
                    "SELECT id, name, hash, permissions, created_at, last_used FROM api_tokens ORDER BY created_at",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(ApiToken {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        hash: r.get(2)?,
                        permissions: from_json_col(r.get(3)?),
                        groups: Vec::new(),
                        created_at: r.get(4)?,
                        last_used: r.get(5)?,
                    })
                })?;
                let mut out = rows.collect::<Result<Vec<_>, _>>()?;
                for t in &mut out {
                    t.groups = Self::member_groups(c, "token", &t.id)?;
                }
                Ok(out)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading api tokens: {e:#}");
                Vec::new()
            })
    }

    pub fn create_token(
        &self,
        name: &str,
        permissions: &BTreeSet<Permission>,
        groups: &[String],
    ) -> Result<(ApiToken, String), String> {
        let secret = format!("wdns_{}", random_token(32));
        let t = ApiToken {
            id: crate::model::new_id(),
            name: name.trim().to_string(),
            hash: sha256_hex(&secret),
            permissions: permissions.clone(),
            groups: groups.to_vec(),
            created_at: Utc::now(),
            last_used: None,
        };
        self.db
            .write(|tx| {
                tx.execute(
                    "INSERT INTO api_tokens (id, name, hash, permissions, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    (&t.id, &t.name, &t.hash, json_col(&t.permissions), t.created_at),
                )?;
                Self::set_member_groups(tx, "token", &t.id, groups)?;
                Ok(())
            })
            .map_err(|e| {
                if e.downcast_ref::<rusqlite::Error>().is_some() {
                    db_failed("saving API token")(e)
                } else {
                    e.to_string()
                }
            })?;
        Ok((t, secret))
    }

    pub fn update_token(
        &self,
        id: &str,
        permissions: &BTreeSet<Permission>,
        groups: &[String],
    ) -> Result<(), String> {
        self.db
            .write(|tx| {
                let n = tx.execute(
                    "UPDATE api_tokens SET permissions = ?2 WHERE id = ?1",
                    (id, json_col(permissions)),
                )?;
                if n == 0 {
                    anyhow::bail!("no such token");
                }
                Self::set_member_groups(tx, "token", id, groups)?;
                Ok(())
            })
            .map_err(|e| {
                if e.downcast_ref::<rusqlite::Error>().is_some() {
                    db_failed("saving API token")(e)
                } else {
                    e.to_string()
                }
            })
    }

    pub fn delete_token(&self, id: &str) -> Result<(), String> {
        let n = self
            .db
            .write(|tx| {
                tx.execute(
                    "DELETE FROM group_members WHERE kind = 'token' AND member = ?1",
                    [id],
                )?;
                Ok(tx.execute("DELETE FROM api_tokens WHERE id = ?1", [id])?)
            })
            .map_err(db_failed("deleting API token"))?;
        if n == 0 {
            return Err("no such token".into());
        }
        Ok(())
    }

    pub fn check_token(&self, secret: &str) -> Option<Caller> {
        let hash = sha256_hex(secret);
        let (caller, id, last_used) = self
            .db
            .read(|c| {
                let Some((id, name, perms, last_used)) = c
                    .query_row(
                        "SELECT id, name, permissions, last_used FROM api_tokens WHERE hash = ?1",
                        [&hash],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, Option<DateTime<Utc>>>(3)?,
                            ))
                        },
                    )
                    .optional()?
                else {
                    return Ok(None);
                };
                let caller = Caller {
                    name: format!("token:{name}"),
                    via: "token".into(),
                    perms: Perms {
                        global: from_json_col(perms),
                        zones: Self::group_zones(c, "token", &id)?,
                    },
                    sso_groups: Vec::new(),
                };
                Ok(Some((caller, id, last_used)))
            })
            .ok()??;
        // not on every request, scripts hit the api many times a second
        let stale = last_used.is_none_or(|l| Utc::now() - l > chrono::Duration::minutes(5));
        if stale {
            let _ = self.db.write(|tx| {
                tx.execute(
                    "UPDATE api_tokens SET last_used = ?2 WHERE id = ?1",
                    (&id, Utc::now()),
                )?;
                Ok(())
            });
        }
        Some(caller)
    }

    // groups

    pub fn groups(&self) -> Vec<Group> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare(
                    "SELECT id, name, description, sso_groups, zones, created_at FROM groups ORDER BY name COLLATE NOCASE",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(Group {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        description: r.get(2)?,
                        sso_groups: from_json_col(r.get(3)?),
                        zones: from_json_col(r.get(4)?),
                        users: Vec::new(),
                        tokens: Vec::new(),
                        created_at: r.get(5)?,
                    })
                })?;
                let mut out = rows.collect::<Result<Vec<_>, _>>()?;
                let mut stmt = c.prepare_cached(
                    "SELECT kind, member FROM group_members WHERE group_id = ?1 ORDER BY member",
                )?;
                for g in &mut out {
                    for row in stmt.query_map([&g.id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
                        let (kind, member) = row?;
                        if kind == "user" {
                            g.users.push(member);
                        } else {
                            g.tokens.push(member);
                        }
                    }
                }
                Ok(out)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading groups: {e:#}");
                Vec::new()
            })
    }

    // the caller checks that the zones exist, they live in the replicated state
    pub fn save_group(&self, mut g: Group, create: bool) -> Result<Group, String> {
        g.name = g.name.trim().to_string();
        g.description = g.description.trim().to_string();
        if g.name.is_empty() || g.name.chars().count() > 64 {
            return Err("the group name must have 1 to 64 characters".into());
        }
        if g.description.chars().count() > 200 {
            return Err("the description can have at most 200 characters".into());
        }
        g.sso_groups = clean_list(std::mem::take(&mut g.sso_groups));
        g.users = clean_list(std::mem::take(&mut g.users));
        g.tokens = clean_list(std::mem::take(&mut g.tokens));
        if create {
            g.id = crate::model::new_id();
            g.created_at = Utc::now();
        }
        self.db
            .write(|tx| {
                let taken = tx
                    .query_row(
                        "SELECT 1 FROM groups WHERE name = ?1 AND id != ?2",
                        (&g.name, &g.id),
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some();
                if taken {
                    anyhow::bail!("a group named {} already exists", g.name);
                }
                if create {
                    tx.execute(
                        "INSERT INTO groups (id, name, description, sso_groups, zones, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        (&g.id, &g.name, &g.description, json_col(&g.sso_groups), json_col(&g.zones), g.created_at),
                    )?;
                } else {
                    let n = tx.execute(
                        "UPDATE groups SET name = ?2, description = ?3, sso_groups = ?4, zones = ?5 WHERE id = ?1",
                        (&g.id, &g.name, &g.description, json_col(&g.sso_groups), json_col(&g.zones)),
                    )?;
                    if n == 0 {
                        anyhow::bail!("no such group");
                    }
                }
                tx.execute("DELETE FROM group_members WHERE group_id = ?1", [&g.id])?;
                for (kind, list, table, col) in [
                    ("user", &g.users, "users", "username"),
                    ("token", &g.tokens, "api_tokens", "id"),
                ] {
                    for m in list.iter() {
                        let n = tx.execute(
                            &format!(
                                "INSERT INTO group_members (group_id, kind, member)
                                 SELECT ?1, ?2, {col} FROM {table} WHERE {col} = ?3"
                            ),
                            (&g.id, kind, m),
                        )?;
                        if n == 0 {
                            anyhow::bail!("no such {}: {m}", if kind == "user" { "user" } else { "API token" });
                        }
                    }
                }
                Ok(())
            })
            .map_err(|e| {
                if e.downcast_ref::<rusqlite::Error>().is_some() {
                    db_failed("saving group")(e)
                } else {
                    e.to_string()
                }
            })?;
        Ok(g)
    }

    pub fn delete_group(&self, id: &str) -> Result<(), String> {
        let n = self
            .db
            .write(|tx| {
                tx.execute("DELETE FROM group_members WHERE group_id = ?1", [id])?;
                Ok(tx.execute("DELETE FROM groups WHERE id = ?1", [id])?)
            })
            .map_err(db_failed("deleting group"))?;
        if n == 0 {
            return Err("no such group".into());
        }
        Ok(())
    }

    // after a zone is deleted or a backup restored: drop permissions on zones that are gone
    pub fn prune_zones(&self, existing: &HashSet<String>) {
        for mut g in self.groups() {
            let before = g.zones.len();
            g.zones.retain(|z, _| existing.contains(z));
            if g.zones.len() != before {
                let res = self.db.write(|tx| {
                    tx.execute(
                        "UPDATE groups SET zones = ?2 WHERE id = ?1",
                        (&g.id, json_col(&g.zones)),
                    )?;
                    Ok(())
                });
                if let Err(e) = res {
                    tracing::error!("removing deleted zones from group {}: {e:#}", g.name);
                }
            }
        }
    }

    // OIDC

    pub fn oidc_settings(&self) -> OidcSettings {
        self.oidc.read().clone()
    }

    pub fn oidc_secret_set(&self) -> bool {
        !self.oidc_secret.read().is_empty()
    }

    pub fn local_login_forced(&self) -> bool {
        self.local_login_forced
    }

    pub fn local_login_allowed(&self) -> bool {
        let s = self.oidc.read();
        self.local_login_forced || !s.enabled || s.local_login
    }

    fn save_oidc(&self, s: &OidcSettings, secret: &str) -> Result<(), String> {
        self.db
            .set_secret(OIDC_SETTINGS, Some(s))
            .and_then(|_| self.db.set_secret(OIDC_SECRET, Some(&secret.to_string())))
            .map_err(|e| format!("saving the single sign-on settings: {e:#}"))?;
        *self.oidc.write() = s.clone();
        *self.oidc_secret.write() = secret.to_string();
        if !self.local_login_allowed() {
            self.sessions.lock().retain(|_, v| v.via != "local");
        }
        Ok(())
    }

    // Failed discovery saves nothing but turns password login back on so nobody gets locked out
    pub async fn configure_oidc(
        &self,
        caller: &Caller,
        update: OidcUpdate,
    ) -> Result<OidcSettings, String> {
        let current = self.oidc_settings();
        let mut new = update.settings.normalized()?;
        let secret = match update.client_secret.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => self.oidc_secret.read().clone(),
        };
        if !new.enabled {
            new.local_login = true;
            self.save_oidc(&new, &secret)?;
            *self.oidc_meta.lock().await = None;
            return Ok(new);
        }
        if new.client_id.is_empty() {
            return Err("the client ID is required".into());
        }
        if secret.is_empty() {
            return Err("the client secret is required".into());
        }
        let turns_off = !new.local_login && (current.local_login || !current.enabled);
        if turns_off && caller.via != "oidc" {
            return Err("password sign-in can only be turned off by an admin who signed in with single sign-on, so it is proven to work".into());
        }
        let meta = match discover(&new.issuer).await {
            Ok(m) => m,
            Err(e) => {
                let mut msg = format!(
                    "could not read the discovery document of {}: {e}. Nothing was saved",
                    new.issuer
                );
                if !current.local_login {
                    let mut back = current;
                    back.local_login = true;
                    let s = self.oidc_secret.read().clone();
                    self.save_oidc(&back, &s)?;
                    msg.push_str(", and password sign-in was turned back on");
                }
                return Err(msg);
            }
        };
        self.save_oidc(&new, &secret)?;
        *self.oidc_meta.lock().await = Some(meta);
        Ok(new)
    }

    fn oidc_http() -> openidconnect::reqwest::Client {
        openidconnect::reqwest::ClientBuilder::new()
            .redirect(openidconnect::reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .expect("http client")
    }

    async fn oidc_client(
        &self,
    ) -> anyhow::Result<(
        openidconnect::Client<
            openidconnect::EmptyAdditionalClaims,
            openidconnect::core::CoreAuthDisplay,
            openidconnect::core::CoreGenderClaim,
            openidconnect::core::CoreJweContentEncryptionAlgorithm,
            openidconnect::core::CoreJsonWebKey,
            openidconnect::core::CoreAuthPrompt,
            openidconnect::StandardErrorResponse<openidconnect::core::CoreErrorResponseType>,
            openidconnect::core::CoreTokenResponse,
            openidconnect::core::CoreTokenIntrospectionResponse,
            openidconnect::core::CoreRevocableToken,
            openidconnect::core::CoreRevocationErrorResponse,
            openidconnect::EndpointSet,
            openidconnect::EndpointNotSet,
            openidconnect::EndpointNotSet,
            openidconnect::EndpointNotSet,
            openidconnect::EndpointMaybeSet,
            openidconnect::EndpointMaybeSet,
        >,
        OidcSettings,
    )> {
        use openidconnect::{ClientId, ClientSecret, RedirectUrl};
        let cfg = self.oidc_settings();
        if !cfg.enabled {
            anyhow::bail!("single sign-on is not turned on");
        }
        let mut meta = self.oidc_meta.lock().await;
        if meta.is_none() {
            *meta = Some(discover(&cfg.issuer).await?);
        }
        let client = openidconnect::core::CoreClient::from_provider_metadata(
            meta.clone().unwrap(),
            ClientId::new(cfg.client_id.clone()),
            Some(ClientSecret::new(self.oidc_secret.read().clone())),
        )
        .set_redirect_uri(RedirectUrl::new(cfg.redirect_url.clone())?);
        Ok((client, cfg))
    }

    pub async fn oidc_start(&self) -> anyhow::Result<String> {
        use openidconnect::core::CoreAuthenticationFlow;
        use openidconnect::{CsrfToken, Nonce, PkceCodeChallenge, Scope};
        let (client, _) = self.oidc_client().await?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (url, csrf, nonce) = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .add_scope(Scope::new("profile".into()))
            .add_scope(Scope::new("email".into()))
            .add_scope(Scope::new("groups".into()))
            .set_pkce_challenge(challenge)
            .url();
        let mut p = self.pending.lock();
        p.retain(|_, v| v.created.elapsed() < Duration::from_secs(600));
        // anyone can start a sign-in, keep the map small
        if p.len() >= MAX_PENDING
            && let Some(oldest) = p
                .iter()
                .min_by_key(|(_, v)| v.created)
                .map(|(k, _)| k.clone())
        {
            p.remove(&oldest);
        }
        p.insert(
            csrf.secret().clone(),
            PendingLogin {
                pkce_verifier: verifier.secret().clone(),
                nonce: nonce.secret().clone(),
                created: Instant::now(),
            },
        );
        Ok(url.to_string())
    }

    pub async fn oidc_finish(&self, code: &str, state: &str) -> anyhow::Result<Caller> {
        use openidconnect::{AuthorizationCode, Nonce, PkceCodeVerifier, TokenResponse};
        let pending = self
            .pending
            .lock()
            .remove(state)
            .ok_or_else(|| anyhow::anyhow!("unknown or expired login attempt"))?;
        let (client, cfg) = self.oidc_client().await?;
        let tokens = client
            .exchange_code(AuthorizationCode::new(code.to_string()))?
            .set_pkce_verifier(PkceCodeVerifier::new(pending.pkce_verifier))
            .request_async(&Self::oidc_http())
            .await
            .map_err(|e| anyhow::anyhow!("token exchange failed: {e}"))?;
        let id_token = tokens
            .id_token()
            .ok_or_else(|| anyhow::anyhow!("provider returned no ID token"))?;
        let claims = id_token.claims(&client.id_token_verifier(), &Nonce::new(pending.nonce))?;
        let name = claims
            .preferred_username()
            .map(|u| u.to_string())
            .or_else(|| claims.email().map(|e| e.to_string()))
            .unwrap_or_else(|| claims.subject().to_string());
        // signature already checked above. groups isn't a standard claim,
        // read it from the raw payload
        let raw = id_token.to_string();
        let payload = raw.split('.').nth(1).unwrap_or_default();
        let json: serde_json::Value = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload.trim_end_matches('='))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let groups: Vec<String> = match &json[&cfg.groups_claim] {
            serde_json::Value::Array(a) => a
                .iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect(),
            serde_json::Value::String(s) => vec![s.clone()],
            _ => vec![],
        };
        // permissions and groups both count, someone with neither may not sign in
        self.sso_caller(name.clone(), groups)
            .ok_or_else(|| anyhow::anyhow!("{name} is not in an allowed group"))
    }

    // audit log

    pub fn audit(
        &self,
        caller: &Caller,
        action: &str,
        object: &str,
        name: &str,
        before: Option<serde_json::Value>,
        after: Option<serde_json::Value>,
    ) {
        let e = AuditEntry {
            time: Utc::now(),
            user: caller.name.clone(),
            action: action.into(),
            object: object.into(),
            name: name.into(),
            before,
            after,
        };
        tracing::info!(user = %e.user, action = %e.action, object = %e.object, name = %e.name, "configuration change");
        let res = self.db.write(|tx| {
            tx.execute(
                "INSERT INTO audit_log (time, user, action, object, name, before, after) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                (e.time, &e.user, &e.action, &e.object, &e.name, &e.before, &e.after),
            )?;
            Ok(())
        });
        if let Err(err) = res {
            tracing::error!("writing audit log: {err:#}");
        }
    }

    pub fn audit_log(&self, limit: usize, object: Option<&str>) -> Vec<AuditEntry> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare_cached(
                    "SELECT time, user, action, object, name, before, after FROM audit_log
                     WHERE ?1 IS NULL OR object = ?1 OR instr(name, ?1) > 0
                     ORDER BY id DESC LIMIT ?2",
                )?;
                let rows = stmt.query_map((object, limit as i64), |r| {
                    Ok(AuditEntry {
                        time: r.get(0)?,
                        user: r.get(1)?,
                        action: r.get(2)?,
                        object: r.get(3)?,
                        name: r.get(4)?,
                        before: r.get(5)?,
                        after: r.get(6)?,
                    })
                })?;
                Ok(rows.collect::<Result<Vec<_>, _>>()?)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading audit log: {e:#}");
                Vec::new()
            })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuditEntry {
    pub time: DateTime<Utc>,
    pub user: String,
    pub action: String,
    pub object: String,
    pub name: String,
    pub before: Option<serde_json::Value>,
    pub after: Option<serde_json::Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(p: &[Permission]) -> BTreeSet<Permission> {
        p.iter().copied().collect()
    }

    fn group(name: &str, zones: &[(&str, ZoneLevel)]) -> Group {
        Group {
            id: String::new(),
            name: name.into(),
            description: String::new(),
            sso_groups: Vec::new(),
            zones: zones.iter().map(|(z, l)| (z.to_string(), *l)).collect(),
            users: Vec::new(),
            tokens: Vec::new(),
            created_at: Utc::now(),
        }
    }

    #[test]
    fn users_tokens_audit() {
        let db = Db::memory();
        let auth = Auth::open(db.clone(), Some("first-password".into()), false).unwrap();
        let admin = auth.login("admin", "first-password").unwrap();
        assert_eq!(admin.perms.global, admin_set());
        let viewer = set(&[Permission::ClusterViewer]);
        auth.set_user("maria", Some("maria-password"), &viewer, None, true)
            .unwrap();
        assert!(auth.set_user("maria", None, &viewer, None, true).is_err());
        assert_eq!(
            auth.login("maria", "maria-password").unwrap().perms.global,
            viewer
        );
        assert!(auth.login("maria", "wrong-password").is_none());

        let (t, secret) = auth.create_token("ansible", &admin_set(), &[]).unwrap();
        assert_eq!(auth.check_token(&secret).unwrap().name, "token:ansible");
        assert!(auth.tokens()[0].last_used.is_some());
        auth.update_token(&t.id, &viewer, &[]).unwrap();
        assert_eq!(auth.check_token(&secret).unwrap().perms.global, viewer);
        auth.delete_token(&t.id).unwrap();
        assert!(auth.check_token(&secret).is_none());

        auth.audit(
            &admin,
            "create",
            "zone",
            "home.lan",
            None,
            Some(serde_json::json!({"name": "home.lan"})),
        );
        auth.audit(&admin, "delete", "user", "maria", None, None);
        let log = auth.audit_log(10, Some("zone"));
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].after.as_ref().unwrap()["name"], "home.lan");

        let again = Auth::open(db, None, false).unwrap();
        assert!(again.login("admin", "first-password").is_some());
        assert_eq!(again.users().len(), 2);
    }

    #[test]
    fn break_glass_admin_keeps_its_permissions() {
        let auth = Auth::open(Db::memory(), Some("first-password".into()), false).unwrap();
        let err = auth
            .set_user(
                "admin",
                None,
                &set(&[Permission::ClusterAdmin]),
                None,
                false,
            )
            .unwrap_err();
        assert!(err.contains("break-glass"));
        let mut more = admin_set();
        more.insert(Permission::ClusterViewer);
        auth.set_user("admin", None, &more, None, false).unwrap();
    }

    #[test]
    fn groups_grant_zones_and_apply_right_away() {
        use ZoneLevel::*;
        let auth = Auth::open(Db::memory(), Some("first-password".into()), false).unwrap();
        auth.set_user("maria", Some("maria-password"), &set(&[]), None, true)
            .unwrap();
        let (t, secret) = auth.create_token("acme", &set(&[]), &[]).unwrap();
        let login = auth.login("maria", "maria-password").unwrap();
        assert!(login.perms.is_empty());
        let session = auth.new_session(&login);

        let web = auth
            .save_group(group("Web", &[("z1", Edit), ("z2", View)]), true)
            .unwrap();
        let mut ops = group("Ops", &[("z2", Manage)]);
        ops.users = vec!["maria".into()];
        ops.tokens = vec![t.id.clone()];
        let ops = auth.save_group(ops, true).unwrap();
        assert!(
            auth.save_group(group("web", &[]), true).is_err(),
            "names are unique, any case"
        );

        // joining a group changes the session that is already open
        auth.set_user(
            "maria",
            None,
            &set(&[]),
            Some(std::slice::from_ref(&web.id)),
            false,
        )
        .unwrap();
        let mut both = web.clone();
        both.users = vec!["maria".into()];
        auth.save_group(both, false).unwrap();
        let c = auth.session(&session).unwrap();
        assert_eq!(c.perms.zone("z1"), Some(Edit));
        assert_eq!(
            c.perms.zone("z2"),
            Some(View),
            "maria left Ops by being set to Web only"
        );
        assert_eq!(c.perms.zone("z3"), None);
        assert_eq!(
            auth.users()
                .iter()
                .find(|u| u.username == "maria")
                .unwrap()
                .groups,
            vec![web.id.clone()]
        );

        let tok = auth.check_token(&secret).unwrap();
        assert_eq!(tok.perms.zone("z2"), Some(Manage));
        assert_eq!(auth.tokens()[0].groups, vec![ops.id.clone()]);

        // unknown members are refused, nothing is saved
        let mut bad = ops.clone();
        bad.users = vec!["nobody".into()];
        assert!(auth.save_group(bad, false).unwrap_err().contains("nobody"));
        assert_eq!(
            auth.groups()
                .iter()
                .find(|g| g.id == ops.id)
                .unwrap()
                .tokens,
            vec![t.id.clone()]
        );

        auth.prune_zones(&["z1".to_string()].into());
        let web = auth.groups().into_iter().find(|g| g.name == "Web").unwrap();
        assert_eq!(web.zones.len(), 1);

        auth.delete_group(&web.id).unwrap();
        assert_eq!(auth.session(&session).unwrap().perms.zone("z1"), None);
        auth.delete_user("maria").unwrap();
        assert!(auth.session(&session).is_none());
        auth.delete_token(&t.id).unwrap();
        assert!(auth.groups()[0].tokens.is_empty());
    }

    #[test]
    fn permissions_from_sso_groups() {
        let g = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let mut s = OidcSettings {
            permission_groups: [
                (Permission::ClusterAdmin, g(&["dns-admins"])),
                (Permission::ZoneAdmin, g(&["dns-admins", "hostmasters"])),
                (Permission::ClusterViewer, g(&["it-staff"])),
            ]
            .into(),
            ..OidcSettings::default()
        };
        assert_eq!(
            s.permissions_for(&g(&["it-staff", "dns-admins"])),
            set(&[
                Permission::ClusterAdmin,
                Permission::ClusterViewer,
                Permission::ZoneAdmin
            ])
        );
        assert_eq!(
            s.permissions_for(&g(&["hostmasters"])),
            set(&[Permission::ZoneAdmin])
        );
        assert!(s.permissions_for(&g(&["sales"])).is_empty());
        s.everyone_viewer = true;
        assert_eq!(
            s.permissions_for(&g(&[])),
            set(&[Permission::ClusterViewer])
        );
    }

    #[test]
    fn sso_settings_of_older_versions_become_permissions() {
        let db = Db::memory();
        db.set_secret(
            OIDC_SETTINGS,
            Some(
                &serde_json::json!({"admin_groups": ["dns-admins"], "viewer_groups": ["it-staff"]}),
            ),
        )
        .unwrap();
        let auth = Auth::open(db.clone(), Some("first-password".into()), false).unwrap();
        let s = auth.oidc_settings();
        assert_eq!(s.permissions_for(&["dns-admins".into()]), admin_set());
        assert_eq!(
            s.permissions_for(&["it-staff".into()]),
            set(&[Permission::ClusterViewer])
        );
        // stored the new way, the old fields are gone
        let raw: serde_json::Value = db.secret(OIDC_SETTINGS).unwrap().unwrap();
        assert!(raw.get("admin_groups").is_none());
        assert_eq!(
            raw["permission_groups"]["cluster_viewer"],
            serde_json::json!(["it-staff"])
        );
    }

    #[test]
    fn sso_users_get_groups_and_lose_access_with_them() {
        use ZoneLevel::*;
        let db = Db::memory();
        let auth = Auth::open(db, Some("first-password".into()), false).unwrap();
        *auth.oidc.write() = OidcSettings {
            enabled: true,
            ..OidcSettings::default()
        };
        let mut g = group("Marketing", &[("z1", Edit)]);
        g.sso_groups = vec!["marketing".into()];
        let g = auth.save_group(g, true).unwrap();
        let c = auth
            .sso_caller("lisa".into(), vec!["marketing".into()])
            .unwrap();
        assert_eq!(c.perms.zone("z1"), Some(Edit));
        assert!(c.perms.global.is_empty());
        let session = auth.new_session(&c);
        assert!(
            auth.sso_caller("bob".into(), vec!["sales".into()])
                .is_none()
        );
        auth.delete_group(&g.id).unwrap();
        assert!(auth.session(&session).is_none(), "nothing left, signed out");
    }

    #[test]
    fn database_errors_stay_in_the_log() {
        let db = Db::memory();
        let auth = Auth::open(db.clone(), Some("first-password".into()), false).unwrap();
        db.write(|tx| {
            tx.execute_batch("DROP TABLE api_tokens; DROP TABLE users; DROP TABLE group_members;")?;
            Ok(())
        })
        .unwrap();
        let none = BTreeSet::new();
        for err in [
            auth.delete_token("x").unwrap_err(),
            auth.create_token("ansible", &none, &[]).unwrap_err(),
            auth.delete_user("maria").unwrap_err(),
            auth.set_user("maria", Some("maria-password"), &none, None, true)
                .unwrap_err(),
        ] {
            assert_eq!(err, SAVE_FAILED);
        }
    }

    #[test]
    fn sso_settings_are_normalized() {
        let s = OidcSettings {
            enabled: true,
            issuer: " https://auth.example.com/application/o/warrendns/ ".into(),
            client_id: " warrendns ".into(),
            redirect_url: "https://dns1.example.lan:8443/api/auth/oidc/callback".into(),
            groups_claim: " ".into(),
            permission_groups: [
                (
                    Permission::UserAdmin,
                    vec![" a ".into(), "a".into(), "".into()],
                ),
                (Permission::ZoneAdmin, vec![" ".into()]),
            ]
            .into(),
            ..OidcSettings::default()
        }
        .normalized()
        .unwrap();
        assert_eq!(
            s.issuer,
            "https://auth.example.com/application/o/warrendns/"
        );
        assert_eq!(s.client_id, "warrendns");
        assert_eq!(s.groups_claim, "groups");
        assert_eq!(
            s.permission_groups,
            [(Permission::UserAdmin, vec!["a".to_string()])].into()
        );
        let off = OidcSettings {
            issuer: "nonsense".into(),
            local_login: false,
            ..OidcSettings::default()
        }
        .normalized()
        .unwrap();
        assert!(off.local_login);
        let bad = OidcSettings {
            enabled: true,
            issuer: "ftp://x".into(),
            ..OidcSettings::default()
        };
        assert!(bad.normalized().is_err());
        // settings from older versions lack fields
        let old: OidcSettings = serde_json::from_str(r#"{"enabled": true}"#).unwrap();
        assert!(old.local_login);
        assert!(!old.everyone_viewer);
        assert_eq!(old.groups_claim, "groups");
    }
}
