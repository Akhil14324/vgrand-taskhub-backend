const db = require('../db');
const prog = require('../services/programme');
const extras = require('../services/programmeExtras');
const taskCodes = require('../services/taskCodes');
const { notify } = require('../utils/notify');
const { APP_TIMEZONE, todayInAppZone } = require('../utils/recurrence');
const { toNum, toStr } = require('../services/programmeSchedule');

/**
 * Looks ahead on every programme (migration 115). Every task already exists, so this job never makes work up: it only
 *  - marks steps whose early start is inside the look-ahead window and whose predecessors are all done as "ready to start"
 *    and tells the department editors once per step,
 *  - lifts critical-road steps that enter the next 14 days to High priority when they are lower (logged),
 *  - creates the renewal task of a licence 60 days (renew_lead_days) before it runs out, once,
 *  - on Saturday at 18:00 sends the "next 2 weeks" sheet notice to the editors.
 * It never assigns anyone. A claim row per day (programme_alerts) keeps a second instance or a restart from repeating it.
 */
const INTERVAL_MS = 10 * 60 * 1000;

const clock = async () => (await db.query(
  `SELECT EXTRACT(HOUR FROM NOW() AT TIME ZONE $1)::int AS h, EXTRACT(ISODOW FROM NOW() AT TIME ZONE $1)::int AS d`, [APP_TIMEZONE])).rows[0];
const claim = async (programmeId, kind, ref) => (await db.query(
  'INSERT INTO programme_alerts (programme_id, kind, ref) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING ref', [programmeId, kind, ref])).rowCount > 0;

/** One pass for one programme. Returns what it did (also used by the check that runs it for today). */
async function lookahead(programmeId, { today = todayInAppZone() } = {}) {
  const programme = await prog.programmeRow(programmeId);
  await prog.ensureFresh(programmeId);
  const g = await prog.graph(programmeId);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const codes = await taskCodes.codesFor(programme.business_id);
  const editors = await prog.editorIds(programme.business_id);
  const t = toNum(today);
  const windowEnd = toStr(t + (programme.lookahead_days || 30));
  const soon = toStr(t + 14);
  const out = { programme: programmeId, tasks_created: 0, ready_notified: 0, raised: 0, renewals: 0 };

  const ready = g.activities.filter((a) => a.status === 'open' && a.kind !== 'milestone' && prog.day(a.early_start) <= windowEnd
    && !prog.blockingPreds(a, g, byId).length && !a.ready_notified_at);
  const label = (a) => `${a.todo_id && codes.get(a.todo_id) ? codes.get(a.todo_id) + ' ' : ''}${a.name}`;
  if (ready.length) {
    for (const a of ready) await db.query('UPDATE programme_activities SET ready_notified_at = NOW() WHERE id = $1', [a.id]);
    out.ready_notified = ready.length;
    const top = ready.sort((x, y) => (prog.day(x.early_start) || '').localeCompare(prog.day(y.early_start) || '')).slice(0, 6);
    await notify(editors, { type: 'programme_ready', title: ready.length === 1 ? `Ready to start: ${label(ready[0])}` : `${ready.length} steps are ready to start`,
      body: top.map(label).join('\n'), data: { screen: 'Departments', businessId: programme.business_id, view: 'road' } });
    await prog.announce(programmeId, 'ready', { count: ready.length });
  }

  // Critical-road steps entering the next 14 days: High priority if lower.
  const lift = g.activities.filter((a) => a.is_critical && a.status !== 'done' && a.todo_id && prog.day(a.early_start) <= soon);
  if (lift.length) {
    const r = await db.query(`UPDATE todos SET priority = 2 WHERE id = ANY($1::int[]) AND priority > 2 AND NOT is_done RETURNING id`, [lift.map((a) => a.todo_id)]);
    out.raised = r.rowCount;
    for (const x of r.rows) await db.query(
      `INSERT INTO todo_events (todo_id, kind, from_value, to_value, note) VALUES ($1, 'priority_changed', '3', '2', 'On the critical road and starting within 14 days')`, [x.id]);
  }

  // Licence renewals: 60 days (renew_lead_days) before valid_until
  const lic = (await db.query(
    `SELECT l.*, a.name, a.todo_id FROM programme_licences l JOIN programme_activities a ON a.id = l.activity_id
      WHERE l.programme_id = $1 AND l.valid_until IS NOT NULL AND l.renewal_todo_id IS NULL AND l.valid_until - l.renew_lead_days <= $2::date`, [programmeId, today])).rows;
  for (const l of lic) {
    const parent = l.todo_id ? (await db.query('SELECT parent_id FROM todos WHERE id = $1', [l.todo_id])).rows[0]?.parent_id : null;
    if (!parent) continue;
    const t2 = await db.query(
      `INSERT INTO todos (created_by, title, notes, parent_id, business_id, labels, status, priority, is_done, due_date, review_state, item_type)
       VALUES ($1, $2, $3, $4, $5, ARRAY['Hospital'], 'todo', 2, FALSE, $6, 'accepted', 'task') RETURNING id`,
      [programme.created_by, `Renew: ${l.name}`.slice(0, 500), `Valid until ${prog.day(l.valid_until)}${l.ref_no ? `. Reference ${l.ref_no}` : ''}. The date comes from the certificate.`, parent, programme.business_id, l.valid_until]);
    await db.query('UPDATE programme_licences SET renewal_todo_id = $2, renewal_notified_at = NOW() WHERE id = $1', [l.id, t2.rows[0].id]);
    await notify(editors, { type: 'licence_renewal', title: `Renewal due: ${l.name}`, body: `Valid until ${prog.day(l.valid_until)}`, data: { todoId: t2.rows[0].id, screen: 'Departments', businessId: programme.business_id } });
    out.renewals++; out.tasks_created++;
  }
  return out;
}

async function run({ force = false } = {}) {
  try {
    const { h, d } = await clock();
    const progs = (await db.query('SELECT id, business_id FROM programmes WHERE archived_at IS NULL')).rows;
    const day = Number(todayInAppZone().replace(/-/g, ''));
    for (const p of progs) {
      if ((h >= 6 || force) && await claim(p.id, 'lookahead', day)) {
        const out = await lookahead(p.id);
        console.log(`[programme] lookahead ${p.id}: ${out.ready_notified} ready, ${out.raised} raised, ${out.renewals} renewals`);
      }
      if (d === 6 && h >= 18 && await claim(p.id, 'weekly_sheet', day)) {
        const editors = await prog.editorIds(p.business_id);
        await notify(editors, { type: 'programme_sheet', title: 'Next 2 weeks sheet is ready', body: 'Per department, to paste into WhatsApp or print.', data: { screen: 'Departments', businessId: p.business_id, view: 'road' } });
        await prog.announce(p.id, 'weekly_sheet', {});
      }
    }
  } catch (err) { console.error('[programme] lookahead failed:', err.message); }
}

function scheduleProgrammeLookahead() {
  setTimeout(() => run({ force: true }), 20 * 1000); // once at start, after the migrations
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleProgrammeLookahead, lookahead, run, extras };
