//! SQLite tables for Web Push (docs/adr/0023-reminders-web-push.md). They live in the same
//! database as the message queue, through the queue's connection.
//!
//! `push_subscriptions`: one browser subscription per device.
//! `push_reminders`: a due time and a tag per reminder. No event title or other content is stored.

use rusqlite::{params, Connection, OptionalExtension};

/// Pending reminders allowed per device. Further schedules are refused.
pub const MAX_PENDING_PER_DEVICE: i64 = 200;
/// Send attempts before a reminder is dropped.
pub const MAX_ATTEMPTS: i64 = 3;

pub fn create_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS push_subscriptions (
             device   TEXT PRIMARY KEY,
             endpoint TEXT NOT NULL,
             p256dh   TEXT NOT NULL,
             auth     TEXT NOT NULL,
             created  INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS push_reminders (
             id       INTEGER PRIMARY KEY AUTOINCREMENT,
             device   TEXT    NOT NULL,
             due_at   INTEGER NOT NULL,
             tag      TEXT    NOT NULL,
             attempts INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS push_reminders_due ON push_reminders (due_at);",
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subscription {
    pub device: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Due {
    pub id: i64,
    pub device: String,
    pub tag: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ScheduleError {
    NoSubscription,
    TooMany,
    Db(String),
}

pub fn upsert_subscription(conn: &Connection, sub: &Subscription, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO push_subscriptions (device, endpoint, p256dh, auth, created) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(device) DO UPDATE SET endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth",
        params![sub.device, sub.endpoint, sub.p256dh, sub.auth, now],
    )?;
    Ok(())
}

pub fn subscription(conn: &Connection, device: &str) -> rusqlite::Result<Option<Subscription>> {
    conn.query_row(
        "SELECT device, endpoint, p256dh, auth FROM push_subscriptions WHERE device = ?1",
        params![device],
        |r| {
            Ok(Subscription {
                device: r.get(0)?,
                endpoint: r.get(1)?,
                p256dh: r.get(2)?,
                auth: r.get(3)?,
            })
        },
    )
    .optional()
}

/// Remove a device's subscription and all of its pending reminders.
pub fn remove_device(conn: &Connection, device: &str) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM push_reminders WHERE device = ?1", params![device])?;
    conn.execute("DELETE FROM push_subscriptions WHERE device = ?1", params![device])
}

/// Queue a reminder for `device` at `due_at` (Unix seconds). Returns its id.
pub fn schedule(conn: &Connection, device: &str, due_at: i64, tag: &str) -> Result<i64, ScheduleError> {
    let db = |e: rusqlite::Error| ScheduleError::Db(e.to_string());
    let subscribed: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM push_subscriptions WHERE device = ?1)", params![device], |r| r.get(0))
        .map_err(db)?;
    if !subscribed {
        return Err(ScheduleError::NoSubscription);
    }
    let pending: i64 = conn
        .query_row("SELECT COUNT(*) FROM push_reminders WHERE device = ?1", params![device], |r| r.get(0))
        .map_err(db)?;
    if pending >= MAX_PENDING_PER_DEVICE {
        return Err(ScheduleError::TooMany);
    }
    conn.execute(
        "INSERT INTO push_reminders (device, due_at, tag) VALUES (?1, ?2, ?3)",
        params![device, due_at, tag],
    )
    .map_err(db)?;
    Ok(conn.last_insert_rowid())
}

/// Reminders due at or before `now`, oldest first.
pub fn due(conn: &Connection, now: i64, limit: i64) -> rusqlite::Result<Vec<Due>> {
    let mut stmt = conn.prepare(
        "SELECT id, device, tag FROM push_reminders WHERE due_at <= ?1 ORDER BY due_at, id LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![now, limit], |r| {
        Ok(Due {
            id: r.get(0)?,
            device: r.get(1)?,
            tag: r.get(2)?,
        })
    })?;
    rows.collect()
}

pub fn delete_reminder(conn: &Connection, id: i64) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM push_reminders WHERE id = ?1", params![id])
}

/// Count a failed attempt. Returns true when the reminder was dropped for good.
pub fn record_failure(conn: &Connection, id: i64) -> rusqlite::Result<bool> {
    conn.execute("UPDATE push_reminders SET attempts = attempts + 1 WHERE id = ?1", params![id])?;
    let attempts: i64 = conn.query_row("SELECT attempts FROM push_reminders WHERE id = ?1", params![id], |r| r.get(0))?;
    if attempts >= MAX_ATTEMPTS {
        delete_reminder(conn, id)?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        create_tables(&conn).unwrap();
        conn
    }

    fn sub(device: &str) -> Subscription {
        Subscription {
            device: device.into(),
            endpoint: format!("http://push.test/{device}"),
            p256dh: "p".into(),
            auth: "a".into(),
        }
    }

    #[test]
    fn a_reminder_needs_a_subscription() {
        let conn = db();
        assert_eq!(schedule(&conn, "dev", 100, "t"), Err(ScheduleError::NoSubscription));
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        assert!(schedule(&conn, "dev", 100, "t").is_ok());
    }

    #[test]
    fn due_returns_only_reminders_whose_time_has_come() {
        let conn = db();
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        schedule(&conn, "dev", 100, "soon").unwrap();
        schedule(&conn, "dev", 500, "later").unwrap();
        let now_due = due(&conn, 200, 10).unwrap();
        assert_eq!(now_due.iter().map(|d| d.tag.as_str()).collect::<Vec<_>>(), vec!["soon"]);
    }

    #[test]
    fn a_device_is_capped_at_200_pending_reminders() {
        let conn = db();
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        for i in 0..MAX_PENDING_PER_DEVICE {
            schedule(&conn, "dev", 1000 + i, "t").unwrap();
        }
        assert_eq!(schedule(&conn, "dev", 5, "t"), Err(ScheduleError::TooMany));
        upsert_subscription(&conn, &sub("other"), 0).unwrap();
        assert!(schedule(&conn, "other", 5, "t").is_ok(), "the cap is per device");
    }

    #[test]
    fn a_reminder_is_dropped_after_three_failed_attempts() {
        let conn = db();
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        let id = schedule(&conn, "dev", 0, "t").unwrap();
        assert_eq!(record_failure(&conn, id), Ok(false));
        assert_eq!(record_failure(&conn, id), Ok(false));
        assert_eq!(record_failure(&conn, id), Ok(true));
        assert!(due(&conn, 10, 10).unwrap().is_empty());
    }

    #[test]
    fn removing_a_device_clears_its_subscription_and_reminders() {
        let conn = db();
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        schedule(&conn, "dev", 0, "t").unwrap();
        remove_device(&conn, "dev").unwrap();
        assert!(subscription(&conn, "dev").unwrap().is_none());
        assert!(due(&conn, 10, 10).unwrap().is_empty());
    }

    #[test]
    fn subscribing_again_replaces_the_endpoint() {
        let conn = db();
        upsert_subscription(&conn, &sub("dev"), 0).unwrap();
        let mut newer = sub("dev");
        newer.endpoint = "http://push.test/new".into();
        upsert_subscription(&conn, &newer, 1).unwrap();
        assert_eq!(subscription(&conn, "dev").unwrap().unwrap().endpoint, "http://push.test/new");
    }
}
