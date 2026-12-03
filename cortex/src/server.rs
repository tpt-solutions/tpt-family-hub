//! HTTP and WebSocket server for tpt-cortex, built directly on hyper and tokio-tungstenite.
//!
//! Routes:
//! - `GET /ws`               signalling and delayed-sync protocol (JSON text frames)
//! - `GET /api/presign`      presigned Wasabi URL for a room member (`room`, `device`, `method`, `key`)
//! - `GET /api/health`       liveness check
//! - anything else           the PWA static build, when a web directory is configured
//!
//! WebSocket protocol, JSON with an `op` field:
//!
//! Client -> server
//! - `{"op":"create","device":D}`                 -> `{"op":"created","code":C}`
//! - `{"op":"join","code":C,"device":D}`          -> `{"op":"joined","code":C,"peers":[...]}`, then queued mail
//! - `{"op":"signal","to":D2,"payload":P}`        -> `{"op":"sent"}` or `{"op":"queued"}`
//! - `{"op":"ack","ids":[...]}`                   -> `{"op":"acked","count":N}`
//!
//! Server -> client
//! - `{"op":"peer-joined","device":D}`
//! - `{"op":"signal","from":D,"payload":P,"id":N}` (`id` present for queued mail, to be acked)
//! - `{"op":"error","reason":R}`
//!
//! Payloads are opaque to the server. Device identity is not authenticated yet: the room
//! code gates admission, and the Noise XX handshake in the PWA verifies peers.

use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::header::{CONNECTION, CONTENT_TYPE, UPGRADE};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Message, Role, WebSocketConfig};
use tokio_tungstenite::WebSocketStream;

use crate::queue::Queue;
use crate::rooms::{self, Rooms, ROOM_TTL_SECS};
use crate::s3::{self, Method as S3Method, S3Config};

/// Largest client frame accepted. Signalling payloads are a few KB at most.
pub const MAX_FRAME_BYTES: usize = 256 * 1024;

/// Default presigned-URL lifetime.
pub const DEFAULT_EXPIRES_SECS: u64 = 900;

type Body = Full<Bytes>;

pub struct AppState {
    pub rooms: Mutex<Rooms>,
    pub queue: Mutex<Queue>,
    /// Live sockets, keyed by (room code, device id).
    sockets: Mutex<HashMap<(String, String), mpsc::UnboundedSender<String>>>,
    pub s3: Option<S3Config>,
    pub clock: fn() -> u64,
    pub random_u32: fn() -> u32,
    /// Web Push identity. None until TPT_VAPID_PRIVATE is configured; push routes then answer 503.
    pub vapid: Option<crate::push::Vapid>,
    /// Limit on the push subscribe and schedule routes, per client address.
    pub push_limit: Mutex<crate::push::RateLimiter>,
}

impl AppState {
    pub fn new(queue: Queue, s3: Option<S3Config>) -> Arc<Self> {
        // Rooms survive a restart: restore them from the database (ADR 0012, persistence added with ADR 0025).
        let mut rooms = Rooms::new();
        for (code, created, expires, members) in queue.load_rooms().unwrap_or_default() {
            rooms.restore(&code, created, expires, members);
        }
        Arc::new(AppState {
            rooms: Mutex::new(rooms),
            queue: Mutex::new(queue),
            sockets: Mutex::new(HashMap::new()),
            s3,
            clock: system_clock,
            random_u32: os_random_u32,
            vapid: None,
            push_limit: Mutex::new(crate::push::RateLimiter::new(PUSH_LIMIT_PER_MINUTE, 60)),
        })
    }

    /// As `new`, with Web Push enabled.
    pub fn with_vapid(queue: Queue, s3: Option<S3Config>, vapid: crate::push::Vapid) -> Arc<Self> {
        let mut state = Arc::try_unwrap(AppState::new(queue, s3)).ok().expect("fresh state has one owner");
        state.vapid = Some(vapid);
        Arc::new(state)
    }
}

/// Requests per minute, per client address, across the push subscribe and schedule routes.
pub const PUSH_LIMIT_PER_MINUTE: usize = 30;
/// Largest push request body accepted.
const PUSH_BODY_LIMIT: usize = 4096;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    // A poisoned lock means another task panicked mid-update. Keep serving rather than cascade.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn system_clock() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn os_random_u32() -> u32 {
    let mut b = [0u8; 4];
    // The OS RNG failing is unrecoverable for security purposes; do not fall back to weak randomness.
    getrandom::fill(&mut b).expect("OS random source unavailable");
    u32::from_le_bytes(b)
}

/// Accept connections forever. `web_dir` serves the PWA build when present.
pub async fn serve(listener: TcpListener, state: Arc<AppState>, web_dir: Option<String>) -> std::io::Result<()> {
    let web_dir = web_dir.map(Arc::new);
    loop {
        let (stream, addr) = match listener.accept().await {
            Ok(pair) => pair,
            Err(e) => {
                // Transient accept errors (for example, too many open files) should not stop the server.
                eprintln!("tpt-cortex: accept failed: {e}");
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
        };
        let state = state.clone();
        let web_dir = web_dir.clone();
        tokio::spawn(async move {
            let service = service_fn(move |req| handle(req, state.clone(), addr, web_dir.clone()));
            let result = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
            if let Err(e) = result {
                // Clients that disconnect mid-request produce these; they are not server faults.
                let _ = e;
            }
        });
    }
}

async fn handle(
    req: Request<Incoming>,
    state: Arc<AppState>,
    addr: SocketAddr,
    web_dir: Option<Arc<String>>,
) -> Result<Response<Body>, Infallible> {
    let path = req.uri().path().to_owned();
    if req.method() == Method::POST && (path == "/api/push/subscribe" || path == "/api/push/schedule") {
        return Ok(push_post(req, &state, addr.ip().to_string(), &path).await);
    }
    if req.method() != Method::GET {
        return Ok(text(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"));
    }
    let response = match path.as_str() {
        "/api/push/public-key" => match &state.vapid {
            Some(v) => json(StatusCode::OK, &json!({ "publicKey": v.public_b64 })),
            None => json(StatusCode::SERVICE_UNAVAILABLE, &json!({ "error": "push is not configured" })),
        },
        "/ws" => websocket(req, state, addr.ip().to_string()),
        "/api/health" => json(
            StatusCode::OK,
            &json!({ "ok": true, "service": "tpt-cortex", "version": env!("CARGO_PKG_VERSION") }),
        ),
        "/api/presign" => presign(&state, req.uri().query().unwrap_or(""), &addr.ip().to_string()),
        _ => match web_dir {
            Some(dir) => static_file(&dir, &path).await,
            None => text(StatusCode::NOT_FOUND, "not found"),
        },
    };
    Ok(response)
}

fn websocket(req: Request<Incoming>, state: Arc<AppState>, client: String) -> Response<Body> {
    let is_upgrade = req
        .headers()
        .get(UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    let key = req.headers().get("sec-websocket-key").map(|v| v.as_bytes().to_vec());
    let (true, Some(key)) = (is_upgrade, key) else {
        return text(StatusCode::BAD_REQUEST, "expected a WebSocket upgrade");
    };

    let accept = derive_accept_key(&key);
    let on_upgrade = hyper::upgrade::on(req);
    tokio::spawn(async move {
        let upgraded = match on_upgrade.await {
            Ok(u) => u,
            Err(e) => {
                eprintln!("tpt-cortex: upgrade failed: {e}");
                return;
            }
        };
        let config = WebSocketConfig::default().max_message_size(Some(MAX_FRAME_BYTES));
        let ws = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, Some(config)).await;
        session(ws, state, client).await;
    });

    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(UPGRADE, "websocket")
        .header(CONNECTION, "Upgrade")
        .header("sec-websocket-accept", accept)
        .body(Full::new(Bytes::new()))
        .expect("static response parts are valid")
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum ClientMsg {
    Create { device: String },
    Join { code: String, device: String },
    Signal { to: String, payload: String },
    Ack { ids: Vec<i64> },
}

/// What a session is bound to after create or join.
#[derive(Clone, PartialEq, Eq)]
struct Binding {
    code: String,
    device: String,
}

async fn session<S>(mut ws: WebSocketStream<S>, state: Arc<AppState>, client: String)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let mut bound: Option<Binding> = None;

    loop {
        tokio::select! {
            incoming = ws.next() => {
                let Some(Ok(msg)) = incoming else { break };
                let Message::Text(text) = msg else { continue };
                let replies = handle_text(&state, &client, &mut bound, &tx, text.as_str());
                let mut failed = false;
                for reply in replies {
                    if ws.send(Message::Text(reply.into())).await.is_err() {
                        failed = true;
                        break;
                    }
                }
                if failed {
                    break;
                }
            }
            Some(outgoing) = rx.recv() => {
                if ws.send(Message::Text(outgoing.into())).await.is_err() {
                    break;
                }
            }
        }
    }

    if let Some(b) = bound {
        let key = (b.code, b.device);
        let mut sockets = lock(&state.sockets);
        // Only remove our own entry; a reconnect may already have replaced it.
        if sockets.get(&key).is_some_and(|s| s.same_channel(&tx)) {
            sockets.remove(&key);
        }
    }
}

/// POST /api/push/subscribe and /api/push/schedule. Rate limited per client, body size capped.
async fn push_post(req: Request<Incoming>, state: &AppState, client: String, path: &str) -> Response<Body> {
    use http_body_util::{BodyExt, Limited};
    if state.vapid.is_none() {
        return json(StatusCode::SERVICE_UNAVAILABLE, &json!({ "error": "push is not configured" }));
    }
    let now = (state.clock)();
    let allowed = state.push_limit.lock().map(|mut l| l.allow(&client, now)).unwrap_or(false);
    if !allowed {
        return json(StatusCode::TOO_MANY_REQUESTS, &json!({ "error": "slow down" }));
    }
    let collected = Limited::new(req.into_body(), PUSH_BODY_LIMIT).collect().await;
    let bytes = match collected {
        Ok(c) => c.to_bytes(),
        Err(_) => return json(StatusCode::PAYLOAD_TOO_LARGE, &json!({ "error": "body too large" })),
    };
    let (status, body) = if path == "/api/push/subscribe" {
        crate::push::api_subscribe(&state.queue, &bytes, now)
    } else {
        crate::push::api_schedule(&state.queue, &bytes, now)
    };
    let code = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if status == 204 {
        return Response::builder().status(code).body(Body::new(Bytes::new())).expect("static response");
    }
    let value: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({ "error": "unknown" }));
    json(code, &value)
}

/// Process one client frame. Returns the direct replies for this session, in order.
fn handle_text(
    state: &AppState,
    client: &str,
    bound: &mut Option<Binding>,
    tx: &mpsc::UnboundedSender<String>,
    text: &str,
) -> Vec<String> {
    let msg: ClientMsg = match serde_json::from_str(text) {
        Ok(m) => m,
        Err(e) => return vec![error_reply(&format!("bad message: {e}"))],
    };
    let now = (state.clock)();
    match msg {
        ClientMsg::Create { device } => {
            let code = {
                let mut rooms = lock(&state.rooms);
                rooms.create(now, &device, state.random_u32)
            };
            if let Err(e) = lock(&state.queue).save_room(&code, now, now + ROOM_TTL_SECS) {
                eprintln!("tpt-cortex: could not save room: {e}");
            }
            let _ = lock(&state.queue).add_member(&code, &device);
            register(state, bound, tx, &code, &device);
            vec![json!({ "op": "created", "code": code }).to_string()]
        }
        ClientMsg::Join { code, device } => {
            let joined = {
                let mut rooms = lock(&state.rooms);
                rooms.join(&code, &device, client, now)
            };
            let peers = match joined {
                Ok(peers) => peers,
                Err(e) => return vec![error_reply(&e.to_string())],
            };
            let _ = lock(&state.queue).add_member(&code, &device);
            register(state, bound, tx, &code, &device);
            // Tell the existing members that someone new arrived.
            for peer in &peers {
                send_to(state, &code, peer, json!({ "op": "peer-joined", "device": device }).to_string());
            }
            let mut replies = vec![json!({ "op": "joined", "code": code, "peers": peers }).to_string()];
            // Deliver mail that arrived while this device was offline.
            let pending = lock(&state.queue).pending(&code, &device).unwrap_or_default();
            for p in pending {
                replies.push(
                    json!({ "op": "signal", "from": p.from, "payload": p.payload, "id": p.id }).to_string(),
                );
            }
            replies
        }
        ClientMsg::Signal { to, payload } => {
            let Some(b) = bound.as_ref() else {
                return vec![error_reply("join or create a room first")];
            };
            if !lock(&state.rooms).is_member(&b.code, &to, now) {
                return vec![error_reply("that device is not in this room")];
            }
            let frame = json!({ "op": "signal", "from": b.device, "payload": payload }).to_string();
            if send_to(state, &b.code, &to, frame) {
                vec![json!({ "op": "sent", "to": to }).to_string()]
            } else {
                match lock(&state.queue).enqueue(&b.code, &b.device, &to, &payload, now as i64) {
                    Ok(_) => vec![json!({ "op": "queued", "to": to }).to_string()],
                    Err(e) => vec![error_reply(&format!("could not queue message: {e}"))],
                }
            }
        }
        ClientMsg::Ack { ids } => {
            let Some(b) = bound.as_ref() else {
                return vec![error_reply("join or create a room first")];
            };
            match lock(&state.queue).ack(&b.code, &b.device, &ids) {
                Ok(count) => vec![json!({ "op": "acked", "count": count }).to_string()],
                Err(e) => vec![error_reply(&format!("ack failed: {e}"))],
            }
        }
    }
}

fn register(state: &AppState, bound: &mut Option<Binding>, tx: &mpsc::UnboundedSender<String>, code: &str, device: &str) {
    lock(&state.sockets).insert((code.to_owned(), device.to_owned()), tx.clone());
    *bound = Some(Binding {
        code: code.to_owned(),
        device: device.to_owned(),
    });
}

/// Send a frame to a connected device in a room. Returns false if that device is not connected.
fn send_to(state: &AppState, code: &str, device: &str, frame: String) -> bool {
    let sockets = lock(&state.sockets);
    match sockets.get(&(code.to_owned(), device.to_owned())) {
        Some(sender) => sender.send(frame).is_ok(),
        None => false,
    }
}

fn error_reply(reason: &str) -> String {
    json!({ "op": "error", "reason": reason }).to_string()
}

#[derive(Debug, PartialEq, Eq)]
pub struct PresignQuery {
    pub room: String,
    pub device: String,
    pub method: String,
    pub key: String,
    pub expires: Option<u64>,
    /// Unix seconds when the client made the proof.
    pub ts: u64,
    /// HMAC-SHA256 of the request, keyed by the room code (see rooms::presign_proof), as hex.
    pub proof: String,
}

/// Parse `a=1&b=2` into decoded pairs. Unknown and repeated keys are kept; the first wins on lookup.
fn parse_query(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_encoding::percent_decode_str(k).decode_utf8_lossy().into_owned();
        let value = percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned();
        map.entry(key).or_insert(value);
    }
    map
}

fn parse_presign_query(query: &str) -> Result<PresignQuery, String> {
    let map = parse_query(query);
    let need = |name: &str| map.get(name).cloned().ok_or_else(|| format!("missing parameter: {name}"));
    let expires = match map.get("expires") {
        Some(v) => Some(v.parse::<u64>().map_err(|_| "expires must be a number of seconds".to_string())?),
        None => None,
    };
    Ok(PresignQuery {
        room: need("room")?,
        device: need("device")?,
        method: need("method")?,
        key: need("key")?,
        expires,
        ts: need("ts")?.parse::<u64>().map_err(|_| "ts must be a number of seconds".to_string())?,
        proof: need("proof")?,
    })
}

fn presign(state: &AppState, query: &str, client: &str) -> Response<Body> {
    let q = match parse_presign_query(query) {
        Ok(q) => q,
        Err(e) => return json(StatusCode::BAD_REQUEST, &json!({ "error": e })),
    };
    let now = (state.clock)();
    let method = match q.method.to_ascii_uppercase().as_str() {
        "GET" => S3Method::Get,
        "PUT" => S3Method::Put,
        _ => return json(StatusCode::BAD_REQUEST, &json!({ "error": "method must be get or put" })),
    };
    if q.key.contains('\n') {
        return json(StatusCode::BAD_REQUEST, &json!({ "error": "key may not contain a newline" }));
    }
    {
        // The room code is the shared secret. Every failed check counts against the client, as joins do,
        // so the 6-digit code cannot be guessed through this route either.
        let mut rooms = lock(&state.rooms);
        if rooms.check_attempt(client, now).is_err() {
            return json(StatusCode::TOO_MANY_REQUESTS, &json!({ "error": "too many failed attempts; try again later" }));
        }
        let fresh = now.abs_diff(q.ts) <= rooms::PRESIGN_SKEW_SECS;
        let lower = q.method.to_ascii_lowercase();
        let proof_ok = fresh && rooms::verify_presign_proof(&q.room, &q.device, &lower, &q.key, q.ts, &q.proof);
        if !proof_ok || !rooms.is_member(&q.room, &q.device, now) {
            rooms.note_failure(client, now);
            let hint = if fresh { "not a room member, or the proof is wrong" } else { "the request time is too far from the server's clock" };
            return json(StatusCode::FORBIDDEN, &json!({ "error": hint }));
        }
    }
    let Some(cfg) = state.s3.as_ref() else {
        return json(StatusCode::SERVICE_UNAVAILABLE, &json!({ "error": "cloud storage is not configured" }));
    };
    let expires = q.expires.unwrap_or(DEFAULT_EXPIRES_SECS);
    match s3::presign(cfg, method, &q.key, &s3::amz_date(now as i64), expires) {
        Ok(url) => json(StatusCode::OK, &json!({ "url": url, "expires": expires })),
        Err(e) => json(StatusCode::BAD_REQUEST, &json!({ "error": e.to_string() })),
    }
}

/// Serve a file from `dir`. Paths are decoded, and any `..`, root, or prefix component is refused.
async fn static_file(dir: &str, request_path: &str) -> Response<Body> {
    let decoded = percent_encoding::percent_decode_str(request_path).decode_utf8_lossy().into_owned();
    let Some(mut rel) = safe_relative_path(&decoded) else {
        return text(StatusCode::NOT_FOUND, "not found");
    };
    if decoded.ends_with('/') || rel.as_os_str().is_empty() {
        rel.push("index.html");
    }
    let full: PathBuf = Path::new(dir).join(&rel);
    match tokio::fs::read(&full).await {
        Ok(bytes) => {
            let ct = content_type(&full);
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, ct)
                .body(Full::new(Bytes::from(bytes)))
                .expect("static response parts are valid")
        }
        Err(_) => text(StatusCode::NOT_FOUND, "not found"),
    }
}

/// Turn `/a/b.js` into `a/b.js`, refusing anything that could escape the directory.
fn safe_relative_path(request_path: &str) -> Option<PathBuf> {
    let trimmed = request_path.trim_start_matches('/');
    let mut out = PathBuf::new();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(part) => {
                if part.to_string_lossy().contains('\\') {
                    return None;
                }
                out.push(part);
            }
            Component::CurDir => {}
            // ParentDir, RootDir, and Prefix (drive letters) are never allowed.
            _ => return None,
        }
    }
    Some(out)
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn json(status: StatusCode, value: &Value) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(value.to_string())))
        .expect("static response parts are valid")
}

fn text(status: StatusCode, body: &'static str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Full::new(Bytes::from_static(body.as_bytes())))
        .expect("static response parts are valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_parsing_decodes_values() {
        let q = parse_presign_query(
            "room=123456&device=mum%2Fphone&method=put&key=photos%2F2026%20trip.webp&expires=60&ts=1000&proof=ab",
        )
        .unwrap();
        assert_eq!(q.device, "mum/phone");
        assert_eq!(q.key, "photos/2026 trip.webp");
        assert_eq!(q.expires, Some(60));
    }

    #[test]
    fn query_parsing_reports_missing_and_bad_values() {
        assert!(parse_presign_query("room=1&device=2&method=get").unwrap_err().contains("key"));
        assert!(parse_presign_query("room=1&device=2&method=get&key=k&expires=soon").is_err());
    }

    #[test]
    fn safe_paths_stay_inside_the_directory() {
        assert_eq!(safe_relative_path("/sw.js"), Some(PathBuf::from("sw.js")));
        assert_eq!(safe_relative_path("/assets/a.js"), Some(PathBuf::from("assets").join("a.js")));
        assert_eq!(safe_relative_path("/"), Some(PathBuf::new()));
        assert_eq!(safe_relative_path("/../secret"), None);
        assert_eq!(safe_relative_path("/a/../../secret"), None);
        assert_eq!(safe_relative_path("/a\\..\\secret"), None);
    }

    #[test]
    fn content_types_cover_the_app_assets() {
        assert_eq!(content_type(Path::new("sw.js")), "text/javascript; charset=utf-8");
        assert_eq!(content_type(Path::new("app.wasm")), "application/wasm");
        assert_eq!(content_type(Path::new("manifest.webmanifest")), "application/manifest+json");
        assert_eq!(content_type(Path::new("x.bin")), "application/octet-stream");
    }

    const NOW: u64 = 1_000_000;

    fn test_state() -> Arc<AppState> {
        let mut st = Arc::try_unwrap(AppState::new(Queue::open_in_memory().unwrap(), Some(aws_config())))
            .ok()
            .expect("fresh state has one owner");
        st.clock = || NOW;
        Arc::new(st)
    }

    fn aws_config() -> S3Config {
        S3Config {
            access_key: "AKIAIOSFODNN7EXAMPLE".into(),
            secret_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into(),
            region: "us-east-1".into(),
            bucket: "examplebucket".into(),
            endpoint_host: "s3.amazonaws.com".into(),
        }
    }

    /// A room with `dev-a` in it. Returns the room code.
    fn room_with_member(state: &AppState) -> String {
        state.rooms.lock().unwrap().create(NOW, "dev-a", || 7)
    }

    fn query(room: &str, device: &str, method: &str, key: &str, ts: u64, proof: &str) -> String {
        format!("room={room}&device={device}&method={method}&key={key}&ts={ts}&proof={proof}")
    }

    #[test]
    fn presign_needs_a_proof_made_with_the_room_code() {
        let state = test_state();
        let code = room_with_member(&state);
        let good = rooms::presign_proof(&code, "dev-a", "put", "photos/x.webp", NOW);
        let ok = presign(&state, &query(&code, "dev-a", "PUT", "photos/x.webp", NOW, &good), "1.1.1.1");
        assert_eq!(ok.status(), StatusCode::OK);

        // The device id alone is not enough: a proof made with a guessed code is refused.
        let guessed = rooms::presign_proof("000000", "dev-a", "put", "photos/x.webp", NOW);
        let bad = presign(&state, &query(&code, "dev-a", "put", "photos/x.webp", NOW, &guessed), "2.2.2.2");
        assert_eq!(bad.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn presign_refuses_a_stale_proof_and_a_non_member() {
        let state = test_state();
        let code = room_with_member(&state);
        let old = NOW - rooms::PRESIGN_SKEW_SECS - 1;
        let proof_old = rooms::presign_proof(&code, "dev-a", "get", "photos/x.webp", old);
        let stale = presign(&state, &query(&code, "dev-a", "get", "photos/x.webp", old, &proof_old), "3.3.3.3");
        assert_eq!(stale.status(), StatusCode::FORBIDDEN);

        let proof_b = rooms::presign_proof(&code, "dev-b", "get", "photos/x.webp", NOW);
        let outsider = presign(&state, &query(&code, "dev-b", "get", "photos/x.webp", NOW, &proof_b), "4.4.4.4");
        assert_eq!(outsider.status(), StatusCode::FORBIDDEN, "dev-b never joined");
    }

    #[test]
    fn failed_presigns_are_rate_limited_per_client() {
        let state = test_state();
        let code = room_with_member(&state);
        for _ in 0..rooms::MAX_FAILED_ATTEMPTS {
            let wrong = rooms::presign_proof("000000", "dev-a", "put", "k", NOW);
            let r = presign(&state, &query(&code, "dev-a", "put", "k", NOW, &wrong), "5.5.5.5");
            assert_eq!(r.status(), StatusCode::FORBIDDEN);
        }
        // Even a correct proof from the same client is refused now.
        let good = rooms::presign_proof(&code, "dev-a", "put", "k", NOW);
        let limited = presign(&state, &query(&code, "dev-a", "put", "k", NOW, &good), "5.5.5.5");
        assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
        // Another client is not affected.
        let other = presign(&state, &query(&code, "dev-a", "put", "k", NOW, &good), "6.6.6.6");
        assert_eq!(other.status(), StatusCode::OK);
    }

    #[test]
    fn a_key_with_a_newline_is_refused() {
        let state = test_state();
        let code = room_with_member(&state);
        let proof = rooms::presign_proof(&code, "dev-a", "put", "a
b", NOW);
        let r = presign(&state, &query(&code, "dev-a", "put", "a%0Ab", NOW, &proof), "7.7.7.7");
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    }
}
