const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCodes, looksLikeCode } = require('./taskCodes');

const R = (id, parent_id, position, letter = 'C', department_id = 1) => ({ id, parent_id, department_id, letter, position });

test('category number is its position, step number is two digits, sub-steps are one level deeper', () => {
  const { byId, byCode } = buildCodes([R(1, null, 12), R(10, 1, 7), R(11, 10, 1), R(2, null, 3), R(20, 2, 1)]);
  assert.equal(byId.get(1), 'C12');
  assert.equal(byId.get(10), 'C12.07');
  assert.equal(byId.get(11), 'C12.07.1');
  assert.equal(byId.get(20), 'C3.01');
  assert.equal(byCode.get('C12.07'), 10);
});

test('moving a step renumbers the codes; the task ids (and so every link) stay the same', () => {
  const before = buildCodes([R(1, null, 3), R(10, 1, 10), R(11, 1, 11), R(12, 1, 12)]);
  assert.equal(before.byId.get(12), 'C3.12');
  // C3.12 moves above C3.10: positions are written 1..N in the new order
  const after = buildCodes([R(1, null, 3), R(12, 1, 1), R(10, 1, 2), R(11, 1, 3)]);
  assert.equal(after.byId.get(12), 'C3.01');
  assert.equal(after.byId.get(10), 'C3.02');
  assert.equal(after.byCode.get('C3.02'), 10);
});

test('a task without a position follows the last one; two departments have their own letters', () => {
  const { byId } = buildCodes([R(1, null, 1, 'A', 5), R(10, 1, 2, 'A', 5), R(11, 1, null, 'A', 5), R(2, null, 1, 'P', 6)]);
  assert.equal(byId.get(11), 'A1.03');
  assert.equal(byId.get(2), 'P1');
});

test('looksLikeCode', () => {
  for (const c of ['C12.07', 'a2.03', 'P3', 'C12.07.1']) assert.equal(looksLikeCode(c), true, c);
  for (const c of ['Cement', 'C', '12.07', 'ABC1']) assert.equal(looksLikeCode(c), false, c);
});
