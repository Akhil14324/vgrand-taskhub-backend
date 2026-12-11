const test = require('node:test');
const assert = require('node:assert');
const { deleteTodo, moveTodosToList } = require('./todoWrites');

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

// ---------------------------------------------------------------------------
// Tick / untick
// ---------------------------------------------------------------------------
const { toggleTodo } = require('./todoWrites');

function toggleFakes({ empty = [], members = [5], isLeader = false } = {}) {
  const f = fakes();
  const log = f.calls;
  const rec = (name, ret) => async (...a) => { log.push([name, ...a]); return ret; };
  f.d.db.query = async (sql, params) => {
    log.push(['query', sql.replace(/\s+/g, ' ').trim().slice(0, 40), params]);
    return { rows: empty.map((title) => ({ title })) };
  };
  f.d.reopenTodo = rec('reopenTodo');
  f.d.submitForReview = rec('submitForReview');
  f.d.finishTodo = rec('finishTodo', null);
  f.d.requestStepReview = rec('requestStepReview');
  f.d.ensureMember = rec('ensureMember');
  f.d.setStatus = rec('setStatus');
  f.d.memberIds = rec('memberIds', members);
  f.d.announce = rec('announce');
  f.d.getTodoFor = rec('getTodoFor', { id: 40, fresh: true });
  f.d.isLeader = () => isLeader;
  f.d.completionProblem = async () => null; // nothing needs review unless a test says so
  return f;
}
const open = { ...base, review_state: 'accepted', permissions: { can_change_status: true } };
const names = (calls) => calls.map((c) => c[0]);

test('toggle: no can_change_status is 403, a task waiting for review of its proposal is 400, nothing else runs', async () => {
  const a = toggleFakes();
  assert.deepStrictEqual(await toggleTodo(actor, { ...open, permissions: {} }, a.d), { status: 403, body: { error: 'You cannot update this one' } });
  const b = toggleFakes();
  assert.deepStrictEqual(await toggleTodo(actor, { ...open, review_state: 'proposed' }, b.d), { status: 400, body: { error: 'This is still waiting for review' } });
  assert.deepStrictEqual([...a.calls, ...b.calls], []);
});

test('toggle: a board task with an empty required column cannot be finished', async () => {
  const { calls, d } = toggleFakes({ empty: ['Budget', 'Site'] });
  const out = await toggleTodo(actor, { ...open, board_id: 2 }, d);
  assert.deepStrictEqual(out, { status: 400, body: { error: 'Fill Budget, Site before marking it done' } });
  assert.deepStrictEqual(calls.map((c) => c[0]), ['query']);
  assert.deepStrictEqual(calls[0][2], [2, 40]);
});

test('toggle: ticking a personal to-do finishes it, asks for a step review, and answers with the fresh to-do and no roll date', async () => {
  const { calls, d } = toggleFakes();
  const out = await toggleTodo(actor, open, d);
  assert.deepStrictEqual(out, { status: 200, body: { todo: { id: 40, fresh: true }, rolled_to: null } });
  assert.deepStrictEqual(names(calls), ['finishTodo', 'requestStepReview', 'memberIds', 'announce', 'getTodoFor']);
});

test('toggle: a repeating to-do reports the date it rolled to and skips the step review', async () => {
  const { calls, d } = toggleFakes();
  d.finishTodo = async () => '2026-12-08';
  const out = await toggleTodo(actor, { ...open, recurrence: 'weekly' }, d);
  assert.strictEqual(out.body.rolled_to, '2026-12-08');
  assert.ok(!names(calls).includes('requestStepReview'));
});

test('toggle: a shared personal to-do tells the other people; a to-do only I am on tells nobody', async () => {
  const shared = toggleFakes({ members: [5, 6] });
  await toggleTodo(actor, { ...open, created_by: 6, assignee_id: 6 }, shared.d);
  const n = shared.calls.find((c) => c[0] === 'notify');
  assert.deepStrictEqual(n[1], [5, 6]);
  assert.deepStrictEqual(n[2], { type: 'todo_done', title: 'Asha ticked off a shared to-do', body: 'Pay rent', data: { todoId: 40 } });
  assert.deepStrictEqual(n[3], { exclude: [5] });
  const alone = toggleFakes({ members: [5] });
  await toggleTodo(actor, open, alone.d);
  assert.ok(!names(alone.calls).includes('notify'));
});

test('toggle: a business task is finished, the person joins it, and everyone is told it is completed', async () => {
  const { calls, d } = toggleFakes({ members: [5, 6] });
  await toggleTodo(actor, { ...open, business_id: 3, assignee_id: 6 }, d);
  assert.deepStrictEqual(names(calls), ['finishTodo', 'ensureMember', 'requestStepReview', 'memberIds', 'notify', 'announce', 'getTodoFor']);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'ensureMember').slice(1), [40, 5, 5]);
  assert.strictEqual(calls.find((c) => c[0] === 'notify')[2].type, 'task_completed');
});

test('toggle: a business task that needs approval goes to review instead of closing, and nobody is told it is done', async () => {
  const { calls, d } = toggleFakes();
  const todo = { ...open, business_id: 3, requires_approval: true, permissions: { can_change_status: true, can_edit: false } };
  const out = await toggleTodo(actor, todo, d);
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(names(calls), ['submitForReview', 'announce', 'getTodoFor']);
});

test('toggle: leadership closes an approval-needing task directly', async () => {
  const { calls, d } = toggleFakes({ isLeader: true });
  const todo = { ...open, business_id: 3, requires_approval: true, permissions: { can_change_status: true, can_edit: false } };
  await toggleTodo(actor, todo, d);
  assert.ok(names(calls).includes('finishTodo'));
});

test('toggle: a finished to-do is reopened and nobody is told', async () => {
  const { calls, d } = toggleFakes({ members: [5, 6] });
  await toggleTodo(actor, { ...open, is_done: true }, d);
  assert.deepStrictEqual(names(calls), ['reopenTodo', 'announce', 'getTodoFor']);
});

test('toggle: work in review can be taken back only by whoever sent it or a reviewer; it returns to todo or in_progress', async () => {
  const denied = toggleFakes();
  const inReview = { ...open, status: 'in_review', submitted_by: 99 };
  assert.deepStrictEqual(await toggleTodo(actor, inReview, denied.d), { status: 403, body: { error: 'Only the person who sent it, or a reviewer, can take it back' } });
  for (const [started, target, row] of [[null, 'todo', { ...inReview, submitted_by: 5 }], ['t', 'in_progress', { ...inReview, permissions: { can_change_status: true, can_approve: true }, started_at: 't' }]]) {
    const { calls, d } = toggleFakes();
    await toggleTodo(actor, row, d);
    assert.deepStrictEqual(calls.find((c) => c[0] === 'setStatus').slice(1), [40, target]);
    const ev = calls.find((c) => c[0] === 'logEvent')[1];
    assert.deepStrictEqual([ev.kind, ev.to, ev.note], ['reopened', target, 'Taken back from review']);
    assert.ok(!names(calls).includes('notify'));
  }
});

// ---------------------------------------------------------------------------
// Edit (PUT /todos/:id)
// ---------------------------------------------------------------------------
const { updateTodo } = require('./todoWrites');

function editFakes({ parent = null, below = [], depth = 0, height = 0, assignable = true, place = { listId: 2, sectionId: 3 } } = {}) {
  const f = fakes();
  const log = f.calls;
  f.d.db.query = async (sql, params) => {
    log.push(['query', sql.replace(/\s+/g, ' ').trim().slice(0, 36), params]);
    if (sql.startsWith('SELECT 1 FROM todo_sections')) return { rows: assignable ? [{}] : [] };
    return { rows: [] };
  };
  f.d.getTodoFor = async (id) => { log.push(['getTodoFor', id]); return id === 40 ? { id: 40, fresh: true } : parent; };
  f.d.descendantIds = async () => below;
  f.d.depthOf = async () => depth;
  f.d.heightOf = async () => height;
  f.d.isAssignable = async () => assignable;
  f.d.resolvePlacement = async (...a) => { log.push(['resolvePlacement', ...a]); return place; };
  f.d.followDueChange = async (...a) => { log.push(['followDueChange', ...a]); };
  f.d.addMentionedMembers = async (...a) => { log.push(['addMentionedMembers', ...a]); return []; };
  f.d.announce = async (...a) => { log.push(['announce', ...a]); };
  return f;
}
const editable = {
  ...base, notes: 'n', due_date: '2026-12-01', due_time: null, priority: 3, recurrence: null, labels: ['a'],
  deadline_date: null, deadline_time: null, start_date: null, duration_minutes: null, reminder_offsets: [],
  requires_approval: false, remind_date: null, remind_time: null, remind_repeat: null, list_id: 1, section_id: null,
  assignee_name: 'Asha', permissions: { can_edit: true, can_assign: true },
};
const kinds = (calls) => calls.filter((c) => c[0] === 'logEvent').map((c) => c[1].kind);
const updateSql = (calls) => calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todos SET title'));

test('edit: without can_edit it is 403 and nothing is written', async () => {
  const { calls, d } = editFakes();
  const out = await updateTodo(actor, { ...editable, permissions: {} }, { title: 'x' }, d);
  assert.deepStrictEqual(out, { status: 403, body: { error: 'Only the person who set this, or someone senior to them, can edit it' } });
  assert.deepStrictEqual(calls, []);
});

test('edit: an empty title is refused', async () => {
  const { d } = editFakes();
  assert.deepStrictEqual(await updateTodo(actor, editable, { title: '  ' }, d), { status: 400, body: { error: 'Title cannot be empty' } });
});

test('edit: an empty body saves the same values, logs nothing, and answers with the fresh to-do', async () => {
  const { calls, d } = editFakes();
  const out = await updateTodo(actor, editable, {}, d);
  assert.deepStrictEqual(out, { status: 200, body: { todo: { id: 40, fresh: true } } });
  assert.deepStrictEqual(kinds(calls), []);
  const params = updateSql(calls)[2];
  assert.deepStrictEqual(params.slice(0, 10), ['Pay rent', 'n', '2026-12-01', null, 3, null, ['a'], null, null, []]);
  assert.strictEqual(params[12], 40);
  assert.ok(!calls.some((c) => c[0] === 'followDueChange'));
  assert.deepStrictEqual(calls.at(-2), ['announce', 40]);
});

test('edit: a new date and time, priority, deadline and title are saved and each is logged with from and to', async () => {
  const { calls, d } = editFakes();
  await updateTodo(actor, editable, { due_date: '2026-12-05', due_time: '17:30', priority: 1, deadline_date: '2026-12-09', title: 'Pay rent now' }, d);
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'logEvent').map((c) => [c[1].kind, c[1].from, c[1].to, c[1].note]), [
    ['due_changed', '2026-12-01', '2026-12-05 17:30', undefined],
    ['deadline_changed', null, '2026-12-09', undefined],
    ['priority_changed', 'P3', 'P1', undefined],
    ['edited', undefined, undefined, 'Title changed'],
  ]);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'followDueChange').slice(2), ['2026-12-01', '2026-12-05', 5]);
  const params = updateSql(calls)[2];
  assert.strictEqual(params[10], true);  // schedule changed: reminders restart
  assert.deepStrictEqual(calls.find((c) => c[0] === 'addMentionedMembers').slice(1, 3), [{ id: 40, title: 'Pay rent now' }, 'Pay rent now n']);
});

test('edit: junk values are read the way the app always read them', async () => {
  const { calls, d } = editFakes();
  await updateTodo(actor, editable, { due_date: 'soon', priority: 9, recurrence: 'yearly', labels: ['#Hot', 'hot'], duration_minutes: 99999 }, d);
  const p = updateSql(calls)[2];
  assert.deepStrictEqual([p[2], p[4], p[5], p[6], p[8]], [null, 3, null, ['hot'], null]);
});

test('edit: a personal to-do moved to another list is validated, then its members row and sub-tasks follow', async () => {
  const { calls, d } = editFakes({ below: [41], place: { listId: 7, sectionId: null } });
  await updateTodo(actor, editable, { list_id: 7 }, d);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'resolvePlacement').slice(1), [5, 7, null]);
  const moves = calls.filter((c) => c[0] === 'query' && c[1].startsWith('UPDATE todo_members'));
  assert.deepStrictEqual(moves.map((m) => m[2]), [[7, null, 40, 5], [7, null, 5, [41]]]);
});

test('edit: an unknown list or section is 404 before anything is saved', async () => {
  const { calls, d } = editFakes({ place: { error: 'List not found' } });
  const out = await updateTodo(actor, editable, { list_id: 99 }, d);
  assert.deepStrictEqual(out, { status: 404, body: { error: 'List not found' } });
  assert.ok(!updateSql(calls));
});

test('edit: moving under another to-do enforces every nesting rule', async () => {
  const parent = { id: 50, business_id: null, list_id: 8, section_id: 9, permissions: { can_add_subtask: true } };
  const cases = [
    [{ parent_id: 40 }, editFakes(), 400, 'A to-do cannot be its own sub-task'],
    [{ parent_id: 50 }, editFakes({ parent: null }), 404, 'To-do not found'],
    [{ parent_id: 50 }, editFakes({ parent: { ...parent, permissions: {} } }), 403, 'You cannot add to that to-do'],
    [{ parent_id: 50 }, editFakes({ parent: { ...parent, business_id: 3 } }), 400, 'A to-do cannot move between personal and business'],
    [{ parent_id: 50 }, editFakes({ parent, below: [50] }), 400, 'A to-do cannot go inside its own sub-tasks'],
  ];
  for (const [input, f, status, error] of cases) {
    assert.deepStrictEqual(await updateTodo(actor, editable, input, f.d), { status, body: { error } }, error);
    assert.ok(!updateSql(f.calls), error);
  }
  const { MAX_DEPTH } = require('./todoGovernance');
  const deep = editFakes({ parent, depth: MAX_DEPTH, height: 0 });
  assert.deepStrictEqual(await updateTodo(actor, editable, { parent_id: 50 }, deep.d), { status: 400, body: { error: `Sub-tasks can go ${MAX_DEPTH} levels deep` } });
});

test('edit: a valid new parent is saved and a personal to-do takes the parent\'s place in my lists', async () => {
  const parent = { id: 50, business_id: null, list_id: 8, section_id: 9, permissions: { can_add_subtask: true } };
  const { calls, d } = editFakes({ parent });
  await updateTodo(actor, editable, { parent_id: 50 }, d);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todos SET parent_id'))[2], [50, 40]);
  const first = calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todo_members'));
  assert.deepStrictEqual(first[2], [8, 9, 40, 5]);
});

test('edit: business task rules: reassigning needs can_assign and a person of the business; clearing opens it to everyone', async () => {
  const biz = { ...editable, business_id: 3, assignee_id: 11, permissions: { can_edit: true, can_assign: false } };
  const a = editFakes();
  assert.deepStrictEqual(await updateTodo(actor, biz, { assigned_user_id: 12 }, a.d), { status: 403, body: { error: 'You cannot give this to someone else' } });
  const b = editFakes({ assignable: false });
  assert.deepStrictEqual(await updateTodo(actor, { ...biz, permissions: { can_edit: true, can_assign: true } }, { assigned_user_id: 12 }, b.d), { status: 400, body: { error: 'That person is not part of this business' } });
  const c = editFakes();
  await updateTodo(actor, { ...biz, permissions: { can_edit: true, can_assign: true } }, { assigned_user_id: 12 }, c.d);
  assert.deepStrictEqual(c.calls.find((x) => x[0] === 'assignTodo').slice(1), [{ id: 40, title: 'Pay rent' }, 12, actor]);
  const e = editFakes();
  await updateTodo(actor, { ...biz, permissions: { can_edit: true, can_assign: true } }, { assigned_user_id: null }, e.d);
  assert.ok(e.calls.some((x) => x[0] === 'query' && x[1].startsWith('UPDATE todos SET assignee_id = NULL')));
  const ev = e.calls.find((x) => x[0] === 'logEvent')[1];
  assert.deepStrictEqual([ev.kind, ev.from, ev.to, ev.note], ['assigned', 'Asha', null, 'Open to the business']);
});

test('edit: a business section must belong to the business, and a valid one is saved', async () => {
  const biz = { ...editable, business_id: 3, business_section_id: 1, permissions: { can_edit: false, can_assign: false } };
  assert.deepStrictEqual(await updateTodo(actor, { ...biz, permissions: { can_edit: true } }, { business_section_id: 2 }, editFakes({ assignable: false }).d), { status: 404, body: { error: 'Section not found' } });
  const ok = editFakes();
  await updateTodo(actor, { ...biz, permissions: { can_edit: true } }, { business_section_id: 2 }, ok.d);
  assert.strictEqual(updateSql(ok.calls)[2][18], 2);
});

// ---------------------------------------------------------------------------
// Reorder, attachments
// ---------------------------------------------------------------------------
const { reorderTodos, deleteAttachment, addAttachmentByUrl } = require('./todoWrites');

test('reorder: no usable ids answers 0 and writes nothing; otherwise my order is saved for up to 500 distinct ids', async () => {
  const none = fakes();
  assert.deepStrictEqual(await reorderTodos(actor, { ids: ['x', 0] }, none.d), { status: 200, body: { reordered: 0 } });
  assert.deepStrictEqual(none.calls, []);
  const some = fakes();
  const out = await reorderTodos(actor, { ids: [3, '4', 3, ...Array.from({ length: 600 }, (_, i) => 10 + i)] }, some.d);
  assert.strictEqual(out.body.reordered, 500);
  assert.deepStrictEqual(some.calls[0][2][1].slice(0, 3), [3, 4, 10]);
  assert.strictEqual(some.calls[0][2][0], 5);
});

test('delete attachment: 404 when unknown or hidden, 403 for someone else\'s file, else deleted and announced as commented', async () => {
  const f = fakes();
  f.d.db.query = async () => ({ rows: [] });
  assert.deepStrictEqual(await deleteAttachment(actor, 3, f.d), { status: 404, body: { error: 'File not found' } });
  const g = fakes();
  g.d.db.query = async (sql) => ({ rows: sql.startsWith('SELECT') ? [{ id: 3, todo_id: 40, user_id: 99 }] : [] });
  g.d.getTodoFor = async () => ({ created_by: 9, permissions: {} });
  assert.deepStrictEqual(await deleteAttachment(actor, 3, g.d), { status: 403, body: { error: 'You can only remove your own files' } });
  const h = fakes();
  h.d.db.query = async (sql, p) => {
    h.calls.push(['query', sql, p]);
    return { rows: sql.startsWith('SELECT') && !sql.includes('task_reviews') ? [{ id: 3, todo_id: 40, user_id: 5 }] : [] };
  };
  h.d.getTodoFor = async () => ({ created_by: 9, permissions: {} });
  h.d.announce = async (...a) => { h.calls.push(['announce', ...a]); };
  assert.deepStrictEqual(await deleteAttachment(actor, 3, h.d), { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(h.calls.slice(-2), [['query', 'DELETE FROM todo_attachments WHERE id = $1', [3]], ['announce', 40, 'commented']]);
});

test('attach by URL: https only, no credentials, filename taken from the path, stored with no size', async () => {
  for (const bad of ['http://x.com/a.pdf', 'ftp://x.com/a', 'javascript:alert(1)', 'https://u:p@x.com/a', '', 'nonsense', `https://x.com/${'a'.repeat(2000)}`]) {
    const f = fakes();
    assert.deepStrictEqual(await addAttachmentByUrl(actor, { id: 40 }, { url: bad }, f.d), { status: 400, body: { error: 'Give a full https:// address for the file' } }, bad);
    assert.deepStrictEqual(f.calls, []);
  }
  const { calls, d } = fakes();
  d.db.query = async (sql, p) => { calls.push(['query', sql.replace(/\s+/g, ' ').slice(0, 40), p]); return { rows: [{ id: 8 }] }; };
  d.announce = async (...a) => { calls.push(['announce', ...a]); };
  const out = await addAttachmentByUrl(actor, { id: 40 }, { url: 'https://files.example.com/docs/Rent%20Agreement.pdf?x=1', mime: 'application/pdf' }, d);
  assert.deepStrictEqual(out, { status: 201, body: { attachment: { id: 8 } } });
  assert.deepStrictEqual(calls[0][2], [40, 5, 'https://files.example.com/docs/Rent%20Agreement.pdf?x=1', 'Rent Agreement.pdf', 'application/pdf']);
  assert.deepStrictEqual(calls[1], ['announce', 40]);
});

// ---------------------------------------------------------------------------
// moveTodosToList: only the person's own placement changes; all or none
// ---------------------------------------------------------------------------
function moveFake({ todos, members, lists = [3, 4] }) {
  // members: Map<todoId, { list_id, section_id }> for actor 5, plus children: Map<parentId, [childIds]>
  const writes = [];
  const d = {
    db: {
      query: async (sql, params) => {
        const flat = sql.replace(/\s+/g, ' ').trim();
        if (flat.startsWith('SELECT list_id, section_id FROM todo_members')) return { rows: members.has(params[0]) ? [members.get(params[0])] : [] };
        writes.push([flat, params]);
        return { rows: [] };
      },
    },
    resolvePlacement: async (userId, listId) => (lists.includes(listId) ? { listId, sectionId: null } : { error: 'List not found' }),
    getTodoFor: async (id) => todos[id] || null,
    descendantIds: async (id) => (id === 40 ? [140, 141] : []),
    announceTo: (...a) => writes.push(['announceTo', ...a]),
  };
  return { d, writes };
}
const mine = { id: 5 };
const personal = (id, extra = {}) => ({ id, business_id: null, parent_id: null, permissions: { can_edit: true }, ...extra });

test('moveTodosToList: moves only my own placement (list set, section cleared), its sub-tasks follow, one announce', async () => {
  const { d, writes } = moveFake({ todos: { 40: personal(40), 41: personal(41) }, members: new Map([[40, { list_id: null, section_id: 8 }], [41, { list_id: 4, section_id: 9 }]]) });
  const out = await moveTodosToList(mine, [40, 41], 3, d);
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(out.body.results.map((r) => [r.todo_id, r.status]), [[40, 'moved'], [41, 'moved']]);
  const sql = writes.filter((w) => w[0] !== 'announceTo');
  assert.deepStrictEqual(sql.map((w) => w[0]), [
    'UPDATE todo_members SET list_id = $1, section_id = NULL WHERE todo_id = $2 AND user_id = $3',
    'UPDATE todo_members SET list_id = $1, section_id = NULL WHERE user_id = $2 AND todo_id = ANY($3::int[])',
    'UPDATE todo_members SET list_id = $1, section_id = NULL WHERE todo_id = $2 AND user_id = $3',
  ]);
  assert.deepStrictEqual(sql[0][1], [3, 40, 5]);
  assert.deepStrictEqual(sql[1][1], [3, 5, [140, 141]]);
  assert.ok(sql.every((w) => /^UPDATE todo_members /.test(w[0])), 'nothing but the placement table is written');
  assert.strictEqual(writes.filter((w) => w[0] === 'announceTo').length, 1);
});

test('moveTodosToList: a to-do already in that list is unchanged and untouched', async () => {
  const { d, writes } = moveFake({ todos: { 40: personal(40) }, members: new Map([[40, { list_id: 3, section_id: 8 }]]) });
  const out = await moveTodosToList(mine, [40], 3, d);
  assert.strictEqual(out.body.results[0].status, 'unchanged');
  assert.deepStrictEqual(writes, []);
});

test('moveTodosToList: all or none: one failure means nothing is written and the rest are "not_moved"', async () => {
  const { d, writes } = moveFake({
    todos: { 40: personal(40), 41: personal(41, { permissions: { can_edit: false } }), 42: personal(42, { business_id: 7 }), 43: personal(43, { parent_id: 40 }) },
    members: new Map([[40, { list_id: null, section_id: null }], [41, { list_id: null, section_id: null }]]),
  });
  const out = await moveTodosToList(mine, [40, 41, 42, 43, 44, 40], 3, d);
  assert.strictEqual(out.status, 403);
  assert.strictEqual(out.body.moved, false);
  assert.deepStrictEqual(out.body.results.map((r) => r.status), ['not_moved', 'failed', 'failed', 'failed', 'failed', 'failed']);
  assert.strictEqual(out.body.results[1].error, 'Only the person who set this, or someone senior to them, can edit it');
  assert.match(out.body.results[2].error, /business task stays in its business/);
  assert.match(out.body.results[3].error, /sub-task/);
  assert.strictEqual(out.body.results[4].error, 'To-do not found');
  assert.strictEqual(out.body.results[5].error, 'Listed more than once');
  assert.deepStrictEqual(writes, []);
});

test('moveTodosToList: a list that is not mine, a to-do that is not on my lists', async () => {
  const { d, writes } = moveFake({ todos: { 40: personal(40) }, members: new Map() });
  assert.deepStrictEqual(await moveTodosToList(mine, [40], 99, d), { status: 404, body: { error: 'List not found' } });
  const out = await moveTodosToList(mine, [40], 3, d);
  assert.strictEqual(out.body.results[0].error, 'This to-do is not on your lists');
  assert.deepStrictEqual(writes, []);
});

test('toggle: work that needs review is not completed or sent by ticking, and only its sender takes it back', async () => {
  const a = toggleFakes();
  a.d.completionProblem = async () => ({ status: 403, code: 'review_required', error: 'Submit it' });
  assert.deepStrictEqual(await toggleTodo(actor, { ...open, needs_review: true }, a.d), { status: 403, body: { error: 'Submit it', code: 'review_required' } });
  assert.ok(!names(a.calls).includes('finishTodo') && !names(a.calls).includes('submitForReview'));
  const b = toggleFakes();
  const out = await toggleTodo(actor, { ...open, needs_review: true, status: 'in_review', submitted_by: actor.id + 1 }, b.d);
  assert.strictEqual(out.status, 403);
  assert.ok(!names(b.calls).includes('setStatus'));
});
