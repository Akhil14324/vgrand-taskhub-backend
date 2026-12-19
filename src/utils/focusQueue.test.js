const test = require('node:test');
const assert = require('node:assert/strict');
const { focusQueue } = require('./focusQueue');

const row = (id, extra = {}) => ({ id, title: `T${id}`, parent_id: null, is_done: false, ...extra });
const item = (id, key, extra = {}) => ({ id, indicator: { key, label: extra.label || key }, rank: null, action: `act ${id}`, step: 1, ...extra });

function build(rows, items) {
  const order = { items: Object.fromEntries(items.map((i) => [i.id, i])) };
  return focusQueue({ rows, rootIds: rows.filter((r) => !r.parent_id).map((r) => r.id), order });
}

test('at most three to do per category, best rank first, the rest wait for a place', () => {
  const rows = [row(1), ...[2, 3, 4, 5, 6].map((id) => row(id, { parent_id: 1 }))];
  const out = build(rows, [
    item(1, 'has_steps'),
    item(2, 'ready', { rank: 4 }), item(3, 'do_first', { rank: 1 }), item(4, 'do_now', { rank: 2 }),
    item(5, 'ready', { rank: 3 }), item(6, 'ready', { rank: 5 }),
  ]);
  const cat = out.categories[0];
  assert.deepEqual(cat.todo, [3, 4, 5]);
  assert.deepEqual(cat.pending, [2, 6]);
  assert.deepEqual(out.slots, { 3: 1, 4: 2, 5: 3 });
  assert.equal(out.queue[2].kind, 'slot');
  assert.equal(out.queue[2].detail, 'Next in line');
  assert.equal(out.queue[6].detail, 'Number 2 in line');
});

test('blocked, scheduled, vendor and approval work never takes a place, even when places are free', () => {
  const rows = [row(1), ...[2, 3, 4, 5, 6].map((id) => row(id, { parent_id: 1 }))];
  const out = build(rows, [
    item(1, 'has_steps'),
    item(2, 'ready', { rank: 1 }),
    item(3, 'blocked', { label: 'Blocked by dependency' }),
    item(4, 'scheduled'),
    item(5, 'waiting_vendor'),
    item(6, 'awaiting_approval'),
  ]);
  const cat = out.categories[0];
  assert.deepEqual(cat.todo, [2]);
  assert.deepEqual(cat.pending.map((id) => out.queue[id].kind), ['vendor', 'approval', 'scheduled', 'blocked']);
  assert.equal(out.queue[3].label, 'Blocked by another task');
  assert.match(cat.note, /Only 1 can start now/);
});

test('a vendor follow-up that is due is eligible', () => {
  const rows = [row(1), row(2, { parent_id: 1 })];
  const out = build(rows, [item(1, 'has_steps'), item(2, 'waiting_vendor', { rank: 1 })]);
  assert.deepEqual(out.categories[0].todo, [2]);
});

test('categories are independent; tasks without steps share Other tasks', () => {
  const rows = [row(1), row(2, { parent_id: 1 }), row(3), row(4, { parent_id: 3 }), row(9)];
  const out = build(rows, [
    item(1, 'has_steps'), item(2, 'ready', { rank: 3 }),
    item(3, 'has_steps'), item(4, 'ready', { rank: 1 }),
    item(9, 'ready', { rank: 2 }),
  ]);
  assert.deepEqual(out.categories.map((c) => [c.id, c.todo]), [[1, [2]], [3, [4]], [null, [9]]]);
  assert.equal(out.categories[2].title, 'Other tasks');
  assert.deepEqual(out.slots, { 2: 1, 4: 1, 9: 1 });
});

test('a step with open steps of its own is not a piece of work; finished work is done, newest first', () => {
  const rows = [
    row(1), row(2, { parent_id: 1 }), row(3, { parent_id: 2 }),
    row(4, { parent_id: 1, is_done: true, done_at: '2026-12-16T10:00:00Z' }),
    row(5, { parent_id: 1, is_done: true, done_at: '2026-12-17T10:00:00Z' }),
  ];
  const out = build(rows, [item(1, 'has_steps'), item(2, 'has_steps'), item(3, 'ready', { rank: 1 }), item(4, 'completed'), item(5, 'completed')]);
  const cat = out.categories[0];
  assert.deepEqual(cat.todo, [3]);
  assert.deepEqual(cat.pending, []);
  assert.deepEqual(cat.done, [5, 4]);
});

test('when a task is finished the next eligible one moves up', () => {
  const rows = [row(1), ...[2, 3, 4, 5].map((id) => row(id, { parent_id: 1 }))];
  const before = build(rows, [item(1, 'has_steps'), item(2, 'do_first', { rank: 1 }), item(3, 'ready', { rank: 2 }), item(4, 'ready', { rank: 3 }), item(5, 'ready', { rank: 4 })]);
  assert.deepEqual(before.categories[0].todo, [2, 3, 4]);
  rows[1].is_done = true;
  const after = build(rows, [item(1, 'has_steps'), item(2, 'completed'), item(3, 'do_first', { rank: 1 }), item(4, 'ready', { rank: 2 }), item(5, 'ready', { rank: 3 })]);
  assert.deepEqual(after.categories[0].todo, [3, 4, 5]);
  assert.deepEqual(after.categories[0].done, [2]);
});

test('nothing can start: no places filled, and it says so', () => {
  const rows = [row(1), row(2, { parent_id: 1 })];
  const out = build(rows, [item(1, 'has_steps'), item(2, 'blocked', { label: 'On hold' })]);
  assert.deepEqual(out.categories[0].todo, []);
  assert.equal(out.queue[2].label, 'On hold');
  assert.match(out.categories[0].note, /Nothing here can start yet/);
});

test('a category whose steps are all done but which is itself open is the work to finish', () => {
  const rows = [row(1), row(2, { parent_id: 1, is_done: true })];
  const out = build(rows, [item(1, 'ready', { rank: 1 }), item(2, 'completed')]);
  assert.deepEqual(out.categories[0].todo, [1]);
  assert.deepEqual(out.categories[0].done, [2]);
});
