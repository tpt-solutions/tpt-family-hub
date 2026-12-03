// Album tab: timeline with lazy loading, photo detail with favourites, comments and albums, and upload.
// Uses only the public functions of web/src/lib/album/. Design: docs/adr/0022-album-storage.md.
import { useEffect, useRef, useState } from 'preact/hooks';
import { newMessageId } from '../lib/chat/model.js';
import { bytesToBase64 } from '../lib/chat/dm.js';
import {
  addPhoto,
  toggleFavourite,
  createAlbum,
  addToAlbum,
  addComment,
  timelineSnapshot,
  commentsFor,
  albumsSnapshot,
  photo as photoById,
} from '../lib/album/doc.js';
import { pageAfter } from '../lib/album/timeline.js';
import { preparePhoto } from '../lib/album/image.js';
import { savePhotoBlob, loadPhotoBlob, uploadToHub, downloadFromHub } from '../lib/album/storage.js';

const PAGE = 30;

async function dataUrlOf(blob) {
  return `data:image/webp;base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}

function dateLabel(ms) {
  return new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * @param {{
 *   doc: import('yjs').Doc,
 *   identity: { deviceId: string, name: string },
 *   db: { putBlob: Function, getBlob: Function },
 *   mode: 'hub'|'p2p',
 *   hub?: { base: string, room: string, fetch?: typeof fetch },
 * }} props
 */
export function AlbumView({ doc, identity, db, mode, hub, arrivals = 0 }) {
  const [, setTick] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState(null);
  const [albumFilter, setAlbumFilter] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [newAlbum, setNewAlbum] = useState('');
  const sentinel = useRef(null);
  const me = identity.name || 'Family member';

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    doc.on('update', bump);
    return () => doc.off('update', bump);
  }, [doc]);

  const all = timelineSnapshot(doc).filter((p) => !albumFilter || p.albums.includes(albumFilter));
  const { items: shown } = pageAfter(all, null, limit);
  const hasMore = shown.length < all.length;
  const albums = albumsSnapshot(doc);

  // Lazy loading: reveal the next page when the sentinel scrolls into view. Without IntersectionObserver, use the button.
  useEffect(() => {
    if (!hasMore || !sentinel.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + PAGE);
    });
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [hasMore, shown.length]);

  async function upload(file) {
    setError('');
    setBusy('Preparing photo…');
    try {
      const { full, thumb, takenAt } = await preparePhoto(file);
      const id = newMessageId();
      const thumbRef = await dataUrlOf(thumb.blob);
      let storageKey = null;
      let blobId = null;
      if (mode === 'hub') {
        if (!hub) throw new Error('The hub is not connected.');
        setBusy('Uploading…');
        storageKey = await uploadToHub({ fetch: hub.fetch, base: hub.base, room: hub.room, device: identity.deviceId }, { photoId: id, blob: full.blob });
      } else {
        setBusy('Saving on this device…');
        blobId = await savePhotoBlob(db, id, full.blob);
      }
      addPhoto(doc, { id, takenAt, addedBy: me, width: full.width, height: full.height, thumbRef, storageKey, blobId });
      setOpenId(id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  const open = openId ? photoById(doc, openId) : null;

  return (
    <section class="album" aria-label="Album">
      <header class="chat-head">
        <h2>Album</h2>
        <label class="upload">
          Add a photo
          <input type="file" accept="image/*" onChange={(e) => e.currentTarget.files?.[0] && upload(e.currentTarget.files[0])} />
        </label>
        {busy && <span class="meta" role="status">{busy}</span>}
      </header>
      {error && <p class="error" role="alert">{error}</p>}

      <div class="album-bar">
        <label for="album-filter">Show</label>
        <select id="album-filter" value={albumFilter} onChange={(e) => { setAlbumFilter(e.currentTarget.value); setLimit(PAGE); }}>
          <option value="">All photos</option>
          {albums.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <form
          class="inline-edit"
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            try {
              createAlbum(doc, { id: newMessageId(), name: newAlbum, createdBy: me });
              setNewAlbum('');
            } catch (err) {
              setError(err.message);
            }
          }}
        >
          <label class="sr-only" for="new-album">New album name</label>
          <input id="new-album" value={newAlbum} onInput={(e) => setNewAlbum(e.currentTarget.value)} placeholder="New album" maxLength={80} />
          <button type="submit" disabled={!newAlbum.trim()}>Create album</button>
        </form>
      </div>

      {all.length === 0 && <p class="muted">No photos yet. Add one above.</p>}
      <ul class="photo-grid" aria-label="Photos, newest first">
        {shown.map((p) => (
          <li key={p.id}>
            <button type="button" class="photo-tile" onClick={() => setOpenId(p.id)} aria-label={`Photo from ${dateLabel(p.takenAt)}, added by ${p.addedBy ?? 'someone'}`}>
              {p.thumbRef ? <img src={p.thumbRef} alt="" loading="lazy" /> : <span class="muted">No preview</span>}
            </button>
          </li>
        ))}
      </ul>
      {hasMore && (
        <div ref={sentinel} class="load-more">
          <button type="button" onClick={() => setLimit((n) => n + PAGE)}>Show more</button>
        </div>
      )}

      {open && (
        <PhotoDetail
          key={open.id}
          doc={doc}
          photo={open}
          albums={albums}
          identity={identity}
          me={me}
          db={db}
          mode={mode}
          hub={hub}
          arrivals={arrivals}
          onClose={() => setOpenId(null)}
        />
      )}
    </section>
  );
}

function PhotoDetail({ doc, photo, albums, identity, me, db, mode, hub, arrivals, onClose }) {
  const [src, setSrc] = useState(null);
  const [status, setStatus] = useState('');
  const [body, setBody] = useState('');
  const [albumId, setAlbumId] = useState('');
  const [error, setError] = useState('');
  const comments = commentsFor(doc, photo.id);
  const favourite = photo.favouritedBy.includes(identity.deviceId);

  useEffect(() => {
    let url = null;
    let cancelled = false;
    (async () => {
      try {
        let blob = null;
        if (photo.blobId) blob = await loadPhotoBlob(db, photo.blobId);
        else if (photo.storageKey && hub) {
          setStatus('Loading full size…');
          blob = await downloadFromHub({ fetch: hub.fetch, base: hub.base, room: hub.room, device: identity.deviceId }, photo.storageKey);
        }
        if (blob && !cancelled) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      } catch {
        // Fall back to the thumbnail below.
      } finally {
        if (!cancelled) setStatus('');
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.id, photo.blobId, arrivals]);

  function run(fn) {
    setError('');
    try {
      fn();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <aside class="photo-detail" aria-label="Photo">
      <header class="chat-head">
        <h3>{dateLabel(photo.takenAt)}</h3>
        <button type="button" class="ghost" onClick={onClose}>Close</button>
      </header>
      {src ? <img class="photo-full" src={src} alt={`Photo added by ${photo.addedBy ?? 'someone'}`} /> : photo.thumbRef ? <img class="photo-full" src={photo.thumbRef} alt="Preview. The full-size photo is not on this device yet." /> : null}
      {status && <p class="meta" role="status">{status}</p>}
      {!src && photo.blobId && <p class="meta">Full size is not on this device yet. It arrives when a paired device sends it.</p>}
      {error && <p class="error" role="alert">{error}</p>}

      <div class="row">
        <button type="button" aria-pressed={favourite} onClick={() => run(() => toggleFavourite(doc, photo.id, identity.deviceId))}>
          {favourite ? '★ Favourited' : '☆ Favourite'}
        </button>
        <span class="meta">{photo.favouritedBy.length} favourite{photo.favouritedBy.length === 1 ? '' : 's'}</span>
      </div>

      <p class="meta">In albums: {photo.albums.map((id) => albums.find((a) => a.id === id)?.name).filter(Boolean).join(', ') || 'none'}</p>
      <form class="inline-edit" onSubmit={(e) => { e.preventDefault(); run(() => { addToAlbum(doc, photo.id, albumId); setAlbumId(''); }); }}>
        <label for="add-album">Add to album</label>
        <select id="add-album" value={albumId} onChange={(e) => setAlbumId(e.currentTarget.value)}>
          <option value="">Choose an album</option>
          {albums.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <button type="submit" disabled={!albumId}>Add</button>
      </form>

      <section aria-label="Comments">
        <h4>Comments</h4>
        <ul>
          {comments.map((c) => (
            <li key={c.id}><strong>{c.by ?? 'Family member'}:</strong> {c.body}</li>
          ))}
          {comments.length === 0 && <li class="muted">No comments yet.</li>}
        </ul>
        <form class="inline-edit" onSubmit={(e) => { e.preventDefault(); run(() => { addComment(doc, { photoId: photo.id, commentId: newMessageId(), body, by: me }); setBody(''); }); }}>
          <label class="sr-only" for="comment-body">Comment</label>
          <input id="comment-body" value={body} maxLength={1000} onInput={(e) => setBody(e.currentTarget.value)} placeholder="Add a comment" />
          <button type="submit" disabled={!body.trim()}>Comment</button>
        </form>
      </section>
    </aside>
  );
}
