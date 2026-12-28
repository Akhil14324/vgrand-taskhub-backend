const db = require('../db');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { workingDaysSince } = require('../utils/followup');
const { NOT_DEPT_TASK } = require('./todoQueries');

/**
 * The open work that has gone quiet: in progress, late or due within 2 days, with a responsible person, and nothing
 * done on it or its sub-tasks for `followup_after_days` working days (no change, event, comment or logged contact).
 * Blocked, paused, in-review and not-yet-started work is left out, as are department tasks without a lead. Silence is
 * counted from the day accountability was turned on, never before.
 * Returns [{ id, title, person_id, since, days }].
 */
async function quietTasks(today, settings, { personIds = null } = {}) {
  if (!settings.enabled) return [];
  const rows = (await db.query(
    `SELECT t.id, t.title, COALESCE(t.assignee_id, t.created_by) AS person_id, x.last::text AS since
       FROM todos t
       CROSS JOIN LATERAL (
         WITH tree AS (
           SELECT t.id UNION SELECT c.id FROM todos c WHERE c.parent_id = t.id
           UNION SELECT g.id FROM todos c JOIN todos g ON g.parent_id = c.id WHERE c.parent_id = t.id)
         SELECT (GREATEST(
           (SELECT MAX(COALESCE(y.acted_at, y.created_at)) FROM todos y WHERE y.id IN (SELECT id FROM tree)),
           (SELECT MAX(e.created_at) FROM todo_events e WHERE e.todo_id IN (SELECT id FROM tree) AND e.kind NOT IN ('not_done', 'owned_today', 'not_today')),
           (SELECT MAX(m.created_at) FROM todo_comments m WHERE m.todo_id IN (SELECT id FROM tree)),
           (SELECT MAX(v.created_at) FROM vendor_communications v WHERE v.todo_id IN (SELECT id FROM tree))
         ) AT TIME ZONE $2)::date AS last) x
      WHERE NOT t.is_done AND (t.business_id IS NULL OR t.review_state = 'accepted')
        AND (t.assignee_id IS NOT NULL OR t.business_id IS NULL)
        AND ${NOT_DEPT_TASK('t')}
        AND (t.status = 'in_progress' OR LEAST(t.due_date, t.deadline_date) <= $1::date + 2)
        AND t.status NOT IN ('blocked', 'on_hold', 'in_review')
        AND COALESCE(t.start_date <= $1::date, TRUE)
        AND NOT EXISTS (SELECT 1 FROM todo_blockers bl WHERE bl.todo_id = t.id AND bl.resolved_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM todo_dependencies d JOIN todos p ON p.id = d.depends_on_id WHERE d.todo_id = t.id AND NOT p.is_done)
        AND NOT EXISTS (SELECT 1 FROM todo_members tm WHERE tm.todo_id = t.id AND tm.user_id = COALESCE(t.assignee_id, t.created_by) AND tm.dumped_at IS NOT NULL)
        AND ($3::int[] IS NULL OR COALESCE(t.assignee_id, t.created_by) = ANY($3::int[]))
      ORDER BY t.priority NULLS LAST, t.due_date NULLS LAST, t.id
      LIMIT 5000`,
    [today, APP_TIMEZONE, personIds]
  )).rows;
  return rows
    .map((r) => {
      const since = settings.start_date && r.since < settings.start_date ? settings.start_date : r.since;
      return { ...r, since, days: workingDaysSince(since, today, settings) };
    })
    .filter((r) => r.days >= settings.followup_after_days);
}

module.exports = { quietTasks };
