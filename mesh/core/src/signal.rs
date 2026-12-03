//! Signalling frames: the messages exchanged to set up a WebRTC data channel.
//!
//! Wire format (all integers big-endian):
//! ```text
//! byte 0      protocol version (PROTOCOL_VERSION)
//! byte 1      tag: 1 = Offer, 2 = Answer, 3 = IceCandidate
//! then        one or more fields, each prefixed by a u16 length
//!             Offer/Answer:   sdp
//!             IceCandidate:   candidate, sdp_mid, sdp_mline_index (u16 as decimal string)
//! ```
//! Fields are UTF-8. Length prefixes make the decoder reject truncated or
//! trailing bytes instead of guessing.

use crate::PROTOCOL_VERSION;

const TAG_OFFER: u8 = 1;
const TAG_ANSWER: u8 = 2;
const TAG_ICE: u8 = 3;

/// Largest single field we accept. SDP blobs are a few KB; this guards the decoder.
pub const MAX_FIELD_LEN: usize = u16::MAX as usize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Signal {
    Offer { sdp: String },
    Answer { sdp: String },
    IceCandidate {
        candidate: String,
        sdp_mid: String,
        sdp_mline_index: u16,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    Empty,
    UnsupportedVersion(u8),
    UnknownTag(u8),
    Truncated,
    TrailingBytes,
    InvalidUtf8,
    FieldTooLong(usize),
    InvalidIndex,
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FrameError::Empty => write!(f, "empty frame"),
            FrameError::UnsupportedVersion(v) => write!(f, "unsupported protocol version {v}"),
            FrameError::UnknownTag(t) => write!(f, "unknown frame tag {t}"),
            FrameError::Truncated => write!(f, "frame truncated"),
            FrameError::TrailingBytes => write!(f, "trailing bytes after frame"),
            FrameError::InvalidUtf8 => write!(f, "field is not valid UTF-8"),
            FrameError::FieldTooLong(n) => write!(f, "field of {n} bytes exceeds the limit"),
            FrameError::InvalidIndex => write!(f, "sdp_mline_index is not a number"),
        }
    }
}

impl std::error::Error for FrameError {}

impl Signal {
    /// Serialise to the wire format.
    pub fn encode(&self) -> Result<Vec<u8>, FrameError> {
        let mut out = vec![PROTOCOL_VERSION];
        match self {
            Signal::Offer { sdp } => {
                out.push(TAG_OFFER);
                put_field(&mut out, sdp.as_bytes())?;
            }
            Signal::Answer { sdp } => {
                out.push(TAG_ANSWER);
                put_field(&mut out, sdp.as_bytes())?;
            }
            Signal::IceCandidate {
                candidate,
                sdp_mid,
                sdp_mline_index,
            } => {
                out.push(TAG_ICE);
                put_field(&mut out, candidate.as_bytes())?;
                put_field(&mut out, sdp_mid.as_bytes())?;
                put_field(&mut out, sdp_mline_index.to_string().as_bytes())?;
            }
        }
        Ok(out)
    }

    /// Parse a frame. Rejects unknown versions, tags, truncation, and trailing bytes.
    pub fn decode(bytes: &[u8]) -> Result<Signal, FrameError> {
        let (&version, rest) = bytes.split_first().ok_or(FrameError::Empty)?;
        if version != PROTOCOL_VERSION {
            return Err(FrameError::UnsupportedVersion(version));
        }
        let (&tag, mut rest) = rest.split_first().ok_or(FrameError::Truncated)?;
        let signal = match tag {
            TAG_OFFER => Signal::Offer {
                sdp: take_string(&mut rest)?,
            },
            TAG_ANSWER => Signal::Answer {
                sdp: take_string(&mut rest)?,
            },
            TAG_ICE => {
                let candidate = take_string(&mut rest)?;
                let sdp_mid = take_string(&mut rest)?;
                let index = take_string(&mut rest)?
                    .parse::<u16>()
                    .map_err(|_| FrameError::InvalidIndex)?;
                Signal::IceCandidate {
                    candidate,
                    sdp_mid,
                    sdp_mline_index: index,
                }
            }
            other => return Err(FrameError::UnknownTag(other)),
        };
        if !rest.is_empty() {
            return Err(FrameError::TrailingBytes);
        }
        Ok(signal)
    }
}

fn put_field(out: &mut Vec<u8>, data: &[u8]) -> Result<(), FrameError> {
    if data.len() > MAX_FIELD_LEN {
        return Err(FrameError::FieldTooLong(data.len()));
    }
    out.extend_from_slice(&(data.len() as u16).to_be_bytes());
    out.extend_from_slice(data);
    Ok(())
}

fn take_string(rest: &mut &[u8]) -> Result<String, FrameError> {
    if rest.len() < 2 {
        return Err(FrameError::Truncated);
    }
    let len = u16::from_be_bytes([rest[0], rest[1]]) as usize;
    let body = rest.get(2..2 + len).ok_or(FrameError::Truncated)?;
    let s = std::str::from_utf8(body).map_err(|_| FrameError::InvalidUtf8)?;
    *rest = &rest[2 + len..];
    Ok(s.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_round_trips() {
        let s = Signal::Offer {
            sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n".into(),
        };
        let bytes = s.encode().unwrap();
        assert_eq!(bytes[0], PROTOCOL_VERSION);
        assert_eq!(Signal::decode(&bytes).unwrap(), s);
    }

    #[test]
    fn answer_round_trips() {
        let s = Signal::Answer { sdp: "answer".into() };
        assert_eq!(Signal::decode(&s.encode().unwrap()).unwrap(), s);
    }

    #[test]
    fn ice_candidate_round_trips_with_unicode_fields() {
        let s = Signal::IceCandidate {
            candidate: "candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host".into(),
            sdp_mid: "0".into(),
            sdp_mline_index: 7,
        };
        assert_eq!(Signal::decode(&s.encode().unwrap()).unwrap(), s);
        let u = Signal::Answer { sdp: "héllo ✓".into() };
        assert_eq!(Signal::decode(&u.encode().unwrap()).unwrap(), u);
    }

    #[test]
    fn rejects_empty_and_bad_version() {
        assert_eq!(Signal::decode(&[]), Err(FrameError::Empty));
        assert_eq!(Signal::decode(&[9, 1, 0, 0]), Err(FrameError::UnsupportedVersion(9)));
    }

    #[test]
    fn rejects_unknown_tag() {
        assert_eq!(Signal::decode(&[PROTOCOL_VERSION, 42]), Err(FrameError::UnknownTag(42)));
    }

    #[test]
    fn rejects_truncated_frames() {
        let bytes = Signal::Offer { sdp: "abcdef".into() }.encode().unwrap();
        for cut in 1..bytes.len() {
            assert!(Signal::decode(&bytes[..cut]).is_err(), "cut at {cut} should fail");
        }
    }

    #[test]
    fn rejects_trailing_bytes() {
        let mut bytes = Signal::Answer { sdp: "x".into() }.encode().unwrap();
        bytes.push(0);
        assert_eq!(Signal::decode(&bytes), Err(FrameError::TrailingBytes));
    }

    #[test]
    fn rejects_invalid_utf8() {
        let bytes = vec![PROTOCOL_VERSION, TAG_ANSWER, 0, 1, 0xff];
        assert_eq!(Signal::decode(&bytes), Err(FrameError::InvalidUtf8));
    }

    #[test]
    fn rejects_oversized_field() {
        let big = "a".repeat(MAX_FIELD_LEN + 1);
        assert_eq!(
            Signal::Offer { sdp: big }.encode(),
            Err(FrameError::FieldTooLong(MAX_FIELD_LEN + 1))
        );
    }

    #[test]
    fn rejects_non_numeric_ice_index() {
        let mut bytes = vec![PROTOCOL_VERSION, TAG_ICE];
        for field in ["c", "0", "x"] {
            bytes.extend_from_slice(&(field.len() as u16).to_be_bytes());
            bytes.extend_from_slice(field.as_bytes());
        }
        assert_eq!(Signal::decode(&bytes), Err(FrameError::InvalidIndex));
    }
}
