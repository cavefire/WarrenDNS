mod acme;
mod analytics;
mod api;
mod auth;
mod blocking;
mod certs;
mod cluster;
mod db;
mod dns;
mod login_limit;
mod model;
#[cfg(test)]
mod oidc_mock;
mod perms;
mod setup;
mod store;
mod system;
mod telemetry;
mod tls;
mod update;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, bail};

struct Config {
    role: Option<String>,
    node_name: Option<String>,
    data_dir: PathBuf,
    dns_listen: Vec<SocketAddr>,
    dot_listen: Vec<SocketAddr>,
    http_listen: SocketAddr,
    metrics_listen: Option<SocketAddr>,
    join_token: Option<String>,
    controller_url: Option<String>,
    controller_fingerprint: Option<String>,
    tls_cert: Option<PathBuf>,
    tls_key: Option<PathBuf>,
    tls_sans: Vec<String>,
    admin_password: Option<String>,
    query_log_size: Option<usize>,
    local_login_forced: bool,
    update_check: bool,
    telemetry_off: bool,
}

fn env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

// docker secrets: VAR or VAR_FILE
fn env_secret(name: &str) -> Option<String> {
    env(name).or_else(|| {
        env(&format!("{name}_FILE"))
            .and_then(|p| std::fs::read_to_string(p).ok())
            .map(|s| s.trim().to_string())
    })
}

fn list(name: &str) -> Vec<String> {
    env(name)
        .map(|v| {
            v.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn hostname() -> String {
    env("HOSTNAME")
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "warrendns".into())
}

impl Config {
    fn from_env() -> anyhow::Result<Config> {
        let role = env("WARREN_ROLE").map(|r| r.to_lowercase());
        if role
            .as_deref()
            .is_some_and(|r| r != "controller" && r != "node")
        {
            bail!("WARREN_ROLE must be controller or node");
        }
        let parse_addrs = |v: Vec<String>| -> anyhow::Result<Vec<SocketAddr>> {
            v.iter()
                .map(|a| a.parse().with_context(|| format!("invalid address {a}")))
                .collect()
        };
        let dns_listen = {
            let v = list("WARREN_DNS_LISTEN");
            parse_addrs(if v.is_empty() {
                vec!["0.0.0.0:53".into()]
            } else {
                v
            })?
        };
        let dot_listen = {
            let v = list("WARREN_DOT_LISTEN");
            if v.is_empty() {
                let mut a: Vec<SocketAddr> = dns_listen
                    .iter()
                    .map(|d| SocketAddr::new(d.ip(), 853))
                    .collect();
                a.dedup();
                a
            } else {
                parse_addrs(v)?
            }
        };
        Ok(Config {
            node_name: env("WARREN_NODE_NAME"),
            data_dir: PathBuf::from(env("WARREN_DATA_DIR").unwrap_or_else(|| "./data".into())),
            dns_listen,
            dot_listen,
            http_listen: env("WARREN_HTTP_LISTEN")
                .unwrap_or_else(|| "0.0.0.0:8443".into())
                .parse()
                .context("WARREN_HTTP_LISTEN")?,
            metrics_listen: match env("WARREN_METRICS_LISTEN").as_deref() {
                Some("off") => None,
                Some(a) => Some(a.parse().context("WARREN_METRICS_LISTEN")?),
                None => Some("0.0.0.0:9153".parse()?),
            },
            join_token: env_secret("WARREN_JOIN_TOKEN")
                .or_else(|| env_secret("WARREN_CLUSTER_TOKEN")),
            controller_url: env("WARREN_CONTROLLER_URL"),
            controller_fingerprint: env("WARREN_CONTROLLER_FINGERPRINT"),
            tls_cert: env("WARREN_TLS_CERT").map(PathBuf::from),
            tls_key: env("WARREN_TLS_KEY").map(PathBuf::from),
            tls_sans: list("WARREN_TLS_SANS"),
            admin_password: env_secret("WARREN_ADMIN_PASSWORD"),
            query_log_size: env("WARREN_QUERY_LOG_SIZE").and_then(|v| v.parse().ok()),
            local_login_forced: env("WARREN_LOCAL_LOGIN")
                .is_some_and(|v| matches!(v.to_lowercase().as_str(), "on" | "true" | "1" | "yes")),
            update_check: env("WARREN_UPDATE_CHECK").is_none_or(|v| v != "off"),
            telemetry_off: env("WARREN_TELEMETRY")
                .is_some_and(|v| matches!(v.to_lowercase().as_str(), "off" | "false" | "0" | "no")),
            role,
        })
    }
}

fn main() -> anyhow::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        return healthcheck();
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("WARREN_LOG")
                .unwrap_or_else(|_| "info".into()),
        )
        .with_target(false)
        .init();
    Arc::unwrap_or_clone(tls::provider()).install_default().ok();
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run())
}

fn healthcheck() -> anyhow::Result<()> {
    use std::io::{Read, Write};
    use std::time::Duration;
    let cfg = Config::from_env()?;
    let Some(addr) = cfg.metrics_listen else {
        let candidates: Vec<SocketAddr> = std::iter::once(cfg.http_listen)
            .chain(cfg.dns_listen.iter().copied())
            .chain(cfg.dot_listen.iter().copied())
            .map(loopback)
            .collect();
        for a in &candidates {
            if std::net::TcpStream::connect_timeout(a, Duration::from_secs(1)).is_ok() {
                return Ok(());
            }
        }
        bail!("unhealthy: nothing accepts connections on {candidates:?}");
    };
    let mut s = std::net::TcpStream::connect_timeout(&loopback(addr), Duration::from_secs(3))?;
    s.set_read_timeout(Some(Duration::from_secs(3)))?;
    s.write_all(b"GET /healthz HTTP/1.0\r\nHost: localhost\r\n\r\n")?;
    let mut out = String::new();
    s.read_to_string(&mut out)?;
    if out.starts_with("HTTP/1.1 200") || out.starts_with("HTTP/1.0 200") {
        Ok(())
    } else {
        bail!("unhealthy: {}", out.lines().next().unwrap_or(""))
    }
}

fn loopback(mut a: SocketAddr) -> SocketAddr {
    if a.ip().is_unspecified() {
        a.set_ip(match a {
            SocketAddr::V4(_) => std::net::Ipv4Addr::LOCALHOST.into(),
            SocketAddr::V6(_) => std::net::Ipv6Addr::LOCALHOST.into(),
        });
    }
    a
}

async fn run() -> anyhow::Result<()> {
    let mut cfg = Config::from_env()?;
    std::fs::create_dir_all(&cfg.data_dir)
        .with_context(|| format!("creating {}", cfg.data_dir.display()))?;
    let db = db::Db::open(&cfg.data_dir.join("warren.db"))?;
    let identity = tls::Identity::load_or_create(&cfg.data_dir, &cfg.tls_sans)?;
    let custom_cert = match (cfg.tls_cert.clone(), cfg.tls_key.clone()) {
        (Some(c), Some(k)) => Some((c, k)),
        _ => None,
    };
    let dot = certs::Dot::new(identity.certified_key()?);
    let (web_tls, web_cert) = tls::web_config(&identity, custom_cert, dot.clone())?;

    let (role, node_name) = match cfg.role.clone() {
        Some(role) => (role, cfg.node_name.clone().unwrap_or_else(hostname)),
        None => {
            let saved = match setup::load(&db)? {
                Some(s) => s,
                // installs from before the wizard, stay controller
                None if store::Store::exists(&db)? => {
                    let s = setup::Saved {
                        role: "controller".into(),
                        node_name: cfg.node_name.clone().unwrap_or_else(hostname),
                        controller_url: None,
                        controller_fingerprint: None,
                        created_at: chrono::Utc::now(),
                    };
                    setup::save(&db, &s)?;
                    s
                }
                None => {
                    // Keep /healthz up during the wizard or docker marks the container unhealthy
                    let (stop_health, health) = match cfg.metrics_listen {
                        Some(addr) => {
                            let (tx, rx) = tokio::sync::oneshot::channel::<()>();
                            let listener = setup::bind(addr).await?;
                            let app = axum::Router::new()
                                .route("/healthz", axum::routing::get(|| async { "setup" }));
                            let task = tokio::spawn(async move {
                                axum::serve(listener, app)
                                    .with_graceful_shutdown(async {
                                        rx.await.ok();
                                    })
                                    .await
                            });
                            (Some(tx), Some(task))
                        }
                        None => (None, None),
                    };
                    let ctx = setup::Ctx {
                        db: db.clone(),
                        identity: identity.clone(),
                        web_tls: web_tls.clone(),
                        http_listen: cfg.http_listen,
                        default_name: cfg.node_name.clone().unwrap_or_else(hostname),
                    };
                    let saved = tokio::select! {
                        s = setup::run(ctx) => s?,
                        _ = shutdown_signal() => return Ok(()),
                    };
                    if let (Some(tx), Some(task)) = (stop_health, health) {
                        let _ = tx.send(());
                        let _ = task.await;
                    }
                    saved
                }
            };
            cfg.controller_url = cfg.controller_url.clone().or(saved.controller_url);
            cfg.controller_fingerprint = cfg
                .controller_fingerprint
                .clone()
                .or(saved.controller_fingerprint);
            (saved.role, cfg.node_name.clone().unwrap_or(saved.node_name))
        }
    };
    let is_controller = role == "controller";
    tracing::info!(
        "WarrenDNS {} starting as {role} \"{node_name}\" (data in {})",
        env!("CARGO_PKG_VERSION"),
        cfg.data_dir.display()
    );
    tracing::info!(
        "this host's certificate: {} (code {})",
        identity.fingerprint,
        identity.code()
    );

    let store = Arc::new(store::Store::open(db.clone())?);
    let log_size = cfg
        .query_log_size
        .unwrap_or(if is_controller { 100_000 } else { 20_000 });
    let telemetry = Arc::new(telemetry::Telemetry::new(
        &node_name,
        is_controller,
        log_size,
    ));
    telemetry.load(&db)?;
    tokio::spawn(telemetry.clone().persist(db.clone()));
    let blocker = blocking::Blocker::new(cfg.data_dir.join("lists"));
    let engine = dns::Engine::new(store.get(), blocker.clone(), telemetry.clone());
    telemetry
        .metrics
        .config_version
        .set(store.get().version as i64);
    tokio::spawn(engine.clone().follow(store.subscribe()));
    tokio::spawn(blocker.clone().run(store.subscribe()));
    let updater = update::Updater::new(is_controller && cfg.update_check);
    tokio::spawn(web_cert.clone().follow(store.subscribe()));
    let dns_serving = dns::Serving::new();

    let service_key = certs::ServiceKey::load_or_create(&cfg.data_dir.join(certs::KEY_FILE))?;
    let legacy_file = cfg.data_dir.join(certs::LEGACY_FILE);
    let controller_certs = if is_controller {
        Some(certs::Certs::load(db.clone(), store.clone())?)
    } else {
        None
    };
    let (legacy, legacy_file) = match &controller_certs {
        Some(c) => {
            let _ = std::fs::remove_file(&legacy_file);
            (c.legacy_bundle(), None)
        }
        None => (
            certs::HostTls::read_legacy_file(&legacy_file),
            Some(legacy_file),
        ),
    };
    let host_tls = certs::HostTls::new(&node_name, service_key, dot.clone(), legacy, legacy_file);
    host_tls.apply(&store.get());
    tokio::spawn(host_tls.clone().follow(store.subscribe()));

    let local = cluster::LocalStatus::new(
        &node_name,
        &role,
        updater.clone(),
        host_tls.clone(),
        dns_serving.clone(),
    );

    if let Some(addr) = cfg.metrics_listen {
        let e = engine.clone();
        let app = axum::Router::new()
            .route(
                "/metrics",
                axum::routing::get(move || async move { e.telemetry.metrics.render() }),
            )
            .route("/healthz", axum::routing::get(|| async { "ok" }));
        let listener = setup::bind(addr)
            .await
            .with_context(|| format!("binding metrics {addr}"))?;
        tracing::info!("metrics on http://{addr}/metrics");
        tokio::spawn(async move { axum::serve(listener, app).await });
    }

    let mut controller_analytics = None;
    if is_controller {
        let join_token = match cfg.join_token.clone() {
            Some(t) => t,
            None => {
                let path = cfg.data_dir.join("join.token");
                match std::fs::read_to_string(&path) {
                    Ok(t) if !t.trim().is_empty() => t.trim().to_string(),
                    _ => {
                        let t = auth::random_token(32);
                        store::write_atomic_private(&path, t.as_bytes())?;
                        t
                    }
                }
            }
        };
        let join_token_source = if cfg.join_token.is_some() {
            "WARREN_JOIN_TOKEN".to_string()
        } else {
            let path = cfg.data_dir.join("join.token");
            std::fs::canonicalize(&path)
                .unwrap_or(path)
                .display()
                .to_string()
        };
        let members = cluster::Membership::open(db.clone(), Some(join_token), &node_name)?;
        let auth = Arc::new(auth::Auth::open(
            db.clone(),
            cfg.admin_password.clone(),
            cfg.local_login_forced,
        )?);
        let registry = cluster::Registry::new();
        let certs = controller_certs.expect("controller");
        let acme = acme::Acme::new(
            db.clone(),
            certs.clone(),
            members.clone(),
            registry.clone(),
            &node_name,
            acme::Acme::lets_encrypt(),
        );
        tokio::spawn(acme.clone().run());
        tokio::spawn(updater.clone().check_loop());
        let analytics = analytics::Analytics::new(
            &db,
            store.clone(),
            registry.clone(),
            &node_name,
            cfg.telemetry_off,
        )?;
        tokio::spawn(analytics.clone().run());
        controller_analytics = Some(analytics.clone());
        tokio::spawn(cluster::controller_self_report(
            local.clone(),
            engine.clone(),
            registry.clone(),
            certs.clone(),
            cfg.dns_listen
                .iter()
                .map(|a| a.to_string())
                .collect::<Vec<_>>()
                .join(", "),
        ));

        let app = api::App {
            store: store.clone(),
            engine: engine.clone(),
            auth,
            registry: registry.clone(),
            members: members.clone(),
            identity: identity.clone(),
            name: node_name.clone(),
            updater: updater.clone(),
            certs: certs.clone(),
            acme,
            dot_listen: cfg.dot_listen.clone(),
            web_custom: cfg.tls_cert.is_some() && cfg.tls_key.is_some(),
            analytics,
            join_token_source,
        };
        let router = api::router(app).merge(cluster::controller_routes(cluster::ControllerCtx {
            store: store.clone(),
            engine: engine.clone(),
            registry,
            members,
            name: node_name.clone(),
            certs,
        }));
        let acceptor = tls::Acceptor::new(web_tls, Some(tls::cluster_config(&identity)?));
        let listener = setup::bind(cfg.http_listen).await?;
        tracing::info!("web UI on https://{}", cfg.http_listen);
        tokio::spawn(async move {
            let server =
                axum_server::Server::<SocketAddr>::from_listener(listener).acceptor(acceptor);
            if let Err(e) = server
                .serve(router.into_make_service_with_connect_info::<SocketAddr>())
                .await
            {
                tracing::error!("web server: {e}");
                std::process::exit(1);
            }
        });
    } else {
        let controller = cfg.controller_url.clone().context(
            "WARREN_CONTROLLER_URL is required for role node (e.g. https://10.0.0.2:8443)",
        )?;
        let controller = setup::normalize_controller_url(&controller)
            .map_err(|e| anyhow::anyhow!("WARREN_CONTROLLER_URL: {e}"))?;
        let verifier = tls::PinVerifier::new(
            cfg.controller_fingerprint.clone(),
            Some(cfg.data_dir.join("controller.pin")),
        );
        let client = Arc::new(cluster::NodeClient::new(
            &controller,
            &node_name,
            cfg.join_token.clone(),
            &identity,
            verifier,
        )?);
        tracing::info!("replicating from controller {controller}");
        tokio::spawn(client.clone().sync_loop(store.clone(), local.clone()));
        tokio::spawn(client.report_loop(engine.clone(), local.clone()));
        tokio::spawn(setup::node_portal(
            cfg.http_listen,
            web_tls,
            controller,
            node_name.clone(),
            store.clone(),
        ));
    }

    tokio::spawn(dns::serve_dot(
        engine.clone(),
        cfg.dot_listen.clone(),
        dot.clone(),
        dot.serving.clone(),
        store.clone(),
        node_name.clone(),
    ));
    tokio::spawn(dns::serve(
        engine,
        cfg.dns_listen.clone(),
        dns_serving,
        store.clone(),
        node_name.clone(),
    ));
    shutdown_signal().await;
    tracing::info!("shutting down");
    if let Some(a) = controller_analytics {
        a.bye().await;
    }
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("signal handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = term.recv() => {},
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await.ok();
}
