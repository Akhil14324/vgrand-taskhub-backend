const test = require('node:test');
const assert = require('node:assert/strict');
const { isTableKey, cleanColumnOrder } = require('./columnOrder');

test('a table key is short and plain', () => {
  assert.ok(isTableKey('board:12:view:34'));
  assert.ok(isTableKey('monitor:7:view:0'));
  assert.ok(!isTableKey('Board 1'));
  assert.ok(!isTableKey('a'.repeat(81)));
  assert.ok(!isTableKey(undefined));
});

test('a column order keeps known keys once each', () => {
  assert.deepEqual(cleanColumnOrder([5, 'name', '5', 'comments', 9]), ['5', 'name', 'comments', '9']);
  assert.deepEqual(cleanColumnOrder(null), []);
  assert.deepEqual(cleanColumnOrder([]), []);
});

test('anything else is refused', () => {
  assert.equal(cleanColumnOrder('name'), null);
  assert.equal(cleanColumnOrder(['name', 'title; drop']), null);
  assert.equal(cleanColumnOrder([-1]), null);
  assert.equal(cleanColumnOrder([{}]), null);
  assert.equal(cleanColumnOrder(Array.from({ length: 301 }, (_, i) => i + 1)), null);
});
