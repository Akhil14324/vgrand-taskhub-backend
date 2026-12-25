const test = require('node:test');
const assert = require('node:assert');
const {
  cleanWorkflow, followUpDue, readiness, workOrder, nextReason, escalationRules,
} = require('./workflowInfo');

test('cleanWorkflow merges only the keys sent and drops empty ones', () => {
  const prev = { contact_name: 'Ravi', vendor: 'FireSafe Ltd' };
  const { value } = cleanWorkflow({ contact_status: 'contacted', vendor: '' }, prev);
  assert.deepStrictEqual(value, { contact_name: 'Ravi', contact_status: 'contacted' });
});

test('cleanWorkflow returns null when everything is cleared', () => {
  assert.strictEqual(cleanWorkflow({ contact_name: '' }, { contact_name: 'Ravi' }).value, null);
});

test('cleanWorkflow refuses bad values', () => {
  assert.ok(cleanWorkflow({ contact_status: 'maybe' }).error);
  assert.ok(cleanWorkflow({ follow_up: '2026-02-30' }).error);
  assert.ok(cleanWorkflow({ contact_email: 'not an email' }).error);
  assert.ok(cleanWorkflow({ contact_phone: 'call me' }).error);
  assert.ok(cleanWorkflow({ partners: 'x' }).error);
  assert.ok(cleanWorkflow(null).error);
});

test('cleanWorkflow keeps partners with a name, at most 12', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ name: `P${i}`, role: 'Civil', done: i === 0 }));
  const { value } = cleanWorkflow({ partners: [{ name: '' }, ...many] });
  assert.equal(value.partners.length, 12);
  assert.deepStrictEqual(value.partners[0], { name: 'P0', role: 'Civil', done: true });
});

test('cleanWorkflow reads people as ids', () => {
  assert.deepStrictEqual(cleanWorkflow({ approver_id: '7', coordinator_id: 'x' }).value, { approver_id: 7 });
});

test('followUpDue: the day has come, a silent vendor, a confirmed contact', () => {
  assert.equal(followUpDue({ follow_up: '2026-12-16' }, '2026-12-16'), true);
  assert.equal(followUpDue({ follow_up: '2026-12-17' }, '2026-12-16'), false);
  assert.equal(followUpDue({ follow_up: '2026-12-01', contact_status: 'confirmed' }, '2026-12-16'), false);
  assert.equal(followUpDue({ contact_status: 'awaiting_response', last_contact: '2026-12-13' }, '2026-12-16'), true);
  assert.equal(followUpDue({ contact_status: 'awaiting_response', last_contact: '2026-12-14' }, '2026-12-16'), false);
  assert.equal(followUpDue(null, '2026-12-16'), false);
});

test('readiness: blocked by a dependency, a blocker or Stuck; ready once everything it waited for is done', () => {
  assert.equal(readiness({ dep_state: 'blocked' }), 'blocked');
  assert.equal(readiness({ open_blocker_count: 1 }), 'blocked');
  assert.equal(readiness({ status: 'blocked' }), 'blocked');
  assert.equal(readiness({ dep_state: 'ready' }), 'ready');
  assert.equal(readiness({ dep_state: 'blocked', is_done: true }), null);
  assert.equal(readiness({}), null);
});

test('workOrder puts what can be done now first and blocked work last', () => {
  const today = '2026-12-16';
  const list = [
    { id: 1, priority: 4, due_date: '2026-12-20' },
    { id: 2, priority: 1, due_date: '2026-12-10', dep_state: 'blocked' },
    { id: 3, priority: 3, due_date: '2026-12-15' },
    { id: 4, priority: 1, due_date: '2026-12-30' },
    { id: 5, priority: 3, due_date: today },
    { id: 6, priority: 3, due_date: '2026-12-25', downstream_count: 4 },
    { id: 7, priority: 3, due_date: '2026-12-25', dep_state: 'ready' },
  ];
  assert.deepStrictEqual(workOrder(list, today).map((t) => t.id), [3, 4, 5, 6, 7, 1, 2]);
});

test('nextReason explains the pick', () => {
  const today = '2026-12-16';
  assert.equal(nextReason({ due_date: '2026-12-14' }, today), 'It is 2 days late');
  assert.equal(nextReason({ priority: 1 }, today), 'It is critical');
  assert.equal(nextReason({ due_date: today }, today), 'It is due today');
  assert.equal(nextReason({ downstream_count: 1 }, today), '1 task wait for it');
  assert.equal(nextReason({ dep_state: 'ready' }, today), 'Everything it waited for is done');
});

test('escalationRules: defaults, an override, a broken value', () => {
  assert.deepStrictEqual(escalationRules({}), { 1: 1, 2: 3 });
  assert.deepStrictEqual(escalationRules({ ESCALATION_RULES: '{"1":0,"3":5,"9":1}' }), { 1: 0, 3: 5 });
  assert.deepStrictEqual(escalationRules({ ESCALATION_RULES: 'nope' }), { 1: 1, 2: 3 });
});

test('a pending entry can be a decision; unknown kinds fall back to other', () => {
  const { PENDING_KINDS } = require('./workflowInfo');
  assert.deepStrictEqual(PENDING_KINDS, ['drawing', 'quotation', 'document', 'decision', 'other']);
  const { value } = cleanWorkflow({ pending: [{ text: 'Pour date', kind: 'decision' }, { text: 'x', kind: 'weird' }] });
  assert.deepStrictEqual(value.pending.map((x) => x.kind), ['decision', 'other']);
});
