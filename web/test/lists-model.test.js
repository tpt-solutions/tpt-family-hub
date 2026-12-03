import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  categorise,
  parseRules,
  serializeRules,
  itemFromPhrase,
  lastWeeklyBoundary,
  needsWeeklyReset,
  DEFAULT_RULES,
} from '../src/lib/lists/model.js';

test('common items are categorised, including plurals and two-word keywords', () => {
  assert.equal(categorise('Milk'), 'Dairy');
  assert.equal(categorise('bananas'), 'Produce');
  assert.equal(categorise('Ice cream'), 'Frozen');
  assert.equal(categorise('toilet paper'), 'Household');
  assert.equal(categorise('Oat'), 'Pantry');
});

test('a keyword must match a whole word, so "oatmeal" is not oats', () => {
  assert.equal(categorise('oatmeal'), 'Other');
  assert.equal(categorise('Batteries'), 'Other');
});

test('the first matching rule wins, in rule order', () => {
  const rules = { Snacks: ['cheese'], Dairy: ['cheese', 'milk'] };
  assert.equal(categorise('cheese', rules), 'Snacks');
  assert.equal(categorise('cheese', DEFAULT_RULES), 'Dairy');
});

test('rules round-trip through the editable text form', () => {
  const text = 'Dairy: milk, cheese\nSnacks: chips\n\nnot a rule';
  const parsed = parseRules(text);
  assert.deepEqual(parsed, { Dairy: ['milk', 'cheese'], Snacks: ['chips'] });
  assert.deepEqual(parseRules(serializeRules(parsed)), parsed);
});

test('itemFromPhrase reads shopping requests from chat text', () => {
  assert.equal(itemFromPhrase('Buy milk'), 'milk');
  assert.equal(itemFromPhrase('get some eggs.'), 'some eggs');
  assert.equal(itemFromPhrase('  pick up nappies  '), 'nappies');
  assert.equal(itemFromPhrase('I bought milk yesterday'), null);
  assert.equal(itemFromPhrase('buy'), null);
});

test('the weekly boundary is the most recent Sunday midnight in UTC', () => {
  // Wednesday 9 Dec 2026, 12:00 UTC. The Sunday before is 6 Dec.
  assert.equal(lastWeeklyBoundary(Date.UTC(2026, 11, 9, 12), 'UTC'), Date.UTC(2026, 11, 6));
});

test('the weekly boundary follows the device time zone', () => {
  // Auckland is UTC+13 in December. Sunday 00:30 NZDT is Saturday 11:30 UTC.
  const sundayNz = Date.UTC(2026, 11, 5, 11, 30);
  assert.equal(lastWeeklyBoundary(sundayNz, 'Pacific/Auckland'), Date.UTC(2026, 11, 5, 11));
  // Saturday 23:00 NZDT is 10:00 UTC on Saturday, before this week's boundary.
  const satNz = Date.UTC(2026, 11, 5, 10);
  assert.equal(lastWeeklyBoundary(satNz, 'Pacific/Auckland'), Date.UTC(2026, 10, 28, 11));
});

test('a weekly list needs a reset once per week, and never when not weekly', () => {
  const now = Date.UTC(2026, 11, 9, 12);
  const boundary = Date.UTC(2026, 11, 6);
  assert.equal(needsWeeklyReset({ resetWeekly: true, lastResetAt: boundary - 1 }, now, 'UTC'), true);
  assert.equal(needsWeeklyReset({ resetWeekly: true, lastResetAt: boundary }, now, 'UTC'), false);
  assert.equal(needsWeeklyReset({ resetWeekly: false, lastResetAt: 0 }, now, 'UTC'), false);
});
