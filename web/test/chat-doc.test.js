import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  appendMessage,
  toggleReaction,
  snapshot,
  conversation,
  thread,
  dmContacts,
} from '../src/lib/chat/doc.js';
import { dmKey } from '../src/lib/chat/model.js';

const ME = 'aa';
const THEM = 'bb';

function msg(overrides) {
  return {
    id: 'm1',
    room: 'room_general',
    author: ME,
    authorName: 'Mum',
    ts: 1000,
    body: 'hello',
    replyTo: null,
    ...overrides,
  };
}

function syncOneWay(from, to) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
}

test('appended messages come back in order with their fields', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg({ id: 'm2', ts: 2000, body: 'second' }));
  appendMessage(doc, msg({ id: 'm1', ts: 1000, body: 'first' }));
  const all = snapshot(doc, ME);
  assert.deepEqual(all.map((m) => m.body), ['first', 'second']);
  assert.equal(all[0].authorName, 'Mum');
  assert.deepEqual(all[0].reactions, {});
});

test('messages with the same timestamp sort by id on every device', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg({ id: 'b', ts: 500 }));
  appendMessage(doc, msg({ id: 'a', ts: 500 }));
  assert.deepEqual(snapshot(doc, ME).map((m) => m.id), ['a', 'b']);
});

test('toggling a reaction adds it, then removes it', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg({ id: 'm1' }));
  assert.equal(toggleReaction(doc, 'm1', '👍', ME), true);
  assert.deepEqual(snapshot(doc, ME)[0].reactions, { '👍': { count: 1, mine: true } });
  assert.equal(toggleReaction(doc, 'm1', '👍', ME), false);
  assert.deepEqual(snapshot(doc, ME)[0].reactions, {});
});

test('reactions from two people count separately and mark only mine', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg({ id: 'm1' }));
  toggleReaction(doc, 'm1', '🎉', ME);
  toggleReaction(doc, 'm1', '🎉', THEM);
  assert.deepEqual(snapshot(doc, ME)[0].reactions, { '🎉': { count: 2, mine: true } });
  assert.deepEqual(snapshot(doc, THEM)[0].reactions, { '🎉': { count: 2, mine: true } });
});

test('reacting on two offline devices converges to one reaction each', () => {
  const base = new Y.Doc();
  appendMessage(base, msg({ id: 'm1' }));
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);
  toggleReaction(phone, 'm1', '😂', ME);
  toggleReaction(tablet, 'm1', '😂', THEM);
  syncOneWay(phone, tablet);
  syncOneWay(tablet, phone);
  assert.deepEqual(snapshot(phone, ME)[0].reactions, snapshot(tablet, ME)[0].reactions);
  assert.equal(snapshot(phone, ME)[0].reactions['😂'].count, 2);
});

test('conversation returns only messages for one room or DM', () => {
  const doc = new Y.Doc();
  const dm = dmKey(ME, THEM);
  appendMessage(doc, msg({ id: 'g1', room: 'room_general' }));
  appendMessage(doc, msg({ id: 'd1', room: dm, ts: 1100 }));
  assert.deepEqual(conversation(doc, 'room_general', ME).map((m) => m.id), ['g1']);
  assert.deepEqual(conversation(doc, dm, ME).map((m) => m.id), ['d1']);
});

test('thread is the root followed by its direct replies', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg({ id: 'root', ts: 1 }));
  appendMessage(doc, msg({ id: 'reply1', ts: 2, replyTo: 'root' }));
  appendMessage(doc, msg({ id: 'other', ts: 3 }));
  appendMessage(doc, msg({ id: 'reply2', ts: 4, replyTo: 'root' }));
  assert.deepEqual(thread(doc, 'root', ME).map((m) => m.id), ['root', 'reply1', 'reply2']);
});

test('dmContacts lists people who wrote to me, with their latest name', () => {
  const doc = new Y.Doc();
  const dm = dmKey(ME, THEM);
  const dmKeyOf = dmKey;
  appendMessage(doc, msg({ id: 'd1', room: dm, author: THEM, authorName: 'Dad', ts: 1 }));
  appendMessage(doc, msg({ id: 'd2', room: dm, author: THEM, authorName: 'Dad Smith', ts: 2 }));
  appendMessage(doc, msg({ id: 'd3', room: dm, author: ME, authorName: 'Mum', ts: 3 }));
  appendMessage(doc, msg({ id: 'g1', room: 'room_general', author: THEM, ts: 4 }));
  assert.deepEqual(dmContacts(doc, ME, dmKeyOf), [{ key: THEM, name: 'Dad Smith' }]);
});

test('two devices that wrote offline merge to the same order in either direction', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  appendMessage(a, msg({ id: 'a1', ts: 50, author: ME }));
  appendMessage(a, msg({ id: 'a2', ts: 70, author: ME }));
  appendMessage(b, msg({ id: 'b1', ts: 50, author: THEM }));
  appendMessage(b, msg({ id: 'b2', ts: 60, author: THEM }));

  const ab = new Y.Doc();
  syncOneWay(a, ab);
  syncOneWay(b, ab);
  const ba = new Y.Doc();
  syncOneWay(b, ba);
  syncOneWay(a, ba);

  const orderAB = snapshot(ab, ME).map((m) => m.id);
  const orderBA = snapshot(ba, ME).map((m) => m.id);
  assert.deepEqual(orderAB, ['a1', 'b1', 'b2', 'a2']);
  assert.deepEqual(orderBA, orderAB);
});

test('applying the same update twice does not duplicate messages', () => {
  const a = new Y.Doc();
  appendMessage(a, msg({ id: 'm1' }));
  const b = new Y.Doc();
  syncOneWay(a, b);
  syncOneWay(a, b);
  assert.equal(snapshot(b, ME).length, 1);
});
