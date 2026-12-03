const test = require('node:test');
const assert = require('node:assert');
const { stageOf, isOverdue, reviewOf, readFilters, dayContext, matches, countDepartments } = require('./departmentBoard');

const day = dayContext('2026-12-03');
const task = (over = {}) => ({
  id: 1, title: 'Send the quote', status: 'todo', is_done: false, priority: 3, due_date: '2026-12-05', assignee_id: 7, assignee_name: 'Asha Rao',
  department_id: 11, department_name: 'Sales & Marketing', business_id: 2, business_name: 'VGrand Infra', needs_review: false, last_review: null, ...over,
});

test('a task stands in exactly one of the four columns', () => {
  assert.strictEqual(stageOf(task()), 'todo');
  assert.strictEqual(stageOf(task({ status: 'on_hold' })), 'todo');
  assert.strictEqual(stageOf(task({ status: 'in_progress' })), 'progress');
  assert.strictEqual(stageOf(task({ status: 'blocked' })), 'progress');
  assert.strictEqual(stageOf(task({ status: 'in_review' })), 'review');
  assert.strictEqual(stageOf(task({ status: 'done', is_done: true })), 'completed');
  // Done always wins, whatever the status text says.
  assert.strictEqual(stageOf(task({ status: 'in_review', is_done: true })), 'completed');
});

test('overdue means open and past its due date', () => {
  assert.strictEqual(isOverdue(task({ due_date: '2026-12-02' }), '2026-12-03'), true);
  assert.strictEqual(isOverdue(task({ due_date: '2026-12-03' }), '2026-12-03'), false);
  assert.strictEqual(isOverdue(task({ due_date: '2026-12-02', is_done: true }), '2026-12-03'), false);
  assert.strictEqual(isOverdue(task({ due_date: null }), '2026-12-03'), false);
});

test('review status: waiting, sent back (with the reason), pushed, approved, required', () => {
  assert.strictEqual(reviewOf(task()), null);
  assert.strictEqual(reviewOf(task({ needs_review: true })).key, 'required');
  assert.strictEqual(reviewOf(task({ status: 'in_review', needs_review: true })).key, 'awaiting');
  const back = reviewOf(task({ status: 'in_progress', needs_review: true, last_review: { status: 'changes_requested', kind: 'rework', note: 'Fix the total', by: 'Ravi' } }));
  assert.deepStrictEqual([back.key, back.note, back.by], ['changes_requested', 'Fix the total', 'Ravi']);
  assert.strictEqual(reviewOf(task({ last_review: { status: 'changes_requested', kind: 'push', note: 'Tomorrow' } })).key, 'pushed');
  assert.strictEqual(reviewOf(task({ is_done: true, status: 'done', last_review: { status: 'approved', by: 'Ravi' } })).key, 'approved');
  // A finished task that never went through review says nothing.
  assert.strictEqual(reviewOf(task({ is_done: true, status: 'done' })), null);
});

test('the query string becomes filters, and what is wrong is named', () => {
  assert.deepStrictEqual(readFilters({}), { filters: {} });
  const read = readFilters({ department_id: '3,15,none', business_id: '2', assignee_id: 'none', status: 'review', priority: '1', due: 'week', q: '  Quote   Asha ' }).filters;
  assert.deepStrictEqual(read.department, { ids: [3, 15], none: true });
  assert.deepStrictEqual(read.business, { ids: [2], none: false });
  assert.deepStrictEqual([read.assignee, read.status, read.priority, read.due, read.q], ['none', 'review', 1, 'week', 'quote asha']);
  for (const bad of [{ department_id: 'abc' }, { department_id: '3,x' }, { department_id: '0' }, { business_id: '-1' }, { assignee_id: 'me' }, { status: 'later' }, { priority: '5' }, { priority: 'high' }, { due: 'soon' }]) {
    assert.ok(readFilters(bad).error, JSON.stringify(bad));
  }
  assert.strictEqual(readFilters({ q: '   ' }).filters.q, undefined);
  assert.strictEqual(readFilters({ q: 'x'.repeat(200) }).filters.q.length, 80);
});

test('filters keep only what matches, all of them together', () => {
  const f = (query, t = task(), skip) => matches(t, readFilters(query).filters, day, { skip });
  assert.strictEqual(f({ department_id: '11' }), true);
  assert.strictEqual(f({ department_id: '12' }), false);
  assert.strictEqual(f({ department_id: 'none' }), false);
  assert.strictEqual(f({ department_id: 'none' }, task({ department_id: null })), true);
  assert.strictEqual(f({ department_id: '12,11' }), true);
  assert.strictEqual(f({ business_id: '2' }), true);
  assert.strictEqual(f({ business_id: 'none' }, task({ business_id: null })), true);
  assert.strictEqual(f({ assignee_id: '7' }), true);
  assert.strictEqual(f({ assignee_id: '8' }), false);
  assert.strictEqual(f({ assignee_id: 'none' }, task({ assignee_id: null })), true);
  assert.strictEqual(f({ status: 'todo' }), true);
  assert.strictEqual(f({ status: 'progress' }), false);
  assert.strictEqual(f({ status: 'active' }, task({ is_done: true, status: 'done' })), false);
  assert.strictEqual(f({ status: 'overdue' }, task({ due_date: '2026-12-01' })), true);
  assert.strictEqual(f({ priority: '3' }), true);
  assert.strictEqual(f({ priority: '2' }), false);
  assert.strictEqual(f({ priority: '4' }, task({ priority: null })), true);
  assert.strictEqual(f({ due: 'today' }, task({ due_date: '2026-12-03' })), true);
  assert.strictEqual(f({ due: 'week' }), true);
  assert.strictEqual(f({ due: 'week' }, task({ due_date: '2026-12-11' })), false);
  assert.strictEqual(f({ due: 'month' }, task({ due_date: '2026-12-30' })), true);
  assert.strictEqual(f({ due: 'month' }, task({ due_date: '2027-01-02' })), false);
  assert.strictEqual(f({ due: 'none' }, task({ due_date: null })), true);
  assert.strictEqual(f({ q: 'quote' }), true);
  assert.strictEqual(f({ q: 'asha' }), true);
  assert.strictEqual(f({ q: 'sales' }), true);
  assert.strictEqual(f({ q: 'infra quote' }), true);
  assert.strictEqual(f({ q: 'quote payroll' }), false);
  assert.strictEqual(f({ department_id: '12', status: 'todo', q: 'quote' }), false);
  // Counting departments ignores the department filter itself and nothing else.
  assert.strictEqual(f({ department_id: '12', priority: '3' }, task(), ['department']), true);
  assert.strictEqual(f({ department_id: '12', priority: '1' }, task(), ['department']), false);
});

test('department counts: open and total, with none for tasks without a department', () => {
  const counts = countDepartments([
    task({ id: 1 }), task({ id: 2, status: 'in_progress' }), task({ id: 3, is_done: true, status: 'done' }),
    task({ id: 4, department_id: 12 }), task({ id: 5, department_id: null }),
  ]);
  assert.deepStrictEqual(counts.all, { active: 4, total: 5 });
  assert.deepStrictEqual(counts.by_department['11'], { active: 2, total: 3 });
  assert.deepStrictEqual(counts.by_department['12'], { active: 1, total: 1 });
  assert.deepStrictEqual(counts.by_department.none, { active: 1, total: 1 });
});
