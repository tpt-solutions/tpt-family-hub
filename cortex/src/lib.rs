//! tpt-cortex: optional companion daemon for tpt-family-hub (TPT Solutions, MIT OR Apache-2.0).
//!
//! Provides WebSocket signalling, a delayed-sync message queue, room codes, and
//! presigned Wasabi URLs. Wasabi credentials stay on the server.

pub mod config;
pub mod push;
pub mod push_store;
pub mod queue;
pub mod rooms;
pub mod s3;
pub mod server;
