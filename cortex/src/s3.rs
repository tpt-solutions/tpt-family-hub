//! Minimal AWS SigV4 query-string presigning for S3-compatible storage (Wasabi).
//!
//! The PWA never sees the Wasabi keys. tpt-cortex mints a short-lived URL that
//! allows exactly one method on exactly one object key, and the PWA uploads or
//! downloads directly against that URL.
//!
//! Built on `hmac` and `sha2` (RustCrypto, MIT OR Apache-2.0, resolved to MIT).
//! `aws-sdk-rust` is forbidden by policy (see docs/adr/0009-s3-presign-without-ring.md).
//!
//! Verified against the AWS presigned-URL example in the SigV4 documentation.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

/// Upper bound on a presigned URL's lifetime. Longer lifetimes are refused.
pub const MAX_EXPIRES_SECS: u64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Put,
}

impl Method {
    fn as_str(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Put => "PUT",
        }
    }
}

/// Credentials and target. Held by the daemon only; loaded from add-on options.
#[derive(Clone)]
pub struct S3Config {
    pub access_key: String,
    pub secret_key: String,
    pub region: String,
    pub bucket: String,
    /// Endpoint host without scheme, e.g. "s3.wasabisys.com" (path style base).
    pub endpoint_host: String,
}

impl std::fmt::Debug for S3Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("S3Config")
            .field("access_key", &"<redacted>")
            .field("secret_key", &"<redacted>")
            .field("region", &self.region)
            .field("bucket", &self.bucket)
            .field("endpoint_host", &self.endpoint_host)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PresignError {
    ExpiryTooLong { requested: u64, max: u64 },
    ExpiryZero,
    EmptyKey,
}

impl std::fmt::Display for PresignError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PresignError::ExpiryTooLong { requested, max } => {
                write!(f, "expiry {requested}s exceeds the {max}s limit")
            }
            PresignError::ExpiryZero => write!(f, "expiry must be at least 1 second"),
            PresignError::EmptyKey => write!(f, "object key must not be empty"),
        }
    }
}

impl std::error::Error for PresignError {}

/// Mint a presigned URL for `method` on object `key`, valid for `expires_secs` from `amz_date`.
///
/// `amz_date` is the request time as `YYYYMMDDTHHMMSSZ`. It is a parameter so the
/// function stays pure and testable; the caller supplies the clock.
pub fn presign(
    cfg: &S3Config,
    method: Method,
    key: &str,
    amz_date: &str,
    expires_secs: u64,
) -> Result<String, PresignError> {
    if expires_secs == 0 {
        return Err(PresignError::ExpiryZero);
    }
    if expires_secs > MAX_EXPIRES_SECS {
        return Err(PresignError::ExpiryTooLong {
            requested: expires_secs,
            max: MAX_EXPIRES_SECS,
        });
    }
    if key.is_empty() {
        return Err(PresignError::EmptyKey);
    }
    Ok(sign(cfg, method, key, amz_date, expires_secs))
}

/// The SigV4 signing itself, without the policy checks in `presign`. Kept separate so the
/// algorithm can be verified against published vectors that use longer lifetimes.
fn sign(cfg: &S3Config, method: Method, key: &str, amz_date: &str, expires_secs: u64) -> String {
    let date = &amz_date[..8];
    let host = format!("{}.{}", cfg.bucket, cfg.endpoint_host);
    let scope = format!("{date}/{}/s3/aws4_request", cfg.region);
    let credential = format!("{}/{scope}", cfg.access_key);

    // Query parameters, sorted by name, each name and value URI-encoded.
    let mut query: Vec<(&str, String)> = vec![
        ("X-Amz-Algorithm", "AWS4-HMAC-SHA256".into()),
        ("X-Amz-Credential", credential),
        ("X-Amz-Date", amz_date.to_owned()),
        ("X-Amz-Expires", expires_secs.to_string()),
        ("X-Amz-SignedHeaders", "host".into()),
    ];
    query.sort_by(|a, b| a.0.cmp(b.0));
    let canonical_query = query
        .iter()
        .map(|(k, v)| format!("{}={}", uri_encode(k, true), uri_encode(v, true)))
        .collect::<Vec<_>>()
        .join("&");

    let canonical_uri = format!("/{}", encode_key(key));
    let canonical_request = format!(
        "{}\n{canonical_uri}\n{canonical_query}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD",
        method.as_str()
    );
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        hex(&Sha256::digest(canonical_request.as_bytes()))
    );

    let signing_key = signing_key(&cfg.secret_key, date, &cfg.region);
    let signature = hex(&hmac_sha256(&signing_key, string_to_sign.as_bytes()));

    format!("https://{host}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}")
}

fn signing_key(secret: &str, date: &str, region: &str) -> Vec<u8> {
    let k_date = hmac_sha256(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    hmac_sha256(&k_service, b"aws4_request")
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// RFC 3986 percent-encoding used by SigV4. Unreserved characters pass through.
/// `/` is encoded only when `encode_slash` is set (query values), not in paths.
fn uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b'/' if !encode_slash => out.push('/'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn encode_key(key: &str) -> String {
    uri_encode(key, false)
}

/// Format a Unix timestamp as the SigV4 `YYYYMMDDTHHMMSSZ` string.
pub fn amz_date(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let (hh, mm, ss) = (secs_of_day / 3600, (secs_of_day % 3600) / 60, secs_of_day % 60);
    format!("{y:04}{m:02}{d:02}T{hh:02}{mm:02}{ss:02}Z")
}

/// Days since 1970-01-01 to (year, month, day). Howard Hinnant's algorithm.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The example from the AWS S3 SigV4 documentation ("Using Query Parameters").
    fn aws_example() -> S3Config {
        S3Config {
            access_key: "AKIAIOSFODNN7EXAMPLE".into(),
            secret_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into(),
            region: "us-east-1".into(),
            bucket: "examplebucket".into(),
            endpoint_host: "s3.amazonaws.com".into(),
        }
    }

    #[test]
    fn matches_the_aws_documented_presigned_get() {
        // The published example uses a 24-hour lifetime, above our cap, so test the signing function directly.
        let url = sign(&aws_example(), Method::Get, "test.txt", "20130524T000000Z", 86400);
        assert!(
            url.ends_with(
                "X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
            ),
            "{url}"
        );
        assert!(url.starts_with("https://examplebucket.s3.amazonaws.com/test.txt?"));
        assert!(url.contains("X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request"));
    }

    #[test]
    fn put_and_get_differ_in_signature() {
        let cfg = aws_example();
        let get = presign(&cfg, Method::Get, "a.webp", "20260101T120000Z", 300).unwrap();
        let put = presign(&cfg, Method::Put, "a.webp", "20260101T120000Z", 300).unwrap();
        assert_ne!(get, put);
    }

    #[test]
    fn keys_with_spaces_and_slashes_are_encoded_per_segment() {
        let url = presign(&aws_example(), Method::Put, "photos/2026 trip/IMG 1.webp", "20260101T120000Z", 60).unwrap();
        assert!(url.contains("/photos/2026%20trip/IMG%201.webp?"), "{url}");
    }

    #[test]
    fn expiry_limits_are_enforced() {
        let cfg = aws_example();
        assert_eq!(
            presign(&cfg, Method::Put, "k", "20260101T120000Z", 0),
            Err(PresignError::ExpiryZero)
        );
        assert_eq!(
            presign(&cfg, Method::Put, "k", "20260101T120000Z", MAX_EXPIRES_SECS + 1),
            Err(PresignError::ExpiryTooLong {
                requested: MAX_EXPIRES_SECS + 1,
                max: MAX_EXPIRES_SECS
            })
        );
        assert!(presign(&cfg, Method::Put, "k", "20260101T120000Z", MAX_EXPIRES_SECS).is_ok());
    }

    #[test]
    fn empty_key_is_rejected() {
        assert_eq!(
            presign(&aws_example(), Method::Get, "", "20260101T120000Z", 60),
            Err(PresignError::EmptyKey)
        );
    }

    #[test]
    fn amz_date_formats_known_instants() {
        assert_eq!(amz_date(1_369_353_600), "20130524T000000Z");
        assert_eq!(amz_date(0), "19700101T000000Z");
        assert_eq!(amz_date(951_782_400), "20000229T000000Z"); // leap day
        assert_eq!(amz_date(1_767_225_599), "20251231T235959Z");
    }

    #[test]
    fn debug_output_redacts_secrets() {
        let shown = format!("{:?}", aws_example());
        assert!(!shown.contains("wJalrXUtnFEMI"));
        assert!(!shown.contains("AKIAIOSFODNN7EXAMPLE"));
    }
}
