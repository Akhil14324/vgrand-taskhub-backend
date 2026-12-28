const db = require('../db');
const { notify } = require('../utils/notify');
const { clock, nowIn, isWorkingDay } = require('../utils/report');
const { loadReportSettings } = require('../services/report');
const { quietTasks } = require('../services/followup');

/**
 * Follow up on silence (daily accountability). Once a day, from the carry follow-up hour: one grouped notice per person
 * for work with no action (and carried work not touched since the morning); when the same work is still quiet that many
 * working days later again, one grouped notice to each person above. Each stretch of silence is told once.
 */
const INTERVAL_MS = 30 * 60 * 1000;

const claim = async (userId, day, kind) => (await db.query(
  'INSERT INTO brief_log (user_id, day, kind) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING RETURNING user_id', [userId, day, kind]
)).rows.length > 0;

const list = (items) => `${items.slice(0, 3).map((i) => i.title).join(', ')}${items.length > 3 ? ` and ${items.length - 3} more` : ''}`;
const plural = (n) => `${n} task${n === 1 ? '' : 's'}`;

/** Carried into today and not touched since the morning reminder. */
const carriedQuiet = async (today) => (await db.query(
  `SELECT t.id, t.title, w.person_id FROM work_carry w JOIN todos t ON t.id = w.todo_id
    WHERE w.to_day = $1::date AND w.reminded_at IS NOT NULL AND w.followed_at IS NULL AND NOT t.is_done
      AND t.status NOT IN ('blocked', 'on_hold', 'in_review')
      AND COALESCE(t.acted_at, t.created_at) < w.reminded_at
      AND NOT EXISTS (SELECT 1 FROM todo_events e WHERE e.todo_id = t.id AND e.created_at >= w.reminded_at AND e.kind NOT IN ('not_done', 'owned_today', 'not_today'))
      AND NOT EXISTS (SELECT 1 FROM todo_comments c WHERE c.todo_id = t.id AND c.created_at >= w.reminded_at)
      AND NOT EXISTS (SELECT 1 FROM vendor_communications v WHERE v.todo_id = t.id AND v.created_at >= w.reminded_at)`,
  [today])).rows;

const group = (rows, key) => rows.reduce((m, r) => m.set(r[key], [...(m.get(r[key]) || []), r]), new Map());

async function tellPeople(today, quiet) {
  const state = new Map((await db.query('SELECT todo_id, since::text AS since, notified_on FROM followup_state WHERE todo_id = ANY($1::int[])', [quiet.map((q) => q.id)]))
    .rows.map((r) => [r.todo_id, r]));
  const fresh = quiet.filter((q) => !(state.get(q.id)?.since === q.since && state.get(q.id).notified_on));
  const carried = await carriedQuiet(today);
  const byPerson = group([...fresh, ...carried.filter((c) => !fresh.some((f) => f.id === c.id)).map((c) => ({ ...c, carried: true }))], 'person_id');
  const resting = new Set((await db.query('SELECT user_id FROM streak_rests WHERE day = $1::date', [today])).rows.map((r) => r.user_id));
  let sent = 0;
  for (const [personId, items] of byPerson) {
    if (!personId || resting.has(personId) || !(await claim(personId, today, 'followup'))) continue;
    await notify([personId], {
      type: 'todo_stale',
      title: items.length === 1 ? 'Nothing has moved on a task' : `Nothing has moved on ${items.length} tasks`,
      body: `${list(items)}. Post an update, log a call, or say what is in the way.`,
      data: items.length === 1 ? { todoId: items[0].id } : { screen: 'MyWork' },
    }, { push: 'always' });
    sent += 1;
    for (const i of items.filter((x) => !x.carried)) {
      await db.query(
        `INSERT INTO followup_state (todo_id, since, notified_on) VALUES ($1, $2::date, $3::date)
         ON CONFLICT (todo_id) DO UPDATE SET since = EXCLUDED.since, notified_on = EXCLUDED.notified_on, escalated_on = NULL`,
        [i.id, i.since, today]);
    }
    await db.query('UPDATE work_carry SET followed_at = NOW() WHERE to_day = $1::date AND todo_id = ANY($2::int[])', [today, items.map((i) => i.id)]);
  }
  return sent;
}

async function tellAbove(today, settings, quiet) {
  const old = quiet.filter((q) => q.days >= settings.followup_after_days * 2);
  if (!old.length) return 0;
  // Only where the person was told about this same silence on an earlier day.
  const told = new Set((await db.query(
    `SELECT todo_id || '|' || since AS k FROM followup_state WHERE todo_id = ANY($1::int[]) AND notified_on < $2::date AND escalated_on IS NULL`,
    [old.map((q) => q.id), today])).rows.map((r) => r.k));
  const due = old.filter((q) => told.has(`${q.id}|${q.since}`));
  if (!due.length) return 0;
  const { watchMap } = require('./workflowAlerts'); // eslint-disable-line global-require
  const watchers = await watchMap();
  const names = new Map((await db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [due.map((d) => d.person_id)])).rows.map((r) => [r.id, r.name]));
  let sent = 0;
  for (const [viewer, people] of watchers) {
    const items = due.filter((d) => d.person_id !== viewer && people.has(d.person_id));
    if (!items.length || !(await claim(viewer, today, 'followup_mgr'))) continue;
    await notify([viewer], {
      type: 'task_escalated',
      title: `No action on ${plural(items.length)} for ${settings.followup_after_days * 2} working days`,
      body: [...group(items, 'person_id')].map(([p, t]) => `${names.get(p)}: ${list(t)}`).join(' · ').slice(0, 500),
      data: items.length === 1 ? { todoId: items[0].id } : { screen: 'TeamMonitor' },
    }, { push: 'always' });
    sent += 1;
  }
  await db.query('UPDATE followup_state SET escalated_on = $2::date WHERE todo_id = ANY($1::int[])', [due.map((d) => d.id), today]);
  return sent;
}

async function followUpQuiet(instant = clock.now()) {
  const settings = await loadReportSettings();
  const now = nowIn(instant);
  if (!settings.enabled || !isWorkingDay(now.date, settings)) return { people: 0, above: 0 };
  const quiet = await quietTasks(now.date, settings);
  return { above: await tellAbove(now.date, settings, quiet), people: await tellPeople(now.date, quiet) };
}

async function run() {
  try {
    const { loadSettings } = require('./carryForward'); // eslint-disable-line global-require
    const hour = Math.floor(nowIn().minutes / 60);
    if (hour >= (await loadSettings()).followup_hour && hour < 19) await followUpQuiet();
  } catch (err) {
    console.error('[followUp] failed:', err.message);
  }
}

function scheduleFollowUp() {
  setTimeout(run, 4 * 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleFollowUp, followUpQuiet };
