use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Form, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine as _;
use chrono::{Duration, Utc};
use openidconnect::core::{
    CoreEdDsaPrivateSigningKey, CoreGenderClaim, CoreJweContentEncryptionAlgorithm,
    CoreJwsSigningAlgorithm,
};
use openidconnect::{
    AdditionalClaims, Audience, EndUserUsername, IdToken, IdTokenClaims, IssuerUrl, Nonce,
    PrivateSigningKey, StandardClaims, SubjectIdentifier,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Groups {
    groups: Vec<String>,
}
impl AdditionalClaims for Groups {}

struct Grant {
    nonce: String,
    user: String,
    groups: Vec<String>,
}

struct Idp {
    issuer: String,
    client_id: String,
    client_secret: String,
    key: CoreEdDsaPrivateSigningKey,
    grants: Mutex<HashMap<String, Grant>>,
}

pub struct MockIdp {
    pub issuer: String,
    inner: Arc<Idp>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for MockIdp {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl MockIdp {
    pub async fn start(client_id: &str, client_secret: &str) -> MockIdp {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("http://{}", listener.local_addr().unwrap());
        let pem = rcgen::KeyPair::generate_for(&rcgen::PKCS_ED25519)
            .unwrap()
            .serialize_pem();
        let inner = Arc::new(Idp {
            issuer: issuer.clone(),
            client_id: client_id.into(),
            client_secret: client_secret.into(),
            key: CoreEdDsaPrivateSigningKey::from_ed25519_pem(&pem, None).unwrap(),
            grants: Mutex::new(HashMap::new()),
        });
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/jwks", get(jwks))
            .route("/token", post(token))
            .with_state(inner.clone());
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        MockIdp {
            issuer,
            inner,
            task,
        }
    }

    pub fn authorize(&self, auth_url: &str, user: &str, groups: &[&str]) -> (String, String) {
        let url = url::Url::parse(auth_url).unwrap();
        assert!(auth_url.starts_with(&format!("{}/authorize", self.issuer)));
        let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(q["client_id"], self.inner.client_id);
        assert!(q.contains_key("code_challenge"), "PKCE");
        let code = format!("code-{}", rand::random::<u64>());
        self.inner.grants.lock().insert(
            code.clone(),
            Grant {
                nonce: q["nonce"].clone(),
                user: user.into(),
                groups: groups.iter().map(|g| g.to_string()).collect(),
            },
        );
        (code, q["state"].clone())
    }
}

async fn discovery(State(idp): State<Arc<Idp>>) -> Json<serde_json::Value> {
    let i = &idp.issuer;
    Json(json!({
        "issuer": i,
        "authorization_endpoint": format!("{i}/authorize"),
        "token_endpoint": format!("{i}/token"),
        "jwks_uri": format!("{i}/jwks"),
        "response_types_supported": ["code"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["EdDSA"],
    }))
}

async fn jwks(State(idp): State<Arc<Idp>>) -> Json<serde_json::Value> {
    Json(json!({ "keys": [idp.key.as_verification_key()] }))
}

async fn token(
    State(idp): State<Arc<Idp>>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> axum::response::Response {
    let expected = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD
            .encode(format!("{}:{}", idp.client_id, idp.client_secret))
    );
    if headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        != Some(&expected)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "invalid_client" })),
        )
            .into_response();
    }
    let Some(grant) = form.get("code").and_then(|c| idp.grants.lock().remove(c)) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_grant" })),
        )
            .into_response();
    };
    let claims = IdTokenClaims::new(
        IssuerUrl::new(idp.issuer.clone()).unwrap(),
        vec![Audience::new(idp.client_id.clone())],
        Utc::now() + Duration::hours(1),
        Utc::now(),
        StandardClaims::new(SubjectIdentifier::new(format!("sub-{}", grant.user)))
            .set_preferred_username(Some(EndUserUsername::new(grant.user))),
        Groups {
            groups: grant.groups,
        },
    )
    .set_nonce(Some(Nonce::new(grant.nonce)));
    let id_token = IdToken::<
        Groups,
        CoreGenderClaim,
        CoreJweContentEncryptionAlgorithm,
        CoreJwsSigningAlgorithm,
    >::new(claims, &idp.key, CoreJwsSigningAlgorithm::EdDsa, None, None)
    .unwrap();
    Json(json!({
        "access_token": "access",
        "token_type": "bearer",
        "expires_in": 3600,
        "id_token": id_token.to_string(),
    }))
    .into_response()
}
