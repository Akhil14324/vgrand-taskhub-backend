const db = require('../db');
const { isWorkingDay, nextWorkingDay } = require('../utils/report');
const { loadReportSettings } = require('../services/report');
const { NOT_DEPT_TASK } = require('../services/todoQueries');
const { notify } = require('../utils/notify');
const { APP_TIMEZONE, todayInAppZone } = require('../utils/recurrence');
const {
  cleanCarrySettings, carryReason, canGoOn, nextWorkday, streakAfter, shouldEscalate, reminderOf, followupOf, escalationOf,
} = require('../utils/carryForward');

/**
 * Automatic work carry-forward and daily follow-up (migration 107, rules in utils/carryForward.js). Every 15 minutes:
 *   close the day  - from `carry_hour`: every open department task or step that should go on tomorrow gets one
 *                    work_carry row (where it stopped, why, days in a row). Rows made by "Stop for today" stay as
 *                    they are; a task paused until a later day is left alone.
 *   remind         - from `remind_hour` on the day it goes on: one `work_carried` message per person and department
 *                    with what to continue, where it stopped and what comes next. After `escalate_after` days in a row
 *                    the people who monitor that person, and whoever gave the task, get `carry_escalated`.
 *   follow up      - from `followup_hour`: `carry_followup` when nothing has happened on it since the reminder
 *                    (no change, event or comment on it or its steps).
 * Each row is claimed with an UPDATE ... WHERE reminded_at IS NULL, so several servers never send twice.
 */
const INTERVAL_MS = 15 * 60 * 1000;

/**
 * With daily accountability on, every open task with a responsible person carries (business, personal, and department
 * tasks with a lead), working days are the report's, and each person gets one morning message.
 */
const reportOn = async () => { const s = await loadReportSettings(); return s.enabled ? s : null; };

async function loadSettings() {
  const row = (await db.query('SELECT settings FROM carry_settings WHERE id = 1').catch(() => ({ rows: [] }))).rows[0];
  return cleanCarrySettings(row?.settings);
}

// What canGoOn() needs, computed the same way as TODO_SELECT.
const STATE_COLS = `t.id, t.title, t.status, t.is_done, t.business_id, t.created_by, t.due_date::text AS due_date,
  t.deadline_date::text AS deadline_date, t.start_date::text AS start_date, COALESCE(t.assignee_id, t.created_by) AS responsible_id,
  CASE WHEN EXISTS (SELECT 1 FROM todo_dependencies d1 JOIN todos p1 ON p1.id = d1.depends_on_id WHERE d1.todo_id = t.id AND NOT p1.is_done)
       THEN 'blocked' END AS dep_state,
  (SELECT COUNT(*)::int FROM todo_blockers bl WHERE bl.todo_id = t.id AND bl.resolved_at IS NULL) AS open_blocker_count`;

/** Close the day: carry what should go on tomorrow. Returns how many rows were written. */
async function closeDay(today, settings) {
  const report = await reportOn();
  const rows = report ? (await db.query(
    `SELECT ${STATE_COLS}, hierarchy_task_department(t.id) AS department_id
       FROM todos t
      WHERE NOT t.is_done AND (t.business_id IS NULL OR t.review_state = 'accepted') AND ${NOT_DEPT_TASK('t')}
        -- A responsible person: the assignee; a personal to-do's writer. A department task needs its lead.
        AND (t.assignee_id IS NOT NULL OR t.business_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = COALESCE(t.assignee_id, t.created_by) AND m.dumped_at IS NOT NULL)
        AND (t.status = 'in_progress' OR LEAST(t.due_date, t.deadline_date) <= $1::date)
        AND NOT EXISTS (SELECT 1 FROM work_carry w WHERE w.todo_id = t.id AND w.day = $1::date)
      LIMIT 5000`,
    [today]
  )).rows : (await db.query(
    `SELECT * FROM (
       SELECT ${STATE_COLS}, hierarchy_task_department(t.id) AS department_id
         FROM todos t
        WHERE NOT t.is_done AND t.business_id IS NOT NULL AND t.review_state = 'accepted' AND ${NOT_DEPT_TASK('t')}
          AND (t.status = 'in_progress' OR LEAST(t.due_date, t.deadline_date) <= $1::date)
          AND NOT EXISTS (SELECT 1 FROM work_carry w WHERE w.todo_id = t.id AND w.day = $1::date)
     ) x WHERE x.department_id IS NOT NULL
     LIMIT 5000`,
    [today]
  )).rows;
  if (!rows.length) return 0;
  const prev = new Map((await db.query(
    `SELECT DISTINCT ON (todo_id) todo_id, to_day::text AS to_day, streak FROM work_carry
      WHERE todo_id = ANY($1::int[]) ORDER BY todo_id, day DESC`,
    [rows.map((r) => r.id)]
  )).rows.map((r) => [r.todo_id, r]));
  const toDay = report ? nextWorkingDay(today, report) : nextWorkday(today, settings);
  const out = [];
  for (const t of rows) {
    const before = prev.get(t.id);
    if (before && before.to_day > today) continue; // paused by "Stop for today" until a later day
    const reason = carryReason(t, { today, settings });
    if (!reason || !t.responsible_id) continue;
    out.push([t.id, t.responsible_id, reason, streakAfter(before, today)]);
  }
  if (!out.length) return 0;
  const r = await db.query(
    `INSERT INTO work_carry (todo_id, day, to_day, person_id, reason, streak)
     SELECT x.todo_id, $1::date, $2::date, x.person_id, x.reason, x.streak
       FROM UNNEST($3::int[], $4::int[], $5::text[], $6::int[]) AS x(todo_id, person_id, reason, streak)
     ON CONFLICT (todo_id, day) DO NOTHING`,
    [today, toDay, out.map((o) => o[0]), out.map((o) => o[1]), out.map((o) => o[2]), out.map((o) => o[3])]
  );
  return r.rowCount;
}

const CARRY_COLS = `w.id AS carry_id, w.day::text AS day, w.to_day::text AS to_day, w.reason, w.note, w.next_step, w.streak, w.reminded_at`;

/** Group rows per person and place (department, else business, else the task alone). */
function groupOf(rows, { onePerPerson = false } = {}) {
  const groups = new Map();
  for (const r of rows) {
    const key = onePerPerson ? String(r.responsible_id) : `${r.responsible_id}|${r.department_id || `b${r.business_id || 0}`}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.values()];
}

/** Where a message opens: the department with the carried filter (and the task when there is only one). */
function dataOf(items, extra = {}) {
  const first = items[0];
  const todoId = items.length === 1 ? first.id : undefined;
  if (first.department_id) {
    return { screen: 'Departments', businessId: first.business_id, departmentId: first.department_id, quick: 'carried', todoId, ...extra };
  }
  return items.length === 1 ? { todoId: first.id, ...extra } : { screen: 'MyWork', ...extra };
}

async function remind(today, settings) {
  const rows = (await db.query(
    `SELECT ${CARRY_COLS}, ${STATE_COLS}, hierarchy_task_department(t.id) AS department_id
       FROM work_carry w JOIN todos t ON t.id = w.todo_id
      WHERE w.reminded_at IS NULL AND w.to_day <= $1::date AND w.to_day >= $1::date - 3
      ORDER BY t.priority NULLS LAST, w.streak DESC, t.id
      LIMIT 5000`,
    [today]
  )).rows;
  if (!rows.length) return { reminded: 0, escalated: 0 };
  // Claim them all at once; work that was finished or cannot go on any more is claimed and skipped.
  const claimed = new Set((await db.query(
    'UPDATE work_carry SET reminded_at = NOW() WHERE id = ANY($1::int[]) AND reminded_at IS NULL RETURNING id',
    [rows.map((r) => r.carry_id)]
  )).rows.map((r) => r.id));
  const live = rows.filter((r) => claimed.has(r.carry_id) && r.responsible_id && canGoOn(r, r.reason === 'stopped' ? null : today));
  if (!live.length) return { reminded: 0, escalated: 0 };
  await db.query('UPDATE work_carry w SET person_id = x.p FROM UNNEST($1::int[], $2::int[]) AS x(id, p) WHERE w.id = x.id',
    [live.map((r) => r.carry_id), live.map((r) => r.responsible_id)]);

  const names = await placeNames(live);
  const report = await reportOn();
  let reminded = 0;
  for (const items of groupOf(live, { onePerPerson: !!report })) {
    const msg = reminderOf(items, report ? null : names.dept.get(items[0].department_id) || null);
    const data = report ? { type: 'timebox', screen: 'Timebox', date: today } : dataOf(items);
    await notify([items[0].responsible_id], { type: 'work_carried', title: msg.title, body: msg.body, data });
    reminded += 1;
  }

  const escalate = live.filter((r) => shouldEscalate(r.streak, settings));
  let escalated = 0;
  if (escalate.length) {
    // eslint-disable-next-line global-require
    const { watchMap } = require('./workflowAlerts');
    const watchers = await watchMap();
    for (const r of escalate) {
      const above = [...watchers.entries()].filter(([viewer, people]) => viewer !== r.responsible_id && people.has(r.responsible_id)).map(([v]) => v);
      const to = [...new Set([...above, r.created_by].filter((id) => id && id !== r.responsible_id))];
      if (!to.length) continue;
      const msg = escalationOf({ ...r, person_name: names.people.get(r.responsible_id) });
      await notify(to, { type: 'carry_escalated', title: msg.title, body: msg.body, data: dataOf([r], { quick: 'carried' }) });
      await db.query('UPDATE work_carry SET escalated_at = NOW() WHERE id = $1', [r.carry_id]);
      escalated += 1;
    }
  }
  return { reminded, escalated };
}

/** `gapHours`: at least this long after the morning reminder (so a late start never sends both at once). */
async function followUp(today, gapHours = 3) {
  const rows = (await db.query(
    `SELECT ${CARRY_COLS}, ${STATE_COLS}, hierarchy_task_department(t.id) AS department_id
       FROM work_carry w JOIN todos t ON t.id = w.todo_id
      WHERE w.to_day = $1::date AND w.reminded_at IS NOT NULL AND w.followed_at IS NULL AND NOT t.is_done
        AND w.reminded_at <= NOW() - ($2::int * INTERVAL '1 hour')
        AND t.updated_at < w.reminded_at
        AND NOT EXISTS (SELECT 1 FROM todo_events e WHERE e.created_at >= w.reminded_at
                          AND (e.todo_id = t.id OR e.todo_id IN (SELECT c.id FROM todos c WHERE c.parent_id = t.id)))
        AND NOT EXISTS (SELECT 1 FROM todo_comments c WHERE c.todo_id = t.id AND c.created_at >= w.reminded_at)
      LIMIT 5000`,
    [today, gapHours]
  )).rows;
  if (!rows.length) return 0;
  const claimed = new Set((await db.query(
    'UPDATE work_carry SET followed_at = NOW() WHERE id = ANY($1::int[]) AND followed_at IS NULL RETURNING id',
    [rows.map((r) => r.carry_id)]
  )).rows.map((r) => r.id));
  const live = rows.filter((r) => claimed.has(r.carry_id) && r.responsible_id && canGoOn(r, r.reason === 'stopped' ? null : today));
  const names = await placeNames(live);
  let sent = 0;
  for (const items of groupOf(live)) {
    const msg = followupOf(items, names.dept.get(items[0].department_id) || null);
    await notify([items[0].responsible_id], { type: 'carry_followup', title: msg.title, body: msg.body, data: dataOf(items) });
    sent += 1;
  }
  return sent;
}

async function placeNames(rows) {
  const deptIds = [...new Set(rows.map((r) => r.department_id).filter(Boolean))];
  const userIds = [...new Set(rows.map((r) => r.responsible_id).filter(Boolean))];
  const [d, u] = await Promise.all([
    deptIds.length ? db.query('SELECT id, name FROM departments WHERE id = ANY($1::int[])', [deptIds]) : { rows: [] },
    userIds.length ? db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [userIds]) : { rows: [] },
  ]);
  return { dept: new Map(d.rows.map((r) => [r.id, r.name])), people: new Map(u.rows.map((r) => [r.id, r.name])) };
}

/** One pass. `force` runs every step whatever the hour (tests and manual runs). */
async function run({ force = false } = {}) {
  try {
    const settings = await loadSettings();
    if (!settings.enabled && !force) return { carried: 0, reminded: 0, escalated: 0, followed: 0 };
    const hour = (await db.query('SELECT EXTRACT(HOUR FROM NOW() AT TIME ZONE $1)::int AS h', [APP_TIMEZONE])).rows[0].h;
    const today = todayInAppZone();
    const out = { carried: 0, reminded: 0, escalated: 0, followed: 0 };
    const report = await reportOn();
    if (report && !isWorkingDay(today, report) && !force) return out; // nothing goes out on a day off
    if (force || hour >= settings.remind_hour) Object.assign(out, await remind(today, settings));
    // With accountability on, the afternoon nudge is part of the one grouped notice (jobs/followUp.js).
    if (!report && (force || hour >= settings.followup_hour)) out.followed = await followUp(today, force ? 0 : 3);
    if (force || hour >= settings.carry_hour) out.carried = await closeDay(today, settings);
    return out;
  } catch (err) {
    console.error('[carryForward] failed:', err.message);
    return { carried: 0, reminded: 0, escalated: 0, followed: 0 };
  }
}

function scheduleCarryForward() {
  setTimeout(run, 3 * 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleCarryForward, run, closeDay, remind, followUp, loadSettings };
