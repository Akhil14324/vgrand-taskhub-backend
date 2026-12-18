const db = require('../db');
const { notify } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * Keeps each person's top three moving (migration 109). The three are worked out on every request (services/plan.js
 * `top`: the rows My to-dos puts first and the voice assistant reads); this remembers each person's last three so that
 * when a place frees (a task finished or sent for review, a prerequisite done, a start day reached, a manager's
 * reorder) the person is told which task moved in: "Number N in your top 3". The first time a person is seen nobody
 * is told (there was nothing to replace). One message per task per day.
 *
 *   refreshSoon(todoId)    after a task is finished (todoTimeline.releaseDependents), sent for review or reordered:
 *                          its owner and the owners of what waits for it, 1.5 s later (refreshForTodo does it at once)
 *   refreshPerson(userId)  one person; also run every 10 minutes by jobs/focusQueue.js
 */
const keyOf = (userId) => `person:${userId}`;

async function myBoardId(userId) {
  const r = await db.query(`SELECT id FROM boards WHERE kind = 'my_todos' AND owner_id = $1`, [userId]);
  return r.rows[0]?.id || null;
}

async function refreshPerson(userId, { quiet = false } = {}) {
  if (!userId) return { notified: 0 };
  const actor = await loadActor(userId).catch(() => null);
  if (!actor) return { notified: 0 };
  const { planFor } = require('./plan');
  const plan = await planFor(actor, userId);
  const now = (plan.top || []).map((x) => x.id);
  const key = keyOf(userId);
  const old = (await db.query('SELECT slots FROM focus_slots WHERE category_key = $1', [key])).rows[0]?.slots || null;
  const same = old && old.length === now.length && old.every((id, i) => id === now[i]);
  if (!same) {
    await db.query(
      `INSERT INTO focus_slots (category_key, slots, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (category_key) DO UPDATE SET slots = $2, updated_at = NOW()`,
      [key, now]
    );
  }
  if (!old || same || quiet) return { notified: 0 };
  const moved = now.map((id, i) => ({ id, slot: i + 1 })).filter((m) => !old.includes(m.id));
  if (!moved.length) return { notified: 0 };
  const fresh = new Set((await db.query(
    `INSERT INTO focus_notices (todo_id, day) SELECT unnest($1::int[]), $2::date ON CONFLICT DO NOTHING RETURNING todo_id`,
    [moved.map((m) => m.id), todayInAppZone()]
  )).rows.map((r) => r.todo_id));
  if (!fresh.size) return { notified: 0 };
  // What left the three because it was finished or sent for review: named in the message.
  const gone = old.filter((id) => !now.includes(id));
  const left = gone.length
    ? (await db.query(`SELECT id, title, status, is_done FROM todos WHERE id = ANY($1::int[]) AND (is_done OR status = 'in_review')`, [gone])).rows[0] || null
    : null;
  const items = new Map((plan.items || []).map((t) => [t.id, t]));
  const boardId = await myBoardId(userId);
  let notified = 0;
  for (const m of moved) {
    const t = items.get(m.id);
    if (!t || !fresh.has(m.id)) continue;
    const action = t.plan?.actions?.[0];
    const next = (action && (action.text || action)) || (t.status === 'in_progress' ? 'Carry on with it' : 'Start it');
    await notify([userId], {
      type: 'focus_next',
      title: `Number ${m.slot} in your top 3: ${t.title}`,
      body: `${left ? `"${left.title}" is ${left.is_done ? 'done' : 'with the reviewer'}, so this is next. ` : ''}${next}.`,
      data: { screen: 'Board', boardId, todoId: m.id },
    });
    notified += 1;
  }
  return { notified };
}

/** The people whose three can change when this task does: its owner and the owners of what waits for it. */
async function peopleFor(todoId) {
  const r = await db.query(
    `SELECT DISTINCT COALESCE(t.assignee_id, t.created_by) AS id FROM todos t
      WHERE t.id = $1
         OR (NOT t.is_done AND t.id IN (SELECT todo_id FROM todo_dependencies WHERE depends_on_id = $1))`,
    [todoId]
  );
  return r.rows.map((x) => x.id).filter(Boolean);
}

async function refreshForTodo(todoId) {
  let notified = 0;
  for (const id of await peopleFor(todoId)) {
    const out = await refreshPerson(id).catch((err) => { console.error('[focusSlots] person', id, err.message); return { notified: 0 }; });
    notified += out.notified;
  }
  return { notified };
}

/** The same, a moment later and once for a burst of changes (never holds up the request that caused it). */
const soon = new Map();
function refreshSoon(todoId) {
  clearTimeout(soon.get(todoId));
  soon.set(todoId, setTimeout(() => {
    soon.delete(todoId);
    refreshForTodo(todoId).catch((err) => console.error('[focusSlots]', todoId, err.message));
  }, 1500));
}

module.exports = { refreshPerson, refreshForTodo, refreshSoon };
