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

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------
const { addComment, deleteComment } = require('./todoWrites');

/** db whose answers depend on the SQL text; every call is recorded. */
function commentFakes({ parentRow = null, askers = [], members = [3, 5], mentioned = [], named = [] } = {}) {
  const f = fakes();
  const log = f.calls;
  f.d.db.query = async (sql, params) => {
    log.push(['query', sql.replace(/\s+/g, ' ').trim().slice(0, 60), params]);
    if (sql.startsWith('SELECT id, user_id, parent_id FROM todo_comments')) return { rows: parentRow ? [parentRow] : [] };
    if (sql.startsWith('INSERT INTO todo_comments')) return { rows: [{ id: 900 }] };
    if (sql.includes("kind = 'question'")) return { rows: askers.map((user_id) => ({ user_id })) };
    if (sql.includes('c.id = $1')) return { rows: [{ id: 900, body: 'saved' }] };
    return { rows: [] };
  };
  f.d.memberIds = async (id) => { log.push(['memberIds', id]); return members; };
  f.d.addMentionedMembers = async (...a) => { log.push(['addMentionedMembers', ...a]); return mentioned; };
  f.d.resolveMentions = async (...a) => { log.push(['resolveMentions', ...a]); return named.map((id) => ({ id })); };
  f.d.announce = async (...a) => { log.push(['announce', ...a]); };
  return f;
}
const todo = { id: 40, title: 'Pay rent', created_by: 9, assignee_id: 11 };

test('comment: empty text with no files is refused before anything is written', async () => {
  const { calls, d } = commentFakes();
  const out = await addComment(actor, todo, { body: '   ' }, d);
  assert.deepStrictEqual(out, { status: 400, body: { error: 'Write a comment first' } });
  assert.deepStrictEqual(calls, []);
});

test('comment: a plain comment is stored, then members, askers, creator and assignee are told, then it is announced', async () => {
  const { calls, d } = commentFakes({ askers: [20] });
  const out = await addComment(actor, todo, { body: 'Done by Friday' }, d);
  assert.deepStrictEqual(out, { status: 201, body: { comment: { id: 900, body: 'saved' } } });
  assert.deepStrictEqual(calls.map((c) => c[0] === 'query' ? `query:${c[1]}` : c[0]), [
    'query:INSERT INTO todo_comments (todo_id, user_id, body, parent_id',
    'addMentionedMembers', 'resolveMentions',
    'memberIds', 'query:SELECT DISTINCT user_id FROM todo_comments WHERE todo_id = $',
    'notify', 'announce', 'query:SELECT c.id, c.todo_id, c.user_id, c.body, c.kind, c.parent_',
  ]);
  assert.deepStrictEqual(calls[0][2], [40, 5, 'Done by Friday', null]);
  const note = calls.find((c) => c[0] === 'notify');
  assert.deepStrictEqual(note[1], [3, 5, 20, 9, 11]);
  assert.deepStrictEqual(note[2], { type: 'todo_comment', title: 'Asha commented', body: 'Pay rent: Done by Friday', data: { todoId: 40 } });
  assert.deepStrictEqual(note[3], { exclude: [5] });
  assert.deepStrictEqual(calls.find((c) => c[0] === 'announce'), ['announce', 40, 'commented']);
});

test('comment: a reply to a missing comment is refused', async () => {
  const { d } = commentFakes({ parentRow: null });
  const out = await addComment(actor, todo, { body: 'ok', parent_id: 7 }, d);
  assert.deepStrictEqual(out, { status: 400, body: { error: 'The comment you are replying to is gone' } });
});

test('comment: replying to a reply joins the thread and tells the author of the comment replied to', async () => {
  const { calls, d } = commentFakes({ parentRow: { id: 7, user_id: 12, parent_id: 3 } });
  await addComment(actor, todo, { body: 'agreed', parent_id: 7 }, d);
  assert.strictEqual(calls.find((c) => c[0] === 'query' && c[1].startsWith('INSERT INTO todo_comments'))[2][3], 3);
  const notes = calls.filter((c) => c[0] === 'notify');
  assert.strictEqual(notes[0][2].type, 'todo_reply');
  assert.deepStrictEqual(notes[0][1], [12]);
  assert.deepStrictEqual(notes[1][3], { exclude: [5, 12] });
});

test('comment: @mentioned people are told once and left out of the general notice', async () => {
  const { calls, d } = commentFakes({ mentioned: [31], named: [31, 32, 5] });
  await addComment(actor, todo, { body: '@a @b look', mention_ids: [31, 32] }, d);
  const notes = calls.filter((c) => c[0] === 'notify');
  assert.strictEqual(notes[0][2].type, 'todo_mention');
  assert.deepStrictEqual(notes[0][1], [32]);
  assert.deepStrictEqual(notes[1][3], { exclude: [5, 31, 31, 32] });
});

test('comment: files are attached to the new comment, at most 10, whole numbers only', async () => {
  const { calls, d } = commentFakes();
  await addComment(actor, todo, { body: '', attachment_ids: [1, 2.5, 'x', ...Array(12).fill(3)] }, d);
  const upd = calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todo_attachments'));
  assert.deepStrictEqual(upd[2], [900, [1, 3, 3, 3, 3, 3, 3, 3, 3, 3], 40, 5]);
});

test('delete comment: unknown comment, or one on a to-do the person cannot see, is 404', async () => {
  const { d } = fakes();
  d.getTodoFor = async () => null;
  d.announce = async () => {};
  d.db.query = async () => ({ rows: [] });
  assert.deepStrictEqual(await deleteComment(actor, 5, d), { status: 404, body: { error: 'Comment not found' } });
  d.db.query = async () => ({ rows: [{ id: 5, user_id: 5, todo_id: 40 }] });
  assert.deepStrictEqual(await deleteComment(actor, 5, d), { status: 404, body: { error: 'Comment not found' } });
});

test('delete comment: someone who neither wrote it, made the to-do, nor may edit it gets 403 and nothing is deleted', async () => {
  const { calls, d } = fakes();
  d.db.query = async (sql) => { calls.push(['query', sql]); return { rows: [{ id: 5, user_id: 99, todo_id: 40 }] }; };
  d.getTodoFor = async () => ({ created_by: 9, permissions: { can_edit: false } });
  d.announce = async () => { calls.push(['announce']); };
  const out = await deleteComment(actor, 5, d);
  assert.deepStrictEqual(out, { status: 403, body: { error: 'You can only delete your own comments' } });
  assert.ok(!calls.some((c) => c[1] && c[1].startsWith('DELETE')));
});

test('delete comment: the author, the to-do creator or an editor deletes it and the to-do is announced', async () => {
  for (const [row, todoRow] of [
    [{ id: 5, user_id: 5, todo_id: 40 }, { created_by: 9, permissions: {} }],
    [{ id: 5, user_id: 99, todo_id: 40 }, { created_by: 5, permissions: {} }],
    [{ id: 5, user_id: 99, todo_id: 40 }, { created_by: 9, permissions: { can_edit: true } }],
  ]) {
    const { calls, d } = fakes();
    d.db.query = async (sql, params) => { calls.push(['query', sql, params]); return { rows: sql.startsWith('SELECT') ? [row] : [] }; };
    d.getTodoFor = async (id, uid) => { calls.push(['getTodoFor', id, uid]); return todoRow; };
    d.announce = async (...a) => { calls.push(['announce', ...a]); };
    const out = await deleteComment(actor, 5, d);
    assert.deepStrictEqual(out, { status: 200, body: { deleted: true } });
    assert.deepStrictEqual(calls.slice(-2), [['query', 'DELETE FROM todo_comments WHERE id = $1', [5]], ['announce', 40, 'commented']]);
  }
});
