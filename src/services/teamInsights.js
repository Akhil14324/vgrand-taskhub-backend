const db = require('../db');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { nowIn, countsOn } = require('../utils/report');
const { keptRate, needsYou } = require('../utils/teamInsights');
const { loadReportSettings, requiredPeople } = require('./report');
const { quietTasks } = require('./followup');
const { plateCounts } = require('./ownership');

/**
 * What the Team monitor shows above the people: today (done, picked up), promises kept and missed reports (with daily
 * accountability), stuck and carried work, and finished against added. `people` are those the viewer may monitor.
 */
async function teamInsights(people, { days = 30 } = {}) {
  const settings = await loadReportSettings();
  const today = nowIn().date;
  const ids = people.map((p) => p.id);
  if (!ids.length) return null;
  const span = Math.min(Math.max(Number(days) || 30, 7), 90);
  const [doneToday, stuck, flow] = await Promise.all([
    db.query(
      `SELECT assignee_id AS id, COUNT(*)::int AS n FROM todos
        WHERE assignee_id = ANY($1::int[]) AND is_done AND (done_at AT TIME ZONE $2)::date = $3::date GROUP BY 1`, [ids, APP_TIMEZONE, today]),
    db.query(
      `SELECT t.id, t.title, t.assignee_id AS person_id, GREATEST($3::date - (t.status_since AT TIME ZONE $2)::date, 0) AS days,
              b.note AS why, u.name AS waiting_on
         FROM todos t
         LEFT JOIN LATERAL (SELECT note, blocked_by_user_id FROM todo_blockers WHERE todo_id = t.id AND resolved_at IS NULL ORDER BY id DESC LIMIT 1) b ON TRUE
         LEFT JOIN users u ON u.id = b.blocked_by_user_id
        WHERE t.assignee_id = ANY($1::int[]) AND NOT t.is_done AND t.status = 'blocked'
        ORDER BY t.status_since LIMIT 50`, [ids, APP_TIMEZONE, today]),
    db.query(
      `SELECT w.week::text AS week,
              (SELECT COUNT(*)::int FROM todos WHERE assignee_id = ANY($1::int[]) AND (created_at AT TIME ZONE $2)::date >= w.week AND (created_at AT TIME ZONE $2)::date < w.week + 7) AS added,
              (SELECT COUNT(*)::int FROM todos WHERE assignee_id = ANY($1::int[]) AND is_done AND (done_at AT TIME ZONE $2)::date >= w.week AND (done_at AT TIME ZONE $2)::date < w.week + 7) AS finished
         FROM (SELECT (date_trunc('week', $3::date) - make_interval(weeks => g))::date AS week FROM generate_series(0, 5) g) w
        ORDER BY 1`, [ids, APP_TIMEZONE, today]),
  ]);
  const out = {
    accountability: settings.enabled,
    today: { done: doneToday.rows.reduce((n, r) => n + r.n, 0), done_by: Object.fromEntries(doneToday.rows.map((r) => [r.id, r.n])) },
    stuck: stuck.rows,
    flow: flow.rows,
    per_person: {},
  };
  let missed = [], carried = [], quiet = [], notPicked = [];
  if (settings.enabled) {
    const [dayRows, kept, carry] = await Promise.all([
      db.query(`SELECT user_id, day::text AS day, status FROM daily_report_days WHERE user_id = ANY($1::int[]) AND day > $2::date - 7 ORDER BY day`, [ids, today]),
      db.query(`SELECT user_id, COUNT(*) FILTER (WHERE done)::int AS done, COUNT(*)::int AS total
                  FROM daily_report_items WHERE user_id = ANY($1::int[]) AND day > $2::date - $3::int GROUP BY 1`, [ids, today, span]),
      db.query(
        `SELECT DISTINCT ON (i.todo_id) i.todo_id, i.user_id AS person_id, i.text, i.carried_days AS days, i.reason
           FROM daily_report_items i JOIN todos t ON t.id = i.todo_id
          WHERE i.user_id = ANY($1::int[]) AND i.day > $2::date - 7 AND NOT t.is_done ORDER BY i.todo_id, i.day DESC`, [ids, today]),
    ]);
    carried = carry.rows.filter((r) => r.days >= 1).sort((a, b) => b.days - a.days).slice(0, 8);
    quiet = await quietTasks(today, settings, { personIds: ids });
    for (const p of people) {
      const mine = dayRows.rows.filter((r) => r.user_id === p.id);
      const k = kept.rows.find((r) => r.user_id === p.id);
      out.per_person[p.id] = { days: mine.map((r) => ({ day: r.day, status: r.status })), kept: keptRate(k?.done, k?.total) };
      const n = mine.filter((r) => r.status === 'missed').length;
      if (n) missed.push({ person_id: p.id, count: n });
    }
    out.kept = keptRate(kept.rows.reduce((s, r) => s + r.done, 0), kept.rows.reduce((s, r) => s + r.total, 0));
    if (countsOn(today, settings)) {
      const must = new Set((await requiredPeople(today, settings)).map((p) => p.id));
      const plates = await plateCounts(people.filter((x) => must.has(x.id)).map((x) => x.id), today);
      for (const [id, { titles, ...n }] of plates) {
        out.per_person[id] = { ...out.per_person[id], ...n };
        if (titles.length) notPicked.push({ person_id: id, count: titles.length });
      }
      out.today.plate = Object.values(out.per_person).reduce((s, x) => s + (x.plate || 0), 0);
      out.today.picked = Object.values(out.per_person).reduce((s, x) => s + (x.picked || 0), 0);
    }
  }
  out.carried = carried;
  out.needs_you = needsYou({ people, missed, quiet, stuck: stuck.rows, carried, notPicked });
  return out;
}

module.exports = { teamInsights };
