const db = require('../db');
const { cleanReportSettings, clock, nowIn, lockedDays, minutesOf } = require('../utils/report');
const { reportItems, applyReasons } = require('../utils/unfinished');
const { NOT_DEPT_TASK } = require('./todoQueries');
const { APP_TIMEZONE } = require('../utils/recurrence');

async function loadReportSettings(q = db) {
  const row = (await q.query('SELECT settings FROM report_settings WHERE id = 1')).rows[0];
  return cleanReportSettings(row?.settings);
}

/**
 * Who must send a report for `day`: active people placed in a business or the organisation. Not the owner or
 * Superadmin logins, the Chairman (org_level 1), the demo business, anyone exempted, or anyone resting that day.
 */
async function requiredPeople(day, settings, q = db) {
  return (await q.query(
    `SELECT u.id, u.name FROM users u
      WHERE u.status <> 'inactive'
        AND LOWER(COALESCE(u.username, '')) NOT IN ('owner', 'superadmin')
        AND u.org_level IS DISTINCT FROM 1
        AND (u.org_level IS NOT NULL OR EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = u.id))
        AND NOT EXISTS (SELECT 1 FROM user_businesses ub JOIN businesses b ON b.id = ub.business_id
                         WHERE ub.user_id = u.id AND b.name = 'TaskHub Demo')
        AND NOT (u.id = ANY($2::int[]))
        AND NOT EXISTS (SELECT 1 FROM streak_rests r WHERE r.user_id = u.id AND r.day = $1::date)
      ORDER BY u.name`,
    [day, settings.exempt_user_ids]
  )).rows;
}

/** Ids of those who have already sent their Timebox for `day`. */
async function sentOn(day, q = db) {
  return new Set((await q.query('SELECT user_id FROM timeboxes WHERE box_date = $1::date AND submitted_at IS NOT NULL', [day])).rows.map((r) => r.user_id));
}

/** The items of one person's report for `day` (utils/unfinished.js), from their box and their tasks. */
async function itemsFor(userId, day, box, q = db) {
  const linked = [...(box?.priorities || []), ...(box?.blocks || [])].map((x) => x.todo_id).filter(Boolean);
  const tasks = (await q.query(
    `SELECT t.id, t.title, t.status, t.due_date::text AS due_date,
            -- As it stood on that day: something finished later was not done yet.
            (t.is_done AND COALESCE((t.done_at AT TIME ZONE $4)::date <= $2::date, TRUE)) AS is_done,
            (t.is_done AND (t.done_at AT TIME ZONE $4)::date = $2::date) AS finished_on_day,
            CASE WHEN t.status IN ('blocked', 'on_hold') THEN COALESCE(
              (SELECT NULLIF(bl.note, '') FROM todo_blockers bl WHERE bl.todo_id = t.id AND bl.resolved_at IS NULL ORDER BY bl.id DESC LIMIT 1),
              (SELECT NULLIF(e.note, '') FROM todo_events e WHERE e.todo_id = t.id AND e.kind = 'status' AND e.to_value = t.status::text ORDER BY e.id DESC LIMIT 1)
            ) END AS recorded_reason
       FROM todos t
      WHERE t.id = ANY($3::int[])
         OR ((t.assignee_id = $1 OR (t.business_id IS NULL AND t.assignee_id IS NULL AND t.created_by = $1))
             AND (t.business_id IS NULL OR t.review_state = 'accepted')
             AND NOT EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = $1 AND m.dumped_at IS NOT NULL)
             AND ${NOT_DEPT_TASK('t', '$1::int')}
             AND (t.created_at AT TIME ZONE $4)::date <= $2::date
             AND (((NOT t.is_done OR (t.done_at AT TIME ZONE $4)::date > $2::date) AND (t.status = 'in_progress' OR t.due_date <= $2::date))
                  OR (t.is_done AND (t.done_at AT TIME ZONE $4)::date = $2::date)))
      ORDER BY t.due_date NULLS LAST, t.priority NULLS LAST, t.id
      LIMIT 500`,
    [userId, day, linked, APP_TIMEZONE]
  )).rows;
  const last = new Map();
  if (tasks.length) {
    const rows = (await q.query(
      `SELECT DISTINCT ON (todo_id) todo_id, reason, next_step FROM daily_report_items
        WHERE user_id = $1 AND day < $2::date AND todo_id = ANY($3::int[]) AND reason IS NOT NULL ORDER BY todo_id, day DESC`,
      [userId, day, tasks.map((t) => t.id)]
    )).rows;
    for (const r of rows) last.set(r.todo_id, r);
  }
  return reportItems({ day, box: box || {}, tasks, last });
}

/** The stored report of a day: its items as they were when it was sent (or locked). */
async function storedItems(userId, day, q = db) {
  return (await q.query(
    'SELECT todo_id, text, done, reason, next_step, carried_days FROM daily_report_items WHERE user_id = $1 AND day = $2::date ORDER BY done, id',
    [userId, day]
  )).rows;
}

/** Replace the stored items of a day. */
async function saveItems(userId, day, items, q = db) {
  await q.query('DELETE FROM daily_report_items WHERE user_id = $1 AND day = $2::date', [userId, day]);
  if (!items.length) return;
  await q.query(
    `INSERT INTO daily_report_items (user_id, day, todo_id, text, done, reason, next_step, carried_days)
     SELECT $1, $2::date, x.todo_id, x.text, x.done, x.reason, x.next_step, x.carried
       FROM UNNEST($3::int[], $4::text[], $5::boolean[], $6::text[], $7::text[], $8::int[]) AS x(todo_id, text, done, reason, next_step, carried)`,
    [userId, day, items.map((i) => i.todo_id), items.map((i) => i.text), items.map((i) => i.done),
      items.map((i) => i.reason || null), items.map((i) => i.next_step || null), items.map((i) => i.carried_days || 0)]
  );
}

const GRACE_MINUTES = 15;

/**
 * Close the days whose lock has passed: one daily_report_days row per required person, 'sent' or 'missed', with the
 * items as they stood. Safe to run twice; a day missed while the server was down is filled and flagged.
 */
async function lockDays(instant = clock.now()) {
  const settings = await loadReportSettings();
  const now = nowIn(instant);
  const days = lockedDays(now, settings);
  if (!days.length) return 0;
  const closed = new Set((await db.query('SELECT day::text AS day FROM report_locks WHERE day = ANY($1::date[])', [days])).rows.map((r) => r.day));
  let written = 0;
  for (const day of days.filter((d) => !closed.has(d))) {
    const late = day < now.date || now.minutes >= minutesOf(settings.lock_time) + GRACE_MINUTES;
    const people = await requiredPeople(day, settings);
    const boxes = new Map((await db.query('SELECT * FROM timeboxes WHERE box_date = $1::date', [day])).rows.map((r) => [r.user_id, r]));
    const born = new Map((await db.query('SELECT id, (created_at AT TIME ZONE $1)::date::text AS day FROM users', [APP_TIMEZONE])).rows.map((r) => [r.id, r.day]));
    for (const p of people) {
      const box = boxes.get(p.id);
      if (box?.submitted_at || (born.get(p.id) || '') > day) continue;
      const items = applyReasons(await itemsFor(p.id, day, box)).items;
      written += await db.withTransaction(async () => {
        const added = (await db.query(
          `INSERT INTO daily_report_days (user_id, day, status, locked_at, filled_late) VALUES ($1, $2::date, 'missed', $3, $4)
           ON CONFLICT (user_id, day) DO NOTHING RETURNING user_id`, [p.id, day, instant, late])).rows.length;
        if (added) await saveItems(p.id, day, items);
        return added;
      });
    }
    // Those who sent already have their row (written by the send).
    await db.query('UPDATE daily_report_days SET locked_at = $2 WHERE day = $1::date AND locked_at IS NULL', [day, instant]);
    await db.query('INSERT INTO report_locks (day, locked_at) VALUES ($1::date, $2) ON CONFLICT DO NOTHING', [day, instant]);
  }
  return written;
}

module.exports = { loadReportSettings, requiredPeople, sentOn, itemsFor, storedItems, saveItems, lockDays };
