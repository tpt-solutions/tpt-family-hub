// Photo pipeline: decode, resize, compress to WebP under a size budget, and make a thumbnail (TPT Solutions, MIT OR Apache-2.0).
// Scope and limits: docs/adr/0022-album-storage.md. Codec is injected so the budget loop is testable without a browser.

export const MAX_EDGE = 2048;
export const THUMB_EDGE = 320;
export const BUDGET_BYTES = 500 * 1024;
const START_QUALITY = 0.9;
const MIN_QUALITY = 0.5;
const QUALITY_STEP = 0.1;
const MIN_EDGE = 640;

/**
 * Browser codec: createImageBitmap and OffscreenCanvas. Throws when the browser cannot encode WebP,
 * rather than storing a PNG under a .webp name.
 */
export function browserCodec() {
  return {
    async decode(file) {
      const bitmap = await createImageBitmap(file);
      return { width: bitmap.width, height: bitmap.height, source: bitmap };
    },
    async encode(decoded, { maxEdge, quality }) {
      const scale = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height));
      const width = Math.max(1, Math.round(decoded.width * scale));
      const height = Math.max(1, Math.round(decoded.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d').drawImage(decoded.source, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
      if (blob.type !== 'image/webp') throw new Error('This browser cannot save photos as WebP.');
      return { blob, width, height };
    },
  };
}

/**
 * Encode under the budget. Lowers quality first, then the longest edge, until the blob fits.
 * @returns {Promise<{ blob: Blob, width: number, height: number, quality: number, maxEdge: number, attempts: number }>}
 */
export async function compressToBudget(decoded, { codec, budget = BUDGET_BYTES, maxEdge = MAX_EDGE } = {}) {
  let edge = maxEdge;
  let quality = START_QUALITY;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const out = await codec.encode(decoded, { maxEdge: edge, quality });
    if (out.blob.size <= budget) return { ...out, quality, maxEdge: edge, attempts };
    if (quality - QUALITY_STEP >= MIN_QUALITY - 1e-9) {
      quality = Math.round((quality - QUALITY_STEP) * 100) / 100;
    } else if (edge * 0.75 >= MIN_EDGE) {
      edge = Math.round(edge * 0.75);
      quality = START_QUALITY;
    } else {
      throw new Error('This photo could not be made small enough. Try a smaller picture.');
    }
  }
}

/** A square-bounded thumbnail (longest edge THUMB_EDGE). Not budgeted: thumbnails are small. */
export async function makeThumbnail(decoded, { codec }) {
  return codec.encode(decoded, { maxEdge: THUMB_EDGE, quality: 0.8 });
}

/** Full pipeline for one picked file. */
export async function preparePhoto(file, { codec = browserCodec(), budget = BUDGET_BYTES } = {}) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a picture file.');
  const decoded = await codec.decode(file);
  const full = await compressToBudget(decoded, { codec, budget });
  const thumb = await makeThumbnail(decoded, { codec });
  return { full, thumb, takenAt: file.lastModified || Date.now() };
}
