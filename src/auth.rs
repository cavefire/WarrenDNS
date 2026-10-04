//! Sessions only live in memory, a restart logs everyone out

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Db;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Viewer,
}

impl rusqlite::ToSql for Role {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        Ok(match self {
            Role::Admin => "admin",
            Role::Viewer => "viewer",
        }
        .into())
    }
}

impl rusqlite::types::FromSql for Role {
    fn column_result(v: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        match v.as_str()? {
            "admin" => Ok(Role::Admin),
            "viewer" => Ok(Role::Viewer),
            _ => Err(rusqlite::types::FromSqlError::InvalidType),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ApiToken {
    pub id: String,
    pub name: String,
    // sha256, the token itself is only shown once
    pub hash: String,
    pub role: Role,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub last_used: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Caller {
    pub name: String,
    pub role: Role,
    pub via: String,
}

struct Session {
    caller: Caller,
    expires: Instant,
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
    pub admin_groups: Vec<String>,
    pub viewer_groups: Vec<String>,
    pub everyone_viewer: bool,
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
            admin_groups: Vec::new(),
            viewer_groups: Vec::new(),
            everyone_viewer: false,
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
    pub fn normalized(mut self) -> Result<OidcSettings, String> {
        let groups = |v: Vec<String>| {
            let mut out: Vec<String> = Vec::new();
            for g in v.iter().map(|g| g.trim()).filter(|g| !g.is_empty()) {
                if !out.iter().any(|o| o == g) {
                    out.push(g.to_string());
                }
            }
            out
        };
        self.provider_name = self.provider_name.trim().to_string();
        self.issuer = self.issuer.trim().to_string();
        self.client_id = self.client_id.trim().to_string();
        self.redirect_url = self.redirect_url.trim().to_string();
        self.groups_claim = self.groups_claim.trim().to_string();
        if self.groups_claim.is_empty() {
            self.groups_claim = "groups".into();
        }
        self.admin_groups = groups(self.admin_groups);
        self.viewer_groups = groups(self.viewer_groups);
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

    pub fn role_for(&self, groups: &[String]) -> Option<Role> {
        if groups.iter().any(|g| self.admin_groups.contains(g)) {
            Some(Role::Admin)
        } else if self.everyone_viewer || groups.iter().any(|g| self.viewer_groups.contains(g)) {
            Some(Role::Viewer)
        } else {
            None
        }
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
        let oidc = db
            .secret::<OidcSettings>(OIDC_SETTINGS)?
            .unwrap_or_default();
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
                    "INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', ?1, 'admin', ?2)
                     ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash, role = 'admin'",
                    (&hash, Utc::now()),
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
                    "INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', ?1, 'admin', ?2)",
                    (&hash, Utc::now()),
                )?;
                Ok(())
            })?;
            tracing::warn!(
                "created account \"admin\" with password: {pw}  (change it under Users & API tokens, or set WARREN_ADMIN_PASSWORD)"
            );
        }
        Ok(())
    }

    pub fn new_session(&self, caller: Caller) -> String {
        let token = random_token(32);
        let mut s = self.sessions.lock();
        let now = Instant::now();
        s.retain(|_, v| v.expires > now);
        s.insert(
            sha256_hex(&token),
            Session {
                caller,
                expires: now + SESSION_TTL,
            },
        );
        token
    }

    pub fn session(&self, token: &str) -> Option<Caller> {
        let s = self.sessions.lock();
        s.get(&sha256_hex(token))
            .filter(|v| v.expires > Instant::now())
            .map(|v| v.caller.clone())
    }

    pub fn end_session(&self, token: &str) {
        self.sessions.lock().remove(&sha256_hex(token));
    }

    fn end_sessions_of(&self, username: &str) {
        self.sessions
            .lock()
            .retain(|_, v| !(v.caller.via == "local" && v.caller.name == username));
    }

    pub fn login(&self, username: &str, password: &str) -> Option<Caller> {
        if !self.local_login_allowed() {
            return None;
        }
        let user: Option<(String, Role)> = self
            .db
            .read(|c| {
                Ok(c.query_row(
                    "SELECT password_hash, role FROM users WHERE username = ?1",
                    [username],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?)
            })
            .ok()?;
        match user {
            Some((hash, role)) if bcrypt::verify(password, &hash).unwrap_or(false) => {
                Some(Caller {
                    name: username.into(),
                    role,
                    via: "local".into(),
                })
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

    pub fn users(&self) -> Vec<(String, Role, Option<DateTime<Utc>>)> {
        self.db
            .read(|c| {
                let mut stmt = c.prepare(
                    "SELECT username, role, created_at FROM users ORDER BY created_at, username",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                Ok(rows.collect::<Result<Vec<_>, _>>()?)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading users: {e:#}");
                Vec::new()
            })
    }

    pub fn set_user(
        &self,
        username: &str,
        password: Option<&str>,
        role: Role,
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
                        if username == "admin" && role != Role::Admin {
                            anyhow::bail!("the break-glass admin must stay an admin");
                        }
                        tx.execute("UPDATE users SET role = ?2 WHERE username = ?1", (username, role))?;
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
                            "INSERT INTO users (username, password_hash, role, created_at) VALUES (?1, ?2, ?3, ?4)",
                            (username, h, role, Utc::now()),
                        )?;
                    }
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
        if password.is_some() || !create {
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
            .write(|tx| Ok(tx.execute("DELETE FROM users WHERE username = ?1", [username])?))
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
                    "SELECT id, name, hash, role, created_at, last_used FROM api_tokens ORDER BY created_at",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(ApiToken {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        hash: r.get(2)?,
                        role: r.get(3)?,
                        created_at: r.get(4)?,
                        last_used: r.get(5)?,
                    })
                })?;
                Ok(rows.collect::<Result<Vec<_>, _>>()?)
            })
            .unwrap_or_else(|e| {
                tracing::error!("reading api tokens: {e:#}");
                Vec::new()
            })
    }

    pub fn create_token(&self, name: &str, role: Role) -> Result<(ApiToken, String), String> {
        let secret = format!("wdns_{}", random_token(32));
        let t = ApiToken {
            id: crate::model::new_id(),
            name: name.trim().to_string(),
            hash: sha256_hex(&secret),
            role,
            created_at: Utc::now(),
            last_used: None,
        };
        self.db
            .write(|tx| {
                tx.execute(
                    "INSERT INTO api_tokens (id, name, hash, role, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    (&t.id, &t.name, &t.hash, t.role, t.created_at),
                )?;
                Ok(())
            })
            .map_err(db_failed("saving API token"))?;
        Ok((t, secret))
    }

    pub fn delete_token(&self, id: &str) -> Result<(), String> {
        let n = self
            .db
            .write(|tx| Ok(tx.execute("DELETE FROM api_tokens WHERE id = ?1", [id])?))
            .map_err(db_failed("deleting API token"))?;
        if n == 0 {
            return Err("no such token".into());
        }
        Ok(())
    }

    pub fn check_token(&self, secret: &str) -> Option<Caller> {
        let hash = sha256_hex(secret);
        let (id, name, role, last_used): (String, String, Role, Option<DateTime<Utc>>) = self
            .db
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id, name, role, last_used FROM api_tokens WHERE hash = ?1",
                    [&hash],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?)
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
        Some(Caller {
            name: format!("token:{name}"),
            role,
            via: "token".into(),
        })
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
            self.sessions.lock().retain(|_, v| v.caller.via != "local");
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
        let Some(role) = cfg.role_for(&groups) else {
            anyhow::bail!("{name} is not in an allowed group");
        };
        Ok(Caller {
            name,
            role,
            via: "oidc".into(),
        })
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

    #[test]
    fn users_tokens_audit() {
        let db = Db::memory();
        let auth = Auth::open(db.clone(), Some("first-password".into()), false).unwrap();
        assert!(auth.login("admin", "first-password").is_some());
        auth.set_user("maria", Some("maria-password"), Role::Viewer, true)
            .unwrap();
        assert!(auth.set_user("maria", None, Role::Viewer, true).is_err());
        assert_eq!(
            auth.login("maria", "maria-password").unwrap().role,
            Role::Viewer
        );
        assert!(auth.login("maria", "wrong-password").is_none());

        let (t, secret) = auth.create_token("ansible", Role::Admin).unwrap();
        assert_eq!(auth.check_token(&secret).unwrap().name, "token:ansible");
        assert!(auth.tokens()[0].last_used.is_some());
        auth.delete_token(&t.id).unwrap();
        assert!(auth.check_token(&secret).is_none());

        let admin = auth.login("admin", "first-password").unwrap();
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
    fn database_errors_stay_in_the_log() {
        let db = Db::memory();
        let auth = Auth::open(db.clone(), Some("first-password".into()), false).unwrap();
        db.write(|tx| {
            tx.execute_batch("DROP TABLE api_tokens; DROP TABLE users;")?;
            Ok(())
        })
        .unwrap();
        for err in [
            auth.delete_token("x").unwrap_err(),
            auth.create_token("ansible", Role::Admin).unwrap_err(),
            auth.delete_user("maria").unwrap_err(),
            auth.set_user("maria", Some("maria-password"), Role::Viewer, true)
                .unwrap_err(),
        ] {
            assert_eq!(err, SAVE_FAILED);
        }
    }

    #[test]
    fn roles_from_groups() {
        let g = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let mut s = OidcSettings {
            admin_groups: g(&["dns-admins"]),
            viewer_groups: g(&["it-staff"]),
            ..OidcSettings::default()
        };
        assert_eq!(
            s.role_for(&g(&["it-staff", "dns-admins"])),
            Some(Role::Admin)
        );
        assert_eq!(s.role_for(&g(&["it-staff"])), Some(Role::Viewer));
        assert_eq!(s.role_for(&g(&["sales"])), None);
        s.viewer_groups.clear();
        assert_eq!(s.role_for(&g(&[])), None);
        s.everyone_viewer = true;
        assert_eq!(s.role_for(&g(&[])), Some(Role::Viewer));
        assert_eq!(s.role_for(&g(&["dns-admins"])), Some(Role::Admin));
    }

    #[test]
    fn sso_settings_are_normalized() {
        let s = OidcSettings {
            enabled: true,
            issuer: " https://auth.example.com/application/o/warrendns/ ".into(),
            client_id: " warrendns ".into(),
            redirect_url: "https://dns1.example.lan:8443/api/auth/oidc/callback".into(),
            groups_claim: " ".into(),
            admin_groups: vec![" a ".into(), "a".into(), "".into()],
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
        assert_eq!(s.admin_groups, vec!["a".to_string()]);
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
