# tpt-cortex

tpt-cortex is the optional hub for tpt-family-hub. With it running, the family
app uses **Hub Mode**: devices find each other without copying links, messages
queue until a device comes back online, and photos can be stored in Wasabi.

Without it the app still works in **P2P Mode**, with devices linked by Magic
Links over SMS or WhatsApp.

## Install

1. In Home Assistant, open **Settings → Add-ons → Add-on store**.
2. Add this repository, then install **tpt-cortex**.
3. Start the add-on. Check the log for `listening on :9911`.
4. Open `http://<home-assistant-ip>:9911/` on a phone on the same Wi-Fi. The badge
   should read **Hub**.

## Configure Wasabi (optional)

Photo storage is off until you fill in these options:

| Option | Meaning |
|--------|---------|
| `wasabi_access_key` | Access key ID for a Wasabi user with access to one bucket |
| `wasabi_secret_key` | Secret key for that user (stored as a password field) |
| `wasabi_bucket` | Bucket name used for family photos |
| `wasabi_region` | Region of the bucket, for example `us-east-1` or `ap-southeast-2` |
| `wasabi_endpoint` | Leave empty to use `s3.<region>.wasabisys.com` |

Set all three of the key, secret, and bucket, or none of them. Partial
configuration stops the add-on with an error.

The keys never leave the add-on. The app asks the hub for short-lived
presigned URLs (at most one hour) for each upload or download.

## Rooms

- The first device creates a room and gets a 6-digit code.
- Other devices enter that code to join. A room stays open for 24 hours.
- After 5 wrong codes from the same address within 10 minutes, that address is
  blocked from joining for the rest of the window. Devices on the same Wi-Fi
  share an address, so a family member who mistypes several times may need to
  wait 10 minutes.

## Data

- `/data/cortex.sqlite3` holds the delayed-sync queue. Messages are deleted when
  the recipient acknowledges them, and anything older than 7 days is dropped.
- What the server can read: it relays the shared family data (chat rooms, lists,
  calendar, album metadata) in plain form, because it has to merge it between devices.
  Direct messages and vault entries are encrypted on the devices, so the server cannot
  read them. The server also sees which device ids share a room and when they connect.
- Rooms and their members are saved in the same database, so a restart of the add-on
  keeps them. Devices reconnect and rejoin automatically. If a room has expired (after 24
  hours), devices must enter the code again.
- Reminder times and tags are stored for push notifications. The hub never receives
  event titles, and push messages carry only generic text.

## Ports

- `9911/tcp`: the web app and signalling WebSocket (`/ws`). Keep it on the LAN.
  Do not forward it through your router.

## Known limits

- TURN relay is not included. Devices behind strict mobile carrier NAT may not
  connect in Hub Mode and will need P2P Mode.
- Device identity is not authenticated by the server yet. The room code is the
  only gate, so treat it as a secret.
