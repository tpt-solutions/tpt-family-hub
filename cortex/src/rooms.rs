//! Room codes: create, join, expiry, and rate limiting on join attempts.
//!
//! A room is named by a 6-digit code shown on one device and typed on another.
//! The code is a bootstrap secret: it is short-lived, and failed attempts are
//! rate limited per client so it cannot be guessed. The code is random, drawn
//! from the OS RNG with rejection sampling so every value is equally likely.
//!
//! Time is passed in as Unix seconds, so expiry and limits are testable.

use std::collections::{HashMap, HashSet};

use hmac::{Hmac, Mac};
use sha2::Sha256;

/// How long a room stays open for joining after creation.
pub const ROOM_TTL_SECS: u64 = 24 * 3600;
/// Failed join attempts allowed per client within `ATTEMPT_WINDOW_SECS`.
pub const MAX_FAILED_ATTEMPTS: usize = 5;
/// Window over which failed attempts are counted.
pub const ATTEMPT_WINDOW_SECS: u64 = 600;
/// Largest clock difference accepted for a presign proof, in seconds.
pub const PRESIGN_SKEW_SECS: u64 = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RoomError {
    NoSuchRoom,
    Expired,
    RateLimited { retry_after_secs: u64 },
}

impl std::fmt::Display for RoomError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RoomError::NoSuchRoom => write!(f, "no room with that code"),
            RoomError::Expired => write!(f, "that room code has expired"),
            RoomError::RateLimited { retry_after_secs } => {
                write!(f, "too many attempts; try again in {retry_after_secs}s")
            }
        }
    }
}

impl std::error::Error for RoomError {}

#[derive(Debug, Clone)]
struct Room {
    created: u64,
    expires: u64,
    members: HashSet<String>,
}

#[derive(Debug, Default)]
pub struct Rooms {
    rooms: HashMap<String, Room>,
    /// Timestamps of recent failed attempts, keyed by client address.
    failed: HashMap<String, Vec<u64>>,
}

/// Convert 32 random bits to a 6-digit code without modulo bias.
///
/// Values at or above the largest multiple of 1_000_000 that fits in u32 are
/// rejected and redrawn. Returns `None` for a rejected value.
pub fn code_from_u32(raw: u32) -> Option<String> {
    const RANGE: u32 = 1_000_000;
    const LIMIT: u32 = (u32::MAX / RANGE) * RANGE;
    if raw >= LIMIT {
        return None;
    }
    Some(format!("{:06}", raw % RANGE))
}

impl Rooms {
    pub fn new() -> Self {
        Self::default()
    }

    /// Create a room. `draw` supplies random u32 values; codes already in use are skipped.
    pub fn create(&mut self, now: u64, device: &str, mut draw: impl FnMut() -> u32) -> String {
        loop {
            let Some(code) = code_from_u32(draw()) else {
                continue;
            };
            if self.rooms.contains_key(&code) {
                continue;
            }
            let mut members = HashSet::new();
            members.insert(device.to_owned());
            self.rooms.insert(
                code.clone(),
                Room {
                    created: now,
                    expires: now + ROOM_TTL_SECS,
                    members,
                },
            );
            return code;
        }
    }

    /// Admit `device` to the room with `code`. `client` is the address used for rate limiting.
    pub fn join(&mut self, code: &str, device: &str, client: &str, now: u64) -> Result<Vec<String>, RoomError> {
        self.check_rate_limit(client, now)?;
        let room = match self.rooms.get_mut(code) {
            Some(r) => r,
            None => {
                self.record_failure(client, now);
                return Err(RoomError::NoSuchRoom);
            }
        };
        if now >= room.expires {
            self.record_failure(client, now);
            return Err(RoomError::Expired);
        }
        let peers: Vec<String> = room.members.iter().cloned().collect();
        room.members.insert(device.to_owned());
        Ok(peers)
    }

    /// Refuse a request when this client has failed too often recently. Shared by joins and presigns.
    pub fn check_attempt(&mut self, client: &str, now: u64) -> Result<(), RoomError> {
        self.check_rate_limit(client, now)
    }

    /// Count a failed attempt from `client`.
    pub fn note_failure(&mut self, client: &str, now: u64) {
        self.record_failure(client, now);
    }

    /// True if `device` has been admitted to a live room with `code`.
    pub fn is_member(&self, code: &str, device: &str, now: u64) -> bool {
        self.rooms
            .get(code)
            .is_some_and(|r| now < r.expires && r.members.contains(device))
    }

    /// Current members of a room, or an empty list if it does not exist.
    pub fn members(&self, code: &str) -> Vec<String> {
        self.rooms
            .get(code)
            .map(|r| r.members.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Remove expired rooms and stale attempt records.
    pub fn purge(&mut self, now: u64) -> usize {
        let before = self.rooms.len();
        self.rooms.retain(|_, r| now < r.expires);
        self.failed.retain(|_, times| {
            times.retain(|t| now.saturating_sub(*t) < ATTEMPT_WINDOW_SECS);
            !times.is_empty()
        });
        before - self.rooms.len()
    }

    /// Put back a room loaded from storage at start-up.
    pub fn restore(&mut self, code: &str, created: u64, expires: u64, members: Vec<String>) {
        self.rooms.insert(
            code.to_owned(),
            Room {
                created,
                expires,
                members: members.into_iter().collect(),
            },
        );
    }

    /// Creation time of a room, for admin display.
    pub fn created_at(&self, code: &str) -> Option<u64> {
        self.rooms.get(code).map(|r| r.created)
    }

    fn check_rate_limit(&mut self, client: &str, now: u64) -> Result<(), RoomError> {
        let Some(times) = self.failed.get_mut(client) else {
            return Ok(());
        };
        times.retain(|t| now.saturating_sub(*t) < ATTEMPT_WINDOW_SECS);
        if times.len() >= MAX_FAILED_ATTEMPTS {
            let oldest = times[0];
            let retry_after_secs = ATTEMPT_WINDOW_SECS - now.saturating_sub(oldest);
            return Err(RoomError::RateLimited { retry_after_secs });
        }
        Ok(())
    }

    fn record_failure(&mut self, client: &str, now: u64) {
        self.failed.entry(client.to_owned()).or_default().push(now);
    }
}

/// The text a presign proof covers. The method is lowercase. A newline in the key is refused by the caller.
pub fn presign_message(device: &str, method: &str, key: &str, ts: u64) -> String {
    format!("tpt-presign-v1
{device}
{method}
{key}
{ts}")
}

fn presign_mac(code: &str, device: &str, method: &str, key: &str, ts: u64) -> Hmac<Sha256> {
    // HMAC accepts a key of any length, so this cannot fail.
    let mut mac = Hmac::<Sha256>::new_from_slice(code.as_bytes()).expect("HMAC takes keys of any length");
    mac.update(presign_message(device, method, key, ts).as_bytes());
    mac
}

/// The proof a client sends with a presign request: HMAC-SHA256 keyed by the room code, as lowercase hex.
/// The code is the room's shared secret, so holding a member's device id alone is not enough.
pub fn presign_proof(code: &str, device: &str, method: &str, key: &str, ts: u64) -> String {
    let bytes = presign_mac(code, device, method, key, ts).finalize().into_bytes();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Check a presign proof in constant time. Returns false for any malformed proof.
pub fn verify_presign_proof(code: &str, device: &str, method: &str, key: &str, ts: u64, proof_hex: &str) -> bool {
    let Some(bytes) = decode_hex(proof_hex) else {
        return false;
    };
    presign_mac(code, device, method, key, ts).verify_slice(&bytes).is_ok()
}

fn decode_hex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_six_digits() {
        assert_eq!(code_from_u32(0).as_deref(), Some("000000"));
        assert_eq!(code_from_u32(123_456).as_deref(), Some("123456"));
        assert_eq!(code_from_u32(999_999).as_deref(), Some("999999"));
    }

    #[test]
    fn values_above_the_unbiased_range_are_rejected() {
        let limit = (u32::MAX / 1_000_000) * 1_000_000;
        assert!(code_from_u32(limit - 1).is_some());
        assert!(code_from_u32(limit).is_none());
        assert!(code_from_u32(u32::MAX).is_none());
    }

    #[test]
    fn create_then_join_admits_the_second_device() {
        let mut rooms = Rooms::new();
        let code = rooms.create(1000, "mum", || 424_242);
        assert_eq!(code, "424242");
        let peers = rooms.join(&code, "dad", "10.0.0.5", 1100).unwrap();
        assert_eq!(peers, vec!["mum".to_string()]);
        assert!(rooms.is_member(&code, "dad", 1100));
    }

    #[test]
    fn unknown_code_is_refused() {
        let mut rooms = Rooms::new();
        assert_eq!(rooms.join("000001", "x", "c", 0), Err(RoomError::NoSuchRoom));
    }

    #[test]
    fn expired_rooms_refuse_new_members() {
        let mut rooms = Rooms::new();
        let code = rooms.create(0, "mum", || 1);
        let later = ROOM_TTL_SECS + 1;
        assert_eq!(rooms.join(&code, "dad", "c", later), Err(RoomError::Expired));
        assert!(!rooms.is_member(&code, "mum", later));
    }

    #[test]
    fn repeated_failures_trigger_rate_limiting_and_recover_after_the_window() {
        let mut rooms = Rooms::new();
        let now = 5000;
        for _ in 0..MAX_FAILED_ATTEMPTS {
            assert_eq!(rooms.join("999999", "x", "attacker", now), Err(RoomError::NoSuchRoom));
        }
        match rooms.join("999999", "x", "attacker", now + 10) {
            Err(RoomError::RateLimited { retry_after_secs }) => {
                assert_eq!(retry_after_secs, ATTEMPT_WINDOW_SECS - 10);
            }
            other => panic!("expected rate limit, got {other:?}"),
        }
        // Another client is unaffected.
        assert_eq!(rooms.join("999999", "x", "family-phone", now + 10), Err(RoomError::NoSuchRoom));
        // After the window passes, the attacker may try again.
        assert_eq!(
            rooms.join("999999", "x", "attacker", now + ATTEMPT_WINDOW_SECS + 1),
            Err(RoomError::NoSuchRoom)
        );
    }

    #[test]
    fn successful_joins_do_not_count_against_the_limit() {
        let mut rooms = Rooms::new();
        let code = rooms.create(0, "mum", || 7);
        for i in 0..(MAX_FAILED_ATTEMPTS as u64 * 2) {
            rooms.join(&code, &format!("dev{i}"), "family", i).unwrap();
        }
    }

    #[test]
    fn purge_removes_expired_rooms() {
        let mut rooms = Rooms::new();
        rooms.create(0, "a", || 11);
        rooms.create(ROOM_TTL_SECS, "b", || 22);
        assert_eq!(rooms.purge(ROOM_TTL_SECS + 1), 1);
        assert!(rooms.members("000011").is_empty());
        assert_eq!(rooms.members("000022"), vec!["b".to_string()]);
    }

    #[test]
    fn create_skips_codes_already_in_use() {
        let mut rooms = Rooms::new();
        let first = rooms.create(0, "a", || 5);
        let mut calls = [5u32, 6].into_iter();
        let second = rooms.create(0, "b", || calls.next().unwrap());
        assert_ne!(first, second);
        assert_eq!(second, "000006");
    }

    #[test]
    fn presign_proof_verifies_only_with_the_right_code_and_fields() {
        let p = presign_proof("123456", "dev-a", "put", "photos/x.webp", 1000);
        assert!(verify_presign_proof("123456", "dev-a", "put", "photos/x.webp", 1000, &p));
        assert!(!verify_presign_proof("654321", "dev-a", "put", "photos/x.webp", 1000, &p), "wrong code");
        assert!(!verify_presign_proof("123456", "dev-b", "put", "photos/x.webp", 1000, &p), "other device");
        assert!(!verify_presign_proof("123456", "dev-a", "get", "photos/x.webp", 1000, &p), "other method");
        assert!(!verify_presign_proof("123456", "dev-a", "put", "photos/y.webp", 1000, &p), "other key");
        assert!(!verify_presign_proof("123456", "dev-a", "put", "photos/x.webp", 1001, &p), "other time");
        assert!(!verify_presign_proof("123456", "dev-a", "put", "photos/x.webp", 1000, "zz"), "not hex");
        assert!(!verify_presign_proof("123456", "dev-a", "put", "photos/x.webp", 1000, ""), "empty");
    }

    #[test]
    fn presign_proof_matches_a_fixed_vector() {
        // Independent check: the same HMAC-SHA256 computed with Node's crypto over the same message.
        let msg = presign_message("dev-a", "put", "photos/x.webp", 1000);
        assert_eq!(msg, "tpt-presign-v1
dev-a
put
photos/x.webp
1000");
        assert_eq!(
            presign_proof("123456", "dev-a", "put", "photos/x.webp", 1000),
            "4a1e14519301a04c115eae6158b4cd087988b26d03276a58c37b8a458b559ea1"
        );
    }

    #[test]
    fn presign_attempts_share_the_rate_limit() {
        let mut rooms = Rooms::new();
        for _ in 0..MAX_FAILED_ATTEMPTS {
            rooms.note_failure("1.2.3.4", 100);
        }
        assert!(matches!(rooms.check_attempt("1.2.3.4", 100), Err(RoomError::RateLimited { .. })));
        assert!(rooms.check_attempt("5.6.7.8", 100).is_ok());
    }
}
