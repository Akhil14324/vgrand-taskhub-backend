const { test } = require('node:test');
const assert = require('node:assert');
const { cleanSortPrefs } = require('./sortPrefs');

test('keeps a multi-column board sort and per-group sorts, in order', () => {
  const raw = {
    board: [{ col: '12', by: 'critical' }, { col: '9', by: 'earliest' }, { col: 'name', by: 'az' }],
    groups: { 5: [{ col: 'comments', by: 'most' }], none: [], 'v:l:3': [{ col: 'v:progress', by: 'zero' }] },
  };
  assert.deepStrictEqual(cleanSortPrefs(raw), raw);
});

test('an empty list is kept, nothing at all means the default', () => {
  assert.deepStrictEqual(cleanSortPrefs({ board: [] }), { board: [] });
  assert.deepStrictEqual(cleanSortPrefs({}), {});
  assert.deepStrictEqual(cleanSortPrefs({ groups: {} }), {});
  assert.deepStrictEqual(cleanSortPrefs(null), {});
});

test('keeps a custom value order, once each', () => {
  assert.deepStrictEqual(
    cleanSortPrefs({ board: [{ col: '3', by: 'custom', order: ['done', 'todo', 'done'] }] }),
    { board: [{ col: '3', by: 'custom', order: ['done', 'todo'] }] }
  );
});

test('one level per column', () => {
  assert.deepStrictEqual(cleanSortPrefs({ board: [{ col: '3', by: 'az' }, { col: '3', by: 'za' }] }), { board: [{ col: '3', by: 'az' }] });
});

test('refuses what is not a sort preference', () => {
  for (const bad of [
    'x', [], { board: 'az' }, { board: [{ col: 'title; DROP', by: 'az' }] }, { board: [{ col: '3', by: 'A TO Z' }] },
    { board: [{ col: 3, by: 'az' }] }, { board: [{ col: '3', by: 'custom', order: [1] }] }, { groups: [] },
    { groups: { 5: 'az' } }, { board: Array.from({ length: 9 }, (_, i) => ({ col: String(i + 1), by: 'az' })) },
  ]) assert.strictEqual(cleanSortPrefs(bad), null, JSON.stringify(bad));
});
