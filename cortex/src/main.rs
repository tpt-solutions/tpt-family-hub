use std::time::Duration;

use tpt_cortex::config::Config;
use tpt_cortex::queue::Queue;
use tpt_cortex::server::{self, AppState};

#[tokio::main]
async fn main() {
    // One-off: print a fresh VAPID key pair for the add-on options (docs/adr/0023).
    if std::env::args().nth(1).as_deref() == Some("vapid-generate") {
        match tpt_cortex::push::Vapid::generate() {
            Ok((private, public)) => {
                println!("TPT_VAPID_PRIVATE={private}");
                println!("TPT_VAPID_PUBLIC={public}");
                return;
            }
            Err(e) => {
                eprintln!("tpt-cortex: could not generate a VAPID key: {e}");
                std::process::exit(2);
            }
        }
    }

    let options = std::env::var("TPT_OPTIONS").unwrap_or_else(|_| tpt_cortex::config::DEFAULT_OPTIONS_PATH.into());
    let options_json = std::fs::read_to_string(&options).ok();
    let cfg = match Config::resolve(|k| std::env::var(k).ok(), options_json.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("tpt-cortex: configuration error: {e}");
            std::process::exit(2);
        }
    };

    if let Some(parent) = std::path::Path::new(&cfg.db_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let queue = match Queue::open(&cfg.db_path) {
        Ok(q) => q,
        Err(e) => {
            eprintln!("tpt-cortex: cannot open database {}: {e}", cfg.db_path);
            std::process::exit(2);
        }
    };

    // Wasabi keys are never printed. Only whether storage is configured is logged.
    eprintln!(
        "tpt-cortex {} listening on :{} (cloud storage: {})",
        env!("CARGO_PKG_VERSION"),
        cfg.port,
        if cfg.s3.is_some() { "configured" } else { "off" }
    );

    let state = match cfg.vapid_private.clone() {
        Some(private) => {
            let mut vapid = match tpt_cortex::push::Vapid::from_private_b64(&private) {
                Ok(v) => v,
                Err(e) => {
                    eprintln!("tpt-cortex: TPT_VAPID_PRIVATE is not a valid key: {e}");
                    std::process::exit(2);
                }
            };
            if let Some(subject) = cfg.vapid_subject.clone() {
                vapid.subject = subject;
            }
            eprintln!("tpt-cortex: reminders via Web Push enabled");
            AppState::with_vapid(queue, cfg.s3.clone(), vapid)
        }
        None => AppState::new(queue, cfg.s3.clone()),
    };
    spawn_housekeeping(state.clone());
    spawn_push_scheduler(state.clone());

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", cfg.port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("tpt-cortex: cannot bind port {}: {e}", cfg.port);
            std::process::exit(2);
        }
    };
    if let Err(e) = server::serve(listener, state, cfg.web_dir.clone()).await {
        eprintln!("tpt-cortex: server stopped: {e}");
        std::process::exit(1);
    }
}

/// Hourly: drop expired rooms and messages past retention.
fn spawn_housekeeping(state: std::sync::Arc<AppState>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            let now = (state.clock)();
            let purged_rooms = state
                .rooms
                .lock()
                .map(|mut r| r.purge(now))
                .unwrap_or(0);
            let purged_mail = state
                .queue
                .lock()
                .map(|q| {
                    let _ = q.purge_rooms(now);
                    q.purge(now as i64).unwrap_or(0)
                })
                .unwrap_or(0);
            if purged_rooms + purged_mail > 0 {
                eprintln!("tpt-cortex: housekeeping removed {purged_rooms} room(s), {purged_mail} message(s)");
            }
        }
    });
}

/// Every 30 seconds: send the reminders that are due (docs/adr/0023-reminders-web-push.md).
fn spawn_push_scheduler(state: std::sync::Arc<AppState>) {
    if state.vapid.is_none() {
        return;
    }
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tick.tick().await;
            let Some(vapid) = state.vapid.as_ref() else { continue };
            let now = (state.clock)();
            let report = tpt_cortex::push::sweep(&state.queue, vapid, now, |endpoint, headers, body| async move {
                tpt_cortex::push::deliver_http(&endpoint, &headers, &body).await
            })
            .await;
            if report.sent + report.retried + report.dropped > 0 {
                eprintln!(
                    "tpt-cortex: reminders sent {}, retry {}, dropped {}",
                    report.sent, report.retried, report.dropped
                );
            }
        }
    });
}
