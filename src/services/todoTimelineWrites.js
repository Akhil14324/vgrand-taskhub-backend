// Status, assignment and blockers of a to-do: the logic that used to sit inside the Express handlers of
// routes/todoTimeline.js, moved here unchanged so the web routes and the MCP server share it. Functions return
// { status, body } (what the handler sent). Collaborators come in as a last `d` argument (defaults to the real
// ones) so tests can inject fakes.
const db = require('../db');
const { sanitizeText } = require('../middleware/sanitize');
const { notify } = require('../utils/notify');
const { resolveMentions } = require('../utils/mentions');
const { getTodoFor, memberIds, descendantIds } = require('./todoQueries');
const { isAssignable } = require('./todoGovernance');
const { announce } = require('./realtime');
const {
  BLOCKER_KINDS, BLOCKER_LABELS, logEvent, setStatus, restoreAfterBlockers, notifyMembers, assignTodo,
} = require('./todoTimeline');

/** Work-in-progress changes need the right to work on it; proposals are not workable until accepted. */
function refuseUnlessWorkable(todo) {
  if (todo.review_state !== 'accepted') {
    return { status: 400, body: { error: 'This is still waiting for review' } };
  }
  if (!todo.permissions.can_change_status) {
    return { status: 403, body: { error: 'You cannot update this one' } };
  }
  return null;
}

/**
 * What a blocker tags: people (picked, or typed as @username in the note), to-dos the caller can see and
 * businesses. Returns [{ type, id, label }], unknown or hidden ones dropped.
 */
async function resolveTags(raw, note, actor) {
  const list = Array.isArray(raw) ? raw.slice(0, 20) : [];
  const idsOf = (type) => list.filter((t) => t && t.type === type).map((t) => parseInt(t.id, 10)).filter(Boolean);
  const out = [];
  (await resolveMentions(note, idsOf('user'))).forEach((u) => out.push({ type: 'user', id: u.id, label: u.name }));

  const businessIds = idsOf('business');
  if (businessIds.length) {
    const rows = await db.query('SELECT id, name FROM businesses WHERE id = ANY($1::int[])', [businessIds]);
    rows.rows.forEach((b) => out.push({ type: 'business', id: b.id, label: b.name }));
  }
  for (const id of [...new Set(idsOf('todo'))]) {
    const t = await getTodoFor(id, actor.id, actor);
    if (t) out.push({ type: 'todo', id: t.id, label: t.title });
  }
  return out;
}

const real = {
  db, notify, getTodoFor, memberIds, setStatus, logEvent, assignTodo, notifyMembers, restoreAfterBlockers,
  announce, isAssignable, resolveTags, descendantIds,
};

/**
 * POST /api/todos/:id/status — input is { status: 'todo' | 'in_progress' | 'on_hold', note? }
 * Done and in review go through toggleTodo, blocked through addBlocker, so each keeps its own side effects.
 */
async function setTodoStatus(actor, todo, input, d = real) {
  const status = input.status;
  // In review is handed out by the reviewer flow (the tick) for business work; on a personal to-do there is no
  // reviewer, so the person may put it there and take it out again themselves.
  const personal = !todo.business_id;
  if (!['todo', 'in_progress', 'on_hold', ...(personal ? ['in_review'] : [])].includes(status)) {
    return { status: 400, body: { error: 'Choose To do, In progress or On hold (use Blocker or the tick for the rest)' } };
  }
  if (todo.review_state !== 'accepted') return { status: 400, body: { error: 'This is still waiting for review' } };
  const holdChange = status === 'on_hold' || todo.status === 'on_hold';
  const allowed = holdChange
    ? todo.permissions.can_hold || todo.permissions.can_change_status
    : todo.permissions.can_change_status;
  if (!allowed) return { status: 403, body: { error: 'You cannot update this one' } };
  if (todo.is_done) return { status: 400, body: { error: 'Reopen it first' } };
  if (todo.status === 'blocked') return { status: 400, body: { error: 'Clear the blockers first' } };
  if (todo.status === 'in_review' && !personal) return { status: 400, body: { error: 'It is waiting for review' } };
  if (todo.needs_review && status === 'in_review' && todo.status !== 'in_review') {
    return { status: 403, body: { error: 'Use Submit for Review so a reviewer receives it', code: 'review_required' } };
  }
  if (todo.needs_review && todo.status === 'in_review' && todo.submitted_by && todo.submitted_by !== actor.id) {
    return { status: 403, body: { error: 'It is waiting for review. Only the person who submitted it can take it back.', code: 'review_required' } };
  }

  const moved = await d.setStatus(todo.id, status);
  if (moved.changed) {
    await d.logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'status',
      from: moved.from, to: status, note: sanitizeText(input.note, 500) || null,
    });
  }
  await d.announce(todo.id);
  return { status: 200, body: { todo: await d.getTodoFor(todo.id, actor.id, actor) } };
}

/** POST /api/todos/:id/assign — input is { user_id }: make someone accountable (they are added to it) */
async function assignTodoTo(actor, todo, input, d = real) {
  if (!todo.permissions.can_assign) return { status: 403, body: { error: 'You cannot give this to someone else' } };
  const userId = parseInt(input.user_id, 10);
  const target = userId
    ? (await d.db.query(`SELECT id FROM users WHERE id = $1 AND status != 'inactive'`, [userId])).rows[0]
    : null;
  if (!target) return { status: 404, body: { error: 'Person not found' } };
  if (todo.business_id && todo.site_id && (await d.isAssignable(userId, todo.business_id))
      && !(await d.isAssignable(userId, todo.business_id, { actorId: actor.id, todoId: todo.id }))) {
    return { status: 403, body: { error: 'That person is in another branch. A manager of this task can give it to them.' } };
  }
  if (todo.business_id && !(await d.isAssignable(userId, todo.business_id))) {
    return { status: 400, body: { error: 'That person is not part of this business' } };
  }

  await d.assignTodo({ id: todo.id, title: todo.title }, userId, actor);
  await d.announce(todo.id, 'assigned');
  return { status: 200, body: { todo: await d.getTodoFor(todo.id, actor.id, actor) } };
}

/**
 * Owners of a personal to-do are the people on it (todo_members). The whole list is applied: new people are added
 * (with its sub-tasks) and told, people left out are taken off. The creator cannot be taken off; only the creator may
 * remove someone else. One handed to somebody goes back to the creator when that somebody is removed.
 */
async function setPersonalOwners(actor, todo, wanted, d) {
  const current = (todo.owners || []).map((o) => o.id);
  const adds = wanted.filter((id) => !current.includes(id));
  const removes = current.filter((id) => !wanted.includes(id));
  for (const id of adds) {
    const person = (await d.db.query(`SELECT id FROM users WHERE id = $1 AND status != 'inactive'`, [id])).rows[0];
    if (!person) return { status: 404, body: { error: 'Person not found' } };
  }
  for (const id of removes) {
    if (id === todo.created_by) return { status: 400, body: { error: 'The creator cannot be removed' } };
    if (todo.created_by !== actor.id && id !== actor.id) return { status: 403, body: { error: 'Only the creator can remove people' } };
  }
  const tree = [todo.id, ...(await d.descendantIds(todo.id))];
  if (adds.length) {
    await d.db.query(
      `INSERT INTO todo_members (todo_id, user_id, list_id, added_by)
       SELECT t, u, NULL::int, $3::int FROM unnest($1::int[]) AS t, unnest($2::int[]) AS u ON CONFLICT DO NOTHING`,
      [tree, adds, actor.id]
    );
    const names = (await d.db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [adds])).rows;
    for (const id of adds) {
      await d.logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'shared', to: names.find((n) => n.id === id)?.name || null, meta: { user_id: id } });
    }
    await d.notify(adds.filter((id) => id !== actor.id), { type: 'todo_shared', title: `${actor.name} added a to-do for you`, body: todo.title, data: { todoId: todo.id } });
  }
  if (removes.length) {
    await d.db.query('DELETE FROM todo_members WHERE user_id = ANY($2::int[]) AND todo_id = ANY($1::int[])', [tree, removes]);
    if (removes.includes(todo.assignee_id)) await d.assignTodo({ id: todo.id, title: todo.title }, todo.created_by, actor);
  }
  await d.announce(todo.id, 'assigned');
  return { status: 200, body: { todo: await d.getTodoFor(todo.id, actor.id, actor) } };
}

/**
 * PUT /api/todos/:id/owners — input is { user_ids: [...] }, the WHOLE list of owners wanted (so a repeated or reordered
 * request ends in the same place). The accountable person (assignee_id) stays accountable while they are in the list;
 * otherwise the first one in the list takes over (the usual assignment, with its notice). Everyone else listed
 * co-owns it (a flagged todo_members row) and is told. An empty list opens the task to the business again.
 * "Assigned by" is never touched: a co-owner is not an assignment event.
 */
async function setOwners(actor, todo, input, d = real) {
  if (!todo.permissions.can_assign) return { status: 403, body: { error: 'You cannot give this to someone else' } };
  const wanted = [...new Set((Array.isArray(input.user_ids) ? input.user_ids : []).map((x) => parseInt(x, 10)).filter(Boolean))];
  if (wanted.length > 25) return { status: 400, body: { error: 'That is too many owners' } };
  if (!todo.business_id) return setPersonalOwners(actor, todo, wanted, d);

  const current = new Set((todo.owners || []).map((o) => o.id));
  for (const id of wanted) {
    if (current.has(id)) continue; // already an owner: no new check, so a removal never fails because of someone else
    const person = (await d.db.query(`SELECT id FROM users WHERE id = $1 AND status != 'inactive'`, [id])).rows[0];
    if (!person) return { status: 404, body: { error: 'Person not found' } };
    if (!(await d.isAssignable(id, todo.business_id))) return { status: 400, body: { error: 'That person is not part of this business' } };
    if (todo.site_id && !(await d.isAssignable(id, todo.business_id, { actorId: actor.id, todoId: todo.id }))) {
      return { status: 403, body: { error: 'That person is in another branch. A manager of this task can give it to them.' } };
    }
  }

  const evt = { todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, meta: { owners: true } };
  const primary = wanted.includes(todo.assignee_id) ? todo.assignee_id : wanted[0] || null;
  if (primary !== todo.assignee_id) {
    if (!primary) {
      if (todo.needs_review && todo.assignee_id === actor.id) {
        return { status: 403, body: { error: 'This task was given to you. Submit it for review, decline it or hand it to someone else.', code: 'review_required' } };
      }
      await d.db.query('UPDATE todos SET assignee_id = NULL, assigned_at = NULL, started_at = NULL WHERE id = $1', [todo.id]);
      await d.logEvent({ ...evt, kind: 'assigned', from: todo.assignee_name, to: null, note: 'Open to the business' });
    } else {
      await d.assignTodo({ id: todo.id, title: todo.title }, primary, actor);
    }
  }

  const co = wanted.filter((id) => id !== primary);
  const tree = [todo.id, ...(await d.descendantIds(todo.id))];
  await d.db.query('UPDATE todo_members SET is_owner = FALSE WHERE todo_id = $1 AND is_owner AND user_id <> ALL($2::int[])', [todo.id, co]);
  if (co.length) {
    await d.db.query(
      `INSERT INTO todo_members (todo_id, user_id, list_id, added_by)
       SELECT t, u, NULL::int, $3::int FROM unnest($1::int[]) AS t, unnest($2::int[]) AS u ON CONFLICT DO NOTHING`,
      [tree, co, actor.id]
    );
    await d.db.query('UPDATE todo_members SET is_owner = TRUE WHERE todo_id = $1 AND user_id = ANY($2::int[])', [todo.id, co]);
  }
  const added = co.filter((id) => !current.has(id) && id !== actor.id);
  if (added.length) {
    await d.notify(added, { type: 'todo_assigned', title: `${actor.name} made you an owner of a task`, body: todo.title, data: { todoId: todo.id } });
  }
  await d.announce(todo.id, 'assigned');
  return { status: 200, body: { todo: await d.getTodoFor(todo.id, actor.id, actor) } };
}

/**
 * POST /api/todos/:id/blockers — input is { kind, note?, blocked_by_user_id?, blocked_by_todo_id?, blocked_by_name?,
 * mentions?: [{ type, id }] }. Kinds: dependency (a to-do and/or a person), waiting_on (a decision or suggestion from
 * anyone), issue, dead_stop.
 */
async function addBlocker(actor, todo, input, d = real) {
  const refused = refuseUnlessWorkable(todo);
  if (refused) return refused;
  if (todo.is_done) return { status: 400, body: { error: 'It is already finished' } };
  const kind = input.kind;
  if (!BLOCKER_KINDS.includes(kind)) return { status: 400, body: { error: 'Pick what is blocking it' } };
  const note = sanitizeText(input.note, 1000);

  // A dependency is another to-do (finish that first) and/or a person (they have to do their part first).
  let blockedByTodo = null;
  let blockedByUser = null;
  const userId = parseInt(input.blocked_by_user_id, 10);
  // Someone not on TaskHub (yet): just their name, so anyone can be named as what the task waits on.
  const externalName = (kind === 'dependency' || kind === 'waiting_on') && !userId ? sanitizeText(input.blocked_by_name, 120) : '';
  if (kind === 'dependency' || kind === 'waiting_on') {
    blockedByUser = userId
      ? (await d.db.query(`SELECT id, name FROM users WHERE id = $1 AND status != 'inactive'`, [userId])).rows[0]
      : null;
  }
  if (kind === 'dependency') {
    const depId = parseInt(input.blocked_by_todo_id, 10);
    if (depId) {
      blockedByTodo = await d.getTodoFor(depId, actor.id, actor);
      if (!blockedByTodo) return { status: 400, body: { error: 'Pick the to-do it is waiting on' } };
      if (blockedByTodo.id === todo.id) return { status: 400, body: { error: 'A to-do cannot wait on itself' } };
      if (blockedByTodo.is_done) return { status: 400, body: { error: 'That to-do is already finished' } };
    }
    if (!blockedByTodo && !blockedByUser && !externalName) return { status: 400, body: { error: 'Pick the to-do or the person it is waiting on' } };
  }
  if (kind === 'waiting_on' && !blockedByUser && !externalName && !note) {
    return { status: 400, body: { error: 'Say who needs to decide, or what is needed' } };
  }
  if ((kind === 'issue' || kind === 'dead_stop') && !note) {
    return { status: 400, body: { error: 'Describe the problem so others can help' } };
  }

  const tags = await d.resolveTags(input.mentions, note, actor);

  const inserted = await d.db.query(
    `INSERT INTO todo_blockers (todo_id, kind, note, blocked_by_user_id, blocked_by_todo_id, raised_by, mentions, blocked_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [todo.id, kind, note || '', blockedByUser ? blockedByUser.id : null, blockedByTodo ? blockedByTodo.id : null, actor.id, JSON.stringify(tags), externalName || null]
  );

  const moved = await d.setStatus(todo.id, 'blocked');
  const detail = [blockedByTodo?.title, blockedByUser?.name || externalName].filter(Boolean).join(' · ') || null;
  const tagged = tags.length ? `Tagged ${tags.map((t) => t.label).join(', ')}` : null;
  await d.logEvent({
    todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'blocker_raised',
    to: BLOCKER_LABELS[kind], note: [detail, note, tagged].filter(Boolean).join(' — ') || null,
    meta: { blocker_id: inserted.rows[0].id, kind, blocked_by_user_id: blockedByUser?.id || null, blocked_by_todo_id: blockedByTodo?.id || null, mentions: tags },
  });
  if (moved.changed) {
    await d.logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'status', from: moved.from, to: 'blocked' });
  }

  await d.notifyMembers(todo.id, {
    type: 'todo_blocked',
    title: kind === 'dead_stop' ? `${actor.name} hit a dead stop` : `${actor.name} is blocked`,
    body: `${todo.title}${detail ? ` — ${detail}` : ''}${note ? `: ${note.slice(0, 100)}` : ''}`,
  }, [actor.id]);

  // Everyone brought in hears about it once: the person it waits on, whoever owns a to-do it waits
  // on or tags, tagged people, and every member of a tagged business.
  const told = new Set([actor.id, ...(await d.memberIds(todo.id))]);
  const tellOnce = async (ids, payload) => {
    const fresh = [...new Set(ids.filter(Boolean))].filter((id) => !told.has(id));
    fresh.forEach((id) => told.add(id));
    if (fresh.length) await d.notify(fresh, { type: 'todo_blocked', data: { todoId: todo.id }, ...payload });
  };
  if (blockedByUser && blockedByUser.id !== actor.id) told.delete(blockedByUser.id); // the sharper message wins
  const snippet = note ? `: ${note.slice(0, 100)}` : '';
  if (blockedByUser) {
    await tellOnce([blockedByUser.id], {
      title: kind === 'waiting_on' ? `${actor.name} needs your decision` : `${actor.name} is waiting on you`,
      body: `${todo.title}${snippet}`,
    });
  }
  if (blockedByTodo) {
    await tellOnce([blockedByTodo.assignee_id, blockedByTodo.created_by], {
      title: `${actor.name} is waiting on a to-do of yours`,
      body: `${todo.title} depends on "${blockedByTodo.title}"`,
    });
  }
  const taggedTodos = tags.filter((t) => t.type === 'todo').map((t) => t.id);
  if (taggedTodos.length) {
    const owners = await d.db.query('SELECT assignee_id FROM todos WHERE id = ANY($1::int[])', [taggedTodos]);
    await tellOnce(owners.rows.map((r) => r.assignee_id), {
      title: `${actor.name} linked a to-do of yours to a blocker`,
      body: `${todo.title}${snippet}`,
    });
  }
  const taggedBusinesses = tags.filter((t) => t.type === 'business').map((t) => t.id);
  const businessPeople = taggedBusinesses.length
    ? (await d.db.query('SELECT DISTINCT user_id FROM user_businesses WHERE business_id = ANY($1::int[])', [taggedBusinesses])).rows.map((r) => r.user_id)
    : [];
  await tellOnce([...tags.filter((t) => t.type === 'user').map((t) => t.id), ...businessPeople], {
    title: `${actor.name} tagged you on a blocker`,
    body: `${todo.title}${snippet}`,
  });
  await d.announce(todo.id);
  return { status: 201, body: { todo: await d.getTodoFor(todo.id, actor.id, actor) } };
}

/** POST /api/todos/blockers/:blockerId/resolve — input is { note? } */
async function resolveBlocker(actor, blockerId, input, d = real) {
  const found = await d.db.query(
    `SELECT b.id, b.todo_id, b.kind, b.resolved_at, t.title, t.assignee_id
     FROM todo_blockers b JOIN todos t ON t.id = b.todo_id
     WHERE b.id = $1`,
    [blockerId]
  );
  const blocker = found.rows[0];
  const todo = blocker ? await d.getTodoFor(blocker.todo_id, actor.id, actor) : null;
  if (!blocker || !todo) return { status: 404, body: { error: 'Blocker not found' } };
  // The person blocking it can always say so; otherwise it takes the right to work on the to-do.
  if (!todo.permissions.can_change_status && !todo.permissions.can_edit) {
    return { status: 403, body: { error: 'You cannot update this one' } };
  }
  if (blocker.resolved_at) return { status: 400, body: { error: 'Already cleared' } };

  const note = sanitizeText(input.note, 500) || null;
  await d.db.query(
    'UPDATE todo_blockers SET resolved_at = NOW(), resolved_by = $2, resolution_note = $3 WHERE id = $1',
    [blocker.id, actor.id, note]
  );
  await d.logEvent({
    todoId: blocker.todo_id, userId: actor.id, subjectId: blocker.assignee_id, kind: 'blocker_cleared',
    to: BLOCKER_LABELS[blocker.kind], note, meta: { blocker_id: blocker.id },
  });
  const restored = await d.restoreAfterBlockers(blocker.todo_id, actor.id, blocker.assignee_id);

  if (restored) {
    await d.notifyMembers(blocker.todo_id, {
      type: 'todo_unblocked',
      title: `${actor.name} cleared a blocker`,
      body: blocker.title,
    }, [actor.id]);
  }
  await d.announce(blocker.todo_id);
  return { status: 200, body: { todo: await d.getTodoFor(blocker.todo_id, actor.id, actor) } };
}

module.exports = { setTodoStatus, assignTodoTo, setOwners, addBlocker, resolveBlocker, refuseUnlessWorkable, resolveTags };
