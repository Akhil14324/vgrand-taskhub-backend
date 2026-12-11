process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { quickDone, quickSnooze } = require('./quickTodo');
const { todoActionUrl, readTodoAction, todoActionLinks } = require('../utils/quickAction');

const tokenOf = (url) => decodeURIComponent(new URL(url).searchParams.get('t'));

function fakes({ todo, actor = { id: 5, name: 'Vamsi' }, toggle } = {}) {
  const calls = { toggled: 0, queries: [] };
  const d = {
    db: { query: async (sql, params) => { calls.queries.push({ sql, params }); return { rows: [] }; } },
    loadActor: async () => actor,
    getTodoFor: async () => todo || null,
    toggleTodo: async () => { calls.toggled += 1; return toggle || { status: 200, body: {} }; },
  };
  return { d, calls };
}

const open = { id: 11, title: 'Ship APK', is_done: false };

test('the links are for one to-do and one person, and done cannot be used as snooze', () => {
  const links = todoActionLinks(11, 5);
  assert.match(links.doneUrl, /\/api\/quick\/todo-done\?t=/);
  assert.match(links.snoozeUrl, /\/api\/quick\/todo-snooze\?t=/);
  assert.deepEqual(readTodoAction(tokenOf(links.doneUrl), 'todo-done'), { todoId: 11, userId: 5 });
  assert.throws(() => readTodoAction(tokenOf(links.doneUrl), 'todo-snooze'));
  assert.throws(() => todoActionUrl('delete-everything', 11, 5));
});

test('a link that is garbage, signed with another key, or the step-go kind is refused', async () => {
  const { d, calls } = fakes({ todo: open });
  for (const token of ['', 'nonsense', jwt.sign({ kind: 'todo-done', todoId: 11, userId: 5 }, 'other-key'), jwt.sign({ kind: 'step-go', stepId: 1, userId: 5 }, 'test-secret')]) {
    const out = await quickDone(token, d);
    assert.equal(out.status, 400);
    assert.equal(out.body.ok, false);
  }
  assert.equal(calls.toggled, 0);
});

test('done finishes the to-do through the same rules as the app', async () => {
  const { d, calls } = fakes({ todo: open });
  const out = await quickDone(tokenOf(todoActionUrl('todo-done', 11, 5)), d);
  assert.deepEqual(out, { status: 200, body: { ok: true, title: 'Ship APK' } });
  assert.equal(calls.toggled, 1);
});

test('done on a finished to-do never unticks it', async () => {
  const { d, calls } = fakes({ todo: { ...open, is_done: true } });
  const out = await quickDone(tokenOf(todoActionUrl('todo-done', 11, 5)), d);
  assert.equal(out.status, 200);
  assert.equal(out.body.already, true);
  assert.equal(calls.toggled, 0);
});

test('done is refused when the app would refuse it (needs a review)', async () => {
  const { d } = fakes({ todo: open, toggle: { status: 403, body: { error: 'Approve or reject it on the Review page', code: 'review_required' } } });
  const out = await quickDone(tokenOf(todoActionUrl('todo-done', 11, 5)), d);
  assert.equal(out.status, 403);
  assert.equal(out.body.ok, false);
  assert.equal(out.body.code, 'review_required');
  assert.equal(out.body.title, 'Ship APK');
});

test('a to-do the person cannot see, or a missing person, is not found', async () => {
  const hidden = fakes({ todo: null });
  assert.equal((await quickDone(tokenOf(todoActionUrl('todo-done', 11, 5)), hidden.d)).status, 404);
  const nobody = fakes({ todo: open, actor: null });
  assert.equal((await quickSnooze(tokenOf(todoActionUrl('todo-snooze', 11, 5)), nobody.d)).status, 404);
});

test('snooze waits ten minutes and replaces an earlier snooze of the same to-do', async () => {
  const { d, calls } = fakes({ todo: open });
  const now = Date.parse('2026-12-04T10:00:00Z');
  const out = await quickSnooze(tokenOf(todoActionUrl('todo-snooze', 11, 5)), d, now);
  assert.deepEqual(out, { status: 200, body: { ok: true, minutes: 10, title: 'Ship APK' } });
  assert.equal(calls.queries.length, 2);
  assert.match(calls.queries[0].sql, /DELETE FROM reminder_snoozes/);
  assert.deepEqual(calls.queries[0].params, [11, 5]);
  assert.match(calls.queries[1].sql, /INSERT INTO reminder_snoozes/);
  assert.equal(calls.queries[1].params[2].toISOString(), '2026-12-04T10:10:00.000Z');
});

test('snooze on a finished to-do writes nothing', async () => {
  const { d, calls } = fakes({ todo: { ...open, is_done: true } });
  const out = await quickSnooze(tokenOf(todoActionUrl('todo-snooze', 11, 5)), d);
  assert.equal(out.body.already, true);
  assert.equal(calls.queries.length, 0);
});
