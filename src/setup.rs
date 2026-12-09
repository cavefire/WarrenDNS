use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use anyhow::Context;
use axum::extract::State as AxState;
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::mpsc;

use crate::cluster::{JoinStatus, NodeClient, valid_node_name};
use crate::db::Db;
use crate::model::NodeWeb;
use crate::store::Store;
use crate::tls::{Acceptor, Identity, PinVerifier};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Saved {
    pub role: String,
    pub node_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller_fingerprint: Option<String>,
    pub created_at: DateTime<Utc>,
}

pub fn load(db: &Db) -> anyhow::Result<Option<Saved>> {
    db.read(|c| {
        Ok(c.query_row(
            "SELECT role, node_name, controller_url, controller_fingerprint, created_at FROM node_config WHERE id = 1",
            [],
            |r| {
                Ok(Saved {
                    role: r.get(0)?,
                    node_name: r.get(1)?,
                    controller_url: r.get(2)?,
                    controller_fingerprint: r.get(3)?,
                    created_at: r.get(4)?,
                })
            },
        )
        .optional()?)
    })
}

pub fn save(db: &Db, s: &Saved) -> anyhow::Result<()> {
    db.write(|tx| {
        tx.execute(
            "INSERT OR REPLACE INTO node_config (id, role, node_name, controller_url, controller_fingerprint, created_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)",
            (&s.role, &s.node_name, &s.controller_url, &s.controller_fingerprint, s.created_at),
        )?;
        Ok(())
    })
}

// retry a few secs, the wizard is still releasing the port
pub async fn bind(addr: SocketAddr) -> anyhow::Result<tokio::net::TcpListener> {
    let mut tries = 0;
    loop {
        match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => return Ok(l),
            Err(e) if tries < 20 && e.kind() == std::io::ErrorKind::AddrInUse => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Err(e) => return Err(e).with_context(|| format!("binding {addr}")),
        }
    }
}

pub struct Ctx {
    pub db: Arc<Db>,
    pub identity: Arc<Identity>,
    pub web_tls: Arc<rustls::ServerConfig>,
    pub http_listen: SocketAddr,
    pub default_name: String,
}

#[derive(Clone, Serialize)]
struct Joining {
    name: String,
    controller_url: String,
    controller_name: String,
    controller_code: String,
    approve_url: String,
    status: String,
    error: Option<String>,
}

struct Shared {
    ctx: Ctx,
    joining: Mutex<Option<Joining>>,
    generation: AtomicU64,
    busy: AtomicBool,
    done: mpsc::Sender<Saved>,
}

type S = Arc<Shared>;

pub async fn run(ctx: Ctx) -> anyhow::Result<Saved> {
    let addr = ctx.http_listen;
    let (tx, mut rx) = mpsc::channel(1);
    let acceptor = Acceptor::new(ctx.web_tls.clone(), None);
    let shared = Arc::new(Shared {
        ctx,
        joining: Mutex::new(None),
        generation: AtomicU64::new(0),
        busy: AtomicBool::new(false),
        done: tx,
    });
    let router = Router::new()
        .route("/api/setup", get(status))
        .route("/api/setup/controller", post(setup_controller))
        .route("/api/setup/node", post(setup_node).delete(cancel_node))
        .fallback(fallback)
        .with_state(shared);

    let handle = axum_server::Handle::<SocketAddr>::new();
    let listener = bind(addr).await?;
    let server = axum_server::Server::<SocketAddr>::from_listener(listener)
        .acceptor(acceptor)
        .handle(handle.clone())
        .serve(router.into_make_service_with_connect_info::<SocketAddr>());
    let mut task = tokio::spawn(server);
    let port = addr.port();
    tracing::warn!(
        "this host is not set up yet: open https://<this-host>:{port}/ in a browser to set it up"
    );

    let saved = tokio::select! {
        s = rx.recv() => s.context("setup aborted")?,
        r = &mut task => anyhow::bail!("setup web server stopped: {:?}", r),
    };
    // let the browser get the last response first
    tokio::time::sleep(Duration::from_millis(300)).await;
    handle.graceful_shutdown(Some(Duration::from_secs(1)));
    let _ = task.await;
    tracing::info!(
        "setup complete: this host is a {} named \"{}\"",
        saved.role,
        saved.node_name
    );
    Ok(saved)
}

struct SetupError(StatusCode, String);

impl IntoResponse for SetupError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad(msg: impl Into<String>) -> SetupError {
    SetupError(StatusCode::BAD_REQUEST, msg.into())
}

// No login in the wizard so at least require the header, same CSRF trick as the api
fn check_origin(headers: &HeaderMap) -> Result<(), SetupError> {
    if headers.get("x-requested-with").is_none() {
        return Err(SetupError(
            StatusCode::FORBIDDEN,
            "missing X-Requested-With header".into(),
        ));
    }
    Ok(())
}

async fn status(AxState(s): AxState<S>) -> Json<serde_json::Value> {
    Json(json!({
        "setup": true,
        "name": s.ctx.default_name,
        "code": s.ctx.identity.code(),
        "fingerprint": s.ctx.identity.fingerprint,
        "joining": *s.joining.lock(),
    }))
}

async fn fallback(uri: Uri, headers: axum::http::HeaderMap) -> Response {
    if uri.path().starts_with("/api/") {
        return SetupError(
            StatusCode::SERVICE_UNAVAILABLE,
            "this host is not set up yet".into(),
        )
        .into_response();
    }
    crate::api::static_files(uri, headers).await
}

#[derive(Deserialize)]
struct ControllerReq {
    name: String,
    password: String,
}

async fn setup_controller(
    AxState(s): AxState<S>,
    headers: HeaderMap,
    Json(req): Json<ControllerReq>,
) -> Result<Json<serde_json::Value>, SetupError> {
    check_origin(&headers)?;
    let name = valid_node_name(&req.name).map_err(bad)?;
    if req.password.chars().count() < crate::auth::MIN_PASSWORD {
        return Err(bad(format!(
            "the password needs at least {} characters",
            crate::auth::MIN_PASSWORD
        )));
    }
    if s.busy.swap(true, Ordering::SeqCst) {
        return Err(SetupError(
            StatusCode::CONFLICT,
            "setup is already being completed".into(),
        ));
    }
    let db = s.ctx.db.clone();
    let password = req.password.clone();
    let res = tokio::task::spawn_blocking(move || {
        crate::auth::Auth::open(db, Some(password), false).map(|_| ())
    })
    .await;
    if let Some(e) = match res {
        Ok(Ok(())) => None,
        Ok(Err(e)) => Some(e.to_string()),
        Err(e) => Some(e.to_string()),
    } {
        s.busy.store(false, Ordering::SeqCst);
        return Err(SetupError(StatusCode::INTERNAL_SERVER_ERROR, e));
    }
    finish(
        &s,
        Saved {
            role: "controller".into(),
            node_name: name,
            controller_url: None,
            controller_fingerprint: None,
            created_at: Utc::now(),
        },
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn finish(s: &Shared, saved: Saved) -> Result<(), SetupError> {
    save(&s.ctx.db, &saved)
        .map_err(|e| SetupError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let _ = s.done.send(saved).await;
    Ok(())
}

// defaults to https and port 8443
pub fn normalize_controller_url(input: &str) -> Result<String, String> {
    let s = input.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("enter the address of the controller".into());
    }
    let has_scheme = s.contains("://");
    let mut u = url::Url::parse(&if has_scheme {
        s.to_string()
    } else {
        format!("https://{s}")
    })
    .map_err(|e| format!("invalid address: {e}"))?;
    if u.scheme() != "https" {
        return Err("the controller is reached over https://".into());
    }
    if u.host_str().is_none_or(str::is_empty) {
        return Err("the address has no host name".into());
    }
    if !has_scheme && u.port().is_none() {
        let _ = u.set_port(Some(8443));
    }
    Ok(u.origin().ascii_serialization())
}

#[derive(Deserialize)]
struct NodeReq {
    name: String,
    controller_url: String,
}

async fn setup_node(
    AxState(s): AxState<S>,
    headers: HeaderMap,
    Json(req): Json<NodeReq>,
) -> Result<Json<serde_json::Value>, SetupError> {
    check_origin(&headers)?;
    let name = valid_node_name(&req.name).map_err(bad)?;
    let controller = normalize_controller_url(&req.controller_url).map_err(bad)?;
    if s.busy.load(Ordering::SeqCst) {
        return Err(SetupError(
            StatusCode::CONFLICT,
            "setup is already being completed".into(),
        ));
    }
    let generation = s.generation.fetch_add(1, Ordering::SeqCst) + 1;
    *s.joining.lock() = None;

    // first contact, take any cert and show the code so the user can compare
    let probe = PinVerifier::probe();
    let client = NodeClient::new(&controller, &name, None, &s.ctx.identity, probe.clone())
        .map_err(|e| bad(e.to_string()))?;
    let resp = client.join().await.map_err(|e| bad(e.to_string()))?;
    let controller_fp = probe
        .seen()
        .ok_or_else(|| bad("the controller presented no certificate"))?;
    let saved = Saved {
        role: "node".into(),
        node_name: name.clone(),
        controller_url: Some(controller.clone()),
        controller_fingerprint: Some(controller_fp.clone()),
        created_at: Utc::now(),
    };

    let joining = Joining {
        name: name.clone(),
        controller_url: controller.clone(),
        controller_name: resp.controller.clone(),
        controller_code: crate::tls::short_code(&controller_fp),
        approve_url: format!("{controller}/nodes/join/{}", resp.id),
        status: "pending".into(),
        error: None,
    };
    *s.joining.lock() = Some(joining.clone());
    tracing::info!(
        "asked controller {controller} to admit this host as \"{name}\" (code {})",
        s.ctx.identity.code()
    );

    if resp.status == JoinStatus::Approved {
        // already a member, e.g. host was reinstalled
        set_status(&s, "approved", None);
        s.busy.store(true, Ordering::SeqCst);
        finish(&s, saved).await?;
        return Ok(Json(json!({ "joining": *s.joining.lock() })));
    }

    let pinned = PinVerifier::new(Some(controller_fp), None);
    let client = NodeClient::new(&controller, &name, None, &s.ctx.identity, pinned)
        .map_err(|e| bad(e.to_string()))?;
    let shared = s.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if shared.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            match client.join_status().await {
                Ok(Some(j)) if j.status == JoinStatus::Approved => {
                    if shared.busy.swap(true, Ordering::SeqCst) {
                        return;
                    }
                    set_status(&shared, "approved", None);
                    if let Err(e) = finish(&shared, saved).await {
                        shared.busy.store(false, Ordering::SeqCst);
                        set_status(&shared, "pending", Some(e.1));
                    }
                    return;
                }
                Ok(Some(j)) if j.status == JoinStatus::Rejected => {
                    return set_status(&shared, "rejected", None);
                }
                Ok(Some(_)) => set_status(&shared, "pending", None),
                Ok(None) => return set_status(&shared, "expired", None),
                Err(e) => set_status(&shared, "pending", Some(e.to_string())),
            }
        }
    });
    Ok(Json(json!({ "joining": joining })))
}

fn set_status(s: &Shared, status: &str, error: Option<String>) {
    if let Some(j) = s.joining.lock().as_mut() {
        j.status = status.into();
        j.error = error;
    }
}

async fn cancel_node(AxState(s): AxState<S>, headers: HeaderMap) -> Result<StatusCode, SetupError> {
    check_origin(&headers)?;
    if s.busy.load(Ordering::SeqCst) {
        return Err(SetupError(
            StatusCode::CONFLICT,
            "setup is already being completed".into(),
        ));
    }
    s.generation.fetch_add(1, Ordering::SeqCst);
    *s.joining.lock() = None;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn node_portal(
    addr: SocketAddr,
    web_tls: Arc<rustls::ServerConfig>,
    controller: String,
    name: String,
    store: Arc<Store>,
) {
    let mut rx = store.subscribe();
    let host = name.clone();
    let mode = move |s: &crate::model::State| s.settings.listeners_for(&host).web;
    let router = {
        let (m, store) = (controller.clone(), store.clone());
        let mode = mode.clone();
        Router::new()
            .route(
                "/api/setup",
                get(move || async move {
                    Json(json!({ "setup": false, "role": "node", "controller_url": m }))
                }),
            )
            .fallback(
                move |method: Method, headers: HeaderMap, uri: Uri| async move {
                    let st = store.get();
                    let base = if st.settings.web_url.is_empty() {
                        controller.clone()
                    } else {
                        st.settings.web_url.clone()
                    };
                    let target = format!(
                        "{base}{}",
                        uri.path_and_query().map(|p| p.as_str()).unwrap_or("/")
                    );
                    let page = method == Method::GET
                        && !uri.path().starts_with("/api/")
                        && headers
                            .get(header::ACCEPT)
                            .and_then(|v| v.to_str().ok())
                            .is_some_and(|a| a.contains("text/html"));
                    if page && mode(&st) == NodeWeb::Warn {
                        return (
                            [(header::CACHE_CONTROL, "no-store")],
                            Html(notice_page(&name, &base, &target)),
                        )
                            .into_response();
                    }
                    (
                        [(header::CACHE_CONTROL, "no-store")],
                        Redirect::temporary(&target),
                    )
                        .into_response()
                },
            )
    };
    let acceptor = Acceptor::new(web_tls, None);
    loop {
        if mode(&store.get()) == NodeWeb::Off {
            tracing::info!("node web server off (setting of this host)");
            let open = rx.wait_for(|s| mode(s) != NodeWeb::Off).await.is_ok();
            if !open {
                return;
            }
            continue;
        }
        let listener = match bind(addr).await {
            Ok(l) => l,
            Err(e) => {
                tracing::warn!("{e:#}; browsers cannot be sent to the controller from this host");
                let _ = tokio::time::timeout(Duration::from_secs(60), rx.changed()).await;
                continue;
            }
        };
        tracing::info!(
            "node web server on https://{addr} ({:?})",
            mode(&store.get())
        );
        let handle = axum_server::Handle::<SocketAddr>::new();
        let server = axum_server::Server::<SocketAddr>::from_listener(listener)
            .acceptor(acceptor.clone())
            .handle(handle.clone())
            .serve(
                router
                    .clone()
                    .into_make_service_with_connect_info::<SocketAddr>(),
            );
        let mut task = tokio::spawn(server);
        tokio::select! {
            r = &mut task => {
                tracing::warn!("node web server stopped: {r:?}");
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            alive = async { rx.wait_for(|s| mode(s) == NodeWeb::Off).await.is_ok() } => {
                handle.graceful_shutdown(Some(Duration::from_secs(1)));
                let _ = task.await;
                if !alive {
                    return;
                }
            }
        }
    }
}

fn notice_page(name: &str, controller: &str, target: &str) -> String {
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let (name, controller, target) = (esc(name), esc(controller), esc(target));
    format!(
        r#"<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="8;url={target}">
<title>WarrenDNS node {name}</title>
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6f9;color:#1d2433;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}}
main{{max-width:460px;margin:24px;padding:28px 30px;background:#fff;border:1px solid #e3e7ee;border-radius:10px;box-shadow:0 1px 3px rgba(20,30,50,.06)}}
h1{{margin:0 0 10px;font-size:19px}}
p{{margin:0 0 14px;color:#4a5468}}
code{{font-size:13px;background:#f0f2f6;padding:1px 5px;border-radius:4px}}
a.btn{{display:inline-block;padding:8px 16px;border-radius:6px;background:#2f6fed;color:#fff;text-decoration:none;font-weight:600}}
.small{{font-size:13px;color:#7a8499;margin-top:14px}}
</style></head><body><main>
<h1>This is node {name}</h1>
<p>Nodes only answer DNS. They get their configuration from the controller, so the web interface and every change are on the controller at <code>{controller}</code>.</p>
<a class="btn" href="{target}">Go to the controller</a>
<p class="small">Continuing in <span id="s">8</span> seconds.</p>
</main><script>let n=8;setInterval(()=>{{if(n>0)document.getElementById("s").textContent=--n}},1000)</script></body></html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn controller_url() {
        assert_eq!(
            normalize_controller_url("10.0.0.2").unwrap(),
            "https://10.0.0.2:8443"
        );
        assert_eq!(
            normalize_controller_url("dns1.lan:9443/").unwrap(),
            "https://dns1.lan:9443"
        );
        assert_eq!(
            normalize_controller_url("https://dns1.lan").unwrap(),
            "https://dns1.lan"
        );
        assert_eq!(
            normalize_controller_url("https://dns1.lan:8443/nodes").unwrap(),
            "https://dns1.lan:8443"
        );
        assert!(normalize_controller_url("http://dns1.lan").is_err());
        assert!(normalize_controller_url(" ").is_err());
    }

    #[test]
    fn notice_page_escapes_html() {
        let page = notice_page(
            "<script>alert(1)</script>",
            "https://dns.example.com\"><img src=x>",
            "https://dns.example.com/zones?a=1&b=\"2\"",
        );
        assert!(!page.contains("<script>alert"));
        assert!(!page.contains("<img"));
        assert!(page.contains("This is node &lt;script&gt;alert(1)&lt;/script&gt;</h1>"));
        assert!(page.contains("<code>https://dns.example.com&quot;&gt;&lt;img src=x&gt;</code>"));
        let target = "https://dns.example.com/zones?a=1&amp;b=&quot;2&quot;";
        assert!(page.contains(&format!("content=\"8;url={target}\"")));
        assert!(page.contains(&format!("href=\"{target}\"")));
    }

    #[test]
    fn notice_page_for_plain_values() {
        let page = notice_page("dns2", "https://dns1.lan:8443", "https://dns1.lan:8443/");
        assert!(page.contains("<title>WarrenDNS node dns2</title>"));
        assert!(page.contains("<code>https://dns1.lan:8443</code>"));
        assert!(page.contains("href=\"https://dns1.lan:8443/\""));
        assert!(page.contains("url=https://dns1.lan:8443/\""));
    }
}
