const test = require('node:test');
const assert = require('node:assert');
const { deleteTodo } = require('./todoWrites');

/** Fakes that record every call, in order, so a test pins what the handler used to do. */
function fakes({ audience = [7, 8], below = [] } = {}) {
  const calls = [];
  const rec = (name, ret) => async (...args) => { calls.push([name, ...args]); return typeof ret === 'function' ? ret(...args) : ret; };
  return {
    calls,
    d: {
      db: { query: rec('query', { rows: [] }) },
      notify: rec('notify'),
      audienceIds: rec('audienceIds', audience),
      descendantIds: rec('descendantIds', below),
      clearWarnings: rec('clearWarnings'),
      logEvent: rec('logEvent'),
      assignTodo: rec('assignTodo'),
      announceTo: (...args) => calls.push(['announceTo', ...args]),
    },
  };
}

const actor = { id: 5, name: 'Asha' };
const base = {
  id: 40, title: 'Pay rent', status: 'todo', is_done: false, created_at: 'c', due_date: '2026-12-01',
  business_id: null, created_by: 5, assignee_id: 5, permissions: {},
};
const meta = { title: 'Pay rent', status: 'todo', was_done: false, created_at: 'c', due_date: '2026-12-01', business_id: null };

test('personal to-do: the creator deletes it for everyone', async () => {
  const { calls, d } = fakes();
  const out = await deleteTodo(actor, base, d);
  assert.deepStrictEqual(out, { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(calls, [
    ['audienceIds', 40],
    ['logEvent', { todoId: null, userId: 5, subjectId: 5, kind: 'deleted', meta }],
    ['query', 'DELETE FROM todos WHERE id = $1', [40]],
    ['announceTo', [7, 8], 40, 'deleted'],
  ]);
});

test('business task without can_delete answers 403 and changes nothing', async () => {
  const { calls, d } = fakes();
  const todo = { ...base, business_id: 3, permissions: { can_delete: false, can_request_delete: true } };
  const out = await deleteTodo(actor, todo, d);
  assert.strictEqual(out.status, 403);
  assert.deepStrictEqual(out.body, {
    error: 'Only the person who set this, or someone senior, can delete it. You can ask for it to be deleted instead.',
    can_request: true,
  });
  assert.deepStrictEqual(calls.map((c) => c[0]), ['audienceIds']);
});

test('business task with can_delete: log, clear warnings, delete, tell the assignee and creator, announce', async () => {
  const { calls, d } = fakes();
  const todo = { ...base, business_id: 3, created_by: 9, assignee_id: 11, permissions: { can_delete: true } };
  const out = await deleteTodo(actor, todo, d);
  assert.deepStrictEqual(out, { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(calls, [
    ['audienceIds', 40],
    ['logEvent', { todoId: null, userId: 5, subjectId: 11, kind: 'deleted', meta: { ...meta, business_id: 3 } }],
    ['clearWarnings', 40],
    ['query', 'DELETE FROM todos WHERE id = $1', [40]],
    ['notify', [11, 9], { type: 'task_deleted', title: 'Asha deleted a task', body: 'Pay rent', data: {} }, { exclude: [5] }],
    ['announceTo', [7, 8], 40, 'deleted'],
  ]);
});

test('personal to-do made by someone else: the person leaves it, and it goes back to its creator if they were accountable', async () => {
  const { calls, d } = fakes({ below: [41, 42] });
  const todo = { ...base, created_by: 9, assignee_id: 5 };
  const out = await deleteTodo(actor, todo, d);
  assert.deepStrictEqual(out, { status: 200, body: { left: true } });
  assert.deepStrictEqual(calls, [
    ['audienceIds', 40],
    ['logEvent', { todoId: 40, userId: 5, subjectId: 5, kind: 'left', meta: { title: 'Pay rent' } }],
    ['descendantIds', 40],
    ['query', 'DELETE FROM todo_members WHERE user_id = $2 AND todo_id = ANY($1::int[])', [[40, 41, 42], 5]],
    ['assignTodo', { id: 40, title: 'Pay rent' }, 9, actor],
    ['announceTo', [7, 8], 40],
  ]);
});

test('leaving a to-do someone else is accountable for does not reassign it', async () => {
  const { calls, d } = fakes();
  const out = await deleteTodo(actor, { ...base, created_by: 9, assignee_id: 9 }, d);
  assert.deepStrictEqual(out.body, { left: true });
  assert.ok(!calls.some((c) => c[0] === 'assignTodo'));
});
