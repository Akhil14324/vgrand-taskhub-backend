const test = require('node:test');
const assert = require('node:assert');
const { takesPart, roleOf, hearers, buildThread } = require('./reviewComments');
const { reworkState } = require('./todoAccess');
const { reviewEvent, dayAfter, dayLabel } = require('../utils/reviewMessages');

const round = (o = {}) => ({ id: 1, round: 1, task_owner_id: 2, submitted_by: 2, submitter_name: 'Asha', reviewer_id: 5, reviewer_name: 'Ravi', status: 'pending', submitted_at: '2026-11-01T03:00:00Z', ...o });
const nobody = { manages: () => false };

test('only people on the task\'s reviews take part, and are labelled by their side', () => {
  const rounds = [round()];
  assert.ok(takesPart(2, rounds, nobody) && takesPart(5, rounds, nobody));
  assert.ok(!takesPart(9, rounds, nobody));
  assert.ok(takesPart(9, rounds, { manages: () => true }));
  assert.strictEqual(roleOf(2, rounds, nobody), 'employee');
  assert.strictEqual(roleOf(5, rounds, nobody), 'reviewer');
  assert.strictEqual(roleOf(9, rounds, { manages: () => true }), 'reviewer');
});

test('a comment is heard by the other people on the task, once each, never by its author', () => {
  const rounds = [round({ decided_by: 7 })];
  const said = [{ user_id: 5 }, { user_id: 2 }, { user_id: 8 }];
  assert.deepStrictEqual(hearers(2, rounds, said).sort(), [5, 7, 8]);
  assert.deepStrictEqual(hearers(5, rounds, said).sort(), [2, 7, 8]);
});

test('the conversation keeps every round in time order', () => {
  const rounds = [
    round({ id: 1, status: 'changes_requested', decision_kind: 'push', decision_note: 'Finish tomorrow', decided_at: '2026-11-01T06:00:00Z', new_due_date: '2026-11-02', submit_note: 'First go' }),
    round({ id: 2, round: 2, status: 'withdrawn', decision_note: 'The task was changed outside the review', decided_at: '2026-11-02T06:00:00Z', submitted_at: '2026-11-02T05:00:00Z' }),
    round({ id: 3, round: 3, status: 'approved', decision_note: 'Good', decided_at: '2026-11-03T06:00:00Z', submitted_at: '2026-11-03T05:00:00Z' }),
  ];
  const comments = [{ id: 4, review_id: 1, user_id: 2, user_name: 'Asha', role: 'employee', body: 'Will do', created_at: '2026-11-01T07:00:00Z' }];
  const thread = buildThread(rounds, comments);
  assert.deepStrictEqual(thread.map((i) => [i.kind, i.role, i.body]), [
    ['submitted', 'employee', 'First go'], ['push', 'reviewer', 'Finish tomorrow'], ['comment', 'employee', 'Will do'], ['approved', 'reviewer', 'Good'],
  ]);
  assert.strictEqual(thread[1].new_due_date, '2026-11-02');
});

test('rework state: required or rescheduled until work starts, gone once sent again or done', () => {
  const task = (o = {}, last = {}) => ({ status: 'todo', is_done: false, last_review: { status: 'changes_requested', kind: 'rework', ...last }, ...o });
  assert.strictEqual(reworkState(task()), 'required');
  assert.strictEqual(reworkState(task({}, { kind: 'push' })), 'rescheduled');
  assert.strictEqual(reworkState(task({ status: 'in_progress' })), 'working');
  assert.strictEqual(reworkState(task({ status: 'in_review' })), null);
  assert.strictEqual(reworkState(task({ is_done: true })), null);
  assert.strictEqual(reworkState(task({}, { status: 'approved' })), null);
  assert.strictEqual(reworkState({ status: 'todo' }), null);
});

test('tomorrow and its label are plain calendar dates', () => {
  assert.strictEqual(dayAfter('2026-11-30'), '2026-12-01');
  assert.strictEqual(dayAfter('2026-12-31'), '2027-01-01');
  assert.strictEqual(dayLabel('2026-12-01'), '1 Dec 2026');
});

test('event notifications carry the task, the person, the comment and a link', () => {
  const n = reviewEvent('push', { todoId: 3, reviewId: 4, task: 'Report', by: 'Ravi', role: 'Reviewer', comment: 'Add totals', day: '2026-12-01' });
  assert.strictEqual(n.type, 'task_pushed');
  assert.strictEqual(n.body, 'Task Pushed to Tomorrow: Ravi moved Report to 1 Dec 2026. “Add totals”');
  assert.deepStrictEqual(n.data, { todoId: 3, reviewId: 4, screen: 'Review', review: { task: 'Report', by: 'Ravi', by_role: 'Reviewer', comment: 'Add totals', due_label: '1 Dec 2026' } });
  for (const e of ['rework', 'approve', 'comment', 'reply']) {
    const x = reviewEvent(e, { todoId: 1, reviewId: 2, task: 'Report', by: 'Ravi', role: 'Reviewer', comment: 'c' });
    assert.ok(x.type.length <= 30 && x.body.includes('Report') && x.body.includes('Ravi') && x.data.reviewId === 2);
  }
});
