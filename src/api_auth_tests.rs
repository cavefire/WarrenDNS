use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;
use crate::db::Db;

pub(super) const ADMIN_PASSWORD: &str = "admin-password-1";

pub(super) struct Harness {
    pub app: App,
    pub router: Router,
    dir: std::path::PathBuf,
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(super) fn harness_with(auth: impl FnOnce(Arc<Db>) -> Auth) -> Harness {
    let dir = std::env::temp_dir().join(format!("warren-api-{}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Db::memory();
    let store = Arc::new(Store::open(db.clone()).unwrap());
    let telemetry = Arc::new(crate::telemetry::Telemetry::new("ctl", true, 100));
    let blocker = crate::blocking::Blocker::new(dir.join("lists"));
    let engine = Engine::new(store.get(), blocker, telemetry);
    let registry = Registry::new();
    let members = crate::cluster::Membership::open(db.clone(), Some("join".into()), "ctl").unwrap();
    let certs = crate::certs::Certs::load(db.clone(), store.clone()).unwrap();
    let acme = crate::acme::Acme::new(
        db.clone(),
        certs.clone(),
        members.clone(),
        registry.clone(),
        "ctl",
        crate::acme::Acme::lets_encrypt(),
    );
    let analytics =
        crate::analytics::Analytics::new(&db, store.clone(), registry.clone(), true).unwrap();
    let app = App {
        store,
        engine,
        auth: Arc::new(auth(db.clone())),
        registry,
        members,
        identity: crate::tls::Identity::load_or_create(&dir, &[]).unwrap(),
        name: "ctl".into(),
        updater: crate::update::Updater::new(false),
        certs,
        acme,
        dot_listen: Vec::new(),
        web_custom: false,
        analytics,
        join_token_source: "test".into(),
    };
    Harness {
        router: router(app.clone()),
        app,
        dir,
    }
}

pub(super) fn harness() -> Harness {
    harness_with(|db| Auth::open(db, Some(ADMIN_PASSWORD.into()), false).unwrap())
}

#[derive(Debug)]
pub(super) struct Resp {
    pub status: StatusCode,
    pub headers: axum::http::HeaderMap,
    pub json: Value,
}

impl Harness {
    pub async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        cookie: Option<&str>,
        ip: &str,
    ) -> Resp {
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header("x-requested-with", "test");
        if let Some(c) = cookie {
            req = req.header(header::COOKIE, format!("{COOKIE}={c}"));
        }
        let mut req = match body {
            Some(b) => req
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
            None => req.body(Body::empty()).unwrap(),
        };
        let addr: SocketAddr = format!("{ip}:40000").parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(addr));
        self.send(req).await
    }

    pub async fn send(&self, req: Request<Body>) -> Resp {
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = axum::body::to_bytes(res.into_body(), 1 << 20)
            .await
            .unwrap();
        Resp {
            status,
            headers,
            json: serde_json::from_slice(&body).unwrap_or(Value::Null),
        }
    }

    pub async fn login(&self, user: &str, password: &str, ip: &str) -> Result<String, Resp> {
        let r = self
            .call(
                "POST",
                "/api/auth/login",
                Some(json!({ "username": user, "password": password })),
                None,
                ip,
            )
            .await;
        if r.status != StatusCode::OK {
            return Err(r);
        }
        let set = r.headers[header::SET_COOKIE].to_str().unwrap();
        Ok(set
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches(&format!("{COOKIE}="))
            .to_string())
    }
}

#[tokio::test]
async fn wrong_passwords_get_rate_limited() {
    let h = harness();
    for _ in 0..5 {
        let r = h.login("admin", "wrong", "192.0.2.10").await.unwrap_err();
        assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    }
    let r = h.login("admin", "wrong", "192.0.2.10").await.unwrap_err();
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = h
        .login("admin", ADMIN_PASSWORD, "192.0.2.10")
        .await
        .unwrap_err();
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(
        r.json["error"]
            .as_str()
            .unwrap()
            .contains("too many failed sign-ins"),
        "{}",
        r.json
    );
    assert_eq!(r.headers[header::RETRY_AFTER], "30");
    let r = h
        .login("admin", ADMIN_PASSWORD, "198.51.100.3")
        .await
        .unwrap_err();
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn logout_needs_the_csrf_header() {
    let h = harness();
    let cookie = h.login("admin", ADMIN_PASSWORD, "192.0.2.1").await.unwrap();
    // cross-site form post, no X-Requested-With
    let req = Request::post("/api/auth/logout")
        .header(header::COOKIE, format!("{COOKIE}={cookie}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(h.send(req).await.status, StatusCode::FORBIDDEN);
    let me = h
        .call("GET", "/api/auth/me", None, Some(&cookie), "192.0.2.1")
        .await;
    assert_eq!(me.status, StatusCode::OK);
    let r = h
        .call("POST", "/api/auth/logout", None, Some(&cookie), "192.0.2.1")
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let me = h
        .call("GET", "/api/auth/me", None, Some(&cookie), "192.0.2.1")
        .await;
    assert_eq!(me.status, StatusCode::UNAUTHORIZED);
}

// single sign-on

use crate::oidc_mock::MockIdp;

const CLIENT_SECRET: &str = "very-secret-client-value";

fn sso_settings(idp: &MockIdp) -> Value {
    json!({
        "enabled": true,
        "provider_name": "Mock",
        "issuer": idp.issuer,
        "client_id": "warrendns",
        "client_secret": CLIENT_SECRET,
        "redirect_url": "https://dns.example.lan:8443/api/auth/oidc/callback",
        "groups_claim": "groups",
        "permission_groups": {
            "cluster_admin": ["dns-admins"],
            "user_admin": ["dns-admins"],
            "zone_admin": ["dns-admins"],
            "cluster_viewer": ["it-staff"],
        },
        "everyone_viewer": false,
        "local_login": true,
    })
}

impl Harness {
    async fn admin(&self) -> String {
        self.login("admin", ADMIN_PASSWORD, "192.0.2.1")
            .await
            .unwrap()
    }

    async fn put_sso(&self, v: Value, cookie: &str) -> Resp {
        self.call("PUT", "/api/auth/oidc", Some(v), Some(cookie), "192.0.2.1")
            .await
    }

    async fn get(&self, path: &str, cookie: Option<&str>) -> Resp {
        self.call("GET", path, None, cookie, "192.0.2.1").await
    }

    async fn sso_login(
        &self,
        idp: &MockIdp,
        user: &str,
        groups: &[&str],
    ) -> Result<String, String> {
        let r = self
            .call("GET", "/api/auth/oidc/login", None, None, "192.0.2.50")
            .await;
        let loc = r.headers[header::LOCATION].to_str().unwrap().to_string();
        if loc.starts_with("/login") {
            return Err(decode_query(&loc));
        }
        let (code, state) = idp.authorize(&loc, user, groups);
        let r = self
            .call(
                "GET",
                &format!("/api/auth/oidc/callback?code={code}&state={state}"),
                None,
                None,
                "192.0.2.50",
            )
            .await;
        let loc = r.headers[header::LOCATION].to_str().unwrap().to_string();
        if loc != "/" {
            return Err(decode_query(&loc));
        }
        let set = r.headers[header::SET_COOKIE].to_str().unwrap();
        Ok(set
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches(&format!("{COOKIE}="))
            .to_string())
    }

    async fn me(&self, cookie: &str) -> Resp {
        self.get("/api/auth/me", Some(cookie)).await
    }
}

fn decode_query(s: &str) -> String {
    url::form_urlencoded::parse(s.split_once('?').map_or("", |(_, q)| q).as_bytes())
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn error_of(r: &Resp) -> String {
    r.json["error"].as_str().unwrap_or_default().to_string()
}

#[tokio::test]
async fn sso_settings_are_checked_before_saving() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;

    let mut s = sso_settings(&idp);
    s["client_id"] = json!(" ");
    let r = h.put_sso(s, &admin).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(error_of(&r).contains("client ID"), "{}", r.json);

    let mut s = sso_settings(&idp);
    s["issuer"] = json!("not a url");
    assert_eq!(h.put_sso(s, &admin).await.status, StatusCode::BAD_REQUEST);

    let mut s = sso_settings(&idp);
    s["redirect_url"] = json!("https://dns.example.lan:8443/");
    let r = h.put_sso(s, &admin).await;
    assert!(
        error_of(&r).contains("/api/auth/oidc/callback"),
        "{}",
        r.json
    );

    let mut s = sso_settings(&idp);
    s["client_secret"] = json!("");
    let r = h.put_sso(s, &admin).await;
    assert!(error_of(&r).contains("client secret"), "{}", r.json);

    // nothing listens there so discovery fails
    let mut s = sso_settings(&idp);
    s["issuer"] = json!("http://127.0.0.1:9");
    let r = h.put_sso(s, &admin).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(
        error_of(&r).contains("could not read the discovery document"),
        "{}",
        r.json
    );

    let get = h.get("/api/auth/oidc", Some(&admin)).await;
    assert_eq!(get.json["enabled"], false, "nothing was saved");
    assert_eq!(get.json["groups_claim"], "groups");
    assert_eq!(get.json["everyone_viewer"], false);
    assert_eq!(
        get.json["suggested_redirect_url"],
        "https://<controller>:8443/api/auth/oidc/callback"
    );

    let r = h.put_sso(sso_settings(&idp), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(r.json["enabled"], true);
    let cfg = h.get("/api/auth/config", None).await;
    assert_eq!(
        cfg.json,
        json!({ "oidc": true, "provider_name": "Mock", "local_login": true })
    );
}

#[tokio::test]
async fn the_client_secret_is_never_sent_back() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let r = h.put_sso(sso_settings(&idp), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let mut s = sso_settings(&idp);
    s.as_object_mut().unwrap().remove("client_secret");
    s["permission_groups"]["user_admin"] = json!(["dns-admins", " ops ", "ops"]);
    let r = h.put_sso(s, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(
        r.json["permission_groups"]["user_admin"],
        json!(["dns-admins", "ops"])
    );
    assert!(r.json.get("admin_groups").is_none());
    assert!(h.sso_login(&idp, "olga", &["ops"]).await.is_ok());

    let mut seen = String::new();
    for path in ["/api/auth/oidc", "/api/auth/config", "/api/audit?limit=50"] {
        let r = h.get(path, Some(&admin)).await;
        assert_eq!(r.status, StatusCode::OK, "{path}");
        seen.push_str(&r.json.to_string());
    }
    assert!(!seen.contains(CLIENT_SECRET), "{seen}");
    let r = h.get("/api/auth/oidc", Some(&admin)).await;
    assert_eq!(r.json["client_secret_set"], true);
    assert!(r.json.get("client_secret").is_none());
    let audit = h.get("/api/audit?limit=50", Some(&admin)).await;
    let sso = audit
        .json
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["object"] == "single sign-on")
        .count();
    assert_eq!(sso, 2, "{}", audit.json);
}

#[tokio::test]
async fn sso_roles_come_from_the_groups() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let r = h.put_sso(sso_settings(&idp), &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);

    let c = h
        .sso_login(&idp, "anna", &["dns-admins", "x"])
        .await
        .unwrap();
    assert_eq!(
        h.me(&c).await.json,
        json!({
            "name": "anna",
            "via": "oidc",
            "permissions": ["cluster_admin", "user_admin", "zone_admin"],
            "zones": {},
        })
    );
    let c = h.sso_login(&idp, "ben", &["it-staff"]).await.unwrap();
    assert_eq!(
        h.me(&c).await.json["permissions"],
        json!(["cluster_viewer"])
    );

    let err = h.sso_login(&idp, "carl", &["sales"]).await.unwrap_err();
    assert!(err.contains("carl is not in an allowed group"), "{err}");
    let err = h.sso_login(&idp, "dora", &[]).await.unwrap_err();
    assert!(err.contains("not in an allowed group"), "{err}");

    let mut s = sso_settings(&idp);
    s["everyone_viewer"] = json!(true);
    s["permission_groups"]["cluster_viewer"] = json!([]);
    assert_eq!(h.put_sso(s, &admin).await.status, StatusCode::OK);
    let c = h.sso_login(&idp, "carl", &["sales"]).await.unwrap();
    assert_eq!(
        h.me(&c).await.json["permissions"],
        json!(["cluster_viewer"])
    );
    let c = h.sso_login(&idp, "anna", &["dns-admins"]).await.unwrap();
    assert_eq!(
        h.me(&c).await.json["permissions"],
        json!([
            "cluster_admin",
            "cluster_viewer",
            "user_admin",
            "zone_admin"
        ])
    );

    let r = h
        .call("GET", "/api/auth/oidc/login", None, None, "192.0.2.50")
        .await;
    let loc = r.headers[header::LOCATION].to_str().unwrap().to_string();
    let (code, state) = idp.authorize(&loc, "anna", &["dns-admins"]);
    let cb = format!("/api/auth/oidc/callback?code={code}&state={state}");
    let first = h.call("GET", &cb, None, None, "192.0.2.50").await;
    assert_eq!(first.headers[header::LOCATION], "/");
    let again = h.call("GET", &cb, None, None, "192.0.2.50").await;
    let loc = again.headers[header::LOCATION].to_str().unwrap();
    assert!(loc.starts_with("/login?error="), "{loc}");
}

#[tokio::test]
async fn password_sign_in_can_be_turned_off_by_an_sso_admin() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let (_, token) = h
        .app
        .auth
        .create_token("ansible", &crate::perms::admin_set(), &[])
        .unwrap();
    assert_eq!(
        h.put_sso(sso_settings(&idp), &admin).await.status,
        StatusCode::OK
    );

    let mut off = sso_settings(&idp);
    off["local_login"] = json!(false);
    let r = h.put_sso(off.clone(), &admin).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(
        error_of(&r).contains("signed in with single sign-on"),
        "{}",
        r.json
    );

    let sso_admin = h.sso_login(&idp, "anna", &["dns-admins"]).await.unwrap();
    let r = h.put_sso(off, &sso_admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);

    assert_eq!(h.me(&admin).await.status, StatusCode::UNAUTHORIZED);
    let r = h
        .login("admin", ADMIN_PASSWORD, "192.0.2.1")
        .await
        .unwrap_err();
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(
        error_of(&r).contains("password sign-in is turned off"),
        "{}",
        r.json
    );
    let r = h
        .call(
            "PUT",
            "/api/users/admin",
            Some(json!({ "permissions": ["cluster_admin", "user_admin", "zone_admin"], "password": "another-password-1" })),
            Some(&sso_admin),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .call(
            "POST",
            "/api/users",
            Some(json!({ "username": "maria", "password": "maria-password-1", "permissions": ["cluster_viewer"] })),
            Some(&sso_admin),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        h.get("/api/auth/config", None).await.json["local_login"],
        false
    );

    let req = Request::get("/api/auth/me")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(h.send(req).await.status, StatusCode::OK);

    let mut s = sso_settings(&idp);
    s["enabled"] = json!(false);
    s["local_login"] = json!(false);
    let r = h.put_sso(s, &sso_admin).await;
    assert_eq!(r.json["local_login"], true, "{}", r.json);
    assert!(h.login("admin", ADMIN_PASSWORD, "192.0.2.1").await.is_ok());
    let err = h
        .sso_login(&idp, "anna", &["dns-admins"])
        .await
        .unwrap_err();
    assert!(err.contains("not turned on"), "{err}");
}

#[tokio::test]
async fn a_failed_discovery_turns_password_sign_in_back_on() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    assert_eq!(
        h.put_sso(sso_settings(&idp), &admin).await.status,
        StatusCode::OK
    );
    let sso_admin = h.sso_login(&idp, "anna", &["dns-admins"]).await.unwrap();
    let mut off = sso_settings(&idp);
    off["local_login"] = json!(false);
    assert_eq!(h.put_sso(off, &sso_admin).await.status, StatusCode::OK);
    assert!(h.login("admin", ADMIN_PASSWORD, "192.0.2.1").await.is_err());

    let mut broken = sso_settings(&idp);
    broken["issuer"] = json!("http://127.0.0.1:9");
    broken["local_login"] = json!(false);
    let r = h.put_sso(broken, &sso_admin).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(
        error_of(&r).contains("password sign-in was turned back on"),
        "{}",
        r.json
    );
    assert!(h.login("admin", ADMIN_PASSWORD, "192.0.2.1").await.is_ok());
    let get = h.get("/api/auth/oidc", Some(&sso_admin)).await;
    assert_eq!(
        get.json["issuer"],
        json!(idp.issuer),
        "the old provider stays"
    );
    assert_eq!(get.json["local_login"], true);
}

#[tokio::test]
async fn warren_local_login_keeps_password_sign_in_on() {
    let h = harness_with(|db| Auth::open(db, Some(ADMIN_PASSWORD.into()), true).unwrap());
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let admin = h.admin().await;
    assert_eq!(
        h.put_sso(sso_settings(&idp), &admin).await.status,
        StatusCode::OK
    );
    let sso_admin = h.sso_login(&idp, "anna", &["dns-admins"]).await.unwrap();
    let mut off = sso_settings(&idp);
    off["local_login"] = json!(false);
    let r = h.put_sso(off, &sso_admin).await;
    assert_eq!(r.json["local_login"], false);
    assert_eq!(r.json["local_login_forced"], true);
    assert!(h.login("admin", ADMIN_PASSWORD, "192.0.2.1").await.is_ok());
    assert_eq!(
        h.get("/api/auth/config", None).await.json["local_login"],
        true
    );
}

#[tokio::test]
async fn viewers_cant_see_the_sso_settings() {
    let h = harness();
    let admin = h.admin().await;
    let r = h
        .call(
            "POST",
            "/api/users",
            Some(json!({ "username": "maria", "password": "maria-password-1", "permissions": ["cluster_viewer"] })),
            Some(&admin),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let viewer = h
        .login("maria", "maria-password-1", "192.0.2.1")
        .await
        .unwrap();
    assert_eq!(
        h.get("/api/auth/oidc", Some(&viewer)).await.status,
        StatusCode::FORBIDDEN
    );
    let r = h.put_sso(json!({ "enabled": false }), &viewer).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
}

// permissions and groups

impl Harness {
    async fn as_admin(&self, method: &str, path: &str, body: Option<Value>, admin: &str) -> Resp {
        self.call(method, path, body, Some(admin), "192.0.2.1")
            .await
    }

    async fn new_user(&self, admin: &str, name: &str, permissions: Value) -> String {
        let r = self
            .as_admin(
                "POST",
                "/api/users",
                Some(json!({ "username": name, "password": format!("{name}-password-1"), "permissions": permissions })),
                admin,
            )
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.json);
        self.login(name, &format!("{name}-password-1"), "192.0.2.1")
            .await
            .unwrap()
    }

    async fn new_zone(&self, admin: &str, name: &str) -> String {
        let r = self
            .as_admin("POST", "/api/zones", Some(json!({ "name": name })), admin)
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.json);
        r.json["id"].as_str().unwrap().to_string()
    }

    async fn bearer(&self, method: &str, path: &str, body: Option<Value>, token: &str) -> Resp {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {token}"));
        let req = match body {
            Some(b) => req
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
            None => req.body(Body::empty()).unwrap(),
        };
        self.send(req).await
    }
}

fn zone_names(r: &Resp) -> Vec<String> {
    r.json
        .as_array()
        .unwrap()
        .iter()
        .map(|z| z["name"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn groups_grant_zone_levels() {
    let h = harness();
    let admin = h.admin().await;
    let shop = h.new_zone(&admin, "shop.example").await;
    let blog = h.new_zone(&admin, "blog.example").await;
    let hidden = h.new_zone(&admin, "hidden.example").await;
    let eve = h.new_user(&admin, "eve", json!([])).await;

    assert_eq!(h.me(&eve).await.json["permissions"], json!([]));
    let r = h.get("/api/zones", Some(&eve)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(zone_names(&r).is_empty());
    assert_eq!(
        h.get("/api/nodes", Some(&eve)).await.status,
        StatusCode::FORBIDDEN
    );

    let r = h
        .as_admin(
            "POST",
            "/api/groups",
            Some(json!({
                "name": "Web team",
                "zones": { shop.clone(): "edit", blog.clone(): "view" },
                "users": ["eve"],
            })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let group = r.json["id"].as_str().unwrap().to_string();

    assert_eq!(
        h.me(&eve).await.json["zones"],
        json!({ shop.clone(): "edit", blog.clone(): "view" })
    );
    let mut names = zone_names(&h.get("/api/zones", Some(&eve)).await);
    names.sort();
    assert_eq!(names, ["blog.example", "shop.example"]);

    let record = json!({ "name": "www", "type": "A", "content": "192.0.2.10" });
    let r = h
        .call(
            "POST",
            &format!("/api/zones/{shop}/records"),
            Some(record.clone()),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let r = h
        .call(
            "POST",
            &format!("/api/zones/{blog}/records"),
            Some(record.clone()),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        h.get(&format!("/api/zones/{blog}"), Some(&eve))
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        h.get(&format!("/api/zones/{hidden}"), Some(&eve))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let r = h
        .call(
            "POST",
            &format!("/api/zones/{hidden}/records"),
            Some(record),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = h
        .call(
            "PATCH",
            &format!("/api/zones/{shop}"),
            Some(json!({ "comment": "x" })),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .call(
            "DELETE",
            &format!("/api/zones/{shop}"),
            None,
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .call(
            "POST",
            "/api/zones",
            Some(json!({ "name": "new.example" })),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        h.get("/api/groups", Some(&eve)).await.status,
        StatusCode::FORBIDDEN
    );

    let r = h
        .as_admin("DELETE", &format!("/api/zones/{blog}"), None, &admin)
        .await;
    assert!(r.status.is_success(), "{}", r.json);
    let groups = h.get("/api/groups", Some(&admin)).await.json;
    assert_eq!(groups[0]["zones"], json!({ shop.clone(): "edit" }));

    let r = h
        .as_admin(
            "PUT",
            &format!("/api/groups/{group}"),
            Some(json!({ "name": "Web team", "zones": { shop.clone(): "manage" }, "users": [] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert!(zone_names(&h.get("/api/zones", Some(&eve)).await).is_empty());

    let r = h
        .as_admin(
            "PUT",
            "/api/users/eve",
            Some(json!({ "groups": [group.clone()] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.json);
    let r = h
        .call(
            "PATCH",
            &format!("/api/zones/{shop}"),
            Some(json!({ "comment": "x" })),
            Some(&eve),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);

    let r = h
        .as_admin("DELETE", &format!("/api/groups/{group}"), None, &admin)
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert!(zone_names(&h.get("/api/zones", Some(&eve)).await).is_empty());
    let users = h.get("/api/users", Some(&admin)).await.json;
    let eve_row = users
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["username"] == "eve")
        .unwrap();
    assert_eq!(eve_row["groups"], json!([]));
}

#[tokio::test]
async fn global_permissions_split_the_cluster() {
    let h = harness();
    let admin = h.admin().await;
    let zone = h.new_zone(&admin, "corp.example").await;

    let viewer = h.new_user(&admin, "vic", json!(["cluster_viewer"])).await;
    assert_eq!(
        h.get("/api/nodes", Some(&viewer)).await.status,
        StatusCode::OK
    );
    assert_eq!(
        zone_names(&h.get("/api/zones", Some(&viewer)).await),
        ["corp.example"]
    );
    let r = h
        .call(
            "POST",
            &format!("/api/zones/{zone}/records"),
            Some(json!({ "name": "a", "type": "A", "content": "192.0.2.1" })),
            Some(&viewer),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        h.get("/api/users", Some(&viewer)).await.status,
        StatusCode::FORBIDDEN
    );

    let zones = h.new_user(&admin, "zed", json!(["zone_admin"])).await;
    assert!(!h.new_zone(&zones, "new.example").await.is_empty());
    assert_eq!(
        h.get("/api/nodes", Some(&zones)).await.status,
        StatusCode::FORBIDDEN
    );

    let users = h.new_user(&admin, "uma", json!(["user_admin"])).await;
    assert_eq!(
        h.get("/api/users", Some(&users)).await.status,
        StatusCode::OK
    );
    assert!(zone_names(&h.get("/api/zones", Some(&users)).await).is_empty());
    let r = h.get("/api/groups", Some(&users)).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h.get("/api/groups/zones", Some(&users)).await;
    assert_eq!(r.json[0]["name"], "corp.example");
    assert_eq!(r.json.as_array().unwrap().len(), 2);
    assert_eq!(
        h.get("/api/groups/zones", Some(&viewer)).await.status,
        StatusCode::FORBIDDEN
    );

    let r = h
        .as_admin(
            "PUT",
            "/api/users/admin",
            Some(json!({ "permissions": ["cluster_viewer"] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST, "{}", r.json);
}

#[tokio::test]
async fn tokens_get_permissions_and_groups() {
    let h = harness();
    let admin = h.admin().await;
    let zone = h.new_zone(&admin, "api.example").await;
    let r = h
        .as_admin(
            "POST",
            "/api/tokens",
            Some(json!({ "name": "ci", "permissions": [] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let id = r.json["id"].as_str().unwrap().to_string();
    let token = r.json["token"].as_str().unwrap().to_string();
    assert!(zone_names(&h.bearer("GET", "/api/zones", None, &token).await).is_empty());

    let r = h
        .as_admin(
            "POST",
            "/api/groups",
            Some(json!({ "name": "Automation", "zones": { zone.clone(): "edit" }, "tokens": [id.clone()] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    let group = r.json["id"].as_str().unwrap().to_string();
    let r = h
        .bearer(
            "POST",
            &format!("/api/zones/{zone}/records"),
            Some(json!({ "name": "a", "type": "A", "content": "192.0.2.1" })),
            &token,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);

    let r = h
        .as_admin(
            "PUT",
            &format!("/api/tokens/{id}"),
            Some(json!({ "permissions": ["cluster_viewer"], "groups": [] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(r.json["permissions"], json!(["cluster_viewer"]));
    assert_eq!(
        h.bearer("GET", "/api/nodes", None, &token).await.status,
        StatusCode::OK
    );
    let r = h
        .bearer(
            "POST",
            &format!("/api/zones/{zone}/records"),
            Some(json!({ "name": "b", "type": "A", "content": "192.0.2.2" })),
            &token,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let groups = h.get("/api/groups", Some(&admin)).await.json;
    assert_eq!(groups[0]["tokens"], json!([]));

    let r = h
        .as_admin(
            "PUT",
            "/api/tokens/nope",
            Some(json!({ "permissions": [], "groups": [group] })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn sso_groups_put_people_in_groups() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let zone = h.new_zone(&admin, "team.example").await;
    let r = h
        .as_admin(
            "POST",
            "/api/groups",
            Some(json!({ "name": "Team", "sso_groups": ["team-dns"], "zones": { zone.clone(): "manage" } })),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(
        h.put_sso(sso_settings(&idp), &admin).await.status,
        StatusCode::OK
    );

    let c = h.sso_login(&idp, "tina", &["team-dns"]).await.unwrap();
    let me = h.me(&c).await.json;
    assert_eq!(me["permissions"], json!([]));
    assert_eq!(me["zones"], json!({ zone.clone(): "manage" }));

    let mut old = sso_settings(&idp);
    old.as_object_mut().unwrap().remove("permission_groups");
    old["admin_groups"] = json!(["dns-admins"]);
    old["viewer_groups"] = json!(["it-staff"]);
    let r = h.put_sso(old, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.json);
    assert_eq!(
        r.json["permission_groups"]["cluster_admin"],
        json!(["dns-admins"])
    );
    assert_eq!(
        r.json["permission_groups"]["cluster_viewer"],
        json!(["it-staff"])
    );
}

// own account

fn cookie_of(r: &Resp) -> String {
    let set = r.headers[header::SET_COOKIE].to_str().unwrap();
    set.split(';')
        .next()
        .unwrap()
        .trim_start_matches(&format!("{COOKIE}="))
        .to_string()
}

#[tokio::test]
async fn users_change_their_own_password() {
    let h = harness();
    let admin = h.admin().await;
    let zone = h.new_zone(&admin, "own.example").await;
    let r = h
        .as_admin(
            "POST",
            "/api/groups",
            Some(json!({ "name": "Own", "zones": { zone.clone(): "view" } })),
            &admin,
        )
        .await;
    let group = r.json["id"].as_str().unwrap().to_string();
    let lena = h.new_user(&admin, "lena", json!([])).await;
    h.as_admin(
        "PUT",
        "/api/users/lena",
        Some(json!({ "groups": [group] })),
        &admin,
    )
    .await;
    let other = h
        .login("lena", "lena-password-1", "192.0.2.9")
        .await
        .unwrap();

    let r = h.get("/api/auth/account", Some(&lena)).await;
    assert_eq!(r.json["name"], "lena");
    assert_eq!(r.json["via"], "local");
    assert_eq!(r.json["can_change_password"], true);
    assert!(r.json["created_at"].is_string());
    assert_eq!(r.json["groups"][0]["name"], "Own");
    assert_eq!(
        r.json["groups"][0]["zones"],
        json!([{ "id": zone, "name": "own.example", "level": "view" }])
    );

    let change =
        |current: &str, new: &str| json!({ "current_password": current, "new_password": new });
    let r = h
        .call(
            "PUT",
            "/api/auth/password",
            Some(change("nope-nope-nope", "lena-password-2")),
            Some(&lena),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(
        error_of(&r).contains("current password is wrong"),
        "{}",
        r.json
    );
    let r = h
        .call(
            "PUT",
            "/api/auth/password",
            Some(change("lena-password-1", "short")),
            Some(&lena),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = h
        .call(
            "PUT",
            "/api/auth/password",
            Some(change("lena-password-1", "lena-password-1")),
            Some(&lena),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    let r = h
        .call(
            "PUT",
            "/api/auth/password",
            Some(change("lena-password-1", "lena-password-2")),
            Some(&lena),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT, "{}", r.json);
    let fresh = cookie_of(&r);
    assert_eq!(h.me(&fresh).await.status, StatusCode::OK);
    assert_eq!(h.me(&lena).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(h.me(&other).await.status, StatusCode::UNAUTHORIZED);
    assert!(
        h.login("lena", "lena-password-1", "192.0.2.1")
            .await
            .is_err()
    );
    assert!(
        h.login("lena", "lena-password-2", "192.0.2.1")
            .await
            .is_ok()
    );
    let audit = h.get("/api/audit?limit=50", Some(&admin)).await.json;
    assert!(
        audit
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["user"] == "lena" && e["after"]["password_changed"] == true),
        "{audit}"
    );

    let (_, token) = h
        .app
        .auth
        .create_token("ci", &crate::perms::admin_set(), &[])
        .unwrap();
    let r = h
        .bearer(
            "PUT",
            "/api/auth/password",
            Some(change("a", "bbbbbbbbbbbb")),
            &token,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn sso_users_see_their_groups_but_have_no_password() {
    let h = harness();
    let admin = h.admin().await;
    let idp = MockIdp::start("warrendns", CLIENT_SECRET).await;
    let zone = h.new_zone(&admin, "sso.example").await;
    h.as_admin(
        "POST",
        "/api/groups",
        Some(json!({ "name": "Team", "sso_groups": ["team-dns"], "zones": { zone.clone(): "edit" } })),
        &admin,
    )
    .await;
    assert_eq!(
        h.put_sso(sso_settings(&idp), &admin).await.status,
        StatusCode::OK
    );
    let c = h.sso_login(&idp, "tina", &["team-dns"]).await.unwrap();
    let r = h.get("/api/auth/account", Some(&c)).await;
    assert_eq!(r.json["via"], "oidc");
    assert_eq!(r.json["can_change_password"], false);
    assert_eq!(r.json["sso_groups"], json!(["team-dns"]));
    assert_eq!(r.json["groups"][0]["zones"][0]["level"], "edit");
    let r = h
        .call(
            "PUT",
            "/api/auth/password",
            Some(json!({ "current_password": "x", "new_password": "yyyyyyyyyyyy" })),
            Some(&c),
            "192.0.2.1",
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
}
