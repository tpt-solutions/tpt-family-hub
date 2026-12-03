// Delta sync on (re)connect: send a state vector, receive only what the other side lacks (TPT Solutions, MIT OR Apache-2.0).
//
// Each side sends its state vector (a compact summary of what it has) when a link comes up. The other side
// replies with the updates that the vector does not cover, instead of its whole document. Both sides send
// a vector, so both get the diff they are missing. A duplicate or stale reply is harmless: Yjs ignores
// updates it already has.

import * as Y from 'yjs';
import { frame, FRAME_DOC, FRAME_STATE } from './presence.js';

/** The frame a device sends when a link comes up: its state vector. */
export function stateVectorFrame(doc) {
  return frame(FRAME_STATE, Y.encodeStateVector(doc));
}

/**
 * The frame that answers a state vector: every update the sender of the vector lacks.
 * Throws if the vector is malformed; callers drop the frame in that case.
 */
export function diffFrameFor(doc, remoteStateVector) {
  return frame(FRAME_DOC, Y.encodeStateAsUpdate(doc, remoteStateVector));
}
