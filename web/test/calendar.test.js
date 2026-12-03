import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  MEMBER_PALETTE,
  contrastRatio,
  colourFor,
  occurrencesBetween,
  localInstant,
  dayKey,
} from '../src/lib/calendar/model.js';
import { createEvent, editEvent, resolveConflict, deleteEvent, eventsSnapshot, heads } from '../src/lib/calendar/doc.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;

function syncOneWay(from, to) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
}

function both(a, b) {
  const ab = new Y.Doc();
  syncOneWay(a, ab);
  syncOneWay(b, ab);
  const ba = new Y.Doc();
  syncOneWay(b, ba);
  syncOneWay(a, ba);
  return [ab, ba];
}

test('every family colour has at least 4.5:1 contrast with white text (WCAG AA)', () => {
  for (const colour of MEMBER_PALETTE) {
    assert.ok(contrastRatio(colour, '#ffffff') >= 4.5, `${colour} is too light`);
  }
});

test('a family member keeps the same colour', () => {
  assert.equal(colourFor('Mum'), colourFor('Mum'));
  assert.ok(MEMBER_PALETTE.includes(colourFor('Dad')));
});

test('a daily event shows once per day inside the window', () => {
  const start = Date.UTC(2026, 11, 1, 9);
  const event = { start, end: start + HOUR, recurrence: 'daily' };
  const occ = occurrencesBetween(event, Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 6));
  assert.deepEqual(occ.map((o) => o.start), [Date.UTC(2026, 11, 3, 9), Date.UTC(2026, 11, 4, 9), Date.UTC(2026, 11, 5, 9)]);
});

test('a weekly event before the window is not shown, and one that overlaps the window start is', () => {
  const start = Date.UTC(2026, 11, 1, 18);
  const event = { start, end: start + 2 * HOUR, recurrence: 'weekly' };
  // Window starts at 19:00 on the 8th: the 8th's 18:00-20:00 event overlaps it.
  const occ = occurrencesBetween(event, Date.UTC(2026, 11, 8, 19), Date.UTC(2026, 11, 16));
  assert.deepEqual(occ.map((o) => o.start), [Date.UTC(2026, 11, 8, 18), Date.UTC(2026, 11, 15, 18)]);
});

test('a one-off event is shown only when it overlaps the window', () => {
  const event = { start: 10 * DAY, end: 10 * DAY + HOUR, recurrence: 'none' };
  assert.equal(occurrencesBetween(event, 0, 5 * DAY).length, 0);
  assert.equal(occurrencesBetween(event, 10 * DAY + 30 * 60e3, 11 * DAY).length, 1);
});

test('local date and time parse, and malformed input gives null', () => {
  const ms = localInstant('2026-12-09', '07:30');
  const d = new Date(ms);
  assert.equal(d.getHours(), 7);
  assert.equal(d.getMinutes(), 30);
  assert.equal(dayKey(ms), '2026-12-09');
  assert.equal(localInstant('2026-12-09', '7:30'), null);
  assert.equal(localInstant('not a date', '07:30'), null);
});

test('an event is created and listed in start order', () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'b', title: 'Dentist', start: 2 * DAY, end: 2 * DAY + HOUR, by: 'Mum' });
  createEvent(doc, { id: 'a', title: 'School run', start: DAY, end: DAY + HOUR, by: 'Dad', assignees: ['Sam', 'Sam'] });
  const events = eventsSnapshot(doc);
  assert.deepEqual(events.map((e) => e.title), ['School run', 'Dentist']);
  assert.deepEqual(events[0].assignees, ['Sam'], 'duplicate assignees are removed');
  assert.deepEqual(events[0].conflicts, []);
});

test('invalid events are rejected', () => {
  const doc = new Y.Doc();
  assert.throws(() => createEvent(doc, { title: '  ', start: 1, end: 2, by: 'x' }), /title/);
  assert.throws(() => createEvent(doc, { title: 'x', start: 5, end: 2, by: 'x' }), /ends before/);
  assert.throws(() => createEvent(doc, { title: 'x', start: 1, end: 2, recurrence: 'monthly', by: 'x' }), /Unknown repeat/);
});

test('an edit on one device is a single head, with no conflict', () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'e', title: 'Swim', start: DAY, end: DAY + HOUR, by: 'Sam' });
  editEvent(doc, 'e', { title: 'Swimming lesson' }, { by: 'Sam' });
  const [e] = eventsSnapshot(doc);
  assert.equal(e.title, 'Swimming lesson');
  assert.deepEqual(e.conflicts, []);
});

test('two devices editing the same event apart show both versions, the same on each side', () => {
  const base = new Y.Doc();
  createEvent(base, { id: 'e', title: 'Parents evening', start: DAY, end: DAY + HOUR, by: 'Mum' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);

  editEvent(phone, 'e', { title: 'Parents evening (room 4)' }, { by: 'Mum', now: 100 });
  editEvent(tablet, 'e', { start: DAY + 2 * HOUR, end: DAY + 3 * HOUR }, { by: 'Dad', now: 200 });

  const [ab, ba] = both(phone, tablet);
  const snapA = eventsSnapshot(ab);
  const snapB = eventsSnapshot(ba);
  assert.deepEqual(snapA, snapB);
  assert.equal(snapA[0].conflicts.length, 2);
  assert.deepEqual(snapA[0].conflicts.map((c) => c.by).sort(), ['Dad', 'Mum']);
});

test('resolving a conflict keeps the chosen version on every device', () => {
  const base = new Y.Doc();
  createEvent(base, { id: 'e', title: 'Vet', start: DAY, end: DAY + HOUR, by: 'Sam' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);
  editEvent(phone, 'e', { title: 'Vet at 9' }, { by: 'Mum', now: 100 });
  editEvent(tablet, 'e', { title: 'Vet at 10' }, { by: 'Dad', now: 200 });
  const [ab] = both(phone, tablet);

  const chosen = eventsSnapshot(ab)[0].conflicts.find((c) => c.title === 'Vet at 9');
  resolveConflict(ab, 'e', chosen.revId, { by: 'Mum', now: 300 });

  const [ab2, ba2] = both(ab, phone);
  assert.deepEqual(eventsSnapshot(ab2), eventsSnapshot(ba2));
  assert.equal(eventsSnapshot(ab2)[0].title, 'Vet at 9');
  assert.deepEqual(eventsSnapshot(ab2)[0].conflicts, []);
});

test('editing a conflicted event resolves it with the new content', () => {
  const base = new Y.Doc();
  createEvent(base, { id: 'e', title: 'Football', start: DAY, end: DAY + HOUR, by: 'Sam' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);
  editEvent(phone, 'e', { title: 'Football A' }, { by: 'Mum', now: 1 });
  editEvent(tablet, 'e', { title: 'Football B' }, { by: 'Dad', now: 2 });
  const [ab] = both(phone, tablet);
  editEvent(ab, 'e', { title: 'Football (final)' }, { by: 'Mum', now: 3 });
  assert.equal(heads(ab.getMap('calEvents').get('e')).length, 1);
  assert.equal(eventsSnapshot(ab)[0].title, 'Football (final)');
});

test('a delete on one device and an edit on the other: the event is gone on both', () => {
  const base = new Y.Doc();
  createEvent(base, { id: 'e', title: 'Camp', start: DAY, end: DAY + HOUR, by: 'Sam' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);
  deleteEvent(phone, 'e');
  editEvent(tablet, 'e', { title: 'Camp (new date)' }, { by: 'Dad' });
  const [ab, ba] = both(phone, tablet);
  assert.deepEqual(eventsSnapshot(ab), []);
  assert.deepEqual(eventsSnapshot(ba), []);
});

test('eventFromPhrase reads a time from chat text on the day it was sent', async () => {
  const { eventFromPhrase } = await import('../src/lib/calendar/model.js');
  const sent = new Date(2026, 11, 4, 9, 15).getTime(); // 4 Dec 2026, local
  const pickup = eventFromPhrase('Pick up kids at 3pm', sent);
  assert.equal(pickup.title, 'Pick up kids');
  assert.equal(pickup.start, new Date(2026, 11, 4, 15, 0).getTime());
  assert.equal(pickup.end - pickup.start, 60 * 60 * 1000);
  assert.equal(eventFromPhrase('Dentist @ 9:30am.', sent).start, new Date(2026, 11, 4, 9, 30).getTime());
  assert.equal(eventFromPhrase('Dinner at 12am', sent).start, new Date(2026, 11, 4, 0, 0).getTime());
  assert.equal(eventFromPhrase('Football at 18:30', sent).start, new Date(2026, 11, 4, 18, 30).getTime());
});

test('eventFromPhrase refuses ambiguous or non-event text', async () => {
  const { eventFromPhrase } = await import('../src/lib/calendar/model.js');
  const sent = Date.now();
  assert.equal(eventFromPhrase('Meet at 3', sent), null, 'no am/pm and not a 24-hour time');
  assert.equal(eventFromPhrase('at 3pm', sent), null, 'no title');
  assert.equal(eventFromPhrase('Ring me at 13pm', sent), null, 'hour out of range for pm');
  assert.equal(eventFromPhrase('Buy milk', sent), null);
  assert.equal(eventFromPhrase('See you soon', sent), null);
});
