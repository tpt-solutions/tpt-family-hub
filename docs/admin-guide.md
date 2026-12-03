# Admin guide: running tpt-cortex

For whoever keeps the family hub running. The hub is optional: without it the app works in P2P Mode.

Written for: the person who installs and maintains the hub at home.

## What the hub does

tpt-cortex is one small program. It:

- serves the web app over HTTP on port 9911 (`/`, `/api/health`, `/api/presign`);
- runs the signalling WebSocket at `/ws`, which lets devices find each other, join a room, and relay sync messages;
- queues messages for devices that are offline, in a SQLite file, until they reconnect and acknowledge them;
- optionally issues short-lived presigned Wasabi URLs for photo upload and download.

It does not store the family's data permanently. Chat, lists and calendar live on the family's devices, and the hub relays and briefly queues them.

## What the hub can and cannot read

Read this before deciding where the hub runs.

| Data | Visible to the hub? |
|------|---------------------|
| Chat messages in the family rooms (`#general`, `#parents`, `#kids`) | **Yes, in plain form** while they are relayed or queued |
| Lists and calendar updates | **Yes, in plain form** while they are relayed or queued |
| Direct messages | No. Sealed end to end (ADR 0017) |
| Vault entries and vault key | No. Sealed with a key the hub never has (ADR 0021) |
| Room codes | Yes. The hub needs them to route joins |
| Device public keys and which room each device is in | Yes, while connected |
| Client IP addresses | Yes, used for the failed-join limit |

The hub is therefore trusted with family chat, lists and calendar content in transit and in its queue. Run it only on hardware you control. Do not expose port 9911 to the internet.

## Install and run

Choose one:

- **Home Assistant add-on:** see [cortex/addon/DOCS.md](../cortex/addon/DOCS.md) for the add-on steps and its options.
- **Container:** build from `cortex/addon/Dockerfile`. The image expects the web app built first (`mesh/pkg` present) and sets `TPT_WEB_DIR=/app/web`. **The Docker build has not been verified in this repository** (no Docker engine was available for the last test run).
- **Binary:** `cargo build -p tpt-cortex --release`, then run `target/release/tpt-cortex` with `TPT_WEB_DIR` pointing at a built `web/dist`.

Check it is up:

```
curl http://<host>:9911/api/health
```

## Configuration

Settings come from three places. Highest precedence first:

1. Environment variables.
2. The add-on options file, `/data/options.json` by default (`TPT_OPTIONS` changes the path).
3. Built-in defaults.

| Setting | Environment variable | Options key | Default |
|---------|----------------------|-------------|---------|
| Listen port | `TPT_PORT` | (none) | `9911` |
| Queue database | `TPT_DB` | (none) | `/data/cortex.sqlite3` |
| Web app directory | `TPT_WEB_DIR` | (none) | not set: the app is not served |
| Options file | `TPT_OPTIONS` | (none) | `/data/options.json` |
| Wasabi access key | `WASABI_ACCESS_KEY` | `wasabi_access_key` | empty |
| Wasabi secret key | `WASABI_SECRET_KEY` | `wasabi_secret_key` | empty |
| Wasabi bucket | `WASABI_BUCKET` | `wasabi_bucket` | empty |
| Wasabi region | `WASABI_REGION` | `wasabi_region` | `us-east-1` |
| Wasabi endpoint | `WASABI_ENDPOINT` | `wasabi_endpoint` | `s3.<region>.wasabisys.com` |

An invalid port, or an options file that is not JSON, stops the hub with a message. The secret key is never logged.

### Wasabi (photo storage, optional)

Set the access key, secret key and bucket **together, or not at all**. A partial configuration stops the hub with an error, rather than silently turning storage off.

Use a Wasabi user that can access only the family bucket. The hub signs presigned URLs for at most one hour (`DEFAULT_EXPIRES_SECS` is 900 seconds). The app never receives the keys.

Photo storage is **not yet verified against a real Wasabi bucket**. The signing code is checked against the AWS documentation example vector, and the protocol is tested with a fake, but no end-to-end upload has been run against Wasabi.

## Rooms

- A room is created by the first device, and gets a 6-digit code.
- A room lives for **24 hours** (`ROOM_TTL_SECS`).
- **Rooms are held in memory.** If the hub restarts, every room is gone. Devices reconnect automatically, but their room has to be created again, and the other devices join with the new code. The app shows "Could not rejoin the family room" when this happens. This is a known limit: see the degradation test in `cortex/tests/degrade.test.mjs`.
- Joins are rate limited: after 5 wrong codes from one address in a 10-minute window, that address is refused for the rest of the window. All devices on the same Wi-Fi share one address, so a family member who mistypes several times may have to wait.

## The queue

- Messages for offline devices are stored in the SQLite file at `TPT_DB`.
- A message is deleted when the recipient acknowledges it.
- Anything older than **7 days** is removed by the hourly housekeeping (`RETENTION_SECS`).
- A single WebSocket frame may be at most **256 KiB** (`MAX_FRAME_BYTES`). Larger updates are refused.

### Backing up the queue

Back up the queue only if you need undelivered messages to survive a disk failure. Most of the time the devices hold the full state, and a lost queue heals when devices reconnect and exchange full state.

To back up safely, stop the hub, copy the file, and start it again. Copying a live SQLite file can produce an inconsistent copy. Also copy `cortex.sqlite3-wal` and `-shm` if they exist, or stop the hub first so they are merged.

Devices keep their own complete copies, so the family's data is not lost if the hub's queue is.

## Security notes

- Serve the hub on the LAN only. The WebSocket and HTTP are plain `ws://` and `http://`. There is no TLS in the hub.
- Device identity is not authenticated by the hub. The room code is the only gate, so treat codes as secrets. Do not post them in public.
- TURN (a relay for devices behind strict carrier NAT) is not included. Those devices must use P2P Mode.
- Keep the Wasabi secret in the add-on options or environment, never in the repository.

## Tests you can run

From a checkout with Rust and Node 22:

```
cargo build -p tpt-cortex
node --test cortex/tests/protocol.test.mjs
node --test cortex/tests/chat-sync.test.mjs
node --test cortex/tests/degrade.test.mjs
```

`protocol.test.mjs` and `chat-sync.test.mjs` pass. `degrade.test.mjs` fails at the final assertion on the current code, because rooms are not kept across a restart (see Rooms above).

## Home Assistant

Installation, options and the add-on store entry are in [cortex/addon/DOCS.md](../cortex/addon/DOCS.md). The add-on runs the same binary. Its `/data` folder holds the queue and the options file.

## Synology NAS

There is no Synology package (SPK). A Container Manager project is provided instead: `docs/synology/docker-compose.yml` and `docs/synology/.env.example`. The Compose file parses, and it is built from the same image and environment variables as the add-on. **It has not been run on a Synology.** Treat these steps as untested until this section says otherwise.

1. Build and publish the image from a machine with Docker, or export it with `docker save`. Set `image` in the Compose file to a name your NAS can pull or import.
2. Create `/volume1/docker/tpt-cortex/data` for the room database.
3. Copy `.env.example` to `.env` in `/volume1/docker/tpt-cortex/`, fill in the values, and keep it private.
4. In Container Manager, create a Project from the Compose file. Keep port 9911 on the LAN only.
