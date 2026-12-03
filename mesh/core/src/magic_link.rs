//! Magic Link: a signal packed into a URL that can be pasted into SMS or WhatsApp.
//!
//! Format: `https://hub.tpt/#join=<payload>` for an offer, `#reply=<payload>` for an answer.
//! The payload is URL-safe Base64 (no padding) of a raw-DEFLATE stream of the
//! framed [`Signal`](crate::signal::Signal) bytes.
//!
//! Size limit: [`MAX_LINK_LEN`] characters for the whole URL. Messaging apps
//! handle longer URLs, but SMS segmentation and copy/paste reliability do not,
//! so a link over this limit is rejected at encode time rather than sent
//! truncated.

use std::io::{Read, Write};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;

use crate::signal::Signal;

pub const BASE_URL: &str = "https://hub.tpt/";
pub const JOIN_PREFIX: &str = "#join=";
pub const REPLY_PREFIX: &str = "#reply=";

/// Maximum total URL length in characters.
pub const MAX_LINK_LEN: usize = 1800;

/// Upper bound on the decompressed signal size, to stop decompression bombs.
const MAX_DECOMPRESSED: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    /// Carries an SDP offer from the device that starts the exchange.
    Join,
    /// Carries the SDP answer back to the device that started the exchange.
    Reply,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkError {
    TooLong { len: usize, max: usize },
    WrongPrefix,
    BadBase64,
    BadCompression,
    TooLarge,
    Frame(String),
    WrongKind { expected: LinkKind },
}

impl std::fmt::Display for LinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LinkError::TooLong { len, max } => write!(f, "link is {len} characters; the limit is {max}"),
            LinkError::WrongPrefix => write!(f, "not a tpt-family-hub link"),
            LinkError::BadBase64 => write!(f, "link payload is not valid Base64"),
            LinkError::BadCompression => write!(f, "link payload is not valid compressed data"),
            LinkError::TooLarge => write!(f, "link payload expands past the size limit"),
            LinkError::Frame(msg) => write!(f, "link payload is not a valid signal: {msg}"),
            LinkError::WrongKind { expected } => write!(f, "expected a {expected:?} link"),
        }
    }
}

impl std::error::Error for LinkError {}

/// Encode a signal as a Magic Link URL.
pub fn encode(kind: LinkKind, signal: &Signal) -> Result<String, LinkError> {
    let frame = signal.encode().map_err(|e| LinkError::Frame(e.to_string()))?;
    let mut enc = DeflateEncoder::new(Vec::new(), Compression::best());
    enc.write_all(&frame).map_err(|_| LinkError::BadCompression)?;
    let compressed = enc.finish().map_err(|_| LinkError::BadCompression)?;
    let payload = URL_SAFE_NO_PAD.encode(compressed);
    let prefix = match kind {
        LinkKind::Join => JOIN_PREFIX,
        LinkKind::Reply => REPLY_PREFIX,
    };
    let url = format!("{BASE_URL}{prefix}{payload}");
    if url.len() > MAX_LINK_LEN {
        return Err(LinkError::TooLong {
            len: url.len(),
            max: MAX_LINK_LEN,
        });
    }
    Ok(url)
}

/// Decode a Magic Link URL back into its kind and signal.
///
/// Accepts the full URL or just the fragment (`#join=...`). Surrounding
/// whitespace is trimmed, since links pasted from messages often carry it.
pub fn decode(input: &str) -> Result<(LinkKind, Signal), LinkError> {
    let trimmed = input.trim();
    let fragment = match trimmed.find('#') {
        Some(i) => &trimmed[i..],
        None => return Err(LinkError::WrongPrefix),
    };
    let (kind, payload) = if let Some(p) = fragment.strip_prefix(JOIN_PREFIX) {
        (LinkKind::Join, p)
    } else if let Some(p) = fragment.strip_prefix(REPLY_PREFIX) {
        (LinkKind::Reply, p)
    } else {
        return Err(LinkError::WrongPrefix);
    };
    let compressed = URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .map_err(|_| LinkError::BadBase64)?;
    let mut frame = Vec::new();
    DeflateDecoder::new(compressed.as_slice())
        .take(MAX_DECOMPRESSED + 1)
        .read_to_end(&mut frame)
        .map_err(|_| LinkError::BadCompression)?;
    if frame.len() as u64 > MAX_DECOMPRESSED {
        return Err(LinkError::TooLarge);
    }
    let signal = Signal::decode(&frame).map_err(|e| LinkError::Frame(e.to_string()))?;
    Ok((kind, signal))
}

/// Decode and check that the link is the kind the receiver expects.
pub fn decode_expecting(input: &str, expected: LinkKind) -> Result<Signal, LinkError> {
    let (kind, signal) = decode(input)?;
    if kind != expected {
        return Err(LinkError::WrongKind { expected });
    }
    Ok(signal)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_offer() -> Signal {
        // A realistic-sized SDP: a few ICE candidates and codec lines.
        let mut sdp = String::from("v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n");
        for i in 0..8 {
            sdp.push_str(&format!(
                "a=candidate:{i} 1 udp 2113937151 192.168.1.{} 5000{i} typ host generation 0\r\n",
                10 + i
            ));
        }
        sdp.push_str("a=fingerprint:sha-256 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89\r\n");
        Signal::Offer { sdp }
    }

    #[test]
    fn join_link_round_trips() {
        let offer = sample_offer();
        let url = encode(LinkKind::Join, &offer).unwrap();
        assert!(url.starts_with("https://hub.tpt/#join="));
        let (kind, back) = decode(&url).unwrap();
        assert_eq!(kind, LinkKind::Join);
        assert_eq!(back, offer);
    }

    #[test]
    fn reply_link_round_trips_and_checks_kind() {
        let answer = Signal::Answer { sdp: "v=0 answer".into() };
        let url = encode(LinkKind::Reply, &answer).unwrap();
        assert!(url.contains("#reply="));
        assert_eq!(decode_expecting(&url, LinkKind::Reply).unwrap(), answer);
        assert_eq!(
            decode_expecting(&url, LinkKind::Join),
            Err(LinkError::WrongKind { expected: LinkKind::Join })
        );
    }

    #[test]
    fn decode_accepts_bare_fragment_and_surrounding_whitespace() {
        let url = encode(LinkKind::Join, &sample_offer()).unwrap();
        let fragment = &url[url.find('#').unwrap()..];
        assert!(decode(fragment).is_ok());
        assert!(decode(&format!("  \n{url}\n ")).is_ok());
    }

    #[test]
    fn typical_offer_fits_the_limit() {
        let url = encode(LinkKind::Join, &sample_offer()).unwrap();
        assert!(url.len() <= MAX_LINK_LEN, "len {}", url.len());
    }

    #[test]
    fn oversized_offer_is_rejected_not_truncated() {
        // Pseudo-random text does not compress, so the encoded link really is over the limit.
        let mut state: u32 = 0x2545_f491;
        let sdp: String = (0..4000)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                char::from(b'!' + (state % 90) as u8)
            })
            .collect();
        let err = encode(LinkKind::Join, &Signal::Offer { sdp }).unwrap_err();
        assert!(matches!(err, LinkError::TooLong { .. }), "got {err:?}");
    }

    #[test]
    fn rejects_foreign_and_damaged_links() {
        assert_eq!(decode("https://example.com/"), Err(LinkError::WrongPrefix));
        assert_eq!(decode("https://hub.tpt/#join=%%%"), Err(LinkError::BadBase64));
        assert_eq!(decode("https://hub.tpt/#join=AAAA"), Err(LinkError::BadCompression));
    }

    #[test]
    fn rejects_a_compression_bomb() {
        // ~1 MB of zeros compresses to a few hundred bytes; decode must refuse it.
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::best());
        enc.write_all(&vec![0u8; 1_000_000]).unwrap();
        let compressed = enc.finish().unwrap();
        let url = format!("{BASE_URL}{JOIN_PREFIX}{}", URL_SAFE_NO_PAD.encode(compressed));
        assert_eq!(decode(&url), Err(LinkError::TooLarge));
    }
}
