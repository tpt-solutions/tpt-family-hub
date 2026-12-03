//! Configuration for tpt-cortex.
//!
//! Sources, in order of precedence (highest first):
//! 1. Environment variables (`TPT_*`, `WASABI_*`), for Docker and development.
//! 2. The Home Assistant add-on options file (`/data/options.json` by default).
//! 3. Built-in defaults.
//!
//! Wasabi keys are read here and never sent to the PWA. Keys must not be logged.

use serde::Deserialize;

use crate::s3::S3Config;

pub const DEFAULT_PORT: u16 = 9911;
pub const DEFAULT_DB_PATH: &str = "/data/cortex.sqlite3";
pub const DEFAULT_OPTIONS_PATH: &str = "/data/options.json";

/// Keys the Home Assistant add-on writes to options.json (see cortex/addon/config.json).
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct AddonOptions {
    pub wasabi_access_key: String,
    pub wasabi_secret_key: String,
    pub wasabi_region: String,
    pub wasabi_bucket: String,
    pub wasabi_endpoint: String,
    pub vapid_private: String,
    pub vapid_subject: String,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub port: u16,
    /// VAPID private key for Web Push (ADR 0023). None disables reminders delivery.
    pub vapid_private: Option<String>,
    pub vapid_subject: Option<String>,
    pub db_path: String,
    pub web_dir: Option<String>,
    pub s3: Option<S3Config>,
}

impl Config {
    /// Build the config from an env lookup and an optional options-file body.
    /// Taking the lookup as a parameter keeps this testable without touching the process environment.
    pub fn resolve(env: impl Fn(&str) -> Option<String>, options_json: Option<&str>) -> Result<Config, String> {
        let opts: AddonOptions = match options_json {
            Some(text) if !text.trim().is_empty() => {
                serde_json::from_str(text).map_err(|e| format!("options file is not valid JSON: {e}"))?
            }
            _ => AddonOptions::default(),
        };
        let pick = |env_name: &str, opt: &str| -> String {
            env(env_name).filter(|v| !v.is_empty()).unwrap_or_else(|| opt.to_owned())
        };

        let port = match env("TPT_PORT").filter(|v| !v.is_empty()) {
            Some(p) => p.parse::<u16>().map_err(|_| format!("TPT_PORT is not a port number: {p}"))?,
            None => DEFAULT_PORT,
        };

        let vapid_private = pick("TPT_VAPID_PRIVATE", &opts.vapid_private);
        let vapid_subject = pick("TPT_VAPID_SUBJECT", &opts.vapid_subject);
        let access_key = pick("WASABI_ACCESS_KEY", &opts.wasabi_access_key);
        let secret_key = pick("WASABI_SECRET_KEY", &opts.wasabi_secret_key);
        let bucket = pick("WASABI_BUCKET", &opts.wasabi_bucket);
        let region = or_default(pick("WASABI_REGION", &opts.wasabi_region), "us-east-1");
        // Default endpoint follows the region so the signing scope and the host agree.
        let endpoint = or_default(pick("WASABI_ENDPOINT", &opts.wasabi_endpoint), &format!("s3.{region}.wasabisys.com"));

        // Storage is optional. Partial configuration is an error, not a silent disable.
        let s3 = if access_key.is_empty() && secret_key.is_empty() && bucket.is_empty() {
            None
        } else if access_key.is_empty() || secret_key.is_empty() || bucket.is_empty() {
            return Err("Wasabi needs access key, secret key, and bucket together, or none of them".into());
        } else {
            Some(S3Config {
                access_key,
                secret_key,
                region,
                bucket,
                endpoint_host: endpoint,
            })
        };

        Ok(Config {
            port,
            vapid_private: Some(vapid_private).filter(|v| !v.trim().is_empty()),
            vapid_subject: Some(vapid_subject).filter(|v| !v.trim().is_empty()),
            db_path: env("TPT_DB").filter(|v| !v.is_empty()).unwrap_or_else(|| DEFAULT_DB_PATH.into()),
            web_dir: env("TPT_WEB_DIR").filter(|v| !v.is_empty()),
            s3,
        })
    }
}

fn or_default(value: String, default: &str) -> String {
    if value.is_empty() {
        default.to_owned()
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env_from(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| map.get(k).cloned()
    }

    #[test]
    fn defaults_with_no_storage_configured() {
        let cfg = Config::resolve(env_from(&[]), None).unwrap();
        assert_eq!(cfg.port, 9911);
        assert_eq!(cfg.db_path, DEFAULT_DB_PATH);
        assert!(cfg.s3.is_none());
        assert!(cfg.web_dir.is_none());
    }

    #[test]
    fn addon_options_supply_wasabi_settings() {
        let opts = r#"{"wasabi_access_key":"AK","wasabi_secret_key":"SK","wasabi_bucket":"family","wasabi_region":"ap-southeast-2"}"#;
        let cfg = Config::resolve(env_from(&[]), Some(opts)).unwrap();
        let s3 = cfg.s3.unwrap();
        assert_eq!(s3.bucket, "family");
        assert_eq!(s3.region, "ap-southeast-2");
        assert_eq!(s3.endpoint_host, "s3.ap-southeast-2.wasabisys.com");
    }

    #[test]
    fn environment_overrides_the_options_file() {
        let opts = r#"{"wasabi_access_key":"AK","wasabi_secret_key":"SK","wasabi_bucket":"old"}"#;
        let cfg = Config::resolve(env_from(&[("WASABI_BUCKET", "new"), ("TPT_PORT", "9999")]), Some(opts)).unwrap();
        assert_eq!(cfg.s3.unwrap().bucket, "new");
        assert_eq!(cfg.port, 9999);
    }

    #[test]
    fn partial_wasabi_configuration_is_an_error() {
        let err = Config::resolve(env_from(&[("WASABI_ACCESS_KEY", "AK")]), None).unwrap_err();
        assert!(err.contains("together"), "{err}");
    }

    #[test]
    fn invalid_options_json_is_reported() {
        assert!(Config::resolve(env_from(&[]), Some("{not json")).is_err());
    }

    #[test]
    fn bad_port_is_reported() {
        assert!(Config::resolve(env_from(&[("TPT_PORT", "http")]), None).is_err());
    }
}
