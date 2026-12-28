const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { notify, emitToUsers } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { resolveMentions } = require('../utils/mentions');
const { getTodoFor, listTodos, memberIds, audienceIds } = require('../services/todoQueries');
const { buildSegments } = require('../utils/segments');
const { todayInAppZone } = require('../utils/recurrence');
const { isAssignable } = require('../services/todoGovernance');
const { communications } = require('../services/vendorCentre');
const { descendantIds } = require('../services/todoQueries');
const { setTodoStatus, assignTodoTo, setOwners, addBlocker, resolveBlocker } = require('../services/todoTimelineWrites');
const {
  BLOCKER_KINDS,
  BLOCKER_LABELS,
  logEvent,
  setStatus,
  restoreAfterBlockers,
  buildTimeline,
  notifyMembers,
  assignTodo,
} = require('../services/todoTimeline');

// Mounted next to the to-do router on /api/todos.
const router = express.Router();

async function broadcast(todoId, action = 'updated') {
  emitToUsers(await audienceIds(todoId), 'todo:changed', { todoId: Number(todoId), action });
}

/** Load the to-do for the caller (they must be able to see it) or answer 404. */
async function openTodoFor(req, res) {
  const actor = await loadActor(req.user.id);
  const todo = actor ? await getTodoFor(req.params.id, actor.id, actor) : null;
  if (!todo) {
    res.status(404).json({ error: 'To-do not found' });
    return null;
  }
  req.actor = actor;
  return todo;
}

/** Work-in-progress changes need the right to work on it; proposals are not workable until accepted. */
function refuseUnlessWorkable(res, todo) {
  if (todo.review_state !== 'accepted') {
    res.status(400).json({ error: 'This is still waiting for review' });
    return true;
  }
  if (!todo.permissions.can_change_status) {
    res.status(403).json({ error: 'You cannot update this one' });
    return true;
  }
  return false;
}

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// GET /api/todos/gantt?business_id=&scope=mine&assignee_id=&from=YYYY-MM-DD&to=YYYY-MM-DD
// Everything the timeline chart needs: one row per to-do that overlaps the window, with the stretches
// during which it sat in one status with one person. Visibility follows the usual rules.
router.get('/gantt', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    if (!actor) return res.status(401).json({ error: 'User no longer exists' });
    const businessId = parseInt(req.query.business_id, 10) || null;
    const assigneeId = parseInt(req.query.assignee_id, 10) || null;
    const ymd = (v, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : fallback);
    const today = todayInAppZone();
    const shift = (d, n) => {
      const [y, m, day] = d.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, day + n)).toISOString().slice(0, 10);
    };
    const from = ymd(req.query.from, shift(today, -14));
    const to = ymd(req.query.to, shift(today, 21));

    const params = [from, `${to}T23:59:59Z`];
    const where = [
      `t.created_at <= $6::timestamptz`,
      `(t.done_at IS NULL OR t.done_at >= $5::date)`,
      `t.review_state <> 'rejected'`,
    ];
    if (businessId) {
      params.push(businessId);
      where.push(`t.business_id = $${params.length + 4}`);
    }
    if (assigneeId) {
      params.push(assigneeId);
      where.push(`t.assignee_id = $${params.length + 4}`);
    }
    const mine = !businessId && req.query.scope !== 'all';
    if (mine) where.push('(t.assignee_id = $1 OR t.created_by = $1)');

    const rows = await listTodos(actor.id, {
      actor,
      listOnly: mine,
      where: where.join(' AND '),
      params,
      tail: 'ORDER BY t.assignee_id NULLS LAST, t.created_at LIMIT 400',
    });
    const ids = rows.map((r) => r.id);
    const events = ids.length
      ? (await db.query(
        `SELECT todo_id, kind, created_at, from_value, to_value, meta, subject_id
         FROM todo_events WHERE todo_id = ANY($1::int[]) ORDER BY created_at, id`,
        [ids]
      )).rows
      : [];
    const byTodo = new Map();
    for (const e of events) {
      if (!byTodo.has(e.todo_id)) byTodo.set(e.todo_id, []);
      byTodo.get(e.todo_id).push(e);
    }

    const now = Date.now();
    const peopleIds = new Set();
    const items = rows.map((t) => {
      const built = buildSegments(t, byTodo.get(t.id) || [], now);
      built.segments.forEach((s) => s.assignee_id && peopleIds.add(s.assignee_id));
      built.handoffs.forEach((h) => { if (h.from) peopleIds.add(h.from); if (h.to) peopleIds.add(h.to); });
      if (t.assignee_id) peopleIds.add(t.assignee_id);
      return {
        id: t.id,
        title: t.title,
        parent_id: t.parent_id,
        business_id: t.business_id,
        business_name: t.business_name,
        priority: t.priority,
        status: t.status,
        is_done: t.is_done,
        review_state: t.review_state,
        assignee_id: t.assignee_id,
        created_at: t.created_at,
        started_at: t.started_at,
        due_at: t.due_at,
        due_date: t.due_date,
        done_at: t.done_at,
        // The newest edit or timeline event (status, comment, hand-over ...): "Last worked N days ago" on the chart.
        last_worked_at: iso([t.updated_at, (byTodo.get(t.id) || []).at(-1)?.created_at]
          .filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0] || null),
        start: iso(built.start),
        end: iso(built.end),
        running: !t.is_done,
        segments: built.segments.map((s) => ({ status: s.status, assignee_id: s.assignee_id, from: iso(s.from), to: iso(s.to) })),
        handoffs: built.handoffs.map((h) => ({ at: iso(h.at), from: h.from, to: h.to })),
      };
    });
    const people = peopleIds.size
      ? (await db.query(
        `SELECT id, name, username, profile_picture FROM users WHERE id = ANY($1::int[])`,
        [[...peopleIds]]
      )).rows
      : [];
    res.json({ from, to, today, items, people });
  } catch (err) {
    next(err);
  }
});

// GET /api/todos/:id/timeline — events + comments in time order, blockers, numbers and colour
router.get('/:id(\\d+)/timeline', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    res.json(await buildTimeline(todo));
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/status — { status: 'todo' | 'in_progress' | 'on_hold', note? }
// Done and in review go through /toggle, blocked through /blockers, so each keeps its own side effects.
router.post('/:id(\\d+)/status', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    const out = await setTodoStatus(req.actor, todo, req.body);
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/assign — { user_id }: make someone accountable (they are added to it)
router.post('/:id(\\d+)/assign', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    // "Take over" ({ takeover: true, note }): I take a company task from its owner, saying why. It is written on the
    // task as a comment and the previous owner is told.
    let note = null;
    if (req.body?.takeover) {
      note = sanitizeText(req.body.note, 1000);
      if (!todo.business_id) return res.status(400).json({ error: 'Only company tasks can be taken over' });
      if (todo.assignee_id === req.actor.id) return res.status(400).json({ error: 'It is already yours' });
      if (parseInt(req.body.user_id, 10) !== req.actor.id) return res.status(400).json({ error: 'You can only take a task over for yourself' });
      if (!note || note.length < 3) return res.status(400).json({ error: 'Write a note about why you are taking it over' });
    }
    const out = await assignTodoTo(req.actor, todo, req.body);
    if (note && out.status === 200) {
      await db.query(`INSERT INTO todo_comments (todo_id, user_id, body, kind) VALUES ($1, $2, $3, 'comment')`, [todo.id, req.actor.id, `Took this over: ${note}`]);
      if (todo.assignee_id) {
        await notify([todo.assignee_id], { type: 'todo_transferred', title: `${req.actor.name} took over a task`, body: `${todo.title}: ${note}`, data: { todoId: todo.id } }, { push: 'always' });
      }
      await broadcast(todo.id);
    }
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

// GET /api/todos/:id/handover — what someone taking the task over should read first (only for those who may give it on):
// the last "Stop for today", the last reason it was not finished, the last 3 logged contacts and the open sub-tasks.
router.get('/:id(\\d+)/handover', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    if (!todo.permissions.can_assign) return res.status(403).json({ error: 'You cannot give this to someone else' });
    const [stop, reason, contacts, steps] = await Promise.all([
      db.query(`SELECT note, next_step, day::text AS day FROM work_carry WHERE todo_id = $1 AND (note IS NOT NULL OR next_step IS NOT NULL) ORDER BY day DESC LIMIT 1`, [todo.id]),
      db.query(`SELECT reason, next_step, day::text AS day FROM daily_report_items WHERE todo_id = $1 AND reason IS NOT NULL ORDER BY day DESC, id DESC LIMIT 1`, [todo.id]),
      communications([todo.id], { limit: 3 }),
      db.query(`SELECT id, title FROM todos WHERE parent_id = $1 AND NOT is_done ORDER BY id LIMIT 30`, [todo.id]),
    ]);
    res.json({ stop: stop.rows[0] || null, reason: reason.rows[0] || null, contacts, subtasks: steps.rows });
  } catch (err) {
    next(err);
  }
});

// PUT /api/todos/:id/owners — { user_ids }: the whole list of owners (the accountable one stays accountable)
router.put('/:id(\\d+)/owners', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    const out = await setOwners(req.actor, todo, req.body || {});
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/decline — { reason, transfer_to? } "This was not on my plate", or "hand it over".
// Without transfer_to the task goes back to the person who gave it to me and a reason is needed; the task leaves my
// list. With transfer_to it is assigned to that person, as if I had given it to them: a personal one moves off my own
// lists and I follow it ("Assigned by me"). Handing over also works for a personal to-do I made myself. Whoever gave it
// to me is told, the activity records it and a comment says so.
router.post('/:id(\\d+)/decline', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    const handing = !!parseInt(req.body.transfer_to, 10);
    if (!todo.permissions.can_decline && !(handing && todo.permissions.can_hand_over)) {
      return res.status(403).json({ error: handing ? 'This is not yours to hand over' : 'This was not given to you by someone else, so there is nothing to decline' });
    }
    const actor = req.actor;
    const reason = sanitizeText(req.body.reason, 500);
    const transferTo = parseInt(req.body.transfer_to, 10) || null;
    if (!transferTo && !reason) return res.status(400).json({ error: 'Say why you are declining it' });

    // null when I made it myself (or gave it to myself): nobody else to tell.
    const giverId = todo.assigned_by_id && todo.assigned_by_id !== actor.id ? todo.assigned_by_id : null;
    const targetId = transferTo || giverId;
    if (!targetId || targetId === actor.id) return res.status(400).json({ error: 'Choose someone else' });
    const target = (await db.query(`SELECT id, name FROM users WHERE id = $1 AND status != 'inactive'`, [targetId])).rows[0];
    if (!target) return res.status(400).json({ error: transferTo ? 'Person not found' : 'The person who gave it to you is no longer here. Transfer it to someone instead.' });
    // Handing it back to whoever gave it is always possible; passing it on follows the branch rule.
    if (todo.business_id && !(await isAssignable(targetId, todo.business_id, transferTo ? { actorId: req.user.id, todoId: todo.id } : null))) {
      return res.status(400).json({ error: 'That person is not part of this business' });
    }
    const giver = giverId ? (await db.query('SELECT id, name FROM users WHERE id = $1', [giverId])).rows[0] : null;

    const below = await descendantIds(todo.id);
    const all = [todo.id, ...below];
    // The record first, while it still says who held it.
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: targetId, kind: transferTo ? 'transferred' : 'declined',
      from: actor.name, to: target.name, note: reason || (giverId ? 'Not on my plate' : null), meta: { to_id: targetId, giver_id: giverId },
    });
    // Sent back to whoever gave it: that is not a new assignment by me, so "assigned by" stays with them.
    await assignTodo({ id: todo.id, title: todo.title }, targetId, actor, { silent: true, meta: transferTo ? null : { declined_back: true } });
    // Handed over: my open steps go with it.
    if (transferTo && below.length) {
      await db.query('UPDATE todos SET assignee_id = $1, assigned_at = NOW() WHERE id = ANY($2::int[]) AND assignee_id = $3 AND is_done = FALSE', [targetId, below, actor.id]);
    }
    if (!todo.business_id) {
      // The new owner is a plain member (a giver who was only following becomes one).
      await db.query('UPDATE todo_members SET watching = FALSE WHERE user_id = $1 AND todo_id = ANY($2::int[])', [targetId, all]);
      if (transferTo) {
        // I follow it like any to-do I assigned: off my own lists, still visible under "Assigned by me".
        await db.query('UPDATE todo_members SET watching = TRUE, list_id = NULL, section_id = NULL, dumped_at = NULL WHERE user_id = $1 AND todo_id = ANY($2::int[])', [actor.id, all]);
      } else {
        await db.query('DELETE FROM todo_members WHERE user_id = $1 AND todo_id = ANY($2::int[])', [actor.id, all]);
      }
    }
    // The notice the person who gave it will see (the task is theirs again, or sits with the new person).
    if (giverId) {
      await db.query(
        'UPDATE todos SET declined_by = $2, declined_giver = $3, declined_at = NOW(), declined_reason = $4, declined_kind = $5 WHERE id = $1',
        [todo.id, actor.id, giverId, reason || (transferTo ? 'Handed over' : 'Not on my plate'), transferTo ? 'transferred' : 'declined']
      );
    }
    const said = transferTo
      ? `Handed this to ${target.name}${reason ? `: ${reason}` : ''}.`
      : `Declined this task and sent it back to ${target.name}: ${reason}.`;
    await db.query(`INSERT INTO todo_comments (todo_id, user_id, body, kind) VALUES ($1, $2, $3, 'comment')`, [todo.id, actor.id, said]);

    if (transferTo) {
      await notify([transferTo], { type: 'todo_assigned', title: `${actor.name} handed you a ${todo.business_id ? 'task' : 'to-do'}`, body: `${todo.title}${reason ? `: ${reason}` : ''}`, data: { todoId: todo.id } });
      if (giver && giver.id !== transferTo && giver.id !== actor.id) {
        await notify([giver.id], { type: 'todo_transferred', title: `${actor.name} handed on a task`, body: `${todo.title} is now with ${target.name}${reason ? `: ${reason}` : ''}`, data: { todoId: todo.id } });
      }
    } else {
      await notify([targetId], { type: 'todo_declined', title: `${actor.name} declined a task`, body: `${todo.title}: ${reason}`, data: { todoId: todo.id } });
    }
    emitToUsers([actor.id, ...(await audienceIds(todo.id)), targetId], 'todo:changed', { todoId: todo.id, action: 'updated' });
    res.json({ ok: true, to: { id: target.id, name: target.name }, transferred: !!transferTo });
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/decline-seen — the person who gave the task dismisses the "declined" notice on it.
router.post('/:id(\\d+)/decline-seen', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    if (!todo.declined_at || todo.declined_giver !== req.actor.id) return res.status(403).json({ error: 'There is no declined notice for you on this one' });
    await db.query('UPDATE todos SET declined_by = NULL, declined_giver = NULL, declined_at = NULL, declined_reason = NULL, declined_kind = NULL WHERE id = $1', [todo.id]);
    await broadcast(todo.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/updates — { note, progress? } a checkpoint: "what is the state right now?"
router.post('/:id(\\d+)/updates', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    if (refuseUnlessWorkable(res, todo)) return;
    const note = sanitizeText(req.body.note, 1000);
    if (!note) return res.status(400).json({ error: 'Write what changed' });
    const progress = req.body.progress === undefined || req.body.progress === null ? null : Number(req.body.progress);
    const meta = progress !== null && progress >= 0 && progress <= 100 ? { progress: Math.round(progress) } : null;

    // Posting an update means work has started.
    if (todo.status === 'todo' && !todo.is_done) {
      const moved = await setStatus(todo.id, 'in_progress');
      if (moved.changed) {
        await logEvent({ todoId: todo.id, userId: req.actor.id, subjectId: todo.assignee_id, kind: 'status', from: 'todo', to: 'in_progress' });
      }
    }
    await logEvent({ todoId: todo.id, userId: req.actor.id, subjectId: todo.assignee_id, kind: 'update', note, meta });

    const members = await memberIds(todo.id);
    await notify([...members, todo.created_by].filter(Boolean), {
      type: 'todo_update',
      title: `${req.actor.name} posted an update`,
      body: `${todo.title}: ${note.slice(0, 120)}`,
      data: { todoId: todo.id },
    }, { exclude: [req.actor.id] });
    await broadcast(todo.id);
    res.status(201).json({ todo: await getTodoFor(todo.id, req.actor.id, req.actor) });
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/:id/blockers — { kind, note?, blocked_by_user_id?, blocked_by_todo_id?, mentions?: [{ type, id }] }
// kinds: dependency (a to-do and/or a person), waiting_on (a decision or suggestion from anyone), issue, dead_stop
router.post('/:id(\\d+)/blockers', authenticate, async (req, res, next) => {
  try {
    const todo = await openTodoFor(req, res);
    if (!todo) return;
    const out = await addBlocker(req.actor, todo, req.body);
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

// POST /api/todos/blockers/:blockerId/resolve — { note? }
router.post('/blockers/:blockerId(\\d+)/resolve', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const out = await resolveBlocker(actor, req.params.blockerId, req.body);
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
