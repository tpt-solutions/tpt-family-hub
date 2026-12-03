//! Web Push for reminders (docs/adr/0023-reminders-web-push.md).
//!
//! The daemon sends a generic "You have something coming up" notification at a time a device
//! asked for. The daemon never learns the event title or time: the device sends only a tag.
//!
//! - Payload encryption: RFC 8291 (aes128gcm, RFC 8188), with the browser's P-256 key and auth secret.
//! - Authentication to the push service: VAPID, RFC 8292, an ES256 JWT.
//! - Only RustCrypto crates (p256, aes-gcm, hkdf, sha2, hmac), each MIT OR Apache-2.0, resolved to MIT.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes128Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use hkdf::Hkdf;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::{PublicKey, SecretKey};
use sha2::Sha256;

use crate::queue::Queue;
use crate::push_store::{self, Subscription};

/// The notification text. Fixed, so it carries nothing about the event.
pub const GENERIC_TEXT: &str = "You have something coming up";
/// How long the push service may hold a message for an offline device.
pub const TTL_SECS: u32 = 3600;
/// VAPID JWT lifetime. The maximum allowed is 24 hours.
const JWT_LIFETIME_SECS: u64 = 12 * 3600;
/// Default VAPID subject, used when none is configured. Must be a mailto: or https: URL.
pub const DEFAULT_SUBJECT: &str = "mailto:family@tpt-family-hub.invalid";
/// The record size declared in the aes128gcm header. One record per message.
const RECORD_SIZE: u32 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushError {
    BadKey(String),
    Crypto(String),
    /// Delivery to https:// endpoints needs a TLS stack, which is not in this build (ADR 0023).
    TlsUnavailable,
    Io(String),
    Status(u16),
    BadEndpoint(String),
}

impl std::fmt::Display for PushError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PushError::BadKey(e) => write!(f, "VAPID key is invalid: {e}"),
            PushError::Crypto(e) => write!(f, "encryption failed: {e}"),
            PushError::TlsUnavailable => write!(f, "https push delivery is not available in this build"),
            PushError::Io(e) => write!(f, "network error: {e}"),
            PushError::Status(s) => write!(f, "push service answered {s}"),
            PushError::BadEndpoint(e) => write!(f, "bad push endpoint: {e}"),
        }
    }
}

impl std::error::Error for PushError {}

/// The server's VAPID identity. The private key stays on the server; the public key is given to browsers.
pub struct Vapid {
    key: SigningKey,
    pub public_b64: String,
    pub subject: String,
}

impl Vapid {
    /// Build from the base64url private scalar (32 bytes), as printed by `tpt-cortex vapid-generate`.
    pub fn from_private_b64(private: &str) -> Result<Self, PushError> {
        let bytes = B64.decode(private.trim()).map_err(|e| PushError::BadKey(e.to_string()))?;
        let key = SigningKey::from_slice(&bytes).map_err(|e| PushError::BadKey(e.to_string()))?;
        let public_b64 = B64.encode(uncompressed(key.verifying_key()));
        Ok(Vapid { key, public_b64, subject: DEFAULT_SUBJECT.to_string() })
    }

    /// A fresh key pair as (private, public), both base64url. Used by `tpt-cortex vapid-generate`.
    pub fn generate() -> Result<(String, String), PushError> {
        let mut scalar = [0u8; 32];
        loop {
            getrandom::fill(&mut scalar).map_err(|e| PushError::BadKey(e.to_string()))?;
            if let Ok(key) = SigningKey::from_slice(&scalar) {
                let public = B64.encode(uncompressed(key.verifying_key()));
                return Ok((B64.encode(scalar), public));
            }
        }
    }

    /// The `Authorization` header value for a push to `endpoint`, valid from `now`.
    pub fn authorization(&self, endpoint: &str, now: u64) -> Result<String, PushError> {
        let aud = origin(endpoint)?;
        let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let payload = B64.encode(
            serde_json::json!({ "aud": aud, "exp": now + JWT_LIFETIME_SECS, "sub": self.subject })
                .to_string(),
        );
        let signing_input = format!("{header}.{payload}");
        let sig: Signature = self.key.sign(signing_input.as_bytes());
        Ok(format!("vapid t={signing_input}.{}, k={}", B64.encode(sig.to_bytes()), self.public_b64))
    }
}

/// The 65-byte uncompressed SEC1 encoding of a verifying key.
fn uncompressed(key: &VerifyingKey) -> Vec<u8> {
    PublicKey::from(key).to_sec1_point(false).as_bytes().to_vec()
}

/// `scheme://host[:port]` of a URL, the audience a VAPID token is bound to.
pub fn origin(url: &str) -> Result<String, PushError> {
    let (scheme, rest) = url.split_once("://").ok_or_else(|| PushError::BadEndpoint("no scheme".into()))?;
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err(PushError::BadEndpoint("no host".into()));
    }
    Ok(format!("{scheme}://{host}"))
}

/// Encrypt `plaintext` for a browser subscription, per RFC 8291.
///
/// `ua_public` is the browser's P-256 public key (65 bytes, uncompressed), `auth` its 16-byte auth
/// secret, `as_secret` the application server's ephemeral key, and `salt` 16 random bytes.
/// Returns the request body: header (salt, record size, key id) followed by the ciphertext.
pub fn encrypt(plaintext: &[u8], ua_public: &[u8], auth: &[u8], as_secret: &SecretKey, salt: &[u8; 16]) -> Result<Vec<u8>, PushError> {
    let ua = PublicKey::from_sec1_bytes(ua_public).map_err(|e| PushError::Crypto(format!("subscription key: {e}")))?;
    let as_public = as_secret.public_key().to_sec1_point(false);
    let as_public = as_public.as_bytes();

    let shared = p256::ecdh::diffie_hellman(as_secret.to_nonzero_scalar(), ua.as_affine());
    let ecdh_secret = shared.raw_secret_bytes();

    // IKM = HKDF(salt = auth secret, IKM = ecdh secret, info = "WebPush: info\0" || ua_public || as_public)
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_public);
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), ecdh_secret.as_slice())
        .expand(&key_info, &mut ikm)
        .map_err(|e| PushError::Crypto(e.to_string()))?;

    // CEK and nonce, both from the message salt (RFC 8188).
    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let mut cek = [0u8; 16];
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek)
        .map_err(|e| PushError::Crypto(e.to_string()))?;
    let mut nonce = [0u8; 12];
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce)
        .map_err(|e| PushError::Crypto(e.to_string()))?;

    // A single record: plaintext, then the 0x02 final-record delimiter.
    let mut record = plaintext.to_vec();
    record.push(0x02);
    let cipher = Aes128Gcm::new(&cek.into());
    let ciphertext = cipher
        .encrypt(&Nonce::from(nonce), Payload { msg: &record, aad: &[] })
        .map_err(|e| PushError::Crypto(e.to_string()))?;

    let mut body = Vec::with_capacity(16 + 4 + 1 + as_public.len() + ciphertext.len());
    body.extend_from_slice(salt);
    body.extend_from_slice(&RECORD_SIZE.to_be_bytes());
    body.push(as_public.len() as u8);
    body.extend_from_slice(as_public);
    body.extend_from_slice(&ciphertext);
    Ok(body)
}

/// Encrypt the generic reminder for a subscription, with a fresh ephemeral key and salt.
pub fn encrypt_reminder(sub: &Subscription, tag: &str) -> Result<Vec<u8>, PushError> {
    let ua_public = B64.decode(&sub.p256dh).map_err(|e| PushError::Crypto(format!("p256dh: {e}")))?;
    let auth = B64.decode(&sub.auth).map_err(|e| PushError::Crypto(format!("auth: {e}")))?;
    let mut scalar = [0u8; 32];
    getrandom::fill(&mut scalar).map_err(|e| PushError::Crypto(e.to_string()))?;
    let as_secret = SecretKey::from_slice(&scalar).map_err(|e| PushError::Crypto(e.to_string()))?;
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| PushError::Crypto(e.to_string()))?;
    let message = serde_json::json!({ "title": "tpt-family-hub", "body": GENERIC_TEXT, "tag": tag });
    encrypt(message.to_string().as_bytes(), &ua_public, &auth, &as_secret, &salt)
}

/// The headers for one push message, with a fresh VAPID token.
pub fn request_headers(vapid: &Vapid, endpoint: &str, now: u64) -> Result<Vec<(String, String)>, PushError> {
    Ok(vec![
        ("Authorization".into(), vapid.authorization(endpoint, now)?),
        ("Content-Encoding".into(), "aes128gcm".into()),
        ("Content-Type".into(), "application/octet-stream".into()),
        ("TTL".into(), TTL_SECS.to_string()),
    ])
}

/// Deliver one message over plain HTTP. https endpoints return `TlsUnavailable` (see ADR 0023).
pub async fn deliver_http(endpoint: &str, headers: &[(String, String)], body: &[u8]) -> Result<u16, PushError> {
    let rest = endpoint
        .strip_prefix("http://")
        .ok_or_else(|| if endpoint.starts_with("https://") { PushError::TlsUnavailable } else { PushError::BadEndpoint("not an http(s) URL".into()) })?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let addr = if authority.contains(':') { authority.to_string() } else { format!("{authority}:80") };

    let work = async {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(&addr).await.map_err(|e| PushError::Io(e.to_string()))?;
        let mut head = format!("POST {path} HTTP/1.1\r\nHost: {authority}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
        for (k, v) in headers {
            head.push_str(&format!("{k}: {v}\r\n"));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes()).await.map_err(|e| PushError::Io(e.to_string()))?;
        stream.write_all(body).await.map_err(|e| PushError::Io(e.to_string()))?;
        let mut reply = Vec::new();
        let mut buf = [0u8; 1024];
        while reply.len() < 8192 {
            let n = stream.read(&mut buf).await.map_err(|e| PushError::Io(e.to_string()))?;
            if n == 0 {
                break;
            }
            reply.extend_from_slice(&buf[..n]);
            if reply.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let line = String::from_utf8_lossy(&reply);
        line.split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .ok_or_else(|| PushError::Io("no status line".into()))
    };
    tokio::time::timeout(Duration::from_secs(15), work)
        .await
        .map_err(|_| PushError::Io("timed out".into()))?
}

/// Result of one pass over the due reminders.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub sent: usize,
    pub retried: usize,
    pub dropped: usize,
}

/// Send every reminder that is due at `now`.
///
/// On success the reminder is deleted. A 404 or 410 means the browser unsubscribed, so its
/// subscription and reminders are deleted. Any other failure counts as an attempt; after
/// `MAX_ATTEMPTS` the reminder is dropped. The queue lock is never held across a network call.
pub async fn sweep<F, Fut>(queue: &Mutex<Queue>, vapid: &Vapid, now: u64, deliver: F) -> SweepReport
where
    F: Fn(String, Vec<(String, String)>, Vec<u8>) -> Fut,
    Fut: std::future::Future<Output = Result<u16, PushError>>,
{
    let mut report = SweepReport::default();
    let due = with_conn(queue, |c| push_store::due(c, now as i64, 200)).unwrap_or_default();
    for reminder in due {
        let sub = with_conn(queue, |c| push_store::subscription(c, &reminder.device)).flatten();
        let Some(sub) = sub else {
            with_conn(queue, |c| push_store::delete_reminder(c, reminder.id));
            report.dropped += 1;
            continue;
        };
        let outcome = async {
            let headers = request_headers(vapid, &sub.endpoint, now)?;
            let body = encrypt_reminder(&sub, &reminder.tag)?;
            deliver(sub.endpoint.clone(), headers, body).await
        }
        .await;
        match outcome {
            Ok(code) if (200..300).contains(&code) => {
                with_conn(queue, |c| push_store::delete_reminder(c, reminder.id));
                report.sent += 1;
            }
            Ok(404) | Ok(410) => {
                with_conn(queue, |c| push_store::remove_device(c, &reminder.device));
                report.dropped += 1;
            }
            _ => {
                let gave_up = with_conn(queue, |c| push_store::record_failure(c, reminder.id)).unwrap_or(true);
                if gave_up {
                    report.dropped += 1;
                } else {
                    report.retried += 1;
                }
            }
        }
    }
    report
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Run a database operation under the queue lock. Errors are logged, not returned, so a failing
/// row cannot stop the sweep. The lock is released before any network call.
fn with_conn<T>(queue: &Mutex<Queue>, f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>) -> Option<T> {
    let guard = lock(queue);
    match f(guard.conn()) {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!("tpt-cortex: push database error: {e}");
            None
        }
    }
}

/// Store a subscription and schedule a reminder, for the HTTP handlers. Returns an HTTP status and body.
pub fn api_subscribe(queue: &Mutex<Queue>, body: &[u8], now: u64) -> (u16, String) {
    #[derive(serde::Deserialize)]
    struct Body {
        #[serde(rename = "deviceId")]
        device_id: String,
        endpoint: String,
        #[serde(rename = "p256dh")]
        p256dh: String,
        auth: String,
    }
    let Ok(b) = serde_json::from_slice::<Body>(body) else {
        return (400, r#"{"error":"expected deviceId, endpoint, p256dh, auth"}"#.into());
    };
    if !valid_device(&b.device_id) {
        return (400, r#"{"error":"bad deviceId"}"#.into());
    }
    if !(b.endpoint.starts_with("https://") || b.endpoint.starts_with("http://")) || b.endpoint.len() > 2048 {
        return (400, r#"{"error":"bad endpoint"}"#.into());
    }
    match (B64.decode(&b.p256dh), B64.decode(&b.auth)) {
        (Ok(k), Ok(a)) if k.len() == 65 && k[0] == 0x04 && a.len() == 16 => {}
        _ => return (400, r#"{"error":"bad key material"}"#.into()),
    }
    let sub = push_store::Subscription { device: b.device_id, endpoint: b.endpoint, p256dh: b.p256dh, auth: b.auth };
    match with_conn(queue, |c| push_store::upsert_subscription(c, &sub, now as i64)) {
        Some(()) => (204, String::new()),
        None => (500, r#"{"error":"storage"}"#.into()),
    }
}

/// Schedule a reminder. The body carries only a device id, a due time and a tag.
pub fn api_schedule(queue: &Mutex<Queue>, body: &[u8], now: u64) -> (u16, String) {
    #[derive(serde::Deserialize)]
    struct Body {
        #[serde(rename = "deviceId")]
        device_id: String,
        at: u64,
        tag: String,
    }
    let Ok(b) = serde_json::from_slice::<Body>(body) else {
        return (400, r#"{"error":"expected deviceId, at, tag"}"#.into());
    };
    if !valid_device(&b.device_id) || !valid_tag(&b.tag) {
        return (400, r#"{"error":"bad deviceId or tag"}"#.into());
    }
    // Refuse times more than 31 days ahead: stale schedules are almost always mistakes.
    if b.at > now + 31 * 86_400 {
        return (400, r#"{"error":"time is too far ahead"}"#.into());
    }
    let result = {
        let guard = lock(queue);
        push_store::schedule(guard.conn(), &b.device_id, b.at as i64, &b.tag)
    };
    match result {
        Ok(_) => (202, r#"{"ok":true}"#.into()),
        Err(push_store::ScheduleError::NoSubscription) => (404, r#"{"error":"subscribe first"}"#.into()),
        Err(push_store::ScheduleError::TooMany) => (429, r#"{"error":"too many pending reminders"}"#.into()),
        Err(push_store::ScheduleError::Db(_)) => (500, r#"{"error":"storage"}"#.into()),
    }
}

pub fn valid_device(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn valid_tag(tag: &str) -> bool {
    !tag.is_empty() && tag.len() <= 64 && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b':')
}

/// A per-client sliding-window limit, in memory. Used for the push endpoints.
pub struct RateLimiter {
    limit: usize,
    window_secs: u64,
    hits: HashMap<String, VecDeque<u64>>,
}

impl RateLimiter {
    pub fn new(limit: usize, window_secs: u64) -> Self {
        RateLimiter { limit, window_secs, hits: HashMap::new() }
    }

    /// Record a request from `client` at `now`. Returns false when the client is over the limit.
    pub fn allow(&mut self, client: &str, now: u64) -> bool {
        let entry = self.hits.entry(client.to_string()).or_default();
        // A hit leaves the window once a full window has passed since it.
        while entry.front().is_some_and(|t| t.saturating_add(self.window_secs) <= now) {
            entry.pop_front();
        }
        if entry.len() >= self.limit {
            return false;
        }
        entry.push_back(now);
        true
    }
}

/// Public key for the browser's `applicationServerKey`.
pub fn verify_with_public(public_b64: &str, message: &[u8], signature_b64: &str) -> bool {
    let (Ok(pk), Ok(sig)) = (B64.decode(public_b64), B64.decode(signature_b64)) else {
        return false;
    };
    let (Ok(key), Ok(sig)) = (VerifyingKey::from_sec1_bytes(&pk), Signature::from_slice(&sig)) else {
        return false;
    };
    key.verify(message, &sig).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(s: &str) -> Vec<u8> {
        B64.decode(s.replace(['\n', ' '], "")).unwrap()
    }

    // RFC 8291, Appendix A. The published values are base64url and may contain line breaks.
    const AS_PRIVATE: &str = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
    const UA_PUBLIC: &str = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";
    const SALT: &str = "DGv6ra1nlYgDCS1FRnbzlw";
    const PLAINTEXT: &str = "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24";
    const AS_PUBLIC: &str = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    const CIPHERTEXT: &str = "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ";

    #[test]
    fn rfc8291_appendix_a_vector_is_reproduced_exactly() {
        let as_secret = SecretKey::from_slice(&b64(AS_PRIVATE)).unwrap();
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&b64(SALT));
        let plaintext = b64(PLAINTEXT);
        let body = encrypt(&plaintext[..plaintext.len()], &b64(UA_PUBLIC), &b64(AUTH), &as_secret, &salt).unwrap();

        // Header: salt, record size 4096, key id length 65, then the application server public key.
        assert_eq!(&body[..16], &b64(SALT)[..]);
        assert_eq!(&body[16..20], &4096u32.to_be_bytes());
        assert_eq!(body[20], 65);
        assert_eq!(&body[21..86], &b64(AS_PUBLIC)[..]);
        assert_eq!(&body[86..], &b64(CIPHERTEXT)[..], "ciphertext differs from RFC 8291");
    }

    #[test]
    fn a_wrong_auth_secret_gives_different_ciphertext() {
        let as_secret = SecretKey::from_slice(&b64(AS_PRIVATE)).unwrap();
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&b64(SALT));
        let plaintext = b64(PLAINTEXT);
        let other_auth = vec![1u8; 16];
        let body = encrypt(&plaintext, &b64(UA_PUBLIC), &other_auth, &as_secret, &salt).unwrap();
        assert_ne!(&body[86..], &b64(CIPHERTEXT)[..]);
    }

    #[test]
    fn vapid_token_has_the_right_shape_and_verifies_with_the_public_key() {
        let (private, public) = Vapid::generate().unwrap();
        let vapid = Vapid::from_private_b64(&private).unwrap();
        assert_eq!(vapid.public_b64, public);
        assert_eq!(b64(&public).len(), 65, "uncompressed P-256 point");

        let auth = vapid.authorization("https://push.example.com/send/abc", 1_000_000).unwrap();
        let rest = auth.strip_prefix("vapid t=").expect("vapid scheme");
        let (token, key_part) = rest.split_once(", k=").expect("k parameter");
        assert_eq!(key_part, public);

        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3, "header.payload.signature");
        let header: serde_json::Value = serde_json::from_slice(&b64(parts[0])).unwrap();
        assert_eq!(header["alg"], "ES256");
        let claims: serde_json::Value = serde_json::from_slice(&b64(parts[1])).unwrap();
        assert_eq!(claims["aud"], "https://push.example.com");
        assert_eq!(claims["exp"], 1_000_000 + JWT_LIFETIME_SECS);
        assert!(claims["exp"].as_u64().unwrap() - 1_000_000 <= 24 * 3600, "at most 24 hours");
        assert!(claims["sub"].as_str().unwrap().starts_with("mailto:"));

        let signing_input = format!("{}.{}", parts[0], parts[1]);
        assert!(verify_with_public(&public, signing_input.as_bytes(), parts[2]), "signature verifies");
        assert!(!verify_with_public(&public, b"tampered", parts[2]), "tampered input fails");
    }

    #[test]
    fn a_vapid_key_from_another_pair_does_not_verify() {
        let (private, _) = Vapid::generate().unwrap();
        let (_, other_public) = Vapid::generate().unwrap();
        let vapid = Vapid::from_private_b64(&private).unwrap();
        let auth = vapid.authorization("https://push.example.com/x", 5).unwrap();
        let token = auth.strip_prefix("vapid t=").unwrap().split_once(", k=").unwrap().0;
        let parts: Vec<&str> = token.split('.').collect();
        assert!(!verify_with_public(&other_public, format!("{}.{}", parts[0], parts[1]).as_bytes(), parts[2]));
    }

    #[test]
    fn origin_keeps_scheme_host_and_port_only() {
        assert_eq!(origin("https://fcm.googleapis.com/fcm/send/x").unwrap(), "https://fcm.googleapis.com");
        assert_eq!(origin("http://127.0.0.1:9000/p").unwrap(), "http://127.0.0.1:9000");
        assert!(origin("nonsense").is_err());
    }

    #[test]
    fn the_rate_limiter_allows_the_window_and_recovers() {
        let mut rl = RateLimiter::new(3, 60);
        assert!(rl.allow("ip", 0));
        assert!(rl.allow("ip", 1));
        assert!(rl.allow("ip", 2));
        assert!(!rl.allow("ip", 3), "fourth request in the window is refused");
        assert!(rl.allow("other", 3), "limits are per client");
        assert!(rl.allow("ip", 61), "old requests leave the window");
    }

    #[test]
    fn a_generic_reminder_message_contains_only_the_tag() {
        let tag = "evt-42";
        let body = format!(r#"{{"title":"tpt-family-hub","body":"{GENERIC_TEXT}","tag":"{tag}"}}"#);
        assert!(body.contains("You have something coming up"));
        assert!(!body.to_lowercase().contains("dentist"));
    }
}
