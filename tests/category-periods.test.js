import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryPeriods, categorySpendingEntries, currentCategoryPeriod } from '../js/category-periods.js';

const expense = (id, occurredAt, usdMinor = 100) => ({id, occurredAt, usdMinor, kind: 'expense'});
const paychecks = [
  { id: 1, payDate: '2025-12-01', entries: [
    expense(1, '2025-12-31'), expense(2, '2026-01-01'),
    { id: 3, kind: 'saving', usdMinor: 500, occurredAt: '2026-01-05' }
  ] },
  { id: 2, payDate: '2026-01-10', entries: [
    expense(4, '2026-01-31T12:00:00Z', 200), expense(5, '2026-02-01'),
    expense(6, '2026-02-20', null), expense(7, undefined)
  ] }
];
const ids = (scope, selectedId, period) => categorySpendingEntries(paychecks, scope, selectedId, period).map(({entry}) => entry.id);

test('monthly scopes use recorded expense dates across paychecks and exclude savings', () => {
  assert.deepEqual(ids('monthly', 1, '2026-01'), [2, 4]);
  assert.deepEqual(ids('monthly', 1, '2026-02'), [5]);
  assert.deepEqual(ids('monthly', 2, '2025-12'), [1]);
  assert.deepEqual(ids('monthly', 1, '2026-11'), []);
  assert.deepEqual(ids('monthly', 1, null), []);
});
test('yearly scopes span months but exclude the previous year and missing dates', () => {
  assert.deepEqual(ids('yearly', 1, '2026'), [2, 4, 5]);
  assert.deepEqual(ids('yearly', 2, '2025'), [1]);
});
test('all and selected paycheck scopes retain their previous semantics', () => {
  assert.deepEqual(ids('all', 1, null), [1, 2, 4, 5, 7]);
  assert.deepEqual(ids('selected', 2, null), [4, 5, 7]);
  assert.deepEqual(ids('selected', null, null), []);
});
test('period options contain current and historical expense periods once, most recent first', () => {
  const now = new Date(2026, 11, 23);
  assert.equal(currentCategoryPeriod('monthly', now), '2026-12');
  assert.equal(currentCategoryPeriod('yearly', now), '2026');
  assert.deepEqual(categoryPeriods(paychecks, 'monthly', now), ['2026-12','2026-02','2026-01','2025-12']);
  assert.deepEqual(categoryPeriods(paychecks, 'yearly', now), ['2026','2025']);
  assert.deepEqual(categoryPeriods([], 'monthly', now), ['2026-12']);
});
