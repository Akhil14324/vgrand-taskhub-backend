const db = require('../db');
const { APP_TIMEZONE } = require('../utils/recurrence');

/**
 * What a task's status was at the end of a day, rebuilt from its event log (todo_events). The morning review needs
 * "what was on their plate / what they finished yesterday", and the stored status only knows the present.
 *
 * The latest status-changing event up to the end of the day wins: status, submitted (to in_review), reopened (to its
 * target) and completed (done; a repeating task rolls to the next date, so it is open again). Finishing a parent also
 * finishes its open sub-tasks without an event of their own, so a parent's completion counts for everything below it.
 * Nothing logged yet means the task had not left its first status (todo); a task created after the day did not exist.
 */

/** The status a single latest event leaves behind, or null when it does not say. */
function statusAfter(event) {
  if (!event) return 'todo';
  if (event.kind === 'completed') return event.meta && event.meta.recurring ? 'todo' : 'done';
  return event.to_value || null;
}

/** One task: { created_at } and its latest event up to the end of the day. null = it did not exist yet. */
function statusOnDay(todo, event, endOfDay) {
  if (new Date(todo.created_at) >= endOfDay) return null;
  return statusAfter(event) || 'todo';
}

/** The first instant after `ymd` (YYYY-MM-DD) in the app's time zone, as a Date. */
async function endOfDayOf(ymd) {
  const row = (await db.query(
    `SELECT (($1::date + 1)::timestamp AT TIME ZONE $2) AS at`, [ymd, APP_TIMEZONE]
  )).rows[0];
  return new Date(row.at);
}

/** { [todoId]: status | null } for these to-dos at the end of `ymd`. */
async function statusesOnDay(ids, ymd) {
  if (!ids.length) return {};
  const end = await endOfDayOf(ymd);
  const [todos, events] = await Promise.all([
    db.query('SELECT id, created_at FROM todos WHERE id = ANY($1::int[])', [ids]),
    db.query(
      `WITH RECURSIVE anc AS (
         SELECT id AS todo_id, id AS src FROM todos WHERE id = ANY($1::int[])
         UNION ALL
         SELECT a.todo_id, t.parent_id FROM anc a JOIN todos t ON t.id = a.src WHERE t.parent_id IS NOT NULL
       )
       SELECT DISTINCT ON (a.todo_id) a.todo_id, e.kind, e.to_value, e.meta
       FROM anc a JOIN todo_events e ON e.todo_id = a.src
       WHERE e.created_at < $2
         AND ((a.src = a.todo_id AND e.kind IN ('status', 'submitted', 'reopened', 'completed'))
              OR (a.src <> a.todo_id AND e.kind = 'completed' AND COALESCE((e.meta->>'recurring')::boolean, FALSE) = FALSE))
       ORDER BY a.todo_id, e.created_at DESC, e.id DESC`,
      [ids, end]
    ),
  ]);
  const latest = new Map(events.rows.map((e) => [e.todo_id, e]));
  const out = {};
  for (const t of todos.rows) out[t.id] = statusOnDay(t, latest.get(t.id), end);
  return out;
}

module.exports = { statusAfter, statusOnDay, statusesOnDay, endOfDayOf };
