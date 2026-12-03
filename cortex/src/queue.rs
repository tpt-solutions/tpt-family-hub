//! Store-and-forward queue for delayed sync in Hub Mode.
//!
//! When a message is addressed to a device that is offline, it is stored here
//! until that device connects and acknowledges it. Rows are deleted on ack, and
//! anything older than the retention window is purged. Payloads are opaque: the
//! server never decrypts them, and the vault stays ciphertext end to end.
//!
//! Backed by SQLite via `rusqlite` (MIT), with SQLite bundled.

use rusqlite::{params, Connection};

/// Messages older than this are dropped, so a device that never comes back does not fill the disk.
pub const RETENTION_SECS: i64 = 7 * 24 * 3600;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    pub id: i64,
    pub from: String,
    pub payload: String,
}

pub struct Queue {
    conn: Connection,
}

impl Queue {
    pub fn open(path: &str) -> rusqlite::Result<Self> {
        Self::with_connection(Connection::open(path)?)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        Self::with_connection(Connection::open_in_memory()?)
    }

    fn with_connection(conn: Connection) -> rusqlite::Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS messages (
                 id          INTEGER PRIMARY KEY AUTOINCREMENT,
                 room        TEXT    NOT NULL,
                 to_device   TEXT    NOT NULL,
                 from_device TEXT    NOT NULL,
                 payload     TEXT    NOT NULL,
                 created     INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS messages_by_recipient ON messages (room, to_device);
             CREATE TABLE IF NOT EXISTS rooms (
                 code    TEXT    PRIMARY KEY,
                 created INTEGER NOT NULL,
                 expires INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS room_members (
                 code   TEXT NOT NULL,
                 device TEXT NOT NULL,
                 PRIMARY KEY (code, device)
             );",
        )?;
        crate::push_store::create_tables(&conn)?;
        Ok(Queue { conn })
    }

    /// The shared connection. Other tables in this database (Web Push) are accessed through it.
    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Store a message for `to` in `room`. Returns its id.
    pub fn enqueue(&self, room: &str, from: &str, to: &str, payload: &str, now: i64) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO messages (room, to_device, from_device, payload, created) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![room, to, from, payload, now],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Everything waiting for `to` in `room`, oldest first.
    pub fn pending(&self, room: &str, to: &str) -> rusqlite::Result<Vec<Pending>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, from_device, payload FROM messages WHERE room = ?1 AND to_device = ?2 ORDER BY id",
        )?;
        let rows = stmt.query_map(params![room, to], |row| {
            Ok(Pending {
                id: row.get(0)?,
                from: row.get(1)?,
                payload: row.get(2)?,
            })
        })?;
        rows.collect()
    }

    /// Delete acknowledged messages. Only rows addressed to `to` in `room` are touched,
    /// so one device cannot acknowledge (and so erase) another device's mail.
    pub fn ack(&self, room: &str, to: &str, ids: &[i64]) -> rusqlite::Result<usize> {
        let mut removed = 0;
        for id in ids {
            removed += self.conn.execute(
                "DELETE FROM messages WHERE id = ?1 AND room = ?2 AND to_device = ?3",
                params![id, room, to],
            )?;
        }
        Ok(removed)
    }

    /// Persist a room so it survives a restart. Rooms are otherwise held in memory only.
    pub fn save_room(&self, code: &str, created: u64, expires: u64) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO rooms (code, created, expires) VALUES (?1, ?2, ?3)",
            params![code, created as i64, expires as i64],
        )?;
        Ok(())
    }

    /// Record that a device has joined a room.
    pub fn add_member(&self, code: &str, device: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO room_members (code, device) VALUES (?1, ?2)",
            params![code, device],
        )?;
        Ok(())
    }

    /// Every stored room with its members, for restoring state at start-up.
    pub fn load_rooms(&self) -> rusqlite::Result<Vec<(String, u64, u64, Vec<String>)>> {
        let mut stmt = self.conn.prepare("SELECT code, created, expires FROM rooms")?;
        let rows: Vec<(String, u64, u64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut members_stmt = self.conn.prepare("SELECT device FROM room_members WHERE code = ?1")?;
        let mut out = Vec::with_capacity(rows.len());
        for (code, created, expires) in rows {
            let members: Vec<String> = members_stmt
                .query_map(params![code], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            out.push((code, created, expires, members));
        }
        Ok(out)
    }

    /// Delete rooms past their expiry, and their member rows.
    pub fn purge_rooms(&self, now: u64) -> rusqlite::Result<usize> {
        self.conn.execute(
            "DELETE FROM room_members WHERE code IN (SELECT code FROM rooms WHERE expires <= ?1)",
            params![now as i64],
        )?;
        self.conn.execute("DELETE FROM rooms WHERE expires <= ?1", params![now as i64])
    }

    /// Drop messages older than the retention window.
    pub fn purge(&self, now: i64) -> rusqlite::Result<usize> {
        self.conn.execute("DELETE FROM messages WHERE created < ?1", params![now - RETENTION_SECS])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queued_message_is_pulled_then_removed_on_ack() {
        let q = Queue::open_in_memory().unwrap();
        let id = q.enqueue("r1", "mum", "dad", "{\"ct\":\"...\"}", 100).unwrap();
        let got = q.pending("r1", "dad").unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].from, "mum");
        assert_eq!(q.ack("r1", "dad", &[id]).unwrap(), 1);
        assert!(q.pending("r1", "dad").unwrap().is_empty());
    }

    #[test]
    fn messages_are_delivered_in_order() {
        let q = Queue::open_in_memory().unwrap();
        for i in 0..3 {
            q.enqueue("r1", "mum", "kid", &format!("m{i}"), i).unwrap();
        }
        let payloads: Vec<String> = q.pending("r1", "kid").unwrap().into_iter().map(|p| p.payload).collect();
        assert_eq!(payloads, vec!["m0", "m1", "m2"]);
    }

    #[test]
    fn a_device_cannot_ack_someone_elses_mail() {
        let q = Queue::open_in_memory().unwrap();
        let id = q.enqueue("r1", "mum", "dad", "secret", 0).unwrap();
        assert_eq!(q.ack("r1", "kid", &[id]).unwrap(), 0);
        assert_eq!(q.pending("r1", "dad").unwrap().len(), 1);
    }

    #[test]
    fn rooms_are_isolated() {
        let q = Queue::open_in_memory().unwrap();
        q.enqueue("room-a", "x", "dad", "a", 0).unwrap();
        assert!(q.pending("room-b", "dad").unwrap().is_empty());
    }

    #[test]
    fn a_saved_room_loads_back_with_its_members() {
        let q = Queue::open_in_memory().unwrap();
        q.save_room("123456", 100, 1000).unwrap();
        q.add_member("123456", "mum").unwrap();
        q.add_member("123456", "dad").unwrap();
        q.add_member("123456", "dad").unwrap(); // a second join is ignored, not an error
        let rooms = q.load_rooms().unwrap();
        assert_eq!(rooms.len(), 1);
        let (code, created, expires, mut members) = rooms[0].clone();
        assert_eq!((code.as_str(), created, expires), ("123456", 100, 1000));
        members.sort();
        assert_eq!(members, vec!["dad", "mum"]);
    }

    #[test]
    fn purge_rooms_removes_only_expired_rooms_and_their_members() {
        let q = Queue::open_in_memory().unwrap();
        q.save_room("000001", 0, 500).unwrap();
        q.add_member("000001", "mum").unwrap();
        q.save_room("000002", 0, 5000).unwrap();
        q.add_member("000002", "dad").unwrap();
        assert_eq!(q.purge_rooms(1000).unwrap(), 1);
        let rooms = q.load_rooms().unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].0, "000002");
        assert_eq!(rooms[0].3, vec!["dad".to_string()]);
    }

    #[test]
    fn purge_drops_only_messages_past_retention() {
        let q = Queue::open_in_memory().unwrap();
        q.enqueue("r", "a", "b", "old", 0).unwrap();
        q.enqueue("r", "a", "b", "new", RETENTION_SECS + 10).unwrap();
        assert_eq!(q.purge(RETENTION_SECS + 20).unwrap(), 1);
        let left: Vec<String> = q.pending("r", "b").unwrap().into_iter().map(|p| p.payload).collect();
        assert_eq!(left, vec!["new"]);
    }
}
