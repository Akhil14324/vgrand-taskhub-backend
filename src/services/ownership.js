const db = require('../db');
const { itemsFor } = require('./report');
const { NOT_DEPT_TASK } = require('./todoQueries');
const { APP_TIMEZONE } = require('../utils/recurrence');

/** The open tasks on a person's plate for `day`, each with what they said about it. */
async function plateFor(userId, day, box) {
  const items = (await itemsFor(userId, day, box)).filter((i) => i.todo_id && !i.done);
  if (!items.length) return [];
  const ids = items.map((i) => i.todo_id);
  const [said, tasks] = await Promise.all([
    db.query('SELECT todo_id, stance, note FROM daily_ownership WHERE user_id = $1 AND day = $2::date', [userId, day]),
    db.query('SELECT id, due_date::text AS due_date, status FROM todos WHERE id = ANY($1::int[])', [ids]),
  ]);
  const by = new Map(said.rows.map((r) => [r.todo_id, r]));
  const info = new Map(tasks.rows.map((r) => [r.id, r]));
  return items.map((i) => ({
    todo_id: i.todo_id, title: i.text, carried_days: i.carried_days || 0,
    due_date: info.get(i.todo_id)?.due_date || null, overdue: !!i.overdue,
    stance: by.get(i.todo_id)?.stance || null, note: by.get(i.todo_id)?.note || null,
  }));
}

/**
 * The plate of many people in one query, for the job and the Team monitor (the same tasks as utils/unfinished.js:
 * open, assigned, due by `day` or being worked on). Map id -> { plate, picked, not_today, titles: [not yet picked] }.
 */
async function plateCounts(userIds, day) {
  const rows = (await db.query(
    `SELECT u.id AS user_id, t.title, o.stance
       FROM UNNEST($1::int[]) AS u(id)
       JOIN todos t ON (t.assignee_id = u.id OR (t.business_id IS NULL AND t.assignee_id IS NULL AND t.created_by = u.id))
       LEFT JOIN daily_ownership o ON o.user_id = u.id AND o.day = $2::date AND o.todo_id = t.id
      WHERE NOT t.is_done AND t.status <> 'in_review' AND (t.status = 'in_progress' OR t.due_date <= $2::date)
        AND (t.business_id IS NULL OR t.review_state = 'accepted')
        AND (t.created_at AT TIME ZONE $3)::date <= $2::date
        AND NOT EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = u.id AND m.dumped_at IS NOT NULL)
        AND ${NOT_DEPT_TASK('t', 'u.id')}
      ORDER BY t.priority NULLS LAST, t.due_date NULLS LAST, t.id`,
    [userIds, day, APP_TIMEZONE])).rows;
  const out = new Map();
  for (const r of rows) {
    const p = out.get(r.user_id) || { plate: 0, picked: 0, not_today: 0, titles: [] };
    p.plate += 1;
    if (r.stance) p.picked += 1; else p.titles.push(r.title);
    if (r.stance === 'not_today') p.not_today += 1;
    out.set(r.user_id, p);
  }
  return out;
}

module.exports = { plateFor, plateCounts };
