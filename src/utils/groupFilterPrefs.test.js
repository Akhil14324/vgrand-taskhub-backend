const { test } = require('node:test');
const assert = require('node:assert');
const { cleanGroupFilter, isGroupKey, MAX_RULES } = require('./groupFilterPrefs');

const rule = (extra) => ({ id: 'r1', col: '12', op: 'contains', value: 'a', ...extra });

test('keeps typed values, ranges and picked values', () => {
  const raw = {
    join: 'or',
    rules: [
      rule(), rule({ id: 'r2', col: 'v:department', op: 'any_of', value: [{ key: '3', label: 'Finance' }, { key: 'none', label: 'Unclassified', color: 'grey' }] }),
      rule({ id: 'r3', col: '9', op: 'between', value: ['2026-01-01', '2026-02-01'] }), { id: 'r4', col: 'name', op: 'empty' },
    ],
  };
  assert.deepStrictEqual(cleanGroupFilter(raw), raw);
});

test('no conditions means nothing to store', () => {
  assert.deepStrictEqual(cleanGroupFilter(null), {});
  assert.deepStrictEqual(cleanGroupFilter({ join: 'and', rules: [] }), {});
});

test('refuses anything else', () => {
  for (const bad of [
    undefined, [], 'x', { rules: [] }, { join: 'xor', rules: [] }, { join: 'and', rules: [rule({ col: 'drop table' })] },
    { join: 'and', rules: [rule({ op: 'A B' })] }, { join: 'and', rules: [rule({ value: { a: 1 } })] },
    { join: 'and', rules: [rule({ value: [{ key: 1, label: 'x' }] })] }, { join: 'and', rules: [rule({ value: 'x'.repeat(201) })] },
    { join: 'and', rules: Array.from({ length: MAX_RULES + 1 }, () => rule()) },
  ]) assert.strictEqual(cleanGroupFilter(bad), null, JSON.stringify(bad)?.slice(0, 60));
});

test('group keys', () => {
  for (const ok of ['12', 'none', 'by:status:v:l:3']) assert.ok(isGroupKey(ok));
  for (const bad of ['', 5, null, 'x'.repeat(161)]) assert.ok(!isGroupKey(bad));
});
