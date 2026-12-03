// Magic Link pairing for P2P Mode (TPT Solutions, MIT OR Apache-2.0).
//
// Flow (docs/adr/0011-magic-link-format.md):
//   Alice: createJoinLink(pc)            -> send the link to Bob by SMS or WhatsApp
//   Bob:   createReplyLink(pc, link)     -> send the reply link back to Alice
//   Alice: acceptReplyLink(pc, reply)    -> data channel opens
//
// No ICE servers are configured, so only host candidates are gathered. No
// address is sent to a third party.

import { loadMesh } from '../mesh/index.js';

export const ICE_TIMEOUT_MS = 4000;
export const DATA_CHANNEL_LABEL = 'tpt-family';

/**
 * Resolve once ICE gathering completes, or after `timeoutMs` with whatever candidates exist.
 * Waiting for gathering to finish means the SDP carries every candidate, so one paste is enough.
 *
 * @param {RTCPeerConnection} pc
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export function waitForIceComplete(pc, timeoutMs = ICE_TIMEOUT_MS) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let timer;
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

/**
 * Start a pairing: create an offer and return a `#join=` link.
 * @param {RTCPeerConnection} pc
 * @returns {Promise<string>}
 */
export async function createJoinLink(pc, { onChannel } = {}) {
  // A data channel makes the offer include a data section. Create it before the offer.
  const channel = pc.createDataChannel(DATA_CHANNEL_LABEL);
  onChannel?.(channel);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceComplete(pc);
  const mesh = await loadMesh();
  return mesh.encodeJoinLink(pc.localDescription.sdp);
}

/**
 * Answer someone's join link and return the `#reply=` link to send back.
 * @param {RTCPeerConnection} pc
 * @param {string} joinText The full link, or just its fragment.
 * @returns {Promise<string>}
 */
export async function createReplyLink(pc, joinText, { onChannel } = {}) {
  const mesh = await loadMesh();
  const decoded = decodeOrExplain(mesh, joinText);
  if (decoded.kind !== 'join') {
    throw new Error('That is a reply link. Paste it on the device that made the first link.');
  }
  // The answering side receives the channel the offer announced. Listen before applying the offer.
  if (onChannel) pc.ondatachannel = (ev) => onChannel(ev.channel);
  await pc.setRemoteDescription({ type: 'offer', sdp: decoded.sdp });
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await waitForIceComplete(pc);
  return mesh.encodeReplyLink(pc.localDescription.sdp);
}

/**
 * Finish a pairing on the device that made the join link.
 * @param {RTCPeerConnection} pc
 * @param {string} replyText
 * @returns {Promise<void>}
 */
export async function acceptReplyLink(pc, replyText) {
  const mesh = await loadMesh();
  const decoded = decodeOrExplain(mesh, replyText);
  if (decoded.kind !== 'reply') {
    throw new Error('That is a join link. Paste the reply link from the other device.');
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: decoded.sdp });
}

/**
 * Turn wasm errors (thrown as strings) into Error objects with a readable message.
 * @returns {{ kind: 'join'|'reply', sdp: string }}
 */
function decodeOrExplain(mesh, text) {
  try {
    return mesh.decodeLink(text);
  } catch (err) {
    throw new Error(`Could not read that link: ${typeof err === 'string' ? err : err?.message ?? 'unknown error'}`);
  }
}

/**
 * Copy text to the clipboard. Resolves false when the browser refuses (no permission, insecure context).
 * @param {string} text
 * @param {Navigator} [nav]
 * @returns {Promise<boolean>}
 */
export async function copyText(text, nav = globalThis.navigator) {
  try {
    if (!nav?.clipboard?.writeText) return false;
    await nav.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Open the native share sheet (SMS, WhatsApp, and so on) where the platform supports it.
 * @param {string} text
 * @param {Navigator} [nav]
 * @returns {Promise<'shared'|'cancelled'|'unsupported'>}
 */
export async function shareText(text, nav = globalThis.navigator) {
  if (typeof nav?.share !== 'function') return 'unsupported';
  try {
    await nav.share({ title: 'tpt-family-hub', text });
    return 'shared';
  } catch (err) {
    // The user dismissing the share sheet rejects with AbortError.
    return err?.name === 'AbortError' ? 'cancelled' : 'unsupported';
  }
}
