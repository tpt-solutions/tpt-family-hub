import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  inPromptWindow,
  makeLocationShare,
  validLocationShare,
  liveShares,
  mapLink,
  PROMPT_LEAD_MS,
  SHARE_TTL_MS,
} from '../src/lib/location/share.js';
import { createEvent, eventsSnapshot, editEvent } from '../src/lib/calendar/doc.js';

const START = Date.UTC(2026, 11, 4, 15, 0);
const EVENT = { id: 'e1', title: 'Pick up kids', start: START, end: START + 60 * 60 * 1000, locationAsk: true };

test('the prompt appears only for an opted-in event, from 15 minutes before until the end', () => {
  assert.equal(inPromptWindow(EVENT, START - PROMPT_LEAD_MS - 1), false);
  assert.equal(inPromptWindow(EVENT, START - PROMPT_LEAD_MS), true);
  assert.equal(inPromptWindow(EVENT, START + 30 * 60 * 1000), true);
  assert.equal(inPromptWindow(EVENT, EVENT.end + 1), false);
  assert.equal(inPromptWindow({ ...EVENT, locationAsk: false }, START), false, 'not opted in');
});

test('a share made on this device has the rule’s expiry', () => {
  const now = START;
  const m = makeLocationShare({ eventId: 'e1', title: 'Pick up kids', lat: -41.2865, lng: 174.7762, accuracy: 12.4, by: 'Mum', now });
  assert.equal(m.until - m.at, SHARE_TTL_MS);
  assert.equal(m.accuracy, 12);
  assert.deepEqual(validLocationShare(m, now), m);
});

test('a received share is refused when it is malformed, out of range, too long-lived, expired, or from the future', () => {
  const now = START;
  const good = makeLocationShare({ eventId: 'e1', title: 'x', lat: 1, lng: 2, accuracy: 5, by: 'Dad', now });
  assert.ok(validLocationShare(good, now));
  assert.equal(validLocationShare({ ...good, lat: 91 }, now), null, 'latitude');
  assert.equal(validLocationShare({ ...good, lng: -181 }, now), null, 'longitude');
  assert.equal(validLocationShare({ ...good, lat: NaN }, now), null, 'NaN');
  assert.equal(validLocationShare({ ...good, accuracy: -1 }, now), null, 'accuracy');
  assert.equal(validLocationShare({ ...good, until: good.at + SHARE_TTL_MS + 1 }, now), null, 'too long-lived');
  assert.equal(validLocationShare({ ...good, by: 'x'.repeat(81) }, now), null, 'name too long');
  assert.equal(validLocationShare({ ...good, eventId: '' }, now), null, 'no event');
  assert.equal(validLocationShare(good, good.until + 1), null, 'expired');
  assert.equal(validLocationShare({ ...good, at: now + 10 * 60 * 1000, until: now + 10 * 60 * 1000 + 1000 }, now), null, 'from the future');
  assert.equal(validLocationShare({ ...good, type: 'chunk' }, now), null, 'wrong message type');
  assert.equal(validLocationShare(null, now), null);
});

test('live shares drop expired ones and show newest first', () => {
  const shares = [
    { at: 1, until: 100 },
    { at: 5, until: 200 },
    { at: 3, until: 200 },
  ];
  assert.deepEqual(liveShares(shares, 150).map((s) => s.at), [5, 3]);
});

test('the map link carries fixed-precision coordinates and nothing else', () => {
  assert.equal(mapLink(-41.2865, 174.7762), 'https://www.openstreetmap.org/?mlat=-41.28650&mlon=174.77620#map=17/-41.28650/174.77620');
});

test('an event’s locationAsk flag is stored with its revision and can be changed by an edit', () => {
  const doc = new Y.Doc();
  const id = createEvent(doc, { title: 'Pick up kids', start: START, end: START + 3600000, by: 'Mum', locationAsk: true, now: 1 });
  assert.equal(eventsSnapshot(doc)[0].locationAsk, true);
  editEvent(doc, id, { locationAsk: false }, { by: 'Mum', now: 2 });
  assert.equal(eventsSnapshot(doc)[0].locationAsk, false);
});
