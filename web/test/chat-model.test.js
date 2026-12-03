import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOMS,
  dmKey,
  otherParty,
  isDmKey,
  normaliseBody,
  compareMessages,
  unreadCount,
  newMessageId,
  MAX_BODY_CHARS,
} from '../src/lib/chat/model.js';

test('rooms are the three fixed family rooms', () => {
  assert.deepEqual(ROOMS, ['room_general', 'room_parents', 'room_kids']);
});

test('dmKey is the same whichever side computes it', () => {
  assert.equal(dmKey('bb', 'aa'), dmKey('aa', 'bb'));
  assert.equal(dmKey('bb', 'aa'), 'dm_aa_bb');
});

test('isDmKey separates DMs from rooms', () => {
  assert.equal(isDmKey('dm_aa_bb'), true);
  assert.equal(isDmKey('room_general'), false);
  assert.equal(isDmKey(undefined), false);
});

test('otherParty returns the far side, or null for outsiders', () => {
  const key = dmKey('aa', 'bb');
  assert.equal(otherParty(key, 'aa'), 'bb');
  assert.equal(otherParty(key, 'bb'), 'aa');
  assert.equal(otherParty(key, 'cc'), null);
  assert.equal(otherParty('room_general', 'aa'), null);
});

test('normaliseBody trims and rejects empty or over-long text', () => {
  assert.equal(normaliseBody('  hi there \n'), 'hi there');
  assert.throws(() => normaliseBody('   '), /empty/);
  assert.throws(() => normaliseBody(undefined), /empty/);
  assert.throws(() => normaliseBody('x'.repeat(MAX_BODY_CHARS + 1)), /longer/);
  assert.equal(normaliseBody('x'.repeat(MAX_BODY_CHARS)).length, MAX_BODY_CHARS);
});

test('compareMessages orders by timestamp, then id, deterministically', () => {
  const a = { ts: 100, id: 'b' };
  const b = { ts: 100, id: 'a' };
  const c = { ts: 99, id: 'z' };
  const sorted = [a, b, c].sort(compareMessages).map((m) => m.id);
  assert.deepEqual(sorted, ['z', 'a', 'b']);
  assert.equal(compareMessages(a, a), 0);
});

test('unreadCount counts newer messages from other people only', () => {
  const messages = [
    { ts: 1, author: 'me' },
    { ts: 5, author: 'them' },
    { ts: 9, author: 'me' },
    { ts: 12, author: 'them' },
  ];
  assert.equal(unreadCount(messages, 0, 'me'), 2);
  assert.equal(unreadCount(messages, 6, 'me'), 1);
  assert.equal(unreadCount(messages, 20, 'me'), 0);
});

test('newMessageId uses the supplied UUID source', () => {
  assert.equal(newMessageId(() => 'fixed-id'), 'fixed-id');
  assert.throws(() => newMessageId(null), /not available/);
});
