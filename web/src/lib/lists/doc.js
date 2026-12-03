// Lists operations on the shared Yjs document (TPT Solutions, MIT OR Apache-2.0).
// Schema (docs/adr/0019-lists-schema.md):
//   doc.getMap('lists')    listId -> Y.Map { id, name, kind, resetWeekly, lastResetAt, createdAt, items: Y.Array<Y.Map> }
//   item Y.Map             { id, text, category, done, doneBy, doneAt, assignee, pos, createdAt }
//   doc.getArray('listHistory')  append-only Y.Map { id, listId, text, by, ts } for completed chores
//   doc.getText('listRules')     editable categorisation rules, "Category: keyword, keyword"
// Order inside a list is the numeric `pos` field, not the array index, so concurrent reorders converge
// without duplicating items.

import * as Y from 'yjs';
import { categorise, parseRules, serializeRules, DEFAULT_RULES, TEMPLATES, needsWeeklyReset } from './model.js';

const LISTS = 'lists';
const HISTORY = 'listHistory';
const RULES = 'listRules';

function listMap(doc) {
  return doc.getMap(LISTS);
}

function findList(doc, listId) {
  const list = listMap(doc).get(listId);
  if (!list) throw new Error(`No list ${listId}`);
  return list;
}

function findItem(list, itemId) {
  const found = list.get('items').toArray().find((it) => it.get('id') === itemId);
  if (!found) throw new Error(`No item ${itemId}`);
  return found;
}

/** Create a list. Calling again with the same id is a no-op, so two devices creating the same template is harmless. */
export function createList(doc, { id, name, kind = 'shopping', resetWeekly = false, now = Date.now() }) {
  if (listMap(doc).has(id)) return id;
  const list = new Y.Map();
  doc.transact(() => {
    list.set('id', id);
    list.set('name', name);
    list.set('kind', kind);
    list.set('resetWeekly', resetWeekly);
    list.set('lastResetAt', 0);
    list.set('createdAt', now);
    list.set('items', new Y.Array());
    listMap(doc).set(id, list);
  });
  return id;
}

/**
 * Create a list from a template in model.js. The list id is fixed per template, so two devices
 * creating it at the same time make one list, not two.
 */
export function createFromTemplate(doc, templateKey, { now = Date.now() } = {}) {
  const template = TEMPLATES[templateKey];
  if (!template) throw new Error(`No template ${templateKey}`);
  const listId = `tpl_${templateKey}`;
  if (listMap(doc).has(listId)) return listId;
  createList(doc, { id: listId, name: template.name, kind: template.kind, resetWeekly: template.resetWeekly, now });
  template.items.forEach((text, i) => {
    addItem(doc, listId, { id: `${listId}_${i}`, text, now }, currentRules(doc));
  });
  return listId;
}

/** Add an item. Shopping items are categorised by the rules; chores and notes are not. */
export function addItem(doc, listId, { id, text, assignee = null, now = Date.now() }, rules = currentRules(doc)) {
  const list = findList(doc, listId);
  const clean = String(text ?? '').trim();
  if (!clean) throw new Error('Item is empty.');
  if (clean.length > 200) throw new Error('Item is longer than 200 characters.');
  const items = list.get('items');
  const all = items.toArray();
  const pos = all.reduce((max, it) => Math.max(max, it.get('pos') ?? 0), 0) + 1;
  const item = new Y.Map();
  doc.transact(() => {
    item.set('id', id);
    item.set('text', clean);
    item.set('category', list.get('kind') === 'shopping' ? categorise(clean, rules) : null);
    item.set('done', false);
    item.set('doneBy', null);
    item.set('doneAt', null);
    item.set('assignee', assignee);
    item.set('pos', pos);
    item.set('createdAt', now);
    items.push([item]);
  });
  return id;
}

/** The list's items in display order. */
export function itemsOf(list) {
  return list
    .get('items')
    .toArray()
    .map((it) => ({
      id: it.get('id'),
      text: it.get('text'),
      category: it.get('category'),
      done: Boolean(it.get('done')),
      doneBy: it.get('doneBy'),
      doneAt: it.get('doneAt'),
      assignee: it.get('assignee'),
      pos: it.get('pos') ?? 0,
    }))
    .sort((a, b) => a.pos - b.pos || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Tick or untick an item. For chores, completing an item appends a history entry.
 * Two devices ticking the same item both write `done: true`, so they converge.
 */
export function setDone(doc, listId, itemId, done, { by = null, now = Date.now() } = {}) {
  const list = findList(doc, listId);
  const item = findItem(list, itemId);
  doc.transact(() => {
    item.set('done', Boolean(done));
    item.set('doneBy', done ? by : null);
    item.set('doneAt', done ? now : null);
    if (done && list.get('kind') === 'chores') {
      const entry = new Y.Map();
      entry.set('id', `${itemId}:${now}:${by}`);
      entry.set('listId', listId);
      entry.set('text', item.get('text'));
      entry.set('by', by);
      entry.set('ts', now);
      doc.getArray(HISTORY).push([entry]);
    }
  });
}

export function setAssignee(doc, listId, itemId, assignee) {
  const item = findItem(findList(doc, listId), itemId);
  item.set('assignee', assignee || null);
}

export function renameItem(doc, listId, itemId, text) {
  const clean = String(text ?? '').trim();
  if (!clean) throw new Error('Item is empty.');
  const list = findList(doc, listId);
  const item = findItem(list, itemId);
  doc.transact(() => {
    item.set('text', clean);
    if (list.get('kind') === 'shopping') item.set('category', categorise(clean, currentRules(doc)));
  });
}

export function deleteItem(doc, listId, itemId) {
  const items = findList(doc, listId).get('items');
  const index = items.toArray().findIndex((it) => it.get('id') === itemId);
  if (index < 0) throw new Error(`No item ${itemId}`);
  items.delete(index, 1);
}

/**
 * Move an item one place up or down by swapping positions with its neighbour.
 * Returns false when the item is already at that end.
 */
export function moveItem(doc, listId, itemId, direction) {
  const list = findList(doc, listId);
  const ordered = itemsOf(list);
  const i = ordered.findIndex((it) => it.id === itemId);
  const j = i + (direction < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= ordered.length) return false;
  const a = findItem(list, ordered[i].id);
  const b = findItem(list, ordered[j].id);
  doc.transact(() => {
    const pa = a.get('pos');
    a.set('pos', b.get('pos'));
    b.set('pos', pa);
  });
  return true;
}

/** Untick everything and record when the list was reset. */
export function resetList(doc, listId, now = Date.now()) {
  const list = findList(doc, listId);
  doc.transact(() => {
    for (const item of list.get('items').toArray()) {
      item.set('done', false);
      item.set('doneBy', null);
      item.set('doneAt', null);
    }
    list.set('lastResetAt', now);
  });
}

/** Reset every weekly list that has not been reset since the most recent Sunday midnight. */
export function applyWeeklyResets(doc, { nowMs = Date.now(), timeZone }) {
  let count = 0;
  for (const list of listMap(doc).values()) {
    if (needsWeeklyReset({ resetWeekly: list.get('resetWeekly'), lastResetAt: list.get('lastResetAt') }, nowMs, timeZone)) {
      resetList(doc, list.get('id'), nowMs);
      count += 1;
    }
  }
  return count;
}

/** All lists, oldest first, each with its items in display order. */
export function listsSnapshot(doc) {
  return [...listMap(doc).values()]
    .map((list) => ({
      id: list.get('id'),
      name: list.get('name'),
      kind: list.get('kind'),
      resetWeekly: Boolean(list.get('resetWeekly')),
      lastResetAt: list.get('lastResetAt') ?? 0,
      createdAt: list.get('createdAt') ?? 0,
      items: itemsOf(list),
    }))
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Completed chores, newest first. */
export function choreHistory(doc, listId) {
  return doc
    .getArray(HISTORY)
    .toArray()
    .filter((e) => listId == null || e.get('listId') === listId)
    .map((e) => ({ id: e.get('id'), listId: e.get('listId'), text: e.get('text'), by: e.get('by'), ts: e.get('ts') }))
    .sort((a, b) => b.ts - a.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The categorisation rules in use: the family's edited copy, or the defaults. */
export function currentRules(doc) {
  const text = doc.getText(RULES).toString();
  return text.trim() ? parseRules(text) : DEFAULT_RULES;
}

/** The editable rule text, or the defaults written out. */
export function rulesText(doc) {
  const text = doc.getText(RULES).toString();
  return text.trim() ? text : serializeRules(DEFAULT_RULES);
}

/** Replace the rules. Items keep the category they were given; new items use the new rules. */
export function setRulesText(doc, text) {
  const parsed = parseRules(text);
  if (Object.keys(parsed).length === 0) throw new Error('Add at least one rule, such as "Dairy: milk, cheese".');
  const t = doc.getText(RULES);
  doc.transact(() => {
    t.delete(0, t.length);
    t.insert(0, text);
  });
}
