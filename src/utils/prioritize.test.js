const test = require('node:test');
const assert = require('node:assert');
const {
  urgencyOf, readinessOf, importanceOf, categoryOf, buildPlan, cleanOverride,
} = require('./prioritize');

const TODAY = '2026-12-16';
// 10:00 in UTC on that day; the tasks below give due_at explicitly where the time matters.
const NOW = Date.UTC(2026, 11, 16, 10, 0);
const ctx = { today: TODAY, now: NOW, personId: 7 };
const task = (o) => ({ id: o.id || 1, title: o.title || `Task ${o.id || 1}`, priority: 3, status: 'todo', is_done: false, assignee_id: 7, ...o });

test('urgency: overdue, immediate, today, this week, later', () => {
  assert.strictEqual(urgencyOf(task({ due_date: '2026-12-15' }), TODAY, NOW), 'overdue');
  assert.strictEqual(urgencyOf(task({ due_date: TODAY, due_at: new Date(NOW - 60000).toISOString() }), TODAY, NOW), 'overdue');
  assert.strictEqual(urgencyOf(task({ due_date: TODAY, due_at: new Date(NOW + 2 * 3600000).toISOString() }), TODAY, NOW), 'immediate');
  assert.strictEqual(urgencyOf(task({ due_date: TODAY, due_at: new Date(NOW + 8 * 3600000).toISOString() }), TODAY, NOW), 'today');
  assert.strictEqual(urgencyOf(task({ due_date: '2026-12-21' }), TODAY, NOW), 'this_week');
  assert.strictEqual(urgencyOf(task({ due_date: '2027-01-30' }), TODAY, NOW), 'later');
  assert.strictEqual(urgencyOf(task({}), TODAY, NOW), 'later');
  // The deadline counts when it is earlier than the due date.
  assert.strictEqual(urgencyOf(task({ due_date: '2026-12-30', deadline_date: '2026-12-10' }), TODAY, NOW), 'overdue');
});

test('readiness: blocked by a prerequisite, a blocker, Stuck or On hold; scheduled by a later start', () => {
  assert.strictEqual(readinessOf(task({ dep_state: 'blocked' }), TODAY), 'blocked');
  assert.strictEqual(readinessOf(task({ open_blocker_count: 1 }), TODAY), 'blocked');
  assert.strictEqual(readinessOf(task({ status: 'on_hold' }), TODAY), 'blocked');
  assert.strictEqual(readinessOf(task({ start_date: '2026-12-20' }), TODAY), 'scheduled');
  assert.strictEqual(readinessOf(task({ is_done: true }), TODAY), 'completed');
  assert.strictEqual(readinessOf(task({ dep_state: 'ready' }), TODAY), 'ready');
});

test('importance is raised for a task that holds up critical work', () => {
  assert.deepStrictEqual(importanceOf(task({ priority: 4 })), { importance: 'low', raised: null });
  const two = importanceOf(task({ priority: 4, dependents: [{ id: 2, priority: 1 }, { id: 3, priority: 1 }] }));
  assert.strictEqual(two.importance, 'critical');
  assert.match(two.raised.reason, /2 critical/);
  assert.strictEqual(importanceOf(task({ priority: 3, dependents: [{ id: 2, priority: 1 }] })).importance, 'high');
  // Already high: nothing to raise.
  assert.strictEqual(importanceOf(task({ priority: 2, dependents: [{ id: 2, priority: 1 }] })).raised, null);
});

test('categories follow importance, urgency and readiness', () => {
  assert.strictEqual(categoryOf('critical', 'today', 'ready'), 'do_now');
  assert.strictEqual(categoryOf('high', 'overdue', 'blocked'), 'schedule');
  assert.strictEqual(categoryOf('high', 'this_week', 'ready'), 'schedule');
  assert.strictEqual(categoryOf('low', 'immediate', 'ready'), 'delegate');
  assert.strictEqual(categoryOf('medium', 'later', 'ready'), 'do_later');
});

test('a blocked task is never ranked; its prerequisite is recommended first instead', () => {
  const pre = task({ id: 1, title: 'Get quotes', priority: 3, dependents: [{ id: 2, title: 'Sign vendor', priority: 1, assignee_name: 'Ravi', other_open: 0 }] });
  const blocked = task({ id: 2, title: 'Sign vendor', priority: 1, due_date: '2026-12-14', dep_state: 'blocked', depends_on: [{ id: 1, title: 'Get quotes', is_done: false, assignee_id: 7 }] });
  const other = task({ id: 3, title: 'Tidy files', priority: 4 });
  const plan = buildPlan([blocked, other, pre], ctx);
  const byId = Object.fromEntries(plan.items.map((t) => [t.id, t]));
  assert.strictEqual(byId[2].plan.rank, null);
  assert.strictEqual(byId[2].plan.readiness, 'blocked');
  assert.deepStrictEqual(byId[2].plan.actions[0], { kind: 'do', todo_id: 1, text: 'Finish "Get quotes" first' });
  assert.strictEqual(byId[1].plan.rank, 1);
  assert.strictEqual(byId[1].plan.importance, 'high');
  assert.deepStrictEqual(plan.first, { kind: 'task', id: 1 });
  assert.match(byId[1].plan.after.text[0], /"Sign vendor" becomes ready to start and Ravi is told/);
  assert.deepStrictEqual(plan.sections.blocked, [2]);
});

test('with nothing ready, the first step is the way out of the blocked task', () => {
  const blocked = task({ id: 5, dep_state: 'blocked', depends_on: [{ id: 9, title: 'Approve drawings', is_done: false, assignee_id: 3, assignee_name: 'Asha' }] });
  const plan = buildPlan([blocked], ctx);
  assert.strictEqual(plan.first.kind, 'unblock');
  assert.strictEqual(plan.first.action.text, 'Ask Asha to finish "Approve drawings"');
});

test('order: late critical work before later low work; a manager override moves a task with its reason', () => {
  const a = task({ id: 1, priority: 1, due_date: '2026-12-15' });
  const b = task({ id: 2, priority: 4, due_date: '2027-02-01' });
  const c = task({ id: 3, priority: 3, due_date: '2026-12-18' });
  let plan = buildPlan([b, c, a], ctx);
  assert.deepStrictEqual(plan.order, [1, 3, 2]);
  plan = buildPlan([a, c, { ...b, override: { move: 'first', reason: 'Client visit tomorrow', by_name: 'Akhil' } }], ctx);
  assert.deepStrictEqual(plan.order, [2, 1, 3]);
  const moved = plan.items.find((t) => t.id === 2);
  assert.strictEqual(moved.plan.why[0], 'Akhil put it first: Client visit tomorrow');
});

test('sections: do now, yesterday, today, important but not now, upcoming, follow-ups', () => {
  const plan = buildPlan([
    task({ id: 1, priority: 1, due_date: TODAY }),
    task({ id: 2, priority: 3, due_date: '2026-12-15' }),
    task({ id: 3, priority: 2, due_date: '2027-01-20' }),
    task({ id: 4, priority: 3, due_date: '2026-12-19' }),
    task({ id: 5, priority: 4, workflow: { follow_up: TODAY, contact_name: 'Ravi', contact_phone: '98480 22222' } }),
    task({ id: 6, priority: 3, start_date: '2026-12-20' }),
  ], ctx);
  assert.deepStrictEqual(plan.sections.do_now, [1]);
  assert.deepStrictEqual(plan.sections.yesterday, [2]);
  assert.ok(plan.sections.today.includes(1));
  assert.deepStrictEqual(plan.sections.important_later, [3]);
  assert.ok(plan.sections.upcoming.includes(4) && plan.sections.upcoming.includes(6));
  assert.deepStrictEqual(plan.sections.follow_ups, [5]);
  const five = plan.items.find((t) => t.id === 5);
  assert.deepStrictEqual(five.plan.contact, { name: 'Ravi', vendor: null, phone: '98480 22222', email: null, role: 'Vendor contact', status: null });
  assert.strictEqual(plan.items.find((t) => t.id === 6).plan.actions[0].kind, 'wait');
  assert.strictEqual(plan.counts.category.do_now, 1);
});

test('cleanOverride needs a known move and a reason', () => {
  assert.deepStrictEqual(cleanOverride({ move: 'up', reason: '  Board meeting  moved ' }), { value: { move: 'up', reason: 'Board meeting moved' } });
  assert.ok(cleanOverride({ move: 'sideways', reason: 'x y z' }).error);
  assert.ok(cleanOverride({ move: 'first', reason: '' }).error);
});

test('a scheduled task says the day it starts in words', () => {
  const { dayLabel } = require('./prioritize');
  assert.equal(dayLabel('2026-12-21'), 'Mon 21 Dec');
  const plan = buildPlan([{ id: 1, title: 'Later', priority: 2, status: 'todo', start_date: '2026-12-21', due_date: '2026-12-22' }], { today: '2026-12-17', now: new Date('2026-12-17T09:00:00Z'), personId: 1 });
  assert.equal(plan.items[0].plan.readiness, 'scheduled');
  assert.equal(plan.items[0].plan.actions[0].text, 'It starts on Mon 21 Dec');
});
