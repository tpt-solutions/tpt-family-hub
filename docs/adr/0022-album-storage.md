# ADR 0022: Album storage, compression, and transfer

Status: Accepted. Photos only in this version (see Scope).

## Context

The album holds family photos. Hub Mode has a Wasabi bucket behind tpt-cortex. P2P Mode has no
server, so photos move between devices directly. Phones take large pictures, and mobile storage
and links are limited.

## Decision

**Split.** Metadata and thumbnails live in the shared Yjs document. Photo bytes live elsewhere.

- Metadata (`album` map: id, time, who added it, size, favourites per device, album membership),
  albums (`albumList`) and comments (`albumComments`) are Yjs data, synced by the normal transports.
- The **thumbnail** is stored inline in the metadata as a WebP data URL (`thumbRef`), so every
  device shows the timeline without fetching anything. Thumbnails are at most 320 px on the long
  edge, roughly 10 to 30 KB each. This is the only image data in the document.
- **Hub Mode:** the full WebP is uploaded to Wasabi with a presigned PUT. tpt-cortex issues the URL
  to room members only (`GET /api/presign`, method `put`, key `photos/<id>.webp`). Other devices
  download on demand with a presigned GET when they open the photo. `storageKey` records the key.
- **P2P Mode:** the full WebP is kept as a Blob in an IndexedDB store named `blobs`, and `blobId`
  records it. Paired devices receive it through the chunked transfer below. A device that has not
  received it yet shows the thumbnail and says so.

**Compression budget.** Images are decoded, scaled so the longest edge is at most 2048 px, and
encoded as WebP. Quality starts at 0.9 and drops by 0.1 to a floor of 0.5. If that still exceeds
500 KB, the longest edge drops by a quarter (not below 640 px) and quality resets. If no setting
fits, the upload is refused with a message. Thumbnails use a 320 px edge at quality 0.8 and are not
budgeted. The budget loop is tested with a fake codec, so the browser encoder is the only untested
part.

**Transfer (P2P).** A photo is split into 16 KiB chunks. The manifest carries the total size, a
SHA-256 for each chunk, and a SHA-256 for the whole file. The receiver asks for the chunks it lacks,
rejects any chunk whose hash does not match (and asks again), and assembles only when every chunk is
present and the whole-file hash matches. A dropped chunk, a corrupted chunk and a link cut partway
through are each tested. Resume uses the set of chunks already held, so a reconnect does not restart
the transfer. The protocol is JSON messages with base64 chunk data, which keeps it simple and easy to
test. The channel wiring is not connected to the app yet (see Limits).

**Scope: photos only.** Video is not supported in this version. If it is added, it will be Hub-only,
because a phone video is far larger than the P2P budget, and it will have a stated size limit.
Nothing in the code path accepts video; the file input is `accept="image/*"`.

**Timeline.** Newest first, ties broken by id, so every device lists photos the same way. The
timeline loads 30 at a time, using an IntersectionObserver sentinel with a "Show more" button as the
fallback.

## Limits (stated honestly)

- **Thumbnails are not separately synced in Hub Mode.** They travel inside the metadata, the same
  way in both modes. There is no thumbnail object in Wasabi.
- **EXIF:** the pipeline re-encodes through a canvas, which writes a new WebP without the original
  metadata. We have not verified this on every browser, and we do not claim EXIF stripping as a
  guarantee. Location data in EXIF may therefore be removed in practice, but this is unverified.
- **P2P transfer is wired, with limits.** `exchange.js` runs one per session. It requests the full-size
  photos this device lacks (on link-up, and when the album changes), serves photos the peer asks for,
  and sends everything as `FRAME_TRANSFER` frames (`presence.js`). Transfers resume across reconnects:
  the receiver keeps its verified chunks. A manifest from a peer is checked before use (`validManifest`:
  at most 2 MB, consistent sizes and hashes). Messages are handled in arrival order, so a `sent` cannot
  overtake the chunks before it. Tested with a real `PeerSync` over a fake channel, including a corrupted
  chunk. Not yet tested over a real WebRTC channel. A photo added while apart arrives on the next link-up.
- **Photo arrival in the UI:** when a photo finishes arriving, the open photo view reloads it. A photo
  not yet on this device still shows its thumbnail and says so.
- **Hub Mode upload and download** are tested against a fake fetch and the presign contract. They
  have not been run against a live Wasabi bucket.
- **Storage limits:** the IndexedDB quota is the browser's. The per-device storage view from the plan
  is not built.
- **Deletion:** removing a photo deletes its metadata. The bytes in Wasabi and IndexedDB are not
  deleted yet.
- **Privacy:** photos in Hub Mode are stored unencrypted in Wasabi, under random keys, with access only
  through presigned links. They are not end-to-end encrypted. Encrypting photos before upload is a
  candidate for a later ADR; the vault (ADR 0021) is the place for sensitive documents.
