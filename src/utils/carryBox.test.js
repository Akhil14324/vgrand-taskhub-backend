const test = require('node:test');
const assert = require('node:assert');
const { carryInto } = require('./carryBox');

const item = (n, id = n) => ({ key: id ? `t${id}` : `x:item ${n}`, todo_id: id, text: `Item ${n}` });

test('top three first where there is room, the rest into the brain dump; a plan is left alone', () => {
  const box = { priorities: [{ text: 'Planned', todo_id: null, done: false }], brain_dump: [{ text: 'Item 4' }], blocks: [] };
  const out = carryInto(box, [item(1), item(2), item(3), item(4), item(5, null)]);
  assert.deepEqual(out.priorities.map((p) => p.text), ['Planned', 'Item 1', 'Item 2']);
  assert.deepEqual(out.brain_dump.map((p) => p.text), ['Item 4', 'Item 3', 'Item 5']);
  assert.equal(out.placed.length, 5);
  const again = carryInto({ ...box, ...out }, [item(1), item(2), item(3), item(4), item(5, null)]);
  assert.equal(again.priorities.length + again.brain_dump.length, 6);
});
