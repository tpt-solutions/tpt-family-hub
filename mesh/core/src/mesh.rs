//! Full-mesh bookkeeping: every device links to every other device.
//!
//! Duplicate-link handling: when two devices start an offer to each other at
//! the same time, both end up with two candidate links. The rule is
//! deterministic and needs no coordination: the link whose initiator has the
//! lexicographically smaller device id wins. Both sides compute the same
//! answer, so each keeps the same link and closes the other.

use std::collections::BTreeMap;

/// Which side opened a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Outbound,
    Inbound,
}

/// Opaque device identifier, the hex of the device's static public key.
pub type DeviceId = String;

/// A link to one peer, identified by the initiator of the link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub initiator: DeviceId,
    pub link_id: u64,
    pub direction: Direction,
}

#[derive(Debug, Default)]
pub struct Mesh {
    local: DeviceId,
    /// At most one live link per remote device after resolution.
    links: BTreeMap<DeviceId, Vec<Link>>,
}

/// What to do with a link when a duplicate appears.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// Keep the new link, and close the old one (the old link's id).
    KeepNew { close: u64 },
    /// Keep the existing link, and close the new one (the new link's id).
    KeepExisting { close: u64 },
    /// No duplicate; the link is simply added.
    Added,
}

impl Mesh {
    pub fn new(local: impl Into<DeviceId>) -> Self {
        Mesh {
            local: local.into(),
            links: BTreeMap::new(),
        }
    }

    pub fn local(&self) -> &str {
        &self.local
    }

    /// Record a link to `remote`. If a link already exists, decide which one survives.
    pub fn add_link(&mut self, remote: &str, link: Link) -> Resolution {
        let existing = self.links.entry(remote.to_owned()).or_default();
        if let Some(old) = existing.first().cloned() {
            let winner = preferred_initiator(&old.initiator, &link.initiator);
            if winner == link.initiator {
                existing.clear();
                let close = old.link_id;
                existing.push(link);
                return Resolution::KeepNew { close };
            }
            return Resolution::KeepExisting { close: link.link_id };
        }
        existing.push(link);
        Resolution::Added
    }

    /// Remove the link with `link_id` to `remote`. Returns true if it was present.
    pub fn remove_link(&mut self, remote: &str, link_id: u64) -> bool {
        let Some(list) = self.links.get_mut(remote) else {
            return false;
        };
        let before = list.len();
        list.retain(|l| l.link_id != link_id);
        let removed = list.len() != before;
        if list.is_empty() {
            self.links.remove(remote);
        }
        removed
    }

    pub fn is_connected_to(&self, remote: &str) -> bool {
        self.links.get(remote).is_some_and(|l| !l.is_empty())
    }

    pub fn peer_ids(&self) -> Vec<&str> {
        self.links.keys().map(String::as_str).collect()
    }

    /// Peers we still need a link to, given the full list of family devices.
    pub fn missing_links<'a>(&self, family: &'a [DeviceId]) -> Vec<&'a DeviceId> {
        family
            .iter()
            .filter(|id| id.as_str() != self.local && !self.is_connected_to(id))
            .collect()
    }
}

/// The initiator whose link is kept when two links to the same peer collide.
/// Smaller id wins. Equal ids cannot happen for two different links, but if
/// they do, the existing link is kept.
pub fn preferred_initiator<'a>(a: &'a str, b: &'a str) -> &'a str {
    if b < a {
        b
    } else {
        a
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(initiator: &str, id: u64) -> Link {
        Link {
            initiator: initiator.into(),
            link_id: id,
            direction: Direction::Outbound,
        }
    }

    #[test]
    fn first_link_is_added() {
        let mut m = Mesh::new("bob");
        assert_eq!(m.add_link("alice", link("bob", 1)), Resolution::Added);
        assert!(m.is_connected_to("alice"));
    }

    #[test]
    fn simultaneous_offers_resolve_to_the_same_link_on_both_sides() {
        // Alice (id "alice") and Bob (id "bob") offer to each other at once.
        // Alice's view: her own link (initiator alice, id 1) and Bob's (initiator bob, id 9).
        let mut alice = Mesh::new("alice");
        alice.add_link("bob", link("alice", 1));
        let a_res = alice.add_link("bob", Link { initiator: "bob".into(), link_id: 9, direction: Direction::Inbound });

        // Bob's view: his link (initiator bob, id 2) and Alice's (initiator alice, id 8).
        let mut bob = Mesh::new("bob");
        bob.add_link("alice", link("bob", 2));
        let b_res = bob.add_link("alice", Link { initiator: "alice".into(), link_id: 8, direction: Direction::Inbound });

        // "alice" < "bob", so the link initiated by alice must survive on both sides.
        assert_eq!(a_res, Resolution::KeepExisting { close: 9 });
        assert_eq!(b_res, Resolution::KeepNew { close: 2 });
        assert_eq!(alice.links["bob"][0].initiator, "alice");
        assert_eq!(bob.links["alice"][0].initiator, "alice");
    }

    #[test]
    fn remove_link_drops_the_peer_when_its_last_link_goes() {
        let mut m = Mesh::new("a");
        m.add_link("b", link("a", 1));
        assert!(m.remove_link("b", 1));
        assert!(!m.is_connected_to("b"));
        assert!(m.peer_ids().is_empty());
        assert!(!m.remove_link("b", 1));
    }

    #[test]
    fn missing_links_lists_family_members_we_are_not_linked_to() {
        let family: Vec<DeviceId> = ["mum", "dad", "kid", "me"].iter().map(|s| s.to_string()).collect();
        let mut m = Mesh::new("me");
        m.add_link("mum", link("me", 1));
        let missing = m.missing_links(&family);
        assert_eq!(missing, vec![&"dad".to_string(), &"kid".to_string()]);
    }

    #[test]
    fn preferred_initiator_is_symmetric_and_deterministic() {
        assert_eq!(preferred_initiator("alice", "bob"), "alice");
        assert_eq!(preferred_initiator("bob", "alice"), "alice");
    }
}
