const test = require('node:test');
const assert = require('node:assert');
const { setTodoStatus, assignTodoTo, setOwners, addBlocker, resolveBlocker } = require('./todoTimelineWrites');

const actor = { id: 5, name: 'Asha' };
const todo = (extra = {}) => ({
  id: 40, title: 'Pay rent', business_id: null, review_state: 'accepted', status: 'todo', is_done: false, assignee_id: 5, created_by: 5,
  permissions: { can_change_status: true, can_hold: true, can_assign: true, can_edit: true }, ...extra,
});

function fakes({ rows = {}, moved = { changed: true, from: 'todo' }, fresh = { id: 40, fresh: true }, assignable = true, tags = [], members = [5, 6], blockedTodo = null, restored = true } = {}) {
  const calls = [];
  const d = {
    db: {
      query: async (sql, params) => {
        const flat = sql.replace(/\s+/g, ' ').trim();
        calls.push(['query', flat.slice(0, 44), params]);
        const key = Object.keys(rows).find((k) => flat.startsWith(k));
        return { rows: key ? rows[key] : [] };
      },
    },
    notify: async (...a) => { calls.push(['notify', ...a]); },
    getTodoFor: async (id) => { calls.push(['getTodoFor', id]); return id === 40 || id === 60 ? (id === 60 ? blockedTodo : fresh) : null; },
    memberIds: async () => members,
    setStatus: async (...a) => { calls.push(['setStatus', ...a]); return moved; },
    logEvent: async (e) => { calls.push(['logEvent', e]); },
    assignTodo: async (...a) => { calls.push(['assignTodo', ...a]); },
    notifyMembers: async (...a) => { calls.push(['notifyMembers', ...a]); },
    restoreAfterBlockers: async (...a) => { calls.push(['restoreAfterBlockers', ...a]); return restored; },
    announce: async (...a) => { calls.push(['announce', ...a]); },
    isAssignable: async () => assignable,
    resolveTags: async () => tags,
    descendantIds: async () => [],
  };
  return { calls, d };
}
const names = (c) => c.map((x) => x[0]);

test('status: only To do, In progress, On hold (and In review on a personal to-do) are accepted', async () => {
  const { d } = fakes();
  const msg = 'Choose To do, In progress or On hold (use Blocker or the tick for the rest)';
  assert.deepStrictEqual(await setTodoStatus(actor, todo(), { status: 'done' }, d), { status: 400, body: { error: msg } });
  assert.deepStrictEqual(await setTodoStatus(actor, todo({ business_id: 3 }), { status: 'in_review' }, d), { status: 400, body: { error: msg } });
  assert.strictEqual((await setTodoStatus(actor, todo(), { status: 'in_review' }, d)).status, 200);
});

test('status: refuses a proposal, no rights, a finished to-do, blocked work and work in review (business)', async () => {
  const { d } = fakes();
  const go = (t, status = 'in_progress') => setTodoStatus(actor, t, { status }, d);
  assert.deepStrictEqual(await go(todo({ review_state: 'proposed' })), { status: 400, body: { error: 'This is still waiting for review' } });
  assert.deepStrictEqual(await go(todo({ permissions: {} })), { status: 403, body: { error: 'You cannot update this one' } });
  assert.deepStrictEqual(await go(todo({ is_done: true })), { status: 400, body: { error: 'Reopen it first' } });
  assert.deepStrictEqual(await go(todo({ status: 'blocked' })), { status: 400, body: { error: 'Clear the blockers first' } });
  assert.deepStrictEqual(await go(todo({ business_id: 3, status: 'in_review' })), { status: 400, body: { error: 'It is waiting for review' } });
});

test('status: putting on hold needs can_hold or can_change_status', async () => {
  const { d } = fakes();
  const t = todo({ permissions: { can_hold: true } });
  assert.strictEqual((await setTodoStatus(actor, t, { status: 'on_hold' }, d)).status, 200);
  assert.strictEqual((await setTodoStatus(actor, t, { status: 'in_progress' }, d)).status, 403);
});

test('status: a change is logged with from, to and the note, announced, and answered with the fresh to-do', async () => {
  const { calls, d } = fakes();
  const out = await setTodoStatus(actor, todo(), { status: 'in_progress', note: ' started ' }, d);
  assert.deepStrictEqual(out, { status: 200, body: { todo: { id: 40, fresh: true } } });
  assert.deepStrictEqual(calls.find((c) => c[0] === 'setStatus').slice(1), [40, 'in_progress']);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'logEvent')[1], { todoId: 40, userId: 5, subjectId: 5, kind: 'status', from: 'todo', to: 'in_progress', note: 'started' });
  assert.deepStrictEqual(names(calls), ['setStatus', 'logEvent', 'announce', 'getTodoFor']);
});

test('status: the same status again logs nothing', async () => {
  const { calls, d } = fakes({ moved: { changed: false, from: 'todo' } });
  await setTodoStatus(actor, todo(), { status: 'todo' }, d);
  assert.ok(!names(calls).includes('logEvent'));
});

test('assign: needs can_assign, an active person, and (business) a member of that business', async () => {
  assert.deepStrictEqual(await assignTodoTo(actor, todo({ permissions: {} }), { user_id: 9 }, fakes().d), { status: 403, body: { error: 'You cannot give this to someone else' } });
  assert.deepStrictEqual(await assignTodoTo(actor, todo(), { user_id: 9 }, fakes().d), { status: 404, body: { error: 'Person not found' } });
  assert.deepStrictEqual(await assignTodoTo(actor, todo({ business_id: 3 }), { user_id: 9 }, fakes({ rows: { 'SELECT id FROM users': [{ id: 9 }] }, assignable: false }).d), { status: 400, body: { error: 'That person is not part of this business' } });
});

test('assign: hands it over and announces "assigned"', async () => {
  const { calls, d } = fakes({ rows: { 'SELECT id FROM users': [{ id: 9 }] } });
  const out = await assignTodoTo(actor, todo(), { user_id: '9' }, d);
  assert.deepStrictEqual(out, { status: 200, body: { todo: { id: 40, fresh: true } } });
  assert.deepStrictEqual(calls.find((c) => c[0] === 'assignTodo').slice(1), [{ id: 40, title: 'Pay rent' }, 9, actor]);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'announce'), ['announce', 40, 'assigned']);
});

test('blocker: needs the right to work on it, an open to-do and a valid kind', async () => {
  const { d } = fakes();
  assert.deepStrictEqual(await addBlocker(actor, todo({ review_state: 'proposed' }), { kind: 'issue' }, d), { status: 400, body: { error: 'This is still waiting for review' } });
  assert.deepStrictEqual(await addBlocker(actor, todo({ permissions: {} }), { kind: 'issue' }, d), { status: 403, body: { error: 'You cannot update this one' } });
  assert.deepStrictEqual(await addBlocker(actor, todo({ is_done: true }), { kind: 'issue' }, d), { status: 400, body: { error: 'It is already finished' } });
  assert.deepStrictEqual(await addBlocker(actor, todo(), { kind: 'nope' }, d), { status: 400, body: { error: 'Pick what is blocking it' } });
});

test('blocker: each kind has its own required detail', async () => {
  const t = todo();
  const err = async (input, f = fakes()) => (await addBlocker(actor, t, input, f.d)).body.error;
  assert.strictEqual(await err({ kind: 'issue' }), 'Describe the problem so others can help');
  assert.strictEqual(await err({ kind: 'dead_stop', note: '  ' }), 'Describe the problem so others can help');
  assert.strictEqual(await err({ kind: 'waiting_on' }), 'Say who needs to decide, or what is needed');
  assert.strictEqual(await err({ kind: 'dependency' }), 'Pick the to-do or the person it is waiting on');
  assert.strictEqual(await err({ kind: 'dependency', blocked_by_todo_id: 99 }), 'Pick the to-do it is waiting on');
  assert.strictEqual(await err({ kind: 'dependency', blocked_by_todo_id: 40 }), 'A to-do cannot wait on itself');
  assert.strictEqual(await err({ kind: 'dependency', blocked_by_todo_id: 60 }, fakes({ blockedTodo: { id: 60, is_done: true } })), 'That to-do is already finished');
});

test('blocker: an issue is stored, the to-do becomes blocked, both events are logged, members are told, answer is 201', async () => {
  const { calls, d } = fakes({ rows: { 'INSERT INTO todo_blockers': [{ id: 77 }] }, moved: { changed: true, from: 'in_progress' } });
  const out = await addBlocker(actor, todo(), { kind: 'issue', note: 'Landlord unreachable' }, d);
  assert.deepStrictEqual(out, { status: 201, body: { todo: { id: 40, fresh: true } } });
  const ins = calls.find((c) => c[0] === 'query' && c[1].startsWith('INSERT INTO todo_blockers'));
  assert.deepStrictEqual(ins[2], [40, 'issue', 'Landlord unreachable', null, null, 5, '[]', null]);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'setStatus').slice(1), [40, 'blocked']);
  const events = calls.filter((c) => c[0] === 'logEvent').map((c) => [c[1].kind, c[1].from, c[1].to]);
  assert.deepStrictEqual(events, [['blocker_raised', undefined, 'Issue'], ['status', 'in_progress', 'blocked']]);
  const nm = calls.find((c) => c[0] === 'notifyMembers');
  assert.strictEqual(nm[2].title, 'Asha is blocked');
  assert.deepStrictEqual(nm[3], [5]);
});

test('blocker: waiting on a person tells that person once, with the sharper message', async () => {
  const { calls, d } = fakes({ rows: { 'SELECT id, name FROM users': [{ id: 9, name: 'Ravi' }], 'INSERT INTO todo_blockers': [{ id: 78 }] } });
  await addBlocker(actor, todo(), { kind: 'waiting_on', blocked_by_user_id: 9, note: 'approve budget' }, d);
  const told = calls.filter((c) => c[0] === 'notify');
  assert.deepStrictEqual(told.map((c) => [c[1], c[2].title]), [[[9], 'Asha needs your decision']]);
});

test('resolve blocker: unknown blocker or hidden to-do is 404; no rights is 403; already cleared is 400', async () => {
  const blocker = { id: 7, todo_id: 40, kind: 'issue', resolved_at: null, title: 'Pay rent', assignee_id: 5 };
  assert.deepStrictEqual(await resolveBlocker(actor, 7, {}, fakes().d), { status: 404, body: { error: 'Blocker not found' } });
  const f = fakes({ rows: { 'SELECT b.id': [blocker] }, fresh: null });
  assert.deepStrictEqual(await resolveBlocker(actor, 7, {}, f.d), { status: 404, body: { error: 'Blocker not found' } });
  const noRights = fakes({ rows: { 'SELECT b.id': [blocker] }, fresh: { permissions: {} } });
  assert.deepStrictEqual(await resolveBlocker(actor, 7, {}, noRights.d), { status: 403, body: { error: 'You cannot update this one' } });
  const cleared = fakes({ rows: { 'SELECT b.id': [{ ...blocker, resolved_at: 'x' }] }, fresh: { permissions: { can_edit: true } } });
  assert.deepStrictEqual(await resolveBlocker(actor, 7, {}, cleared.d), { status: 400, body: { error: 'Already cleared' } });
});

test('resolve blocker: clears it, logs it, restores the status, tells members only when the status came back', async () => {
  const blocker = { id: 7, todo_id: 40, kind: 'issue', resolved_at: null, title: 'Pay rent', assignee_id: 5 };
  const yes = fakes({ rows: { 'SELECT b.id': [blocker] }, fresh: { id: 40, permissions: { can_change_status: true } } });
  const out = await resolveBlocker(actor, 7, { note: 'sorted' }, yes.d);
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(yes.calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todo_blockers'))[2], [7, 5, 'sorted']);
  assert.deepStrictEqual(yes.calls.find((c) => c[0] === 'logEvent')[1].kind, 'blocker_cleared');
  assert.strictEqual(yes.calls.find((c) => c[0] === 'notifyMembers')[2].type, 'todo_unblocked');
  const no = fakes({ rows: { 'SELECT b.id': [blocker] }, fresh: { id: 40, permissions: { can_edit: true } }, restored: false });
  await resolveBlocker(actor, 7, {}, no.d);
  assert.ok(!names(no.calls).includes('notifyMembers'));
});

const PEOPLE = { 'SELECT id FROM users': [{ id: 1 }] };
const bizTodo = (extra = {}) => todo({ business_id: 3, assignee_id: 5, owners: [{ id: 5 }], ...extra });

test('owners: needs can_assign and a business task, and checks each new person', async () => {
  const { d } = fakes({ rows: PEOPLE });
  assert.strictEqual((await setOwners(actor, bizTodo({ permissions: {} }), { user_ids: [6] }, d)).status, 403);
  assert.strictEqual((await setOwners(actor, bizTodo(), { user_ids: [6] }, fakes({ assignable: false, rows: PEOPLE }).d)).status, 400);
});

test('owners: the accountable person stays, the others co-own, duplicates collapse, new people are told once', async () => {
  const { calls, d } = fakes({ rows: PEOPLE });
  const out = await setOwners(actor, bizTodo({ assignee_id: 7, owners: [{ id: 7 }] }), { user_ids: [7, '8', 8, 9] }, d);
  assert.strictEqual(out.status, 200);
  assert.ok(!names(calls).includes('assignTodo'));
  const flag = calls.find((c) => c[0] === 'query' && c[1].startsWith('UPDATE todo_members SET is_owner = TRUE'));
  assert.deepStrictEqual(flag[2], [40, [8, 9]]);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'notify')[1], [8, 9]);
  assert.ok(!calls.some((c) => c[0] === 'logEvent'), 'a co-owner is not an assignment (Assigned by stays)');
});

test('owners: removing the accountable person hands over to the first one left; nobody left opens it up', async () => {
  const a = fakes({ rows: PEOPLE });
  await setOwners(actor, bizTodo({ assignee_id: 7, owners: [{ id: 7 }, { id: 8 }] }), { user_ids: [8] }, a.d);
  assert.deepStrictEqual(a.calls.find((c) => c[0] === 'assignTodo').slice(1, 3), [{ id: 40, title: 'Pay rent' }, 8]);
  const b = fakes({ rows: PEOPLE });
  await setOwners(actor, bizTodo({ assignee_id: 7, owners: [{ id: 7 }], assignee_name: 'Ravi' }), { user_ids: [] }, b.d);
  assert.ok(b.calls.some((c) => c[0] === 'query' && c[1].startsWith('UPDATE todos SET assignee_id = NULL')));
  assert.strictEqual(b.calls.find((c) => c[0] === 'logEvent')[1].note, 'Open to the business');
});

test('owners (personal): people are added and told, left-out people are taken off, the creator stays', async () => {
  const a = fakes({ rows: PEOPLE });
  const t = todo({ owners: [{ id: 5 }, { id: 6 }] });
  const out = await setOwners(actor, t, { user_ids: [5, 8] }, a.d);
  assert.strictEqual(out.status, 200);
  assert.ok(a.calls.some((c) => c[0] === 'query' && c[1].startsWith('INSERT INTO todo_members')));
  assert.ok(a.calls.some((c) => c[0] === 'query' && c[1].startsWith('DELETE FROM todo_members') && c[2][1][0] === 6));
  assert.deepStrictEqual(a.calls.find((c) => c[0] === 'notify')[1], [8]);
  assert.strictEqual(a.calls.find((c) => c[0] === 'logEvent')[1].kind, 'shared');
  const b = fakes({ rows: PEOPLE });
  assert.strictEqual((await setOwners(actor, t, { user_ids: [6] }, b.d)).status, 400);
  assert.strictEqual((await setOwners({ id: 6, name: 'Ravi' }, t, { user_ids: [6] }, b.d)).status, 400);
  assert.strictEqual((await setOwners({ id: 6, name: 'Ravi' }, todo({ owners: [{ id: 5 }, { id: 6 }, { id: 7 }] }), { user_ids: [5, 6] }, b.d)).status, 403);
});
