const test = require('node:test');
const assert = require('node:assert');
const { buildPlan } = require('./prioritize');
const { executionOrder, stepsOf, doableOrder, topThree } = require('./executionOrder');

const TODAY = '2026-12-16';
const NOW = Date.UTC(2026, 11, 16, 4, 0);
const task = (o) => ({ title: `Task ${o.id}`, priority: 3, status: 'todo', is_done: false, assignee_id: 7, assignee_name: 'Ravi', depends_on: [], ...o });
const dep = (id, open = true) => ({ id, title: `Task ${id}`, is_done: !open });

/** Runs it the way the department plan does: open work with no open steps and not in review is planned. */
function run(rows) {
  const openKids = new Set(rows.filter((r) => !r.is_done && r.parent_id).map((r) => r.parent_id));
  const work = rows.filter((r) => !r.is_done && r.status !== 'in_review' && !openKids.has(r.id));
  const plan = buildPlan(work, { today: TODAY, now: NOW, personId: 7 });
  return executionOrder({ rows, planned: plan.items, today: TODAY });
}

test('steps follow the dependencies; independent work shares a step', () => {
  const spans = stepsOf([
    task({ id: 1 }), task({ id: 2 }),
    task({ id: 3, depends_on: [dep(1), dep(2)] }),
    task({ id: 4, depends_on: [dep(3)] }),
    task({ id: 5, depends_on: [dep(9, false)] }), // what it waits for is done
  ]);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map((id) => spans.get(id).start), [1, 1, 2, 3, 1]);
});

test('a work category spans its steps, and what waits for it comes after its last step', () => {
  const spans = stepsOf([
    task({ id: 10 }), task({ id: 11, parent_id: 10 }), task({ id: 12, parent_id: 10, depends_on: [dep(11)] }),
    task({ id: 20, depends_on: [dep(10)] }),
  ]);
  assert.deepStrictEqual(spans.get(10), { start: 1, end: 2 });
  assert.strictEqual(spans.get(20).start, 3);
});

test('a dependency loop does not hang', () => {
  const spans = stepsOf([task({ id: 1, depends_on: [dep(2)] }), task({ id: 2, depends_on: [dep(1)] })]);
  assert.ok(spans.get(1).start >= 1 && spans.get(2).start >= 1);
});

test('blocked work is never ranked; its action says what clears it', () => {
  const out = run([
    task({ id: 1, priority: 1, due_date: TODAY }),
    task({ id: 2, priority: 1, due_date: '2026-12-10', dep_state: 'blocked', depends_on: [{ ...dep(1), assignee_id: 8, assignee_name: 'Anil' }] }),
  ]);
  assert.strictEqual(out.items[2].rank, null);
  assert.strictEqual(out.items[2].indicator.key, 'blocked');
  assert.strictEqual(out.items[2].actionable, false);
  assert.match(out.items[2].action, /Ask Anil to finish "Task 1"/);
  assert.strictEqual(out.items[1].indicator.key, 'do_first');
  assert.deepStrictEqual(out.first, { kind: 'task', id: 1 });
  assert.strictEqual(out.items[2].step, 2);
});

test('with nothing doable, first is the way to unblock', () => {
  const out = run([task({ id: 2, dep_state: 'blocked', depends_on: [{ ...dep(5), assignee_id: 8, assignee_name: 'Anil' }] })]);
  assert.strictEqual(out.first.kind, 'unblock');
  assert.strictEqual(out.first.id, 2);
});

test('indicators: scheduled, awaiting approval, completed, stopped for today, carried, vendor', () => {
  const out = run([
    task({ id: 1, start_date: '2026-12-20' }),
    task({ id: 2, status: 'in_review', assigned_by_name: 'Akhil' }),
    task({ id: 3, is_done: true }),
    task({ id: 4, carry: [{ day: TODAY, to_day: '2026-12-17', reason: 'stopped', next_step: 'Fix the bracket' }] }),
    task({ id: 5, priority: 1, carry: [{ day: '2026-12-15', to_day: TODAY, reason: 'in_progress', streak: 1, next_step: 'Second floor' }] }),
    task({ id: 6, workflow: { vendor: 'SafeFire', contact_status: 'awaiting_response', follow_up: '2026-12-19' } }),
    task({ id: 7, workflow: { vendor: 'Cool Air', contact_name: 'Ravi', contact_status: 'follow_up_required' } }),
    task({ id: 8, priority: 4 }),
  ]);
  const key = (id) => out.items[id].indicator.key;
  assert.strictEqual(key(1), 'scheduled');
  assert.match(out.items[1].action, /starts on/);
  assert.strictEqual(key(2), 'awaiting_approval');
  assert.match(out.items[2].action, /Akhil/);
  assert.strictEqual(key(3), 'completed');
  assert.strictEqual(key(4), 'continues');
  assert.strictEqual(out.items[4].rank, null);
  assert.match(out.items[4].action, /Fix the bracket/);
  assert.strictEqual(key(5), 'do_first'); // critical and carried in from yesterday
  assert.match(out.items[5].action, /Second floor/);
  assert.strictEqual(key(6), 'waiting_vendor');
  assert.strictEqual(out.items[6].rank, null); // only waiting for their answer
  assert.match(out.items[6].action, /SafeFire/);
  assert.strictEqual(key(7), 'waiting_vendor');
  assert.ok(out.items[7].rank > 0); // the follow-up is due: that is work to do now
  assert.match(out.items[7].action, /Follow up with Ravi/);
  assert.strictEqual(key(8), 'ready');
});

test('deep in a chain, a blocked step points at the step before it', () => {
  const out = run([
    task({ id: 1, dep_state: 'blocked', depends_on: [{ ...dep(9), assignee_id: null }] }),
    task({ id: 2, dep_state: 'blocked', depends_on: [dep(1)] }),
  ]);
  assert.match(out.items[1].action, /nobody on it/);
  assert.match(out.items[2].action, /Comes after "Task 1" \(step 1\)/);
});

test('carried work and due follow-ups move up the order', () => {
  const out = run([
    task({ id: 1, priority: 2 }),
    task({ id: 2, priority: 2, carry: [{ day: '2026-12-15', to_day: TODAY, reason: 'in_progress', streak: 2 }] }),
  ]);
  assert.strictEqual(out.items[2].rank, 1);
  assert.strictEqual(out.items[1].rank, 2);
});

test('a work category points at its next step; parallel lists other step-1 work', () => {
  const out = run([
    task({ id: 10 }),
    task({ id: 11, parent_id: 10, priority: 1, due_date: TODAY }),
    task({ id: 12, parent_id: 10, depends_on: [dep(11)], dep_state: 'blocked' }),
    task({ id: 13, parent_id: 10 }),
  ]);
  assert.strictEqual(out.items[10].indicator.key, 'has_steps');
  assert.strictEqual(out.items[10].indicator.label, 'Next step ready');
  assert.doesNotMatch(out.items[12].action, /Comes after/); // what it waits for can be done now: say what to do
  assert.match(out.items[10].action, /Task 11/);
  assert.deepStrictEqual(out.parallel, [13]);
  assert.strictEqual(out.steps, 2);
});

test('doableOrder (each person\'s top three): only work that can be done now, carried work a little higher', () => {
  const rows = [
    task({ id: 1, priority: 2, due_date: '2026-12-16' }),
    task({ id: 2, priority: 2, due_date: '2026-12-16', carry: [{ day: '2026-12-16', to_day: '2026-12-17', reason: 'stopped' }] }),
    task({ id: 3, priority: 3, due_date: '2026-12-18', carry: [{ day: '2026-12-15', to_day: '2026-12-16', reason: 'in_progress' }] }),
    task({ id: 4, priority: 1, dep_state: 'blocked', depends_on: [dep(9)] }),
    task({ id: 5, priority: 1, start_date: '2026-12-20' }),
    task({ id: 6, priority: 1, workflow: { vendor: 'Ace Pipes', contact_status: 'awaiting_response' } }),
    task({ id: 7, priority: 4 }),
  ];
  const plan = buildPlan(rows, { today: TODAY, now: NOW, personId: 7 });
  const ids = doableOrder(plan.items, TODAY).map((t) => t.id);
  assert.ok(!ids.includes(2), 'stopped for today');
  assert.ok(!ids.includes(4), 'blocked');
  assert.ok(!ids.includes(5), 'starts later');
  assert.ok(!ids.includes(6), 'waiting for the vendor');
  assert.deepEqual(ids.slice(0, 2).sort(), [1, 3]);
  assert.equal(ids[ids.length - 1], 7);
});

test('topThree takes department work only: personal to-dos and work outside a department never take a place', () => {
  const dept = { business_id: 3, department_id: 64 };
  const rows = [
    task({ id: 1, priority: 1, due_date: TODAY }), // personal, most urgent of all
    task({ id: 2, priority: 1, due_date: TODAY, business_id: 3 }), // business task with no department
    task({ id: 3, priority: 2, due_date: TODAY, ...dept }),
    task({ id: 4, priority: 3, ...dept }),
    task({ id: 5, priority: 2, ...dept, parent_id: 9 }), // a step: its department comes from its task
    task({ id: 6, priority: 4, ...dept }),
    task({ id: 7, priority: 1, ...dept, dep_state: 'blocked', depends_on: [dep(8)] }),
  ];
  const plan = buildPlan(rows, { today: TODAY, now: NOW, personId: 7 });
  const out = topThree(plan.items, TODAY);
  assert.equal(out.top.length, 3);
  assert.ok(out.top.every((x) => [3, 4, 5, 6].includes(x.id)));
  assert.equal(out.top[0].id, 3);
  assert.deepEqual(out.top.map((x) => x.rank), [1, 2, 3]);
  assert.equal(out.top_queue, 1);
});
