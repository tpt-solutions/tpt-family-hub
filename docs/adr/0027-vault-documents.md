# ADR 0027: Family documents in the vault

Status: Accepted (defaults chosen by the implementer; the owner may change them).

## Context

The todo asks for family recipes and documents, encrypted, in Hub Mode (Wasabi) and P2P Mode (IndexedDB).
Three choices were open: what the relay and hub may learn, how large a document may be, and how a locked
device knows which document bytes to fetch.

## Decision

- **Encrypted with the vault key.** A document's bytes are sealed with `mesh.vaultSeal` (the vault key,
  ADR 0021). The associated data binds them to their vault entry id, so bytes cannot be moved between
  entries. Another vault's key cannot open them.
- **Name, type and size live in the sealed vault entry**, not in the clear. The Yjs document holds only
  the sealed record. A test checks that the encoded document does not contain the name or the MIME type.
- **Where the bytes live.** P2P Mode: sealed bytes in the IndexedDB `blobs` store, under blob id
  `doc-<entry id>`. Paired devices fetch them through the photo exchange (ADR 0022), so the same chunked,
  hash-checked transfer serves photos and documents. Hub Mode: the sealed bytes are also PUT to Wasabi,
  under `documents/doc-<entry id>.bin`, through the existing presigned URL path. A device that does not
  hold the bytes downloads them with a presigned GET when it opens the document.
- **No plaintext index of document blobs.** The exchange learns which document blobs to fetch from the
  unlocked vault, through `extraBlobIds`. The UI supplies the list while the vault is unlocked and clears
  it on lock. The hub and relays therefore see no list of document ids.
- **Limits:** PDF, WebP, JPEG or PNG only; at most 2 MB (the photo transfer ceiling, `MAX_PHOTO_BYTES`);
  names up to 120 characters.

## Consequences

- A device with the vault locked does not fetch documents. It cannot read them anyway, and they arrive
  on the first link-up after unlock.
- The hub learns the approximate size of each document (the size of the sealed object), and the random
  object key. It does not learn names, types or the number of documents, except by counting objects in
  the bucket.
- Deleting a document removes its vault entry and its bytes on the device that deleted it. Other devices
  keep their sealed copy until they are told (see Limits). The Wasabi object is not deleted, as with photos.
- The sealed bytes are visible to every device that holds the vault key and the bytes. That is the family.

## Limits (stated honestly)

- Deletion does not reach other devices' storage or Wasabi. A peer keeps its sealed copy until a cleanup
  is written. Those copies stay unreadable without the vault key and without the vault entry.
- Not tested on devices or against a live bucket. Hub upload and download use the same presign contract as
  photos (ADR 0022) and are tested with fake fetch only.
- The Open button decrypts in memory and offers a save link. It does not render inside the app.
