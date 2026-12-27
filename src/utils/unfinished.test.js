const test = require('node:test');
const assert = require('node:assert');
const { reportItems, applyReasons } = require('./unfinished');

const day = '2026-12-28';
const task = (id, over = {}) => ({ id, title: `Task ${id}`, is_done: false, status: 'todo', due_date: day, ...over });

test('five due, two done: three need a reason, and sending waits for all three', () => {
  const tasks = [task(1), task(2), task(3), task(4, { is_done: true, finished_on_day: true }), task(5, { is_done: true, finished_on_day: true })];
  const items = reportItems({ day, tasks });
  assert.equal(items.filter((i) => i.done).length, 2);
  assert.deepEqual(applyReasons(items, []).missing.map((m) => m.todo_id), [1, 2, 3]);
  assert.deepEqual(applyReasons(items, [{ key: 't1', reason: 'no' }, { key: 't2', reason: 'waiting for parts' }]).missing.map((m) => m.todo_id), [1, 3]);
  assert.equal(applyReasons(items, [1, 2, 3].map((n) => ({ key: `t${n}`, reason: 'waiting for parts' }))).missing.length, 0);
});

test('a task taken out of the box stays on the list; top three and blocks match by task, else by text', () => {
  const box = {
    priorities: [{ text: 'Call the bank' }, { text: 'Task 1', todo_id: 1, done: false }],
    blocks: [{ text: 'call the bank ', done: null }, { text: 'Task 1 work', todo_id: 1 }],
  };
  const items = reportItems({ day, box, tasks: [task(1), task(2, { due_date: null, status: 'in_progress' }), task(3, { due_date: '2026-12-30' })] });
  assert.deepEqual(items.map((i) => i.key).sort(), ['t1', 't2', 'x:call the bank']);
});

test('an older overdue task offers its last reason; a blocked one is already filled in', () => {
  const items = reportItems({
    day,
    tasks: [task(1, { due_date: '2026-12-20' }), task(2, { status: 'blocked', recorded_reason: 'Waiting for the licence' })],
    last: new Map([[1, { reason: 'Vendor did not come', next_step: 'Call again' }]]),
  });
  assert.equal(items[0].same_reason, 'Vendor did not come');
  assert.equal(items[0].reason, '');
  assert.deepEqual(applyReasons(items).missing.map((m) => m.todo_id), [1]);
});

test('waiting for review is not unfinished', () => {
  assert.equal(reportItems({ day, tasks: [task(1, { status: 'in_review' })] }).length, 0);
});
