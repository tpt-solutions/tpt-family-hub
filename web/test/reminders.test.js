import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createEvent } from '../src/lib/calendar/doc.js';
import {
  dueReminders,
  reminderTag,
  scheduleLocalReminders,
  showLocalNotification,
  requestNotificationPermission,
  DEFAULT_LEAD_MS,
} from '../src/lib/reminders.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 9, 12);

test('reminder tags contain only safe characters', () => {
  assert.equal(reminderTag('ab-12', 1700), 'ev-ab-12-1700');
  assert.equal(reminderTag('a/b;c', 5), 'ev-abc-5');
});

test('a reminder is due ten minutes before each event, for events inside the next day', () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'soon', title: 'Dentist', start: NOW + HOUR, end: NOW + 2 * HOUR, by: 'Mum' });
  createEvent(doc, { id: 'far', title: 'Camp', start: NOW + 3 * 24 * HOUR, end: NOW + 3 * 24 * HOUR + HOUR, by: 'Mum' });
  createEvent(doc, { id: 'past', title: 'Old', start: NOW - HOUR, end: NOW - HOUR / 2, by: 'Mum' });
  const list = dueReminders(doc, { now: NOW });
  assert.deepEqual(list.map((r) => r.title), ['Dentist']);
  assert.equal(list[0].fireAt, NOW + HOUR - DEFAULT_LEAD_MS);
});

test('an event less than the lead time away gets no reminder', () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'e', title: 'Match', start: NOW + 5 * MIN, end: NOW + HOUR, by: 'Sam' });
  assert.deepEqual(dueReminders(doc, { now: NOW }), [], 'too late to remind');
});

test('a repeating event gives a reminder for each occurrence in the horizon', () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'bins', title: 'Bins', start: NOW + HOUR, end: NOW + HOUR + 15 * MIN, recurrence: 'daily', by: 'Sam' });
  const list = dueReminders(doc, { now: NOW, horizonMs: 36 * HOUR });
  assert.equal(list.length, 2, 'today and tomorrow fall inside 36 hours');
  assert.notEqual(list[0].tag, list[1].tag, 'each occurrence has its own tag');
});

test('local reminders fire at their time, a past one straight away, and cancelling clears them', () => {
  const fired = [];
  const timers = [];
  const setTimer = (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length - 1;
  };
  const cleared = [];
  const clearTimer = (id) => cleared.push(id);
  const reminders = [
    { tag: 'a', title: 'A', fireAt: NOW + 5000 },
    { tag: 'b', title: 'B', fireAt: NOW - 1000 },
  ];
  const cancel = scheduleLocalReminders(reminders, {
    notify: (r) => fired.push(r.tag),
    now: () => NOW,
    setTimer,
    clearTimer,
  });
  assert.deepEqual(timers.map((t) => t.ms), [5000, 0]);
  timers.forEach((t) => t.fn());
  assert.deepEqual(fired, ['a', 'b']);
  cancel();
  assert.deepEqual(cleared, [0, 1]);
});

test('notifications show only with permission, and say so otherwise', () => {
  const shown = [];
  class FakeNotification {
    constructor(title, opts) {
      shown.push({ title, ...opts });
    }
  }
  FakeNotification.permission = 'denied';
  assert.equal(showLocalNotification({ title: 'Dentist', tag: 't' }, { NotificationImpl: FakeNotification }), 'not-permitted');
  FakeNotification.permission = 'granted';
  assert.equal(showLocalNotification({ title: 'Dentist', tag: 't' }, { NotificationImpl: FakeNotification }), 'shown');
  assert.deepEqual(shown, [{ title: 'Coming up', body: 'Dentist', tag: 't' }]);
  assert.equal(showLocalNotification({ title: 'x', tag: 't' }, { NotificationImpl: undefined }), 'unsupported');
});

test('permission is requested only when it has not been decided yet', async () => {
  let asked = 0;
  class Fake {
    static permission = 'default';
    static requestPermission() {
      asked += 1;
      return 'granted';
    }
  }
  assert.equal(await requestNotificationPermission({ NotificationImpl: Fake }), 'granted');
  assert.equal(asked, 1);
  Fake.permission = 'denied';
  assert.equal(await requestNotificationPermission({ NotificationImpl: Fake }), 'denied');
  assert.equal(asked, 1, 'a refusal is not asked again');
});
