import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  createList,
  createFromTemplate,
  addItem,
  setDone,
  moveItem,
  deleteItem,
  renameItem,
  resetList,
  applyWeeklyResets,
  listsSnapshot,
  choreHistory,
  setRulesText,
  rulesText,
  itemsOf,
} from '../src/lib/lists/doc.js';

const NOW = Date.UTC(2026, 11, 9, 12);

function syncOneWay(from, to) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
}

function listNamed(doc, id) {
  return listsSnapshot(doc).find((l) => l.id === id);
}

function texts(doc, id) {
  return listNamed(doc, id).items.map((i) => i.text);
}

test('shopping items are categorised when added; chores and notes are not', () => {
  const doc = new Y.Doc();
  createList(doc, { id: 'g', name: 'Groceries', kind: 'shopping' });
  createList(doc, { id: 'c', name: 'Chores', kind: 'chores' });
  addItem(doc, 'g', { id: 'i1', text: 'Milk' });
  addItem(doc, 'c', { id: 'i2', text: 'Milk' });
  assert.equal(listNamed(doc, 'g').items[0].category, 'Dairy');
  assert.equal(listNamed(doc, 'c').items[0].category, null);
});

test('items keep the order they were added in, and moveItem swaps neighbours', () => {
  const doc = new Y.Doc();
  createList(doc, { id: 'g', name: 'G' });
  for (const t of ['a', 'b', 'c']) addItem(doc, 'g', { id: t, text: t });
  assert.equal(moveItem(doc, 'g', 'c', -1), true);
  assert.deepEqual(texts(doc, 'g'), ['a', 'c', 'b']);
  assert.equal(moveItem(doc, 'g', 'a', -1), false, 'top item cannot move up');
});

test('ticking the same item on two devices converges to ticked', () => {
  const base = new Y.Doc();
  createList(base, { id: 'g', name: 'G' });
  addItem(base, 'g', { id: 'milk', text: 'Milk' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);

  setDone(phone, 'g', 'milk', true, { by: 'mum' });
  setDone(tablet, 'g', 'milk', true, { by: 'dad' });
  syncOneWay(phone, tablet);
  syncOneWay(tablet, phone);

  const a = listNamed(phone, 'g').items[0];
  const b = listNamed(tablet, 'g').items[0];
  assert.equal(a.done, true);
  assert.deepEqual(a, b);
});

test('one device ticks while the other unticks: both sides agree on one result', () => {
  const base = new Y.Doc();
  createList(base, { id: 'g', name: 'G' });
  addItem(base, 'g', { id: 'eggs', text: 'Eggs' });
  setDone(base, 'g', 'eggs', true, { by: 'mum' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);

  setDone(phone, 'g', 'eggs', false);
  setDone(tablet, 'g', 'eggs', true, { by: 'dad' });
  syncOneWay(phone, tablet);
  syncOneWay(tablet, phone);
  assert.deepEqual(listNamed(phone, 'g').items, listNamed(tablet, 'g').items);
});

test('concurrent reorders from two devices converge to the same order in either direction', () => {
  const base = new Y.Doc();
  createList(base, { id: 'g', name: 'G' });
  for (const t of ['a', 'b', 'c', 'd']) addItem(base, 'g', { id: t, text: t });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);

  moveItem(phone, 'g', 'd', -1); // a b d c
  moveItem(tablet, 'g', 'a', 1); // b a c d

  const ab = new Y.Doc();
  syncOneWay(phone, ab);
  syncOneWay(tablet, ab);
  const ba = new Y.Doc();
  syncOneWay(tablet, ba);
  syncOneWay(phone, ba);
  assert.deepEqual(texts(ab, 'g'), texts(ba, 'g'));
  assert.equal(texts(ab, 'g').length, 4, 'no item is duplicated or lost');
});

test('deleting an item removes it; a rename on another device does not bring it back', () => {
  const base = new Y.Doc();
  createList(base, { id: 'g', name: 'G' });
  addItem(base, 'g', { id: 'x', text: 'Bread' });
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  syncOneWay(base, phone);
  syncOneWay(base, tablet);

  deleteItem(phone, 'g', 'x');
  renameItem(tablet, 'g', 'x', 'Sourdough');
  syncOneWay(phone, tablet);
  syncOneWay(tablet, phone);
  assert.deepEqual(texts(phone, 'g'), []);
  assert.deepEqual(texts(tablet, 'g'), []);
});

test('completing a chore records who did it in the history', () => {
  const doc = new Y.Doc();
  createList(doc, { id: 'ch', name: 'Chores', kind: 'chores' });
  addItem(doc, 'ch', { id: 'bins', text: 'Put out the bins', assignee: 'Sam' });
  setDone(doc, 'ch', 'bins', true, { by: 'Sam', now: NOW });
  const history = choreHistory(doc, 'ch');
  assert.equal(history.length, 1);
  assert.equal(history[0].by, 'Sam');
  assert.equal(history[0].text, 'Put out the bins');
});

test('the weekly groceries template is created once, even if two devices create it', () => {
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  createFromTemplate(phone, 'weeklyGroceries', { now: NOW });
  createFromTemplate(tablet, 'weeklyGroceries', { now: NOW });
  const ab = new Y.Doc();
  syncOneWay(phone, ab);
  syncOneWay(tablet, ab);
  const ba = new Y.Doc();
  syncOneWay(tablet, ba);
  syncOneWay(phone, ba);

  assert.equal(listsSnapshot(ab).length, 1);
  assert.deepEqual(texts(ab, 'tpl_weeklyGroceries'), texts(ba, 'tpl_weeklyGroceries'));
  assert.ok(texts(ab, 'tpl_weeklyGroceries').includes('Milk'));
  assert.equal(listNamed(ab, 'tpl_weeklyGroceries').resetWeekly, true);
});

test('a weekly list is unticked once a week and not again within the week', () => {
  const doc = new Y.Doc();
  createFromTemplate(doc, 'weeklyGroceries', { now: NOW });
  const milk = itemsOf(doc.getMap('lists').get('tpl_weeklyGroceries'))[0];
  setDone(doc, 'tpl_weeklyGroceries', milk.id, true, { by: 'mum' });

  const sundayLater = Date.UTC(2026, 11, 13, 12); // the Sunday after NOW
  assert.equal(applyWeeklyResets(doc, { nowMs: sundayLater, timeZone: 'UTC' }), 1);
  assert.equal(listNamed(doc, 'tpl_weeklyGroceries').items[0].done, false);

  setDone(doc, 'tpl_weeklyGroceries', milk.id, true, { by: 'mum' });
  assert.equal(applyWeeklyResets(doc, { nowMs: sundayLater + 3600e3, timeZone: 'UTC' }), 0, 'already reset this week');
  assert.equal(listNamed(doc, 'tpl_weeklyGroceries').items[0].done, true);
});

test('a manual reset unticks every item', () => {
  const doc = new Y.Doc();
  createList(doc, { id: 'g', name: 'G' });
  addItem(doc, 'g', { id: 'a', text: 'Eggs' });
  setDone(doc, 'g', 'a', true);
  resetList(doc, 'g', NOW);
  assert.equal(listNamed(doc, 'g').items[0].done, false);
  assert.equal(listNamed(doc, 'g').lastResetAt, NOW);
});

test('editing the rules changes how new items are categorised', () => {
  const doc = new Y.Doc();
  assert.match(rulesText(doc), /Dairy: /);
  setRulesText(doc, 'Dairy: milk\nSnacks: chips, crisps');
  createList(doc, { id: 'g', name: 'G' });
  addItem(doc, 'g', { id: 'a', text: 'Crisps' });
  addItem(doc, 'g', { id: 'b', text: 'Cheese' });
  assert.equal(listNamed(doc, 'g').items[0].category, 'Snacks');
  assert.equal(listNamed(doc, 'g').items[1].category, 'Other', 'cheese is no longer a dairy keyword');
  assert.throws(() => setRulesText(doc, 'nothing useful'), /at least one rule/);
});

test('empty items are rejected', () => {
  const doc = new Y.Doc();
  createList(doc, { id: 'g', name: 'G' });
  assert.throws(() => addItem(doc, 'g', { id: 'x', text: '   ' }), /empty/);
});
