import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as mesh from 'tpt-family-mesh-core';
import { createJoinLink, createReplyLink, acceptReplyLink, copyText, shareText } from '../src/lib/p2p/magic-link.js';

// Load the wasm module once for this process. loadMesh() then reuses it.
const here = dirname(fileURLToPath(import.meta.url));
mesh.initSync({ module: readFileSync(join(here, '..', 'node_modules', 'tpt-family-mesh-core', 'tpt_family_mesh_bg.wasm')) });

/**
 * A stand-in RTCPeerConnection that produces realistic SDP text and records calls.
 * ICE gathering reports 'complete' at once, so the waits resolve immediately.
 */
function fakePeer(name) {
  let counter = 0;
  const sdp = (kind) =>
    `v=0\r\no=${name} ${++counter} 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n` +
    `m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 192.168.1.${name.length}\r\n` +
    `a=setup:${kind === 'offer' ? 'actpass' : 'active'}\r\n` +
    `a=candidate:1 1 udp 2113937151 192.168.1.${name.length} 5000${counter} typ host\r\n`;
  return {
    name,
    iceGatheringState: 'complete',
    localDescription: null,
    remoteDescription: null,
    channels: [],
    addEventListener() {},
    removeEventListener() {},
    createDataChannel(label) {
      this.channels.push(label);
      return { label };
    },
    async createOffer() {
      return { type: 'offer', sdp: sdp('offer') };
    },
    async createAnswer() {
      return { type: 'answer', sdp: sdp('answer') };
    },
    async setLocalDescription(desc) {
      this.localDescription = desc;
    },
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
    },
  };
}

test('alice and bob pair with two links and end up with each other’s SDP', async () => {
  const alice = fakePeer('alice');
  const bob = fakePeer('bob');

  const join = await createJoinLink(alice);
  assert.ok(join.startsWith('https://hub.tpt/#join='));
  assert.deepEqual(alice.channels, ['tpt-family'], 'offer must include a data channel');

  const reply = await createReplyLink(bob, join);
  assert.ok(reply.includes('#reply='));
  assert.equal(bob.remoteDescription.type, 'offer');
  assert.equal(bob.remoteDescription.sdp, alice.localDescription.sdp);

  await acceptReplyLink(alice, reply);
  assert.equal(alice.remoteDescription.type, 'answer');
  assert.equal(alice.remoteDescription.sdp, bob.localDescription.sdp);
});

test('bob can be handed the bare fragment or a full link with spaces around it', async () => {
  const alice = fakePeer('alice2');
  const bob = fakePeer('bob2');
  const join = await createJoinLink(alice);
  const fragment = join.slice(join.indexOf('#'));
  await createReplyLink(bob, `  ${fragment}\n`);
  assert.equal(bob.remoteDescription.sdp, alice.localDescription.sdp);
});

test('pasting a reply where a join is expected gives a plain-language error', async () => {
  const alice = fakePeer('a3');
  const bob = fakePeer('b3');
  const join = await createJoinLink(alice);
  const reply = await createReplyLink(bob, join);
  await assert.rejects(createReplyLink(fakePeer('c3'), reply), /That is a reply link/);
});

test('pasting a join where a reply is expected gives a plain-language error', async () => {
  const alice = fakePeer('a4');
  const join = await createJoinLink(alice);
  await assert.rejects(acceptReplyLink(alice, join), /That is a join link/);
});

test('garbage input is reported as an unreadable link', async () => {
  await assert.rejects(createReplyLink(fakePeer('x'), 'not a link at all'), /Could not read that link/);
});

test('copyText reports false when the clipboard is unavailable', async () => {
  assert.equal(await copyText('hi', {}), false);
  assert.equal(
    await copyText('hi', {
      clipboard: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    }),
    false,
  );
  let written = null;
  assert.equal(await copyText('hi', { clipboard: { writeText: async (t) => (written = t) } }), true);
  assert.equal(written, 'hi');
});

test('shareText distinguishes shared, cancelled, and unsupported', async () => {
  assert.equal(await shareText('x', {}), 'unsupported');
  assert.equal(await shareText('x', { share: async () => {} }), 'shared');
  assert.equal(
    await shareText('x', {
      share: async () => {
        throw Object.assign(new Error('dismissed'), { name: 'AbortError' });
      },
    }),
    'cancelled',
  );
});
