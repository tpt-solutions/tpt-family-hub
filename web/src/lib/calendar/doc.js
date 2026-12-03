// Calendar operations on the shared Yjs document (TPT Solutions, MIT OR Apache-2.0).
// Schema and conflict rules: docs/adr/0020-calendar-schema.md.
//
// doc.getMap('calEvents'): eventId -> Y.Map { id, deleted, revs: Y.Map<revId -> revision> }
// A revision is written once and never changed: { base: revId[], by, at, title, start, end, assignees, location, recurrence, locationAsk }.
// Its base lists the revisions it was made from. A revision that no other revision lists as a base is
// a head. One head means no conflict. Several heads mean two devices edited the same event apart.

import * as Y from 'yjs';
import { RECURRENCE } from './model.js';

const EVENTS = 'calEvents';
const CONTENT = ['title', 'start', 'end', 'assignees', 'location', 'recurrence', 'locationAsk'];

function eventsMap(doc) {
  return doc.getMap(EVENTS);
}

function randomId() {
  return globalThis.crypto.randomUUID();
}

function validate(fields) {
  const title = String(fields.title ?? '').trim();
  if (!title) throw new Error('An event needs a title.');
  if (title.length > 200) throw new Error('The title is longer than 200 characters.');
  if (!Number.isFinite(fields.start) || !Number.isFinite(fields.end)) throw new Error('An event needs a start and an end.');
  if (fields.end < fields.start) throw new Error('The event ends before it starts.');
  const recurrence = fields.recurrence ?? 'none';
  if (!RECURRENCE.includes(recurrence)) throw new Error(`Unknown repeat: ${recurrence}`);
  return {
    title,
    start: fields.start,
    end: fields.end,
    assignees: [...new Set((fields.assignees ?? []).map((a) => String(a).trim()).filter(Boolean))],
    location: String(fields.location ?? '').trim() || null,
    recurrence,
    // Opt-in: devices ask for a location share during the event (docs/adr/0028-location-share.md).
    locationAsk: fields.locationAsk === true,
  };
}

function content(fields) {
  return CONTENT.reduce((acc, key) => ({ ...acc, [key]: fields[key] }), {});
}

/** Revisions of an event, as plain objects. */
function revisions(event) {
  return [...event.get('revs').entries()].map(([id, rev]) => ({ id, ...rev }));
}

/** Heads of an event: revisions no other revision builds on. Sorted, so every device lists them the same way. */
export function heads(event) {
  const revs = revisions(event);
  const used = new Set(revs.flatMap((r) => r.base ?? []));
  return revs
    .filter((r) => !used.has(r.id))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function currentHeads(doc, eventId) {
  const event = eventsMap(doc).get(eventId);
  if (!event) throw new Error(`No event ${eventId}`);
  return { event, list: heads(event) };
}

/** Create an event. `fields` are the event's content; `by` is the author's name. */
export function createEvent(doc, { id = randomId(), by, now = Date.now(), ...fields }) {
  const clean = validate(fields);
  const event = new Y.Map();
  const revs = new Y.Map();
  doc.transact(() => {
    event.set('id', id);
    event.set('deleted', false);
    revs.set(randomId(), { base: [], by, at: now, ...clean });
    event.set('revs', revs);
    eventsMap(doc).set(id, event);
  });
  return id;
}

/**
 * Edit an event. The new revision builds on every current head, so editing a conflicted event
 * also resolves the conflict, using the edited content.
 */
export function editEvent(doc, eventId, changes, { by, now = Date.now() }) {
  const { event, list } = currentHeads(doc, eventId);
  const base = list.map((h) => h.id);
  const current = list[0];
  const clean = validate({ ...content(current), ...changes });
  doc.transact(() => {
    event.get('revs').set(randomId(), { base, by, at: now, ...clean });
  });
}

/** Keep one version of a conflicted event. The other heads are superseded. */
export function resolveConflict(doc, eventId, revId, { by, now = Date.now() }) {
  const { event, list } = currentHeads(doc, eventId);
  const chosen = list.find((h) => h.id === revId);
  if (!chosen) throw new Error('That version is no longer a current head.');
  doc.transact(() => {
    event.get('revs').set(randomId(), { base: list.map((h) => h.id), by, at: now, ...content(chosen) });
  });
}

export function deleteEvent(doc, eventId) {
  const { event } = currentHeads(doc, eventId);
  event.set('deleted', true);
}

/**
 * Events in start order. Each has its content from the first head, and `conflicts` listing every
 * head when there is more than one.
 */
export function eventsSnapshot(doc) {
  const out = [];
  for (const event of eventsMap(doc).values()) {
    if (event.get('deleted')) continue;
    const list = heads(event);
    if (list.length === 0) continue;
    const top = list[0];
    out.push({
      id: event.get('id'),
      ...content(top),
      assignees: top.assignees ?? [],
      location: top.location ?? null,
      recurrence: top.recurrence ?? 'none',
      locationAsk: top.locationAsk === true,
      conflicts: list.length > 1 ? list.map((h) => ({ revId: h.id, by: h.by, at: h.at, ...content(h) })) : [],
    });
  }
  return out.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
