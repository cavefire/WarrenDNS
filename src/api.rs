//! REST API + static UI, controller only

use std::net::IpAddr;
use std::sync::Arc;

use axum::extract::{FromRequestParts, Path, Query, State as AxState};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::Utc;
use hickory_proto::rr::{RData, RecordType};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;

use std::collections::BTreeSet;

use crate::auth::{Auth, Caller, Group};
use crate::cluster::Registry;
use crate::dns::Engine;
use crate::model::{
    self, Blocklist, ClientRule, Forwarder, Record, Rule, Settings, State, Upstream, Zone,
};
use crate::perms::{Permission, ZoneLevel};
use crate::store::Store;
use crate::telemetry::LogFilter;

#[derive(Clone)]
pub struct App {
    pub store: Arc<Store>,
    pub engine: Arc<Engine>,
    pub auth: Arc<Auth>,
    pub registry: Arc<Registry>,
    pub members: Arc<crate::cluster::Membership>,
    pub identity: Arc<crate::tls::Identity>,
    pub name: String,
    pub updater: Arc<crate::update::Updater>,
    pub certs: Arc<crate::certs::Certs>,
    pub acme: Arc<crate::acme::Acme>,
    pub dot_listen: Vec<std::net::SocketAddr>,
    pub web_custom: bool,
    pub analytics: Arc<crate::analytics::Analytics>,
    pub join_token_source: String,
}

#[derive(Debug)]
pub struct ApiError(StatusCode, String);

impl ApiError {
    fn bad_request(msg: impl Into<String>) -> ApiError {
        ApiError(StatusCode::BAD_REQUEST, msg.into())
    }

    fn internal(msg: impl Into<String>) -> ApiError {
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, msg.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<String> for ApiError {
    fn from(s: String) -> Self {
        if s == crate::store::SAVE_FAILED {
            ApiError::internal(s)
        } else {
            ApiError::bad_request(s)
        }
    }
}

fn update<T>(
    store: &crate::store::Store,
    f: impl FnOnce(&mut State) -> ApiResult<T>,
) -> ApiResult<(T, Arc<State>)> {
    let mut failed = None;
    let res = store.update(|s| {
        f(s).map_err(|e| {
            let msg = e.1.clone();
            failed = Some(e);
            msg
        })
    });
    res.map_err(|msg| failed.unwrap_or_else(|| msg.into()))
}

fn not_found(what: &str) -> ApiError {
    ApiError(StatusCode::NOT_FOUND, format!("{what} not found"))
}

type ApiResult<T> = Result<T, ApiError>;

const COOKIE: &str = "warrendns_session";

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
}

impl FromRequestParts<App> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
        if let Some(token) = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
        {
            return app.auth.check_token(token.trim()).ok_or(ApiError(
                StatusCode::UNAUTHORIZED,
                "invalid API token".into(),
            ));
        }
        let caller = cookie_value(&parts.headers, COOKIE)
            .and_then(|t| app.auth.session(&t))
            .ok_or(ApiError(StatusCode::UNAUTHORIZED, "not signed in".into()))?;
        if parts.method != Method::GET {
            csrf_check(&parts.headers)?;
        }
        Ok(caller)
    }
}

// csrf, cross-site reqs can't set this without a preflight and we never answer those
fn csrf_check(headers: &HeaderMap) -> Result<(), ApiError> {
    if headers.get("x-requested-with").is_none() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "missing X-Requested-With header".into(),
        ));
    }
    Ok(())
}

macro_rules! needs_permission {
    ($($name:ident),*) => {$(
        pub struct $name(pub Caller);

        impl FromRequestParts<App> for $name {
            type Rejection = ApiError;

            async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
                let c = Caller::from_request_parts(parts, app).await?;
                if !c.has(Permission::$name) {
                    return Err(forbidden(Permission::$name));
                }
                Ok($name(c))
            }
        }
    )*};
}

needs_permission!(ClusterAdmin, ClusterViewer, UserAdmin, ZoneAdmin);

fn forbidden(p: Permission) -> ApiError {
    ApiError(
        StatusCode::FORBIDDEN,
        format!("this needs the {} permission", p.label()),
    )
}

fn prune_group_zones(app: &App) {
    let ids = app.store.get().zones.iter().map(|z| z.id.clone()).collect();
    app.auth.prune_zones(&ids);
}

fn zone_access(c: &Caller, id: &str, need: ZoneLevel) -> ApiResult<()> {
    match c.perms.zone(id) {
        None => Err(not_found("zone")),
        Some(l) if l < need => Err(ApiError(
            StatusCode::FORBIDDEN,
            format!("this needs the {} permission on the zone", need.label()),
        )),
        Some(_) => Ok(()),
    }
}

fn merge<T: Serialize + DeserializeOwned>(current: &T, patch: serde_json::Value) -> ApiResult<T> {
    let serde_json::Value::Object(patch) = patch else {
        return Err(ApiError::bad_request("expected a JSON object"));
    };
    let mut v = serde_json::to_value(current).map_err(|e| ApiError::internal(e.to_string()))?;
    let Some(obj) = v.as_object_mut() else {
        return Err(ApiError::internal("not an object"));
    };
    obj.extend(patch);
    serde_json::from_value(v).map_err(|e| {
        ApiError(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("invalid value: {e}"),
        )
    })
}

fn to_value<T: Serialize>(v: &T) -> Option<serde_json::Value> {
    serde_json::to_value(v).ok()
}

pub fn router(app: App) -> Router {
    Router::new()
        .route("/api/auth/config", get(auth_config))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me))
        .route("/api/auth/account", get(account))
        .route("/api/auth/password", put(change_own_password))
        .route("/api/auth/oidc", get(get_oidc).put(put_oidc))
        .route("/api/auth/oidc/login", get(oidc_login))
        .route("/api/auth/oidc/callback", get(oidc_callback))
        .route("/api/zones", get(list_zones).post(create_zone))
        .route(
            "/api/zones/{id}",
            get(get_zone).patch(update_zone).delete(delete_zone),
        )
        .route("/api/zones/{id}/records", post(create_record))
        .route(
            "/api/zones/{id}/records/bulk-delete",
            post(bulk_delete_records),
        )
        .route(
            "/api/zones/{id}/records/{rid}",
            put(update_record).delete(delete_record),
        )
        .route("/api/zones/{id}/export", get(export_zone))
        .route("/api/zones/{id}/import", post(import_zone))
        .route("/api/zones/{id}/fetch", post(fetch_zone))
        .route("/api/zones/{id}/records/batch", post(add_record_batch))
        .route(
            "/api/forwarders",
            get(list_items::<Forwarder>).post(create_item::<Forwarder>),
        )
        .route(
            "/api/forwarders/{id}",
            put(update_item::<Forwarder>).delete(delete_item::<Forwarder>),
        )
        .route(
            "/api/upstreams",
            get(list_items::<Upstream>).post(create_item::<Upstream>),
        )
        .route(
            "/api/upstreams/{id}",
            put(update_item::<Upstream>).delete(delete_item::<Upstream>),
        )
        .route(
            "/api/blocklists",
            get(list_items::<Blocklist>).post(create_item::<Blocklist>),
        )
        .route(
            "/api/blocklists/{id}",
            put(update_item::<Blocklist>).delete(delete_item::<Blocklist>),
        )
        .route("/api/blocklists/refresh", post(refresh_blocklists))
        .route("/api/blocklists/status", get(blocklist_status))
        .route(
            "/api/rules",
            get(list_items::<Rule>).post(create_item::<Rule>),
        )
        .route(
            "/api/rules/{id}",
            put(update_item::<Rule>).delete(delete_item::<Rule>),
        )
        .route(
            "/api/client-rules",
            get(list_items::<ClientRule>).post(create_item::<ClientRule>),
        )
        .route(
            "/api/client-rules/{id}",
            put(update_item::<ClientRule>).delete(delete_item::<ClientRule>),
        )
        .route("/api/settings", get(get_settings).put(put_settings))
        .route("/api/telemetry", get(get_telemetry))
        .route("/api/listeners", get(get_listeners).put(put_listeners))
        .route("/api/tls", get(get_dot))
        .route("/api/tls/web", put(put_tls_web))
        .route("/api/tls/names", put(put_tls_names))
        .route("/api/tls/legacy", delete(delete_legacy_certificate))
        .route("/api/tls/hosts/{host}/csr", get(get_csr))
        .route(
            "/api/tls/hosts/{host}/certificate",
            put(upload_certificate).delete(delete_certificate),
        )
        .route("/api/tls/acme", put(configure_acme).delete(disable_acme))
        .route("/api/tls/acme/renew", post(renew_acme))
        .route("/api/blocking/pause", post(pause_blocking))
        .route("/api/querylog", get(querylog))
        .route("/api/stats", get(stats))
        .route("/api/lookup", post(lookup))
        .route("/api/setup", get(setup_status))
        .route("/api/nodes", get(nodes))
        .route("/api/nodes/{name}", delete(remove_node))
        .route("/api/nodes/join/{id}", get(get_join))
        .route("/api/nodes/join/{id}/approve", post(approve_join))
        .route("/api/nodes/join/{id}/reject", post(reject_join))
        .route("/api/update", get(update_info).post(start_update))
        .route("/api/update/check", post(check_update))
        .route("/api/audit", get(audit))
        .route("/api/backup", get(backup))
        .route("/api/restore", post(restore))
        .route("/api/tokens", get(list_tokens).post(create_token))
        .route("/api/tokens/{id}", put(update_token).delete(delete_token))
        .route("/api/users", get(list_users).post(create_user))
        .route("/api/users/{name}", put(update_user).delete(delete_user))
        .route("/api/groups", get(list_groups).post(create_group))
        .route("/api/groups/zones", get(group_zone_choices))
        .route("/api/groups/{id}", put(update_group).delete(delete_group))
        .fallback(static_files)
        .layer(axum::middleware::from_fn(json_errors))
        .with_state(app)
}

// axum errors are plain text, UI wants {"error": ...}
async fn json_errors(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let api = req.uri().path().starts_with("/api/");
    let res = next.run(req).await;
    let status = res.status();
    let plain = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/plain"));
    if !api || !plain || !(status.is_client_error() || status.is_server_error()) {
        return res;
    }
    let body = axum::body::to_bytes(res.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    let mut msg = String::from_utf8_lossy(&body).trim().to_string();
    if msg.is_empty() {
        msg = status
            .canonical_reason()
            .unwrap_or("request failed")
            .to_lowercase();
    }
    ApiError(status, msg).into_response()
}

async fn auth_config(AxState(app): AxState<App>) -> Json<serde_json::Value> {
    let s = app.auth.oidc_settings();
    Json(json!({
        "oidc": s.enabled,
        "provider_name": if s.enabled { s.provider_name } else { String::new() },
        "local_login": app.auth.local_login_allowed(),
    }))
}

fn oidc_info(app: &App, headers: &HeaderMap, uri: &axum::http::Uri) -> serde_json::Value {
    let s = app.auth.oidc_settings();
    let base = {
        let web_url = app
            .store
            .get()
            .settings
            .web_url
            .trim()
            .trim_end_matches('/')
            .to_string();
        if !web_url.is_empty() {
            web_url
        } else {
            // HTTP/2 has no Host header
            let host = headers
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .map(String::from)
                .or_else(|| uri.authority().map(|a| a.to_string()))
                .unwrap_or_else(|| "<controller>:8443".into());
            format!("https://{host}")
        }
    };
    let mut v = serde_json::to_value(&s).unwrap_or_default();
    v["client_secret_set"] = json!(app.auth.oidc_secret_set());
    v["local_login_forced"] = json!(app.auth.local_login_forced());
    v["suggested_redirect_url"] = json!(format!("{base}{}", crate::auth::CALLBACK_PATH));
    v
}

async fn get_oidc(
    UserAdmin(_c): UserAdmin,
    AxState(app): AxState<App>,
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Json<serde_json::Value> {
    Json(oidc_info(&app, &headers, &uri))
}

async fn put_oidc(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    Json(update): Json<crate::auth::OidcUpdate>,
) -> ApiResult<Json<serde_json::Value>> {
    let before = app.auth.oidc_settings();
    let secret_changed = update
        .client_secret
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let res = app.auth.configure_oidc(&c, update).await;
    let after = app.auth.oidc_settings();
    if after != before || (res.is_ok() && secret_changed) {
        let mut a = to_value(&after).unwrap_or_default();
        a["client_secret_changed"] = json!(secret_changed && res.is_ok());
        app.auth.audit(
            &c,
            "update",
            "single sign-on",
            "single sign-on",
            to_value(&before),
            Some(a),
        );
    }
    res?;
    Ok(Json(oidc_info(&app, &headers, &uri)))
}

fn local_login_off() -> ApiError {
    ApiError(StatusCode::FORBIDDEN, crate::auth::LOCAL_LOGIN_OFF.into())
}

#[derive(Deserialize)]
struct LoginReq {
    username: String,
    password: String,
}

fn session_cookie(token: &str, max_age: i64) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={max_age}"
    ))
    .unwrap()
}

// Not X-Forwarded-For, anyone can set that
fn client_ip(ext: &axum::http::Extensions) -> Option<std::net::IpAddr> {
    ext.get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| c.0.ip())
}

fn too_many_attempts(wait: std::time::Duration) -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        [(
            header::RETRY_AFTER,
            crate::login_limit::wait_secs(wait).to_string(),
        )],
        Json(json!({
            "error": format!(
                "too many failed sign-ins, try again in {}",
                crate::login_limit::wait_text(wait)
            )
        })),
    )
        .into_response()
}

async fn login(
    AxState(app): AxState<App>,
    ext: axum::http::Extensions,
    Json(req): Json<LoginReq>,
) -> ApiResult<Response> {
    if !app.auth.local_login_allowed() {
        return Err(local_login_off());
    }
    let mut keys = vec![crate::login_limit::user_key(&req.username)];
    keys.extend(client_ip(&ext).map(crate::login_limit::ip_key));
    if let Err(wait) = app.auth.limiter.check(&keys, std::time::Instant::now()) {
        return Ok(too_many_attempts(wait));
    }
    let auth = app.auth.clone();
    let caller = tokio::task::spawn_blocking(move || auth.login(&req.username, &req.password))
        .await
        .ok()
        .flatten();
    let Some(caller) = caller else {
        app.auth.limiter.failed(&keys, std::time::Instant::now());
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "wrong username or password".into(),
        ));
    };
    app.auth.limiter.succeeded(&keys);
    let token = app.auth.new_session(&caller);
    let mut resp = Json(&caller).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, session_cookie(&token, 12 * 3600));
    Ok(resp)
}

async fn logout(AxState(app): AxState<App>, headers: HeaderMap) -> ApiResult<Response> {
    csrf_check(&headers)?;
    if let Some(t) = cookie_value(&headers, COOKIE) {
        app.auth.end_session(&t);
    }
    let mut resp = StatusCode::NO_CONTENT.into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, session_cookie("", 0));
    Ok(resp)
}

async fn me(caller: Caller) -> Json<Caller> {
    Json(caller)
}

async fn account(c: Caller, AxState(app): AxState<App>) -> Json<serde_json::Value> {
    let created_at = (c.via == "local")
        .then(|| find_user(&app, &c.name).and_then(|u| u.created_at))
        .flatten();
    let s = app.store.get();
    let groups: Vec<_> = app
        .auth
        .groups()
        .into_iter()
        .filter(|g| match c.via.as_str() {
            "local" => g.users.contains(&c.name),
            "oidc" => g.sso_groups.iter().any(|x| c.sso_groups.contains(x)),
            _ => false,
        })
        .map(|g| {
            let zones: Vec<_> = g
                .zones
                .iter()
                .filter_map(|(id, l)| {
                    s.zone(id)
                        .map(|z| json!({ "id": id, "name": z.name, "level": l }))
                })
                .collect();
            json!({ "id": g.id, "name": g.name, "description": g.description, "zones": zones })
        })
        .collect();
    Json(json!({
        "name": c.name,
        "via": c.via,
        "created_at": created_at,
        "permissions": c.perms.global,
        "groups": groups,
        "sso_groups": c.sso_groups,
        "can_change_password": c.via == "local" && app.auth.local_login_allowed(),
    }))
}

#[derive(Deserialize)]
struct PasswordReq {
    current_password: String,
    new_password: String,
}

async fn change_own_password(
    c: Caller,
    AxState(app): AxState<App>,
    ext: axum::http::Extensions,
    Json(req): Json<PasswordReq>,
) -> ApiResult<Response> {
    if c.via != "local" {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "only local users have a password here, single sign-on users change theirs at the provider".into(),
        ));
    }
    if !app.auth.local_login_allowed() {
        return Err(local_login_off());
    }
    let mut keys = vec![crate::login_limit::user_key(&c.name)];
    keys.extend(client_ip(&ext).map(crate::login_limit::ip_key));
    if let Err(wait) = app.auth.limiter.check(&keys, std::time::Instant::now()) {
        return Ok(too_many_attempts(wait));
    }
    let auth = app.auth.clone();
    let name = c.name.clone();
    let changed = tokio::task::spawn_blocking(move || {
        auth.change_password(&name, &req.current_password, &req.new_password)
    })
    .await
    .map_err(|e| e.to_string())??;
    if !changed {
        app.auth.limiter.failed(&keys, std::time::Instant::now());
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        // not 401, the browser would sign out
        return Err(ApiError::bad_request("the current password is wrong"));
    }
    app.auth.limiter.succeeded(&keys);
    app.auth.audit(
        &c,
        "update",
        "user",
        &c.name,
        None,
        Some(json!({ "password_changed": true })),
    );
    let token = app.auth.new_session(&c);
    let mut resp = StatusCode::NO_CONTENT.into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, session_cookie(&token, 12 * 3600));
    Ok(resp)
}

fn login_error(msg: &str) -> Response {
    Redirect::to(&format!("/login?error={}", urlencode(msg))).into_response()
}

async fn oidc_login(AxState(app): AxState<App>, ext: axum::http::Extensions) -> Response {
    let keys: Vec<String> = client_ip(&ext)
        .map(crate::login_limit::ip_key)
        .into_iter()
        .collect();
    if let Err(wait) = app.auth.limiter.check(&keys, std::time::Instant::now()) {
        return login_error(&format!(
            "too many failed sign-ins, try again in {}",
            crate::login_limit::wait_text(wait)
        ));
    }
    match app.auth.oidc_start().await {
        Ok(url) => Redirect::to(&url).into_response(),
        Err(e) => {
            tracing::warn!("OIDC: {e:#}");
            Redirect::to(&format!("/login?error={}", urlencode(&format!("{e:#}")))).into_response()
        }
    }
}

#[derive(Deserialize)]
struct OidcCallback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

async fn oidc_callback(
    AxState(app): AxState<App>,
    ext: axum::http::Extensions,
    Query(q): Query<OidcCallback>,
) -> Response {
    let keys: Vec<String> = client_ip(&ext)
        .map(crate::login_limit::ip_key)
        .into_iter()
        .collect();
    if let Err(wait) = app.auth.limiter.check(&keys, std::time::Instant::now()) {
        return login_error(&format!(
            "too many failed sign-ins, try again in {}",
            crate::login_limit::wait_text(wait)
        ));
    }
    let res = match (q.code, q.state, q.error) {
        (_, _, Some(e)) => Err(anyhow::anyhow!("provider returned: {e}")),
        (Some(code), Some(state), None) => app.auth.oidc_finish(&code, &state).await,
        _ => Err(anyhow::anyhow!("missing code")),
    };
    match res {
        Ok(caller) => {
            app.auth.limiter.succeeded(&keys);
            tracing::info!(
                "{} signed in via OIDC with {:?}",
                caller.name,
                caller.perms.global
            );
            let token = app.auth.new_session(&caller);
            let mut resp = Redirect::to("/").into_response();
            resp.headers_mut()
                .insert(header::SET_COOKIE, session_cookie(&token, 12 * 3600));
            resp
        }
        Err(e) => {
            app.auth.limiter.failed(&keys, std::time::Instant::now());
            tracing::warn!("OIDC sign-in failed: {e:#}");
            Redirect::to(&format!("/login?error={}", urlencode(&format!("{e:#}")))).into_response()
        }
    }
}

fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

// zones and records

#[derive(Serialize)]
struct ZoneSummary {
    id: String,
    name: String,
    comment: String,
    records: usize,
    serial: u32,
    reverse: bool,
    mode: model::ZoneMode,
    updated_at: chrono::DateTime<Utc>,
}

async fn list_zones(c: Caller, AxState(app): AxState<App>) -> Json<Vec<ZoneSummary>> {
    let s = app.store.get();
    let mut v: Vec<ZoneSummary> = s
        .zones
        .iter()
        .filter(|z| c.perms.zone(&z.id).is_some())
        .map(|z| ZoneSummary {
            id: z.id.clone(),
            name: z.name.clone(),
            comment: z.comment.clone(),
            records: z.records.len(),
            serial: z.serial,
            reverse: z.is_reverse(),
            mode: z.mode,
            updated_at: z.updated_at,
        })
        .collect();
    v.sort_by(|a, b| (a.reverse, &a.name).cmp(&(b.reverse, &b.name)));
    Json(v)
}

#[derive(Deserialize)]
struct NewZone {
    name: String,
    #[serde(default)]
    comment: String,
    #[serde(default)]
    mode: model::ZoneMode,
}

async fn create_zone(
    ZoneAdmin(c): ZoneAdmin,
    AxState(app): AxState<App>,
    Json(req): Json<NewZone>,
) -> ApiResult<Json<Zone>> {
    let mut z = Zone::new(&req.name)?;
    z.comment = req.comment;
    z.mode = req.mode;
    let ((), _) = update(&app.store, |s| {
        if s.zones.iter().any(|x| x.name == z.name) {
            return Err(ApiError::bad_request(format!(
                "zone {} already exists",
                z.name
            )));
        }
        s.zones.push(z.clone());
        Ok(())
    })?;
    app.auth
        .audit(&c, "create", "zone", &z.name, None, to_value(&z));
    Ok(Json(z))
}

async fn get_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<Zone>> {
    zone_access(&c, &id, ZoneLevel::View)?;
    app.store
        .get()
        .zone(&id)
        .cloned()
        .map(Json)
        .ok_or_else(|| not_found("zone"))
}

#[derive(Deserialize)]
struct ZonePatch {
    comment: Option<String>,
    primary_ns: Option<String>,
    admin_email: Option<String>,
    refresh: Option<u32>,
    retry: Option<u32>,
    expire: Option<u32>,
    minimum_ttl: Option<u32>,
    mode: Option<model::ZoneMode>,
}

async fn update_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(p): Json<ZonePatch>,
) -> ApiResult<Json<Zone>> {
    zone_access(&c, &id, ZoneLevel::Manage)?;
    let ((before, after), _) = update(&app.store, |s| {
        let z = s.zone_mut(&id).ok_or_else(|| not_found("zone"))?;
        let before = z.clone();
        if let Some(v) = p.comment {
            z.comment = v;
        }
        if let Some(v) = p.primary_ns {
            z.primary_ns = v;
        }
        if let Some(v) = p.admin_email {
            z.admin_email = v;
        }
        if let Some(v) = p.refresh {
            z.refresh = v;
        }
        if let Some(v) = p.retry {
            z.retry = v;
        }
        if let Some(v) = p.expire {
            z.expire = v;
        }
        if let Some(v) = p.minimum_ttl {
            z.minimum_ttl = v.clamp(1, 86400);
        }
        if let Some(v) = p.mode {
            z.mode = v;
        }
        z.bump_serial();
        Ok((before, z.clone()))
    })?;
    let strip = |z: &Zone| {
        let mut z = z.clone();
        z.records.clear();
        z
    };
    app.auth.audit(
        &c,
        "update",
        "zone",
        &after.name,
        to_value(&strip(&before)),
        to_value(&strip(&after)),
    );
    Ok(Json(after))
}

async fn delete_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    zone_access(&c, &id, ZoneLevel::Manage)?;
    let (z, _) = update(&app.store, |s| {
        let i = s
            .zones
            .iter()
            .position(|z| z.id == id)
            .ok_or_else(|| not_found("zone"))?;
        Ok(s.zones.remove(i))
    })?;
    prune_group_zones(&app);
    app.auth
        .audit(&c, "delete", "zone", &z.name, to_value(&z), None);
    Ok(StatusCode::NO_CONTENT)
}

async fn create_record(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(mut r): Json<Record>,
) -> ApiResult<Json<Record>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    r.id = String::new();
    let ((zone, rec), _) = update(&app.store, |s| {
        let z = s.zone_mut(&id).ok_or_else(|| not_found("zone"))?;
        model::qualify_target(z, &mut r);
        model::normalize_record(z, &mut r)?;
        let now = Utc::now();
        r.created_at = Some(now);
        r.updated_at = Some(now);
        z.records.push(r.clone());
        model::validate_zone(z)?;
        z.bump_serial();
        Ok((z.name.clone(), r.clone()))
    })?;
    app.auth.audit(
        &c,
        "create",
        "record",
        &format!("{} {} ({zone})", rec.name, rec.rtype),
        None,
        to_value(&rec),
    );
    Ok(Json(rec))
}

async fn update_record(
    c: Caller,
    AxState(app): AxState<App>,
    Path((id, rid)): Path<(String, String)>,
    Json(mut r): Json<Record>,
) -> ApiResult<Json<Record>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    let ((zone, before, after), _) = update(&app.store, |s| {
        let z = s.zone_mut(&id).ok_or_else(|| not_found("zone"))?;
        let zc = z.clone();
        let slot = z
            .records
            .iter_mut()
            .find(|x| x.id == rid)
            .ok_or_else(|| not_found("record"))?;
        let before = slot.clone();
        r.id = rid.clone();
        // old targets may be bare single labels, keep them if unchanged
        if !(r.rtype.trim().eq_ignore_ascii_case(&before.rtype)
            && r.content.trim().trim_end_matches('.') == before.content)
        {
            model::qualify_target(&zc, &mut r);
        }
        model::normalize_record(&zc, &mut r)?;
        r.created_at = before.created_at;
        r.updated_at = Some(Utc::now());
        *slot = r.clone();
        model::validate_zone(z)?;
        z.bump_serial();
        Ok((z.name.clone(), before, r.clone()))
    })?;
    app.auth.audit(
        &c,
        "update",
        "record",
        &format!("{} {} ({zone})", after.name, after.rtype),
        to_value(&before),
        to_value(&after),
    );
    Ok(Json(after))
}

async fn delete_record(
    c: Caller,
    AxState(app): AxState<App>,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    let ((zone, r), _) = update(&app.store, |s| {
        let z = s.zone_mut(&id).ok_or_else(|| not_found("zone"))?;
        let i = z
            .records
            .iter()
            .position(|x| x.id == rid)
            .ok_or_else(|| not_found("record"))?;
        let r = z.records.remove(i);
        z.bump_serial();
        Ok((z.name.clone(), r))
    })?;
    app.auth.audit(
        &c,
        "delete",
        "record",
        &format!("{} {} ({zone})", r.name, r.rtype),
        to_value(&r),
        None,
    );
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Ids {
    ids: Vec<String>,
}

async fn bulk_delete_records(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(req): Json<Ids>,
) -> ApiResult<Json<serde_json::Value>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    let ((zone, removed), _) = update(&app.store, |s| {
        let z = s.zone_mut(&id).ok_or_else(|| not_found("zone"))?;
        let (removed, kept): (Vec<Record>, Vec<Record>) =
            z.records.drain(..).partition(|r| req.ids.contains(&r.id));
        z.records = kept;
        z.bump_serial();
        Ok((z.name.clone(), removed))
    })?;
    for r in &removed {
        app.auth.audit(
            &c,
            "delete",
            "record",
            &format!("{} {} ({zone})", r.name, r.rtype),
            to_value(r),
            None,
        );
    }
    Ok(Json(json!({ "deleted": removed.len() })))
}

pub fn zone_file(z: &Zone, default_ttl: u32) -> String {
    let mut out = format!(
        ";; Zone {} exported by WarrenDNS on {}\n$ORIGIN {}.\n$TTL {}\n@\t{}\tIN\tSOA\t{}. {}. {} {} {} {} {}\n",
        z.name,
        Utc::now().to_rfc3339(),
        z.name,
        default_ttl,
        z.minimum_ttl,
        z.primary_ns,
        z.admin_email,
        z.serial,
        z.refresh,
        z.retry,
        z.expire,
        z.minimum_ttl
    );
    let mut recs = z.records.clone();
    recs.sort_by(|a, b| {
        (a.name != "@", &a.name, &a.rtype).cmp(&(b.name != "@", &b.name, &b.rtype))
    });
    for r in recs {
        if r.rtype == model::UPSTREAM {
            out.push_str(&format!(
                "; {}\tUPSTREAM (always resolved upstream)\n",
                r.name
            ));
            continue;
        }
        let ttl = if r.ttl == 0 { default_ttl } else { r.ttl };
        let rdata = if r.rtype == "TXT" {
            match r.to_rdata() {
                Ok(RData::TXT(t)) => t
                    .txt_data
                    .iter()
                    .map(|c| {
                        format!(
                            "\"{}\"",
                            String::from_utf8_lossy(c)
                                .replace('\\', "\\\\")
                                .replace('"', "\\\"")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(" "),
                _ => r.rdata_text(),
            }
        } else {
            r.rdata_text()
        };
        let comment = if r.comment.is_empty() {
            String::new()
        } else {
            format!(" ; {}", r.comment.replace('\n', " "))
        };
        out.push_str(&format!(
            "{}\t{}\tIN\t{}\t{}{}\n",
            r.name, ttl, r.rtype, rdata, comment
        ));
    }
    out
}

async fn export_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    zone_access(&c, &id, ZoneLevel::View)?;
    let s = app.store.get();
    let z = s.zone(&id).ok_or_else(|| not_found("zone"))?;
    let text = zone_file(z, s.settings.default_ttl);
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "text/plain; charset=utf-8".to_string(),
            ),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}.zone\"", z.name),
            ),
        ],
        text,
    )
        .into_response())
}

pub fn import_records(zone: &Zone, text: &str) -> Result<(Vec<Record>, usize), String> {
    use hickory_proto::serialize::txt::Parser;
    let origin = crate::dns::zones::fqdn(&zone.name);
    let (_, sets) = Parser::new(text, None, Some(origin))
        .parse()
        .map_err(|e| format!("zone file: {e}"))?;
    let mut out = Vec::new();
    let mut skipped = 0;
    for set in sets.values() {
        for rec in set.records_without_rrsigs() {
            match convert_record(zone, rec) {
                Ok(Some(r)) => out.push(r),
                Ok(None) => {}
                Err(()) => skipped += 1,
            }
        }
    }
    Ok((out, skipped))
}

// None = skip (SOA, DNSSEC), Err = unsupported type
fn convert_record(zone: &Zone, rec: &hickory_proto::rr::Record) -> Result<Option<Record>, ()> {
    let mut r = Record {
        name: rec.name.to_ascii(),
        ttl: rec.ttl,
        ..Default::default()
    };
    match &rec.data {
        RData::A(a) => (r.rtype, r.content) = ("A".into(), a.0.to_string()),
        RData::AAAA(a) => (r.rtype, r.content) = ("AAAA".into(), a.0.to_string()),
        RData::CNAME(n) => (r.rtype, r.content) = ("CNAME".into(), n.0.to_ascii()),
        RData::NS(n) => (r.rtype, r.content) = ("NS".into(), n.0.to_ascii()),
        RData::PTR(n) => (r.rtype, r.content) = ("PTR".into(), n.0.to_ascii()),
        RData::MX(m) => {
            (r.rtype, r.content) = ("MX".into(), m.exchange.to_ascii());
            r.priority = m.preference;
        }
        RData::SRV(v) => {
            (r.rtype, r.content) = ("SRV".into(), v.target.to_ascii());
            r.priority = v.priority;
            r.weight = v.weight;
            r.port = v.port;
        }
        RData::TXT(t) => {
            (r.rtype, r.content) = (
                "TXT".into(),
                t.txt_data
                    .iter()
                    .map(|c| String::from_utf8_lossy(c).into_owned())
                    .collect::<String>(),
            )
        }
        RData::CAA(c) => {
            r.rtype = "CAA".into();
            r.flags = c.flags();
            r.tag = c.tag.clone();
            r.content = String::from_utf8_lossy(&c.value).into_owned();
        }
        RData::SOA(_) => return Ok(None),
        _ if matches!(
            rec.record_type(),
            RecordType::RRSIG
                | RecordType::NSEC
                | RecordType::NSEC3
                | RecordType::NSEC3PARAM
                | RecordType::DNSKEY
                | RecordType::DS
        ) =>
        {
            return Ok(None);
        }
        _ => return Err(()),
    }
    if r.ttl == 0 {
        r.ttl = 30;
    }
    r.ttl = r.ttl.clamp(30, 604_800);
    model::normalize_record(zone, &mut r).map_err(|_| ())?;
    Ok(Some(r))
}

fn same_record(a: &Record, b: &Record) -> bool {
    a.name == b.name && a.rtype == b.rtype && a.rdata_text().eq_ignore_ascii_case(&b.rdata_text())
}

fn add_records(
    app: &App,
    c: &Caller,
    id: &str,
    recs: Vec<Record>,
    how: &str,
) -> ApiResult<(usize, usize)> {
    let ((zone, added, dup), _) = update(&app.store, |s| {
        let z = s.zone_mut(id).ok_or_else(|| not_found("zone"))?;
        let mut added = 0;
        let mut dup = 0;
        for mut r in recs {
            model::normalize_record(z, &mut r)?;
            if z.records.iter().any(|x| same_record(x, &r)) {
                dup += 1;
                continue;
            }
            r.id = model::new_id();
            r.created_at = Some(Utc::now());
            r.updated_at = r.created_at;
            z.records.push(r);
            added += 1;
        }
        model::validate_zone(z)?;
        z.bump_serial();
        Ok((z.name.clone(), added, dup))
    })?;
    app.auth.audit(
        c,
        "import",
        "zone",
        &zone,
        None,
        Some(json!({ "added": added, "from": how })),
    );
    Ok((added, dup))
}

#[derive(Deserialize)]
struct FetchReq {
    server: String,
    #[serde(default)]
    method: String,
}

async fn fetch_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(req): Json<FetchReq>,
) -> ApiResult<Json<serde_json::Value>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    use crate::dns::transfer;
    let zone = app
        .store
        .get()
        .zones
        .iter()
        .find(|z| z.id == id)
        .cloned()
        .ok_or_else(|| not_found("zone"))?;
    let apex = crate::dns::zones::fqdn(&zone.name);
    let server = transfer::server_addr(&req.server)
        .await
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    let method = if req.method.is_empty() {
        "auto"
    } else {
        req.method.as_str()
    };
    let mut note = None;
    let (used, records) = match method {
        "axfr" => ("axfr", transfer::axfr(server, &apex).await),
        "scan" | "auto" => {
            let axfr = if method == "auto" {
                Some(transfer::axfr(server, &apex).await)
            } else {
                None
            };
            match axfr {
                Some(Ok(r)) => ("axfr", Ok(r)),
                other => {
                    if let Some(Err(e)) = other {
                        note = Some(format!(
                            "Zone transfer not possible ({e:#}). Scanned the zone apex and common names instead; names nobody guessed are missing."
                        ));
                    }
                    let known: Vec<_> = zone
                        .records
                        .iter()
                        .map(|r| crate::dns::zones::fqdn(&zone.fqdn(&r.name)))
                        .collect();
                    ("scan", transfer::scan(server, &apex, &known).await)
                }
            }
        }
        m => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("unknown method {m:?}"),
            ));
        }
    };
    let records = records.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    let mut out = Vec::new();
    let mut skipped = 0;
    for rec in &records {
        match convert_record(&zone, rec) {
            Ok(Some(r)) => {
                if !out.iter().any(|(x, _): &(Record, bool)| same_record(x, &r)) {
                    let exists = zone.records.iter().any(|x| {
                        x.name == r.name
                            && x.rtype == r.rtype
                            && x.rdata_text().eq_ignore_ascii_case(&r.rdata_text())
                    });
                    out.push((r, exists));
                }
            }
            Ok(None) => {}
            Err(()) => skipped += 1,
        }
    }
    out.sort_by(|a, b| {
        (a.0.name != "@", &a.0.name, &a.0.rtype).cmp(&(b.0.name != "@", &b.0.name, &b.0.rtype))
    });
    let records: Vec<serde_json::Value> = out
        .into_iter()
        .map(|(r, exists)| {
            let mut v = serde_json::to_value(&r).unwrap_or_default();
            v["exists"] = json!(exists);
            v
        })
        .collect();
    Ok(Json(
        json!({ "method": used, "server": server.to_string(), "note": note, "skipped": skipped, "records": records }),
    ))
}

#[derive(Deserialize)]
struct BatchReq {
    records: Vec<Record>,
    #[serde(default)]
    source: String,
}

async fn add_record_batch(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(req): Json<BatchReq>,
) -> ApiResult<Json<serde_json::Value>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    if req.records.len() > 50_000 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "too many records".into()));
    }
    let how = if req.source.is_empty() {
        "batch".to_string()
    } else {
        req.source.clone()
    };
    let (added, dup) = add_records(&app, &c, &id, req.records, &how)?;
    Ok(Json(json!({ "added": added, "duplicates": dup })))
}

#[derive(Deserialize)]
struct ZoneText {
    text: String,
}

fn zone_file_body(headers: &HeaderMap, body: &[u8]) -> ApiResult<String> {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let mime = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "text/plain" => String::from_utf8(body.to_vec())
            .map_err(|_| ApiError::bad_request("the zone file isn't UTF-8 text")),
        "application/json" => serde_json::from_slice::<ZoneText>(body)
            .map(|z| z.text)
            .map_err(|e| {
                ApiError(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!("expected {{\"text\": \"...\"}}: {e}"),
                )
            }),
        _ => Err(ApiError(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "send the zone file as text/plain, or as JSON {\"text\": \"...\"}".into(),
        )),
    }
}

async fn import_zone(
    c: Caller,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> ApiResult<Json<serde_json::Value>> {
    zone_access(&c, &id, ZoneLevel::Edit)?;
    let body = zone_file_body(&headers, &body)?;
    let zone = app
        .store
        .get()
        .zones
        .iter()
        .find(|z| z.id == id)
        .cloned()
        .ok_or_else(|| not_found("zone"))?;
    let (recs, skipped) = import_records(&zone, &body)?;
    let (added, dup) = add_records(&app, &c, &id, recs, "zone file")?;
    Ok(Json(
        json!({ "added": added, "duplicates": dup, "skipped": skipped }),
    ))
}

trait Item: Serialize + DeserializeOwned + Clone + Send + Sync + 'static {
    const KIND: &'static str;
    fn all(s: &State) -> &Vec<Self>;
    fn all_mut(s: &mut State) -> &mut Vec<Self>;
    fn id(&self) -> &str;
    fn set_id(&mut self, id: String);
    fn label(&self) -> String;
}

macro_rules! item {
    ($t:ty, $kind:literal, $field:ident, |$x:ident| $label:expr) => {
        impl Item for $t {
            const KIND: &'static str = $kind;
            fn all(s: &State) -> &Vec<Self> {
                &s.$field
            }
            fn all_mut(s: &mut State) -> &mut Vec<Self> {
                &mut s.$field
            }
            fn id(&self) -> &str {
                &self.id
            }
            fn set_id(&mut self, id: String) {
                self.id = id;
            }
            fn label(&self) -> String {
                let $x = self;
                $label
            }
        }
    };
}

item!(Forwarder, "forwarder", forwarders, |x| x.domain.clone());
item!(Upstream, "upstream", upstreams, |x| x.name.clone());
item!(Blocklist, "blocklist", blocklists, |x| x.name.clone());
item!(Rule, "rule", rules, |x| format!(
    "{} {}",
    x.action, x.pattern
));
item!(ClientRule, "client rule", client_rules, |x| format!(
    "{} ({})",
    x.name, x.matches
));

async fn list_items<T: Item>(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<Vec<T>> {
    Json(T::all(&app.store.get()).clone())
}

async fn create_item<T: Item>(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(mut item): Json<T>,
) -> ApiResult<Json<T>> {
    item.set_id(model::new_id());
    let id = item.id().to_string();
    update(&app.store, |s| {
        T::all_mut(s).push(item);
        Ok(())
    })?;
    let saved = T::all(&app.store.get())
        .iter()
        .find(|x| x.id() == id)
        .cloned()
        .ok_or_else(|| not_found(T::KIND))?;
    app.auth.audit(
        &c,
        "create",
        T::KIND,
        &saved.label(),
        None,
        to_value(&saved),
    );
    Ok(Json(saved))
}

async fn update_item<T: Item>(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(patch): Json<serde_json::Value>,
) -> ApiResult<Json<T>> {
    let (before, _) = update(&app.store, |s| {
        let slot = T::all_mut(s)
            .iter_mut()
            .find(|x| x.id() == id)
            .ok_or_else(|| not_found(T::KIND))?;
        let mut item = merge(&*slot, patch)?;
        item.set_id(id.clone());
        Ok(std::mem::replace(slot, item))
    })?;
    let saved = T::all(&app.store.get())
        .iter()
        .find(|x| x.id() == id)
        .cloned()
        .ok_or_else(|| not_found(T::KIND))?;
    app.auth.audit(
        &c,
        "update",
        T::KIND,
        &saved.label(),
        to_value(&before),
        to_value(&saved),
    );
    Ok(Json(saved))
}

async fn delete_item<T: Item>(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let (removed, _) = update(&app.store, |s| {
        let v = T::all_mut(s);
        let i = v
            .iter()
            .position(|x| x.id() == id)
            .ok_or_else(|| not_found(T::KIND))?;
        Ok(v.remove(i))
    })?;
    app.auth.audit(
        &c,
        "delete",
        T::KIND,
        &removed.label(),
        to_value(&removed),
        None,
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn get_settings(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<Settings> {
    Json(app.store.get().settings.clone())
}

async fn put_settings(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(patch): Json<serde_json::Value>,
) -> ApiResult<Json<Settings>> {
    let (before, st) = update(&app.store, |s| {
        let mut new: Settings = merge(&s.settings, patch)?;
        new.listeners = s.settings.listeners;
        new.host_listeners = s.settings.host_listeners.clone();
        new.tls_certificate = s.settings.tls_certificate.clone();
        new.tls_certificates = s.settings.tls_certificates.clone();
        new.tls_names = s.settings.tls_names.clone();
        new.web_certificate = s.settings.web_certificate;
        new.web_url = s.settings.web_url.clone();
        Ok(std::mem::replace(&mut s.settings, new))
    })?;
    app.auth.audit(
        &c,
        "update",
        "settings",
        "settings",
        to_value(&before),
        to_value(&st.settings),
    );
    Ok(Json(st.settings.clone()))
}

async fn get_telemetry(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    let a = &app.analytics;
    Json(json!({
        "setting": app.store.get().settings.telemetry,
        "env_off": a.env_off(),
        "enabled": a.enabled(),
        "status": a.status(),
        "host": crate::analytics::HOST,
        "events": a.preview(),
    }))
}

async fn get_dot(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    let s = app.store.get();
    Json(json!({
        "listen": app.dot_listen.iter().map(|a| a.to_string()).collect::<Vec<_>>(),
        "web": {
            "enabled": s.settings.web_certificate,
            "url": s.settings.web_url,
            "controller_file": app.web_custom,
        },
        "legacy": s.settings.tls_certificate,
        "names": s.settings.tls_names,
        "acme": app.acme.public(),
        "hosts": host_listeners(&app),
        "certificates": host_certificates(&app),
    }))
}

fn host_certificates(app: &App) -> Vec<serde_json::Value> {
    let s = app.store.get();
    let online = Utc::now() - chrono::Duration::seconds(60);
    app.acme
        .hosts()
        .into_iter()
        .map(|h| {
            let n = app.registry.get(&h);
            let csr = app.certs.csr(&h);
            json!({
                "name": h,
                "role": if h == app.name { "controller" } else { "node" },
                "online": n.as_ref().is_some_and(|n| n.last_seen > online),
                "names": s.settings.tls_names.for_host(&h),
                "own_names": s.settings.tls_names.hosts.get(&h).cloned().unwrap_or_default(),
                "certificate": s.settings.tls_certificates.get(&h).map(|c| &c.info),
                "csr": csr.map(|c| json!({ "names": c.names, "spki": c.spki })),
                "serving": n.and_then(|n| n.dot).and_then(|d| d.fingerprint),
                "acme": app.acme.status(&h),
            })
        })
        .collect()
}

fn host_listeners(app: &App) -> Vec<serde_json::Value> {
    let s = app.store.get();
    let mut nodes: Vec<(crate::cluster::NodeStatus, bool)> =
        app.registry.list().into_iter().map(|n| (n, true)).collect();
    for name in s.settings.host_listeners.keys() {
        if !nodes.iter().any(|(n, _)| &n.name == name) {
            nodes.push((crate::cluster::NodeStatus::offline(name), false));
        }
    }
    nodes
        .into_iter()
        .map(|(n, online)| {
            json!({
                "online": online,
                "name": n.name,
                "role": n.role,
                "own": s.settings.host_listeners.get(&n.name),
                "effective": s.settings.listeners_for(&n.name),
                "dns": n.dns,
                "dot": n.dot,
            })
        })
        .collect()
}

#[derive(Deserialize)]
struct WebCertUpdate {
    enabled: bool,
    #[serde(default)]
    url: String,
}

async fn put_tls_web(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(u): Json<WebCertUpdate>,
) -> ApiResult<Json<serde_json::Value>> {
    let (before, st) = update(&app.store, |s| {
        let before = json!({ "enabled": s.settings.web_certificate, "url": s.settings.web_url });
        s.settings.web_certificate = u.enabled;
        s.settings.web_url = u.url;
        Ok(before)
    })?;
    app.auth.audit(
        &c,
        "update",
        "web-certificate",
        "certificate for the web port",
        Some(before),
        Some(json!({ "enabled": st.settings.web_certificate, "url": st.settings.web_url })),
    );
    Ok(get_dot(ClusterViewer(c), AxState(app)).await)
}

async fn get_listeners(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    Json(json!({
        "default": app.store.get().settings.listeners,
        "hosts": host_listeners(&app),
    }))
}

#[derive(Deserialize)]
struct ListenerUpdate {
    default: crate::model::Listeners,
    #[serde(default)]
    hosts: std::collections::BTreeMap<String, crate::model::Listeners>,
}

async fn put_listeners(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(u): Json<ListenerUpdate>,
) -> ApiResult<Json<serde_json::Value>> {
    let ((before, after), _) = update(&app.store, |s| {
        let before = json!({ "default": s.settings.listeners, "hosts": s.settings.host_listeners });
        s.settings.listeners = u.default;
        s.settings.host_listeners = u.hosts;
        let after = json!({ "default": s.settings.listeners, "hosts": s.settings.host_listeners });
        Ok((before, after))
    })?;
    app.auth.audit(
        &c,
        "update",
        "listeners",
        "DNS and DoT per host",
        Some(before),
        Some(after),
    );
    Ok(get_listeners(ClusterViewer(c), AxState(app)).await)
}

#[derive(Deserialize)]
struct NamesUpdate {
    #[serde(default)]
    shared: Vec<String>,
    #[serde(default)]
    hosts: std::collections::BTreeMap<String, Vec<String>>,
}

async fn put_tls_names(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(u): Json<NamesUpdate>,
) -> ApiResult<Json<serde_json::Value>> {
    let known = app.acme.hosts();
    if let Some(h) = u.hosts.keys().find(|h| !known.contains(h)) {
        return Err(format!("{h} is not in the cluster").into());
    }
    let ((before, after), _) = app
        .store
        .update(|s| {
            let before = to_value(&s.settings.tls_names);
            s.settings.tls_names = crate::model::TlsNames {
                shared: u.shared,
                hosts: u.hosts,
            };
            Ok(before)
        })
        .map(|(before, st)| ((before, to_value(&st.settings.tls_names)), st))?;
    app.auth.audit(
        &c,
        "update",
        "certificate-names",
        "names in the host certificates",
        before,
        after,
    );
    Ok(get_dot(ClusterViewer(c), AxState(app)).await)
}

fn known_host(app: &App, host: &str) -> ApiResult<()> {
    if app.acme.hosts().iter().any(|h| h == host) {
        Ok(())
    } else {
        Err(not_found("host"))
    }
}

async fn get_csr(
    ClusterAdmin(_c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(host): Path<String>,
) -> ApiResult<Response> {
    known_host(&app, &host)?;
    let csr = app.certs.csr(&host).ok_or_else(|| {
        ApiError(
            StatusCode::NOT_FOUND,
            format!(
                "{host} hasn't sent a signing request yet: it needs names and has to be online"
            ),
        )
    })?;
    let file = format!("attachment; filename=\"{host}.csr\"");
    Ok((
        [
            (header::CONTENT_TYPE, "application/pkcs10".to_string()),
            (header::CONTENT_DISPOSITION, file),
        ],
        csr.pem,
    )
        .into_response())
}

#[derive(Deserialize)]
struct ChainUpload {
    chain_pem: String,
}

async fn upload_certificate(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(host): Path<String>,
    Json(u): Json<ChainUpload>,
) -> ApiResult<Json<serde_json::Value>> {
    known_host(&app, &host)?;
    let (cert, warning) = app.acme.install_upload(&host, &u.chain_pem)?;
    app.auth.audit(
        &c,
        "upload",
        "certificate",
        &format!("{host}: {}", cert.info.names.join(", ")),
        None,
        to_value(&cert.info),
    );
    let mut v = serde_json::to_value(&cert.info).unwrap_or_default();
    v["warning"] = json!(warning);
    Ok(Json(v))
}

async fn delete_certificate(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(host): Path<String>,
) -> ApiResult<StatusCode> {
    known_host(&app, &host)?;
    let before = app
        .certs
        .remove(&host)?
        .ok_or_else(|| not_found("certificate"))?;
    app.auth.audit(
        &c,
        "delete",
        "certificate",
        &host,
        to_value(&before.info),
        None,
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_legacy_certificate(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
) -> ApiResult<StatusCode> {
    let before = app.store.get().settings.tls_certificate.clone();
    if before.is_none() {
        return Err(not_found("shared certificate"));
    }
    app.acme.drop_legacy()?;
    app.auth.audit(
        &c,
        "delete",
        "certificate",
        "old shared certificate",
        to_value(&before),
        None,
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn configure_acme(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(u): Json<crate::acme::ConfigUpdate>,
) -> ApiResult<Json<serde_json::Value>> {
    app.acme.configure(u)?;
    app.auth
        .audit(&c, "update", "letsencrypt", "turned on", None, None);
    Ok(Json(app.acme.public()))
}

async fn disable_acme(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
) -> ApiResult<Json<serde_json::Value>> {
    app.acme.disable()?;
    app.auth.audit(
        &c,
        "update",
        "letsencrypt",
        "renewal turned off",
        None,
        None,
    );
    Ok(Json(app.acme.public()))
}

#[derive(Deserialize)]
struct RenewQuery {
    host: Option<String>,
}

async fn renew_acme(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Query(q): Query<RenewQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    app.acme.renew_now(q.host.as_deref())?;
    app.auth.audit(
        &c,
        "renew",
        "letsencrypt",
        q.host.as_deref().unwrap_or("all hosts"),
        None,
        None,
    );
    Ok(Json(app.acme.public()))
}

#[derive(Deserialize)]
struct Pause {
    minutes: u32,
}

async fn pause_blocking(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(p): Json<Pause>,
) -> ApiResult<Json<Settings>> {
    let until = (p.minutes > 0).then(|| Utc::now() + chrono::Duration::minutes(p.minutes as i64));
    let (_, st) = update(&app.store, |s| {
        s.settings.blocking_paused_until = until;
        Ok(())
    })?;
    let what = if p.minutes > 0 {
        format!("paused for {} min", p.minutes)
    } else {
        "resumed".into()
    };
    app.auth.audit(&c, "update", "blocking", &what, None, None);
    Ok(Json(st.settings.clone()))
}

async fn refresh_blocklists(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
) -> StatusCode {
    app.engine.blocker.refresh();
    app.auth
        .audit(&c, "refresh", "blocklist", "all lists", None, None);
    StatusCode::ACCEPTED
}

async fn blocklist_status(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<Vec<crate::blocking::ListStatus>> {
    Json(app.engine.blocker.status())
}

async fn querylog(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
    Query(mut f): Query<LogFilter>,
) -> Json<serde_json::Value> {
    for v in [
        &mut f.q,
        &mut f.client,
        &mut f.qtype,
        &mut f.status,
        &mut f.node,
    ] {
        if v.as_deref().is_some_and(|s| s.trim().is_empty()) {
            *v = None;
        }
    }
    Json(json!({ "entries": app.engine.telemetry.query(&f) }))
}

fn stats_hours(h: Option<i64>) -> ApiResult<i64> {
    match h.unwrap_or(24) {
        h @ 1..=24 => Ok(h),
        h => Err(ApiError::bad_request(format!(
            "hours must be 1 to 24, the statistics cover the last 24 hours (got {h})"
        ))),
    }
}

#[derive(Deserialize)]
struct StatsQuery {
    hours: Option<i64>,
}

async fn stats(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
    Query(q): Query<StatsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let hours = stats_hours(q.hours)?;
    let t = &app.engine.telemetry;
    let series = t.series(hours * 60);
    let (mut total, mut blocked, mut cached, mut fetched) = (0u64, 0u64, 0u64, 0u64);
    for b in &series {
        total += b.total;
        blocked += b.blocked;
        cached += b.cached;
        fetched += b.upstream + b.forwarded;
    }
    let tops = t.top(Utc::now() - chrono::Duration::hours(hours), 10);
    let nodes = app.registry.list();
    let qps: f64 = nodes
        .iter()
        .filter(|n| (Utc::now() - n.last_seen).num_seconds() < 20)
        .map(|n| n.qps)
        .sum();
    let s = app.store.get();
    Ok(Json(json!({
        "hours": hours,
        "series": series,
        "total": total,
        "blocked": blocked,
        "block_rate": if total > 0 { blocked as f64 / total as f64 } else { 0.0 },
        "cache_hit_rate": if cached + fetched > 0 { cached as f64 / (cached + fetched) as f64 } else { 0.0 },
        "qps": (qps * 10.0).round() / 10.0,
        "top_clients": tops.clients,
        "top_domains": tops.domains,
        "top_blocked": tops.blocked,
        "upstreams": app.engine.upstream_status(),
        "zones": s.zones.len(),
        "records": s.zones.iter().map(|z| z.records.len()).sum::<usize>(),
        "blocklist_rules": app.engine.blocker.status().iter().map(|b| b.rules).sum::<usize>(),
        "blocking_enabled": s.settings.blocking_enabled,
        "blocking_paused_until": s.settings.blocking_paused_until,
        "nodes_total": nodes.len(),
        "nodes_online": nodes.iter().filter(|n| (Utc::now() - n.last_seen).num_seconds() < 20).count(),
    })))
}

#[derive(Deserialize)]
struct LookupReq {
    name: String,
    #[serde(rename = "type", default)]
    qtype: String,
    #[serde(default)]
    client: String,
}

async fn lookup(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
    Json(req): Json<LookupReq>,
) -> ApiResult<Json<serde_json::Value>> {
    let name = model::normalize_domain(&req.name)?;
    let qtype: RecordType = if req.qtype.is_empty() {
        RecordType::A
    } else {
        req.qtype
            .to_uppercase()
            .parse()
            .map_err(|_| format!("unknown type {}", req.qtype))?
    };
    let client: IpAddr = if req.client.trim().is_empty() {
        "127.0.0.1".parse().unwrap()
    } else {
        req.client
            .trim()
            .parse()
            .map_err(|_| "client must be an IP address".to_string())?
    };
    let (steps, msg, status) = app.engine.trace(&name, qtype, client).await;
    let rr = |r: &hickory_proto::rr::Record| json!({ "name": r.name.to_ascii(), "type": r.record_type().to_string(), "ttl": r.ttl, "data": r.data.to_string() });
    Ok(Json(json!({
        "name": name,
        "type": qtype.to_string(),
        "client": client.to_string(),
        "status": status,
        "rcode": msg.metadata.response_code.to_string(),
        "authoritative": msg.metadata.authoritative,
        "authentic_data": msg.metadata.authentic_data,
        "steps": steps,
        "answers": msg.answers.iter().map(rr).collect::<Vec<_>>(),
        "authority": msg.authorities.iter().map(rr).collect::<Vec<_>>(),
    })))
}

async fn setup_status() -> Json<serde_json::Value> {
    Json(json!({ "setup": false, "role": "controller" }))
}

async fn nodes(
    ClusterViewer(c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    let version = app.store.get().version;
    let now = Utc::now();
    let members = app.members.members();
    let mut nodes: Vec<serde_json::Value> = app
        .registry
        .list()
        .into_iter()
        .filter(|n| n.role == "controller" || members.iter().any(|m| m.name == n.name))
        .map(|n| {
            let online = (now - n.last_seen).num_seconds() < 20;
            let in_sync = n.config_version == version;
            let fp = if n.role == "controller" {
                Some(app.identity.fingerprint.clone())
            } else {
                members
                    .iter()
                    .find(|m| m.name == n.name)
                    .map(|m| m.fingerprint.clone())
            };
            let mut v = serde_json::to_value(&n).unwrap_or_default();
            v["online"] = json!(online);
            v["in_sync"] = json!(in_sync);
            v["code"] = json!(fp.as_deref().map(crate::tls::short_code));
            v["fingerprint"] = json!(fp);
            v
        })
        .collect();
    let reported: Vec<String> = nodes
        .iter()
        .filter_map(|n| n["name"].as_str().map(String::from))
        .collect();
    for m in members.iter().filter(|m| !reported.contains(&m.name)) {
        nodes.push(json!({
            "name": m.name, "role": "node", "address": "", "software_version": "", "config_version": 0,
            "started_at": null, "last_seen": null, "total_queries": 0, "qps": 0, "cache_entries": 0,
            "blocklists": [], "upstreams": [], "sync_error": null, "online": false, "in_sync": false,
            "fingerprint": m.fingerprint, "code": crate::tls::short_code(&m.fingerprint),
        }));
    }
    Json(json!({
        "config_version": version,
        "name": app.name,
        "fingerprint": app.identity.fingerprint,
        "code": app.identity.code(),
        "target_version": update_target(&app),
        "nodes": nodes,
        "pending": app.members.pending(),
        "join_token_source": c.has(Permission::ClusterAdmin).then_some(&app.join_token_source),
    }))
}

fn update_target(app: &App) -> String {
    match app.updater.check().latest {
        Some(r) if crate::update::newer(&r.version) => r.version,
        _ => crate::update::VERSION.to_string(),
    }
}

fn update_json(app: &App, check: crate::update::Check) -> serde_json::Value {
    json!({
        "current": crate::update::VERSION,
        "available": check.latest.as_ref().is_some_and(|r| crate::update::newer(&r.version)),
        "target_version": update_target(app),
        "check": check,
        "local": app.updater.status(),
    })
}

async fn update_info(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    Json(update_json(&app, app.updater.check()))
}

async fn check_update(
    ClusterAdmin(_c): ClusterAdmin,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    let check = app.updater.check_now().await;
    Json(update_json(&app, check))
}

#[derive(Deserialize)]
struct UpdateReq {
    node: String,
}

async fn start_update(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(req): Json<UpdateReq>,
) -> ApiResult<StatusCode> {
    let target = update_target(&app);
    let from = if req.node == app.name {
        app.updater.start(&target)?;
        crate::update::VERSION.to_string()
    } else {
        let n = app
            .registry
            .get(&req.node)
            .ok_or_else(|| not_found("node"))?;
        if (Utc::now() - n.last_seen).num_seconds() >= 20 {
            return Err(format!("{} is offline", n.name).into());
        }
        let Some(u) = &n.update else {
            return Err(
                format!("{} is too old to update itself, update it by hand", n.name).into(),
            );
        };
        if let Some(why) = &u.blocked {
            return Err(format!("{}: {why}", n.name).into());
        }
        if u.state.phase == "running" {
            return Err(format!("{} is already updating", n.name).into());
        }
        let newer = match (
            semver::Version::parse(&target),
            semver::Version::parse(&n.software_version),
        ) {
            (Ok(t), Ok(v)) => t > v,
            _ => false,
        };
        if !newer {
            return Err(format!("{} already runs {}", n.name, n.software_version).into());
        }
        app.registry.request_update(&n.name, &target);
        n.software_version
    };
    app.auth.audit(
        &c,
        "update",
        "node",
        &req.node,
        Some(json!({ "version": from })),
        Some(json!({ "version": target })),
    );
    Ok(StatusCode::ACCEPTED)
}

async fn remove_node(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(name): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let revoked = app.members.revoke(&name).map_err(|e| {
        tracing::error!("removing the node {name}: {e:#}");
        ApiError::internal("removing the node failed, see the server log")
    })?;
    let forgotten = app.registry.remove(&name);
    if !revoked && !forgotten {
        return Err(not_found("node"));
    }
    app.auth.audit(&c, "delete", "node", &name, None, None);
    let (revoke_at_ca, warnings) = forget_certificates(&c, &app, &name);
    Ok(Json(
        json!({ "revoke_at_ca": revoke_at_ca, "warnings": warnings }),
    ))
}

fn forget_certificates(c: &Caller, app: &App, name: &str) -> (Vec<serde_json::Value>, Vec<String>) {
    let mut revoke_at_ca = Vec::new();
    let mut warnings = Vec::new();
    match app.acme.host_removed(name) {
        Ok(r) => {
            let gone = [
                (r.cert.map(|c| c.info), format!("{name}: ")),
                (r.legacy, "shared certificate (old version): ".to_string()),
            ];
            for (info, label) in gone {
                let Some(info) = info else { continue };
                let what = if info.source == "acme" {
                    "revoke"
                } else {
                    revoke_at_ca.push(json!({
                        "fingerprint": info.fingerprint,
                        "names": info.names,
                        "issuer": info.issuer,
                        "shared": label.starts_with("shared"),
                    }));
                    "forget"
                };
                app.auth.audit(
                    c,
                    what,
                    "certificate",
                    &format!("{label}{}", info.fingerprint),
                    to_value(&info),
                    None,
                );
            }
        }
        Err(e) => {
            tracing::error!("removing the certificate of {name}: {e}");
            warnings.push(
                "The node is removed, but its TLS certificate couldn't be removed and revoked (see the server log). Remove it under TLS certificates."
                    .to_string(),
            );
        }
    }
    (revoke_at_ca, warnings)
}

async fn get_join(
    ClusterViewer(_c): ClusterViewer,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let r = app
        .members
        .get_request(&id)
        .ok_or_else(|| not_found("join request"))?;
    Ok(Json(
        json!({ "request": r, "controller_name": app.name, "controller_code": app.identity.code() }),
    ))
}

fn decide_join(
    c: Caller,
    app: App,
    id: String,
    approve: bool,
) -> ApiResult<Json<serde_json::Value>> {
    let (r, replaced) = app.members.decide(&id, approve, &c.name)?;
    let mut revoke_at_ca = Vec::new();
    let mut warnings = Vec::new();
    for m in &replaced {
        app.auth.audit(
            &c,
            "replace",
            "node",
            &m.name,
            Some(json!({ "fingerprint": m.fingerprint })),
            Some(json!({ "name": r.name, "fingerprint": r.fingerprint })),
        );
        tracing::info!(
            "node \"{}\" replaced the node \"{}\" with another certificate",
            r.name,
            m.name
        );
        app.registry.remove(&m.name);
        let (ca, w) = forget_certificates(&c, &app, &m.name);
        revoke_at_ca.extend(ca);
        warnings.extend(w);
    }
    app.auth.audit(
        &c,
        if approve { "approve" } else { "reject" },
        "node",
        &r.name,
        None,
        Some(json!({ "fingerprint": r.fingerprint, "address": r.address })),
    );
    tracing::info!(
        "{} {} node \"{}\" (code {})",
        c.name,
        if approve { "admitted" } else { "rejected" },
        r.name,
        r.code
    );
    let mut v = serde_json::to_value(&r).unwrap_or_default();
    v["revoke_at_ca"] = json!(revoke_at_ca);
    v["warnings"] = json!(warnings);
    Ok(Json(v))
}

async fn approve_join(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    decide_join(c, app, id, true)
}

async fn reject_join(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    decide_join(c, app, id, false)
}

#[derive(Deserialize)]
struct AuditQuery {
    limit: Option<usize>,
    offset: Option<usize>,
    object: Option<String>,
}

async fn audit(
    c: Caller,
    AxState(app): AxState<App>,
    Query(q): Query<AuditQuery>,
) -> ApiResult<Json<Vec<crate::auth::AuditEntry>>> {
    if !c.has(Permission::ClusterViewer) && !c.has(Permission::UserAdmin) {
        return Err(forbidden(Permission::ClusterViewer));
    }
    Ok(Json(app.auth.audit_log(
        q.limit.unwrap_or(200).min(5000),
        q.offset.unwrap_or(0),
        q.object.as_deref().filter(|s| !s.is_empty()),
    )))
}

async fn backup(ClusterAdmin(c): ClusterAdmin, AxState(app): AxState<App>) -> Response {
    let s = app.store.get();
    app.auth.audit(
        &c,
        "export",
        "backup",
        &format!("version {}", s.version),
        None,
        None,
    );
    (
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename=\"warrendns-backup-{}.json\"",
                    Utc::now().format("%Y%m%d-%H%M%S")
                ),
            ),
        ],
        serde_json::to_string_pretty(&*s).unwrap_or_default(),
    )
        .into_response()
}

async fn restore(
    ClusterAdmin(c): ClusterAdmin,
    AxState(app): AxState<App>,
    Json(mut s): Json<State>,
) -> ApiResult<Json<serde_json::Value>> {
    if !c.has(Permission::ZoneAdmin) {
        return Err(forbidden(Permission::ZoneAdmin));
    }
    let before = app.store.get().version;
    // Cert isn't in backups, keep the live one
    let live = app.store.get();
    s.settings.tls_certificate = live.settings.tls_certificate.clone();
    s.settings.tls_certificates = live.settings.tls_certificates.clone();
    let st = app.store.replace(s, false)?;
    prune_group_zones(&app);
    app.auth.audit(
        &c,
        "restore",
        "backup",
        &format!("version {before} -> {}", st.version),
        None,
        None,
    );
    Ok(Json(json!({ "version": st.version })))
}

fn token_json(t: &crate::auth::ApiToken) -> serde_json::Value {
    json!({
        "id": t.id,
        "name": t.name,
        "permissions": t.permissions,
        "groups": t.groups,
        "created_at": t.created_at,
        "last_used": t.last_used,
    })
}

async fn list_tokens(
    UserAdmin(_c): UserAdmin,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    Json(json!(
        app.auth.tokens().iter().map(token_json).collect::<Vec<_>>()
    ))
}

#[derive(Deserialize)]
struct TokenReq {
    #[serde(default)]
    name: String,
    #[serde(default)]
    permissions: BTreeSet<Permission>,
    #[serde(default)]
    groups: Vec<String>,
}

async fn create_token(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<serde_json::Value>> {
    if req.name.trim().is_empty() {
        return Err("name required".to_string().into());
    }
    let (t, secret) = app
        .auth
        .create_token(&req.name, &req.permissions, &req.groups)?;
    app.auth.audit(
        &c,
        "create",
        "token",
        &t.name,
        None,
        Some(json!({ "permissions": t.permissions, "groups": t.groups })),
    );
    let mut out = token_json(&t);
    out["token"] = json!(secret);
    Ok(Json(out))
}

async fn update_token(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<serde_json::Value>> {
    let before = app
        .auth
        .tokens()
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| not_found("token"))?;
    app.auth.update_token(&id, &req.permissions, &req.groups)?;
    let after = app
        .auth
        .tokens()
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| not_found("token"))?;
    app.auth.audit(
        &c,
        "update",
        "token",
        &after.name,
        Some(json!({ "permissions": before.permissions, "groups": before.groups })),
        Some(json!({ "permissions": after.permissions, "groups": after.groups })),
    );
    Ok(Json(token_json(&after)))
}

async fn delete_token(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let Some(t) = app.auth.tokens().into_iter().find(|t| t.id == id) else {
        return Err(not_found("token"));
    };
    app.auth.delete_token(&id)?;
    app.auth.audit(&c, "delete", "token", &t.name, None, None);
    Ok(StatusCode::NO_CONTENT)
}

fn find_user(app: &App, name: &str) -> Option<crate::auth::UserInfo> {
    app.auth.users().into_iter().find(|u| u.username == name)
}

async fn list_users(
    UserAdmin(_c): UserAdmin,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    Json(json!(app.auth.users()))
}

#[derive(Deserialize)]
struct UserReq {
    username: Option<String>,
    password: Option<String>,
    permissions: Option<BTreeSet<Permission>>,
    groups: Option<Vec<String>>,
}

async fn create_user(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Json(req): Json<UserReq>,
) -> ApiResult<Json<serde_json::Value>> {
    if !app.auth.local_login_allowed() {
        return Err(local_login_off());
    }
    let name = req.username.unwrap_or_default().trim().to_string();
    let auth = app.auth.clone();
    let n = name.clone();
    let (pw, perms, groups) = (
        req.password,
        req.permissions.unwrap_or_default(),
        req.groups.unwrap_or_default(),
    );
    tokio::task::spawn_blocking(move || {
        auth.set_user(&n, pw.as_deref(), &perms, Some(&groups), true)
    })
    .await
    .map_err(|e| e.to_string())??;
    let user = find_user(&app, &name).ok_or_else(|| not_found("user"))?;
    app.auth.audit(
        &c,
        "create",
        "user",
        &name,
        None,
        Some(json!({ "permissions": user.permissions, "groups": user.groups })),
    );
    Ok(Json(json!(user)))
}

async fn update_user(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(name): Path<String>,
    Json(req): Json<UserReq>,
) -> ApiResult<StatusCode> {
    let before = find_user(&app, &name).ok_or_else(|| not_found("user"))?;
    let auth = app.auth.clone();
    let n = name.clone();
    let pw = req.password.filter(|p| !p.is_empty());
    let changed_pw = pw.is_some();
    if changed_pw && !app.auth.local_login_allowed() {
        return Err(local_login_off());
    }
    let (perms, groups) = (
        req.permissions
            .unwrap_or_else(|| before.permissions.clone()),
        req.groups,
    );
    tokio::task::spawn_blocking(move || {
        auth.set_user(&n, pw.as_deref(), &perms, groups.as_deref(), false)
    })
    .await
    .map_err(|e| e.to_string())??;
    let after = find_user(&app, &name).ok_or_else(|| not_found("user"))?;
    app.auth.audit(
        &c,
        "update",
        "user",
        &name,
        Some(json!({ "permissions": before.permissions, "groups": before.groups })),
        Some(json!({ "permissions": after.permissions, "groups": after.groups, "password_changed": changed_pw })),
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_user(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(name): Path<String>,
) -> ApiResult<StatusCode> {
    if find_user(&app, &name).is_none() {
        return Err(not_found("user"));
    }
    app.auth.delete_user(&name)?;
    app.auth.audit(&c, "delete", "user", &name, None, None);
    Ok(StatusCode::NO_CONTENT)
}

async fn list_groups(UserAdmin(_c): UserAdmin, AxState(app): AxState<App>) -> Json<Vec<Group>> {
    Json(app.auth.groups())
}

async fn group_zone_choices(
    UserAdmin(_c): UserAdmin,
    AxState(app): AxState<App>,
) -> Json<serde_json::Value> {
    let s = app.store.get();
    let mut v: Vec<_> = s
        .zones
        .iter()
        .map(|z| json!({ "id": z.id, "name": z.name }))
        .collect();
    v.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Json(json!(v))
}

fn check_group_zones(app: &App, g: &Group) -> ApiResult<()> {
    let s = app.store.get();
    if let Some(id) = g.zones.keys().find(|id| s.zone(id).is_none()) {
        return Err(ApiError::bad_request(format!("no such zone: {id}")));
    }
    Ok(())
}

async fn create_group(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Json(g): Json<Group>,
) -> ApiResult<Json<Group>> {
    check_group_zones(&app, &g)?;
    let g = app.auth.save_group(g, true)?;
    app.auth
        .audit(&c, "create", "group", &g.name, None, to_value(&g));
    Ok(Json(g))
}

async fn update_group(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
    Json(mut g): Json<Group>,
) -> ApiResult<Json<Group>> {
    let before = app
        .auth
        .groups()
        .into_iter()
        .find(|x| x.id == id)
        .ok_or_else(|| not_found("group"))?;
    check_group_zones(&app, &g)?;
    g.id = id;
    g.created_at = before.created_at;
    let g = app.auth.save_group(g, false)?;
    app.auth.audit(
        &c,
        "update",
        "group",
        &g.name,
        to_value(&before),
        to_value(&g),
    );
    Ok(Json(g))
}

async fn delete_group(
    UserAdmin(c): UserAdmin,
    AxState(app): AxState<App>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let Some(g) = app.auth.groups().into_iter().find(|x| x.id == id) else {
        return Err(not_found("group"));
    };
    app.auth.delete_group(&id)?;
    app.auth
        .audit(&c, "delete", "group", &g.name, to_value(&g), None);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(rust_embed::Embed)]
#[folder = "web/dist"]
#[include = "*.gz"]
#[include = "*.woff2"]
#[allow_missing = true]
struct Assets;

struct Asset {
    data: std::borrow::Cow<'static, [u8]>,
    gzip: bool,
}

fn asset(path: &str) -> Option<Asset> {
    if path.is_empty() || path.ends_with(".gz") {
        return None;
    }
    if let Some(f) = Assets::get(&format!("{path}.gz")) {
        return Some(Asset {
            data: f.data,
            gzip: true,
        });
    }
    Assets::get(path).map(|f| Asset {
        data: f.data,
        gzip: false,
    })
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|item| {
            let mut parts = item.split(';').map(str::trim);
            let coding = parts.next().unwrap_or("");
            let refused = parts.any(|p| {
                p.strip_prefix("q=")
                    .and_then(|q| q.parse::<f32>().ok())
                    .is_some_and(|q| q <= 0.0)
            });
            (coding.eq_ignore_ascii_case("gzip") || coding == "*") && !refused
        })
}

fn gunzip(data: &[u8]) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(data).read_to_end(&mut out)?;
    Ok(out)
}

pub async fn static_files(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") {
        return ApiError(StatusCode::NOT_FOUND, "no such endpoint".into()).into_response();
    }
    let (file, path) = match asset(path) {
        Some(f) => (f, path),
        None => match asset("index.html") {
            Some(f) => (f, "index.html"),
            None => {
                return (
                    StatusCode::NOT_FOUND,
                    "web UI not built: run `npm run build` in web/",
                )
                    .into_response();
            }
        },
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut res = (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::X_FRAME_OPTIONS, "DENY".to_string()),
            (header::CONTENT_SECURITY_POLICY, "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'".to_string()),
        ],
    )
        .into_response();
    if !file.gzip {
        *res.body_mut() = axum::body::Body::from(file.data.into_owned());
        return res;
    }
    res.headers_mut()
        .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    if accepts_gzip(&headers) {
        res.headers_mut()
            .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        *res.body_mut() = axum::body::Body::from(file.data.into_owned());
        return res;
    }
    match gunzip(&file.data) {
        Ok(data) => {
            *res.body_mut() = axum::body::Body::from(data);
            res
        }
        Err(e) => {
            tracing::error!("web UI: {path}: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[cfg(test)]
#[path = "api_auth_tests.rs"]
mod auth_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn accept(v: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::ACCEPT_ENCODING, HeaderValue::from_str(v).unwrap());
        h
    }

    #[test]
    fn gzip_only_when_the_client_takes_it() {
        assert!(accepts_gzip(&accept("gzip, deflate, br, zstd")));
        assert!(accepts_gzip(&accept("br;q=1.0, GZIP;q=0.5")));
        assert!(accepts_gzip(&accept("*")));
        assert!(!accepts_gzip(&accept("br, deflate")));
        assert!(!accepts_gzip(&accept("gzip;q=0")));
        assert!(!accepts_gzip(&accept("identity")));
        assert!(!accepts_gzip(&HeaderMap::new()));
    }

    async fn body(res: Response) -> Vec<u8> {
        axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn web_ui_is_sent_gzipped_or_unpacked() {
        // needs `npm run build` in web/, as the binary does
        if asset("index.html").is_none() {
            return;
        }
        let gz = static_files("/".parse().unwrap(), accept("gzip")).await;
        assert_eq!(gz.status(), StatusCode::OK);
        assert_eq!(gz.headers()[header::CONTENT_ENCODING], "gzip");
        assert_eq!(gz.headers()[header::VARY], "accept-encoding");
        let plain = static_files("/".parse().unwrap(), HeaderMap::new()).await;
        assert!(plain.headers().get(header::CONTENT_ENCODING).is_none());
        let html = body(plain).await;
        assert!(String::from_utf8_lossy(&html).contains("<div id=\"root\""));
        assert_eq!(gunzip(&body(gz).await).unwrap(), html);

        // client-side routes get index.html
        let route = static_files("/zones/example.com".parse().unwrap(), HeaderMap::new()).await;
        assert_eq!(body(route).await, html);
        // the .gz files are not reachable by name
        let raw = static_files("/index.html.gz".parse().unwrap(), HeaderMap::new()).await;
        assert_eq!(body(raw).await, html);
    }

    #[tokio::test]
    async fn fonts_are_sent_as_they_are() {
        let Some(font) = Assets::iter().find(|p| p.ends_with(".woff2")) else {
            return;
        };
        let res = static_files(format!("/{font}").parse().unwrap(), accept("gzip")).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "font/woff2");
        assert!(res.headers().get(header::CONTENT_ENCODING).is_none());
        assert_eq!(body(res).await, Assets::get(&font).unwrap().data.to_vec());
    }

    #[test]
    fn editor_and_zone_file_agree_on_relative_targets() {
        let z = Zone::new("e2e.test").unwrap();
        let (recs, skipped) = import_records(
            &z,
            "$TTL 300\nrel IN CNAME www\nmx IN MX 10 mail\nabs IN CNAME www.other.net.\n",
        )
        .unwrap();
        assert_eq!(skipped, 0);
        let content = |name: &str| {
            recs.iter()
                .find(|r| r.name == name)
                .map(|r| r.content.clone())
                .unwrap()
        };
        let mut r = Record {
            name: "rel".into(),
            rtype: "CNAME".into(),
            content: "www".into(),
            ..Default::default()
        };
        model::qualify_target(&z, &mut r);
        model::normalize_record(&z, &mut r).unwrap();
        assert_eq!(r.content, content("rel"));
        assert_eq!(content("rel"), "www.e2e.test");
        assert_eq!(content("mx"), "mail.e2e.test");
        assert_eq!(content("abs"), "www.other.net");
    }

    #[test]
    fn missing_objects_are_404_and_bad_input_400() {
        let store = Store::open(crate::db::Db::memory()).unwrap();
        let missing = update(&store, |s| {
            s.zone_mut("nope").ok_or_else(|| not_found("zone"))?;
            Ok(())
        })
        .unwrap_err();
        assert_eq!(missing.0, StatusCode::NOT_FOUND);
        assert_eq!(missing.1, "zone not found");
        let bad = update(&store, |s| {
            s.zones.push(Zone::new("a.test")?);
            s.zones.push(Zone::new("a.test")?);
            Ok(())
        })
        .unwrap_err();
        assert_eq!(bad.0, StatusCode::BAD_REQUEST);
        assert_eq!(
            ApiError::from(crate::store::SAVE_FAILED.to_string()).0,
            StatusCode::INTERNAL_SERVER_ERROR
        );
        let (n, _) = update(&store, |s| {
            s.zones.push(Zone::new("b.test")?);
            Ok(s.zones.len())
        })
        .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn partial_bodies_keep_the_other_fields() {
        let mut cur = Settings {
            cache_size: 1234,
            dnssec: true,
            ..Default::default()
        };
        cur.allowed_networks = vec!["10.0.0.0/8".into()];
        let new = merge(&cur, json!({ "cache_size": 99 })).unwrap();
        assert_eq!(new.cache_size, 99);
        assert!(new.dnssec);
        assert_eq!(new.allowed_networks, vec!["10.0.0.0/8"]);
        let e = merge(&cur, json!({ "cache_size": "x" })).unwrap_err();
        assert_eq!(e.0, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            merge(&cur, json!([1])).unwrap_err().0,
            StatusCode::BAD_REQUEST
        );

        let up = Upstream {
            id: "u1".into(),
            name: "Quad9".into(),
            protocol: "udp".into(),
            address: "9.9.9.9".into(),
            server_name: String::new(),
            priority: 1,
            enabled: true,
        };
        let mut changed: Upstream = merge(&up, json!({ "name": "Nine", "id": "x" })).unwrap();
        changed.set_id("u1".into());
        assert_eq!(changed.name, "Nine");
        assert_eq!(changed.address, "9.9.9.9");
        assert_eq!(changed.id, "u1");
    }

    #[test]
    fn stats_cover_up_to_a_day() {
        assert_eq!(stats_hours(None).unwrap(), 24);
        assert_eq!(stats_hours(Some(1)).unwrap(), 1);
        for h in [0, 25, 168, -1] {
            assert_eq!(stats_hours(Some(h)).unwrap_err().0, StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn zone_files_come_as_text_or_json() {
        let h = |ct: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_str(ct).unwrap());
            h
        };
        assert_eq!(
            zone_file_body(&h("text/plain; charset=utf-8"), b"www A 1.2.3.4").unwrap(),
            "www A 1.2.3.4"
        );
        assert_eq!(
            zone_file_body(&h("application/json"), br#"{"text": "www A 1.2.3.4"}"#).unwrap(),
            "www A 1.2.3.4"
        );
        let e = zone_file_body(&h("application/json"), b"www A 1.2.3.4").unwrap_err();
        assert_eq!(e.0, StatusCode::UNPROCESSABLE_ENTITY);
        let e = zone_file_body(&h("application/octet-stream"), b"x").unwrap_err();
        assert_eq!(e.0, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let e = zone_file_body(&HeaderMap::new(), b"x").unwrap_err();
        assert_eq!(e.0, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    #[tokio::test]
    async fn axum_rejections_are_json() {
        use tower::ServiceExt;
        #[derive(Deserialize)]
        struct Body {
            #[allow(dead_code)]
            ttl: u32,
        }
        let app = Router::new()
            .route("/api/x", post(|Json(_): Json<Body>| async { "ok" }))
            .route("/other", post(|Json(_): Json<Body>| async { "ok" }))
            .layer(axum::middleware::from_fn(json_errors));
        let req = |path: &str| {
            axum::http::Request::post(path)
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"ttl": 9999999999}"#))
                .unwrap()
        };
        let res = app.clone().oneshot(req("/api/x")).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body = axum::body::to_bytes(res.into_body(), 1 << 20)
            .await
            .unwrap();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(v["error"].as_str().unwrap().contains("ttl"), "{v}");
        let res = app.oneshot(req("/other")).await.unwrap();
        let ct = res.headers()[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .to_string();
        assert!(ct.starts_with("text/plain"), "{ct}");
    }
}
