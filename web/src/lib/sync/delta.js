// Delta sync on (re)connect: send a state vector, receive only what the other side lacks (TPT Solutions, MIT OR Apache-2.0).
// Design: docs/adr/0026-delta-sync.md.
//
// A state vector frame is FRAME_STATE with a one-byte flag and the vector:
//   flag 1 = "I just connected: please send me what I lack, and tell me what you have" (an announce)
//   flag 0 = "here is my vector" (a reply to an announce; the receiver sends a diff and does not reply again)
//
// Each side announces when its link comes up. A receiver of an announce answers with a diff AND its own vector
// (flag 0). So the exchange completes whichever side was listening first: a vector that arrives before the
// other side is listening is answered by that side's own announce, and vice versa. Duplicate updates are harmless.

import * as Y from 'yjs';
import { frame, FRAME_DOC, FRAME_STATE } from './presence.js';

const ANNOUNCE = 1;
const REPLY = 0;

function vectorFrame(doc, flag) {
  const sv = Y.encodeStateVector(doc);
  const body = new Uint8Array(sv.length + 1);
  body[0] = flag;
  body.set(sv, 1);
  return frame(FRAME_STATE, body);
}

/** The frame a device sends when a link comes up. */
export function announceFrame(doc) {
  return vectorFrame(doc, ANNOUNCE);
}

/** Decode a FRAME_STATE body into its flag and vector. Throws on an empty or unknown body. */
export function parseVector(body) {
  if (!(body instanceof Uint8Array) || body.length < 2) throw new Error('empty state vector');
  const flag = body[0];
  if (flag !== ANNOUNCE && flag !== REPLY) throw new Error(`unknown state vector flag ${flag}`);
  return { announce: flag === ANNOUNCE, vector: body.subarray(1) };
}

/** The frame that answers a state vector: every update the sender of the vector lacks. */
export function diffFrameFor(doc, remoteStateVector) {
  return frame(FRAME_DOC, Y.encodeStateAsUpdate(doc, remoteStateVector));
}

/** The vector frame sent back after an announce. It does not ask for another reply. */
export function replyFrameFor(doc) {
  return vectorFrame(doc, REPLY);
}
