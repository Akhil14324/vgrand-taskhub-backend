const db = require('../db');
const { isLeader } = require('../utils/org');
const { accessFor } = require('./bizAccess');
const { schedule, wouldCycle, toNum, toStr, makeCalendar } = require('./programmeSchedule');
const { todayInAppZone } = require('../utils/recurrence');
const taskCodes = require('./taskCodes');
const insights = require('./programmeInsights');
const { emitToUsers, notify } = require('../utils/notify');

/**
 * A programme: a network of activities that wait for each other (migration 115), with the working-day schedule worked
 * out by programmeSchedule.js. Everything here follows bizAccess rules: a person outside the business sees nothing.
 * Dates are 'YYYY-MM-DD' strings. Durations are estimates and are labelled so wherever they are shown.
 */

const RECALC_DELAY_MS = 400;
const timers = new Map();

const day = (v) => (v == null ? null : (typeof v === 'string' ? v.slice(0, 10) : new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10)));
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { statusCode: status, ...extra });

// ---------------------------------------------------------------------------------------------------------------- access

async function programmeRow(programmeId) {
  const p = (await db.query('SELECT * FROM programmes WHERE id = $1 AND archived_at IS NULL', [programmeId])).rows[0];
  if (!p) throw httpError(404, 'Programme not found');
  return p;
}

/** The programme, only for someone who may see its business (people outside it get a plain not-found). */
async function forActor(actor, programmeId) {
  const p = await programmeRow(programmeId);
  // A department editor works the programme without being a member or manager of the whole business: an explicit check here.
  const editor = !!actor.editorOf?.has(Number(p.business_id));
  const access = accessFor(actor, p.business_id);
  if (!access.view && !editor) throw httpError(404, 'Programme not found');
  return { programme: p, access: { view: true, manage: access.manage || editor }, editor, leader: isLeader(actor) || access.manage || editor || !!actor.can?.('manage_businesses'), admin: isLeader(actor) || !!actor.can?.('manage_businesses') };
}

async function current(actor, businessId) {
  const biz = businessId ? Number(businessId) : null;
  const rows = (await db.query(
    `SELECT id, business_id FROM programmes WHERE archived_at IS NULL AND ($1::int IS NULL OR business_id = $1) ORDER BY id`, [biz]
  )).rows;
  for (const r of rows) if (accessFor(actor, r.business_id).view || actor.editorOf?.has(Number(r.business_id))) return r.id;
  return null;
}

async function editorIds(businessId) {
  return (await db.query('SELECT user_id FROM department_editors WHERE business_id = $1', [businessId])).rows.map((r) => r.user_id);
}

// ---------------------------------------------------------------------------------------------------------------- graph

async function graph(programmeId) {
  const [acts, links, conds, hol, floors, depts, blocks] = await Promise.all([
    db.query(`SELECT a.*, f.code AS floor_code, d.name AS department_name, b.key AS block_key, b.name AS block_name
              FROM programme_activities a LEFT JOIN programme_floors f ON f.id = a.floor_id
              LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN programme_blocks b ON b.id = a.block_id
              WHERE a.programme_id = $1 ORDER BY a.id`, [programmeId]),
    db.query('SELECT id, pred_id, succ_id, type, lag_days FROM programme_links WHERE programme_id = $1', [programmeId]),
    db.query('SELECT * FROM programme_conditions WHERE programme_id = $1', [programmeId]),
    db.query('SELECT day FROM programme_holidays WHERE programme_id = $1', [programmeId]),
    db.query('SELECT * FROM programme_floors WHERE programme_id = $1 ORDER BY sort', [programmeId]),
    db.query('SELECT DISTINCT d.id, d.name, d.code_letter FROM departments d JOIN programme_activities a ON a.department_id = d.id WHERE a.programme_id = $1', [programmeId]),
    db.query('SELECT * FROM programme_blocks WHERE programme_id = $1 ORDER BY sort', [programmeId]),
  ]);
  return {
    activities: acts.rows, links: links.rows, conditions: conds.rows, holidays: hol.rows.map((h) => day(h.day)),
    floors: floors.rows, departments: depts.rows, blocks: blocks.rows,
  };
}

/** The engine's input: a switched-off condition leaves its activities out of the opening chain; on, it links them in. */
function engineInput(g, programme, today) {
  const on = new Map(g.conditions.map((c) => [c.key, c]));
  const byKey = new Map(g.activities.map((a) => [a.key, a]));
  const activities = g.activities.map((a) => {
    const cond = a.condition_key ? on.get(a.condition_key) : null;
    const feeds = cond ? !!cond.is_on : a.feeds_opening;
    return {
      id: a.id, kind: a.kind, duration: a.duration_days, status: a.status, remaining_days: a.remaining_days,
      actual_start: day(a.actual_start), actual_finish: day(a.actual_finish), snet: day(a.snet),
      feeds_opening: feeds, is_opening: a.is_opening,
    };
  });
  const links = g.links.map((l) => ({ pred: l.pred_id, succ: l.succ_id, type: l.type, lag: l.lag_days }));
  for (const c of g.conditions) {
    if (!c.is_on || !c.feeds_key) continue;
    const target = byKey.get(c.feeds_key);
    for (const k of c.activity_keys || []) {
      const from = byKey.get(k);
      if (from && target && !links.some((l) => l.pred === from.id && l.succ === target.id)) links.push({ pred: from.id, succ: target.id, type: 'FS', lag: 0 });
    }
  }
  const dataDate = [day(programme.data_date), today].sort().pop();
  return {
    activities, links, dataDate, opening: day(programme.opening_date), workDays: programme.work_days, holidays: g.holidays,
    rainDays: programme.rain_days || 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------- recalc

/**
 * Work the whole programme out again and store dates, float and the critical road. Returns what moved.
 * Date proposals: a linked task whose due date is later than its activity's late finish gets one proposal.
 */
async function recalc(programmeId, { actorId = null, reason = null } = {}) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const today = todayInAppZone();
  const input = engineInput(g, programme, today);
  const result = schedule(input);
  if (result.cycle) throw httpError(409, 'The links form a loop');
  const before = new Map(g.activities.map((a) => [a.id, a]));
  const ids = []; const es = []; const ef = []; const ls = []; const lf = []; const fl = []; const cr = [];
  let moved = 0;
  for (const a of g.activities) {
    const r = result.byId.get(a.id);
    ids.push(a.id);
    es.push(r ? r.early_start : day(a.early_start)); ef.push(r ? r.early_finish : day(a.early_finish));
    ls.push(r ? r.late_start : day(a.late_start)); lf.push(r ? r.late_finish : day(a.late_finish));
    fl.push(r ? r.total_float : a.total_float); cr.push(r ? r.is_critical : false);
    if (r && (r.early_finish !== day(a.early_finish) || r.early_start !== day(a.early_start))) moved++;
  }
  await db.query(
    `UPDATE programme_activities a SET early_start = v.es::date, early_finish = v.ef::date, late_start = v.ls::date,
        late_finish = v.lf::date, total_float = v.fl, is_critical = v.cr, computed_at = NOW()
       FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::boolean[]) AS v(id, es, ef, ls, lf, fl, cr)
      WHERE a.id = v.id`,
    [ids, es, ef, ls, lf, fl, cr]
  );
  const open = result.opening;
  await db.query('UPDATE programmes SET early_opening = $2, opening_float = $3, recalculated_at = NOW(), updated_at = NOW() WHERE id = $1',
    [programmeId, open.projected || open.early, open.float]);
  await logEvent(programmeId, 'recalculated', null, { moved, early_opening: open.projected || open.early, float: open.float, reason }, actorId);
  const proposals = await syncProposals(programmeId);
  return { moved, opening: { early: open.projected || open.early, float: open.float }, proposals, before: before.size };
}

/**
 * Proposals for the due date of a linked task (the date is never written here; a person applies or dismisses it):
 *  - the due date is LATER than the step's latest finish: propose the latest finish;
 *  - the due date is EARLIER than the step can finish (it cannot be met): propose its early finish;
 *  - 'Work date ...' proposals (made by migration 117 for steps starting soon) stay until the due date is the early finish.
 * A task with no due date is never dismissed by a missing comparison (NULL compares as unknown, not as "fine"); a proposal
 * goes only when the step is done, the task is done, or the dates no longer disagree.
 */
async function syncProposals(programmeId) {
  await db.query(
    `UPDATE programme_date_proposals p SET status = 'dismissed', decided_at = NOW()
       FROM programme_activities a
      WHERE p.programme_id = $1 AND p.status = 'proposed' AND a.todo_id = p.todo_id AND a.programme_id = $1
        AND (a.status = 'done' OR a.late_finish IS NULL
             OR NOT EXISTS (SELECT 1 FROM todos t WHERE t.id = p.todo_id AND NOT t.is_done
                              AND (t.due_date IS NULL OR t.due_date > a.late_finish OR t.due_date < a.early_finish
                                   OR (p.reason LIKE 'Work date%' AND t.due_date <> a.early_finish))))`, // a work-date proposal stays until the due date is the early finish
    [programmeId]
  );
  const made = await db.query(
    `INSERT INTO programme_date_proposals (programme_id, todo_id, from_date, to_date, reason)
     SELECT a.programme_id, t.id, t.due_date,
            CASE WHEN t.due_date > a.late_finish THEN a.late_finish ELSE a.early_finish END,
            CASE WHEN t.due_date > a.late_finish THEN 'Later than its latest finish in the network' ELSE 'Due date is earlier than the plan can finish' END
       FROM programme_activities a JOIN todos t ON t.id = a.todo_id
      WHERE a.programme_id = $1 AND a.status <> 'done' AND NOT t.is_done AND a.late_finish IS NOT NULL AND a.early_finish IS NOT NULL
        AND t.due_date IS NOT NULL AND (t.due_date > a.late_finish OR t.due_date < a.early_finish)
        AND NOT EXISTS (SELECT 1 FROM programme_date_proposals p WHERE p.todo_id = t.id AND p.status = 'proposed')
     RETURNING id`, [programmeId]
  );
  return made.rowCount;
}

/** After any change: recalculate once, shortly (a burst of ticks costs one run). */
function scheduleRecalc(programmeId, opts = {}) {
  if (timers.has(programmeId)) clearTimeout(timers.get(programmeId).t);
  const prev = timers.get(programmeId);
  const entry = { t: null, opts: { ...(prev?.opts || {}), ...opts } };
  entry.t = setTimeout(async () => {
    timers.delete(programmeId);
    try {
      const out = await recalc(programmeId, entry.opts);
      await announce(programmeId, 'recalculated', out);
    } catch (err) { console.error('[programme] recalc failed:', err.message); }
  }, RECALC_DELAY_MS);
  if (entry.t.unref) entry.t.unref();
  timers.set(programmeId, entry);
}

async function announce(programmeId, kind, payload = {}) {
  const p = await db.query('SELECT business_id FROM programmes WHERE id = $1', [programmeId]);
  if (!p.rows[0]) return;
  const people = await db.query(
    `SELECT user_id FROM user_businesses WHERE business_id = $1 UNION SELECT user_id FROM department_editors WHERE business_id = $1`, [p.rows[0].business_id]);
  emitToUsers(people.rows.map((r) => r.user_id), 'programme:changed', { programmeId, kind, ...payload });
}

async function logEvent(programmeId, kind, ref, payload, actorId) {
  await db.query('INSERT INTO programme_events (programme_id, kind, ref, payload, actor_id) VALUES ($1, $2, $3, $4, $5)',
    [programmeId, kind, ref, JSON.stringify(payload || {}), actorId || null]);
}

/** Make sure dates exist (the loaded ones are a start); the first read after loading recomputes. */
async function ensureFresh(programmeId) {
  const r = await db.query('SELECT 1 FROM programme_activities WHERE programme_id = $1 AND computed_at IS NULL LIMIT 1', [programmeId]);
  const stale = await db.query(`SELECT 1 FROM programmes WHERE id = $1 AND (recalculated_at IS NULL OR recalculated_at::date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date)`, [programmeId]);
  if (r.rowCount || stale.rowCount) await recalc(programmeId, { reason: 'first read of the day' });
}

// ---------------------------------------------------------------------------------------------------------------- views

const slim = (a, codes) => ({
  id: a.id, key: a.key, no: a.no, code: a.todo_id ? codes.get(a.todo_id) || null : null, name: a.name, kind: a.kind, status: a.status,
  department_id: a.department_id, department: a.department_name, block: a.block_key, floor: a.floor_code, area: a.area,
  duration_days: a.duration_days, remaining_days: a.remaining_days, is_estimate: a.is_estimate,
  early_start: day(a.early_start), early_finish: day(a.early_finish), late_start: day(a.late_start), late_finish: day(a.late_finish),
  total_float: a.total_float, is_critical: a.is_critical, feeds_opening: a.feeds_opening, todo_id: a.todo_id, condition_key: a.condition_key,
  actual_start: day(a.actual_start), actual_finish: day(a.actual_finish), snet: day(a.snet), note: a.note, percent_complete: a.percent_complete,
});

async function codesOf(businessId) { return taskCodes.codesFor(businessId); }

async function baselineMap(programmeId) {
  const b = (await db.query('SELECT id FROM programme_baselines WHERE programme_id = $1 ORDER BY taken_at DESC, id DESC LIMIT 1', [programmeId])).rows[0];
  if (!b) return new Map();
  const rows = (await db.query('SELECT activity_id, early_start, early_finish FROM programme_baseline_rows WHERE baseline_id = $1', [b.id])).rows;
  return new Map(rows.map((r) => [r.activity_id, { es: day(r.early_start), ef: day(r.early_finish) }]));
}

/** Working days between two dates (positive when b is later), by this programme's calendar. */
function calendarOf(programme, holidays) { return makeCalendar(programme.work_days, holidays); }

async function listActivities(programmeId, filters = {}) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const base = await baselineMap(programmeId);
  const cal = calendarOf(programme, g.holidays);
  const floors = new Map(g.floors.map((f) => [f.code, f]));
  const floor = filters.floor ? String(filters.floor) : null;
  let rows = g.activities.map((a) => {
    const s = slim(a, codes);
    const b = base.get(a.id);
    s.baseline_finish = b ? b.ef : null;
    s.slip_days = b && s.early_finish ? cal.between(toNum(b.ef), toNum(s.early_finish)) : 0;
    return s;
  });
  if (floor) rows = rows.filter((r) => r.floor === floor);
  if (filters.department) rows = rows.filter((r) => String(r.department_id) === String(filters.department) || r.department === filters.department);
  if (filters.status) rows = rows.filter((r) => r.status === filters.status);
  if (filters.critical) rows = rows.filter((r) => r.is_critical);
  if (filters.from) rows = rows.filter((r) => r.early_finish >= filters.from);
  if (filters.to) rows = rows.filter((r) => r.early_start <= filters.to);
  if (filters.block) rows = rows.filter((r) => r.block === filters.block);
  return { activities: rows, floors: [...floors.values()], departments: g.departments, blocks: g.blocks.map((b) => ({ id: b.id, key: b.key, name: b.name, department_id: b.department_id })) };
}

/**
 * What each predecessor still has to do before this one may start, the one that sets the early date first. A milestone
 * that is not a task of its own (the data date, "structure complete") is only a marker: what waits for it waits for what
 * is still open before it, so it never shows as a blocker itself.
 */
function blockingPreds(a, g, byId, seen = new Set()) {
  const out = [];
  for (const l of g.links.filter((x) => x.succ_id === a.id)) {
    const p = byId.get(l.pred_id);
    if (!p || seen.has(p.id)) continue;
    if (p.kind === 'milestone' && !p.todo_id) {
      if (p.status === 'done') continue;
      seen.add(p.id);
      for (const inner of blockingPreds(p, g, byId, seen)) out.push({ pred: inner.pred, link: l });
    } else if (l.type === 'FS' && p.status !== 'done') out.push({ pred: p, link: l });
    else if (l.type === 'SS' && p.status === 'open') out.push({ pred: p, link: l });
  }
  const uniq = new Map();
  for (const b of out) if (!uniq.has(b.pred.id)) uniq.set(b.pred.id, b);
  return [...uniq.values()].sort((x, y) => (day(y.pred.early_finish) || '').localeCompare(day(x.pred.early_finish) || ''));
}

async function whyBlocked(programmeId, activityId, { depth = 2 } = {}) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const a = byId.get(Number(activityId));
  if (!a) throw httpError(404, 'Activity not found');
  const node = (act, link, level) => ({
    ...slim(act, codes), link: link ? { type: link.type, lag_days: link.lag_days } : null,
    waits_for: level < depth ? blockingPreds(act, g, byId).map((b) => node(b.pred, b.link, level + 1)) : [],
  });
  const blockers = blockingPreds(a, g, byId).map((b, i) => ({ ...node(b.pred, b.link, 1), driving: i === 0 }));
  return { activity: slim(a, codes), ready: a.status === 'open' && !blockers.length, blockers };
}

async function unblocks(programmeId, activityId) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const a = byId.get(Number(activityId));
  if (!a) throw httpError(404, 'Activity not found');
  const out = new Map();
  for (const l of g.links) { if (!out.has(l.pred_id)) out.set(l.pred_id, []); out.get(l.pred_id).push(l); }
  const seen = new Set();
  const stack = [...(out.get(a.id) || []).map((l) => l.succ_id)];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const l of out.get(id) || []) stack.push(l.succ_id);
  }
  const downstream = [...seen].map((id) => byId.get(id)).filter(Boolean);
  const direct = (out.get(a.id) || []).map((l) => ({ ...slim(byId.get(l.succ_id), codes), link: { type: l.type, lag_days: l.lag_days } }));
  direct.sort((x, y) => Number(y.is_critical) - Number(x.is_critical) || (x.early_start || '').localeCompare(y.early_start || ''));
  return {
    activity: slim(a, codes), direct, downstream_count: downstream.filter((d) => d.status !== 'done').length,
    downstream_critical: downstream.filter((d) => d.is_critical && d.status !== 'done').length,
  };
}

/** The opening the people agreed on, less the rain allowance (working days): what a slip is measured against. */
function targetOpening(programme, holidays) {
  const cal = makeCalendar(programme.work_days, holidays);
  const open = toNum(day(programme.opening_date));
  return toStr(programme.rain_days ? cal.add(cal.onOrBefore(open), -Number(programme.rain_days)) : open);
}

/** Working days the early opening falls after the target (0 when it is on or before it). */
function slipPastTarget(cal, target, newEarly) {
  if (!target || !newEarly) return 0;
  return Math.max(0, cal.between(toNum(target), toNum(newEarly)));
}

/**
 * The new opening if some activities take longer (nothing is saved): the whole network is worked out again, so float
 * on other paths, in-progress steps and calendars all count.
 */
async function whatIf(programmeId, additions) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const input = engineInput(g, programme, todayInAppZone());
  const add = new Map(additions.map((x) => [x.id, x.days]));
  input.activities = input.activities.map((a) => (add.has(a.id) ? { ...a, duration: a.duration + add.get(a.id) } : a));
  const r = schedule(input);
  const cal = makeCalendar(programme.work_days, g.holidays);
  const base = day(programme.early_opening);
  const target = targetOpening(programme, g.holidays);
  return {
    early_opening: r.opening.early, float: r.opening.float, target_opening: target,
    moved_working_days: base ? cal.between(toNum(base), toNum(r.opening.early)) : null,
    slip_past_target: slipPastTarget(cal, target, r.opening.early),
  };
}

/**
 * What a delay costs. The network is worked out again with the delay added (`whatIf`); the slip is how many working days the
 * NEW early opening falls after the TARGET opening (the date promised, less the rain allowance), never after today's early
 * opening: a step with float can slip and the opening still holds. Rupees = slip x the programme's cost per day (an estimate).
 * Also the cannot-fix checks that this activity gates.
 */
async function delayCost(programmeId, activityId, days) {
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const a = g.activities.find((x) => x.id === Number(activityId));
  if (!a) throw httpError(404, 'Activity not found');
  const d = Math.max(0, Number(days) || 0);
  const w = await whatIf(programmeId, [{ id: a.id, days: d }]);
  const slip = w.slip_past_target;
  const perDay = programme.cost_per_day == null ? null : Number(programme.cost_per_day);
  const checks = (await db.query(
    `SELECT c.key, c.title, c.status, c.due_on, t.impact FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id
      WHERE c.gate_activity_id = $1 AND c.status = 'open' AND t.impact = 'cannot_fix' ORDER BY c.due_on NULLS LAST`, [a.id])).rows;
  return {
    activity: slim(a, codes), days: d, float_days: a.total_float == null ? null : a.total_float, opening_slip_days: slip,
    rupees: perDay == null ? null : Math.round(slip * perDay), cost_per_day: perDay, cost_note: programme.cost_per_day_note,
    is_estimate: true, formula: 'the plan is worked out again with the delay; slip = working days the new early opening falls after the target opening; cost = slip x cost per day',
    target_opening: w.target_opening, new_early_opening: w.early_opening, new_opening: w.early_opening, float_after: w.float,
    cannot_fix_checks: checks.map((c) => ({ key: c.key, title: c.title, due_on: day(c.due_on) })),
  };
}

// ---------------------------------------------------------------------------------------------------------------- road

async function road(programmeId, { today = todayInAppZone() } = {}) {
  await ensureFresh(programmeId);
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const base = await baselineMap(programmeId);
  const cal = calendarOf(programme, g.holidays);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const t = toNum(today);
  const plus = (n) => toStr(t + n);
  const open = g.activities.filter((a) => a.status !== 'done' && a.kind !== 'milestone' && (a.feeds_opening || a.condition_key == null));
  const ready = (a) => a.status === 'open' && !blockingPreds(a, g, byId).length;
  const start = open.filter((a) => a.status === 'open' && day(a.early_start) <= plus(6) && ready(a)).slice();
  const late = open.filter((a) => a.status === 'open' && day(a.late_start) && day(a.late_start) < today);
  const decide = open.filter((a) => ['decision', 'approval', 'order'].includes(a.kind) && day(a.late_start) && day(a.late_start) <= plus(14));
  const blocked = open.filter((a) => a.status === 'open' && day(a.early_start) <= plus(6) && !ready(a));
  const early = day(programme.early_opening);
  const openingDate = day(programme.opening_date);
  const sorted = (xs) => xs.sort((x, y) => (day(x.late_start) || '').localeCompare(day(y.late_start) || ''));
  const item = (a) => slim(a, codes);
  const [checksDue, conflicts, issues, proposals, delays] = await Promise.all([
    db.query(`SELECT c.key, c.title, c.due_on, c.start_by, c.status, t.impact FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id
               WHERE c.programme_id = $1 AND c.status = 'open' AND (c.start_by <= $2::date OR c.due_on <= $3::date) ORDER BY c.due_on NULLS LAST LIMIT 30`, [programmeId, plus(7), plus(14)]),
    db.query(`SELECT id, code, title, detail FROM programme_conflicts WHERE programme_id = $1 AND status = 'open' ORDER BY id`, [programmeId]),
    db.query(`SELECT id, code, title, status, close_by FROM programme_issues WHERE programme_id = $1 AND status <> 'closed' ORDER BY close_by NULLS LAST`, [programmeId]),
    db.query(`SELECT COUNT(*)::int AS n FROM programme_date_proposals WHERE programme_id = $1 AND status = 'proposed'`, [programmeId]),
    db.query(`SELECT COALESCE(SUM(days), 0)::int AS n FROM programme_delays WHERE programme_id = $1`, [programmeId]),
  ]);
  // Opening versus the baseline: the first baseline's opening milestone.
  const openAct = g.activities.find((a) => a.is_opening);
  const baseOpen = openAct ? base.get(openAct.id) : null;
  const vsBaseline = baseOpen && early ? cal.between(toNum(baseOpen.ef), toNum(early)) : 0;
  return {
    programme: {
      id: programme.id, name: programme.name, business_id: programme.business_id, opening_date: openingDate, data_date: day(programme.data_date),
      gate_mode: programme.gate_mode, cost_per_day: programme.cost_per_day == null ? null : Number(programme.cost_per_day),
      cost_per_day_note: programme.cost_per_day_note, rain_days: programme.rain_days, lookahead_days: programme.lookahead_days,
      site_start_date: day(programme.site_start_date), site_start_confirmed: programme.site_start_confirmed, work_days: programme.work_days,
    },
    days_to_opening: toNum(openingDate) - t,
    early_opening: early, float_working_days: programme.opening_float,
    status: programme.opening_float == null ? 'unknown' : programme.opening_float < 0 ? 'late' : programme.opening_float < 10 ? 'tight' : 'on_track',
    vs_baseline_working_days: vsBaseline,
    counts: { activities: g.activities.length, done: g.activities.filter((a) => a.status === 'done').length, critical: g.activities.filter((a) => a.is_critical).length },
    critical_road: g.activities.filter((a) => a.is_critical && a.status !== 'done' && a.kind !== 'milestone').sort((x, y) => (day(x.early_start) || '').localeCompare(day(y.early_start) || '')).slice(0, 40).map(item),
    start_this_week: sorted(start).map(item), late: sorted(late).map(item), decide_now: sorted(decide).map(item),
    blocked: blocked.map((a) => ({ ...item(a), waiting_on: blockingPreds(a, g, byId).slice(0, 3).map((b) => ({ ...slim(b.pred, codes) })) })),
    checks_due: checksDue.rows.map((c) => ({ ...c, due_on: day(c.due_on), start_by: day(c.start_by) })),
    conflicts: conflicts.rows, issues: issues.rows.map((i) => ({ ...i, close_by: day(i.close_by) })),
    date_proposals: proposals.rows[0].n, delay_days_logged: delays.rows[0].n,
    recalculated_at: programme.recalculated_at,
  };
}

// ---------------------------------------------------------------------------------------------------------------- start / done

async function lateReason(activity, finishDay, baseline) {
  const b = baseline.get(activity.id);
  if (!b || !b.ef || !finishDay) return 0;
  return Math.max(0, makeCalendar().between(toNum(b.ef), toNum(finishDay)));
}

async function openBlockers(g, a) {
  const byId = new Map(g.activities.map((x) => [x.id, x]));
  return blockingPreds(a, g, byId);
}

function gateCheck(programme, actorInfo, blockers, overrideReason) {
  if (!blockers.length) return null;
  if (overrideReason && String(overrideReason).trim()) {
    if (programme.gate_mode === 'block' && !actorInfo.admin) throw httpError(403, 'These steps must finish first. Only an administrator can go ahead.', { code: 'gate_blocked' });
    return String(overrideReason).trim();
  }
  if (programme.gate_mode === 'block' && !actorInfo.admin) throw httpError(403, 'These steps must finish first. Only an administrator can go ahead.', { code: 'gate_blocked', blocking: [] });
  throw httpError(409, 'These are still open', { code: 'gate_open' });
}

async function loadActivity(programmeId, activityId) {
  const a = (await db.query('SELECT * FROM programme_activities WHERE id = $1 AND programme_id = $2', [activityId, programmeId])).rows[0];
  if (!a) throw httpError(404, 'Activity not found');
  return a;
}

async function start(actor, programmeId, activityId, { date, overrideReason } = {}) {
  const info = await forActor(actor, programmeId);
  const a = await loadActivity(programmeId, activityId);
  if (a.status !== 'open') throw httpError(400, 'It has already started');
  const g = await graph(programmeId);
  const blockers = await openBlockers(g, a);
  let reason;
  try { reason = gateCheck(info.programme, info, blockers, overrideReason); } catch (err) {
    if (err.code === 'gate_open' || err.code === 'gate_blocked') err.blocking = await describeBlockers(info.programme, blockers); throw err;
  }
  const when = date || todayInAppZone();
  await db.query(`UPDATE programme_activities SET status = 'in_progress', actual_start = $2, remaining_days = duration_days, updated_at = NOW() WHERE id = $1`, [a.id, when]);
  if (a.todo_id) {
    const { setStatus } = require('./todoTimeline');
    await db.query('UPDATE todos SET started_at = COALESCE(started_at, NOW()) WHERE id = $1', [a.todo_id]);
    await setStatus(a.todo_id, 'in_progress');
  }
  await logEvent(programmeId, 'activity_started', a.id, { date: when }, actor.id);
  if (reason) await logEvent(programmeId, 'gate_override', a.id, { reason, open: blockers.map((b) => b.pred.key) }, actor.id);
  scheduleRecalc(programmeId, { actorId: actor.id, reason: `started ${a.key}` });
  return { ok: true };
}

async function describeBlockers(programme, blockers) {
  const codes = await codesOf(programme.business_id);
  return blockers.map((b) => ({ id: b.pred.id, code: b.pred.todo_id ? codes.get(b.pred.todo_id) || null : null, name: b.pred.name, status: b.pred.status, early_finish: day(b.pred.early_finish) }));
}

/**
 * Finish an activity. Open predecessors: warn (409 with the list) unless a reason is sent; block mode refuses non-administrators.
 * Later than its baseline: a delay reason is asked for (409 delay_reason). Work with a task asks for a site photo unless skipped.
 */
async function done(actor, programmeId, activityId, { date, overrideReason, delay, skipPhotoReason, viaTodo = false } = {}) {
  const info = await forActor(actor, programmeId);
  const a = await loadActivity(programmeId, activityId);
  if (a.status === 'done') return { ok: true, already: true };
  const g = await graph(programmeId);
  const blockers = await openBlockers(g, a);
  let reason;
  try { reason = gateCheck(info.programme, info, blockers, overrideReason); } catch (err) {
    if (err.code === 'gate_open' || err.code === 'gate_blocked') err.blocking = await describeBlockers(info.programme, blockers); throw err;
  }
  const when = date || todayInAppZone();
  if (!viaTodo) {
    if (a.kind === 'work' && a.todo_id && !skipPhotoReason) {
      const n = (await db.query('SELECT COUNT(*)::int AS n FROM todo_attachments WHERE todo_id = $1 AND COALESCE(draft, FALSE) = FALSE', [a.todo_id])).rows[0].n;
      if (!n) throw httpError(409, 'Add at least one site photo, or say why not', { code: 'photo_needed' });
    }
    const baseline = await baselineMap(programmeId);
    const late = await lateReason(a, when, baseline);
    if (late > 0 && !delay?.reason) throw httpError(409, `This finishes ${late} working days after the baseline. What caused it?`, { code: 'delay_reason', days: late });
    if (late > 0 && delay?.reason) await logDelay(programmeId, a.id, late, delay, actor.id);
  }
  await db.query(
    `UPDATE programme_activities SET status = 'done', actual_finish = $2, actual_start = COALESCE(actual_start, $2), remaining_days = 0, percent_complete = 100, updated_at = NOW() WHERE id = $1`,
    [a.id, when]
  );
  await logEvent(programmeId, 'activity_done', a.id, { date: when, via: viaTodo ? 'task' : 'programme', skip_photo_reason: skipPhotoReason ? String(skipPhotoReason).slice(0, 500) : null }, actor.id);
  if (reason) await logEvent(programmeId, 'gate_override', a.id, { reason, open: blockers.map((b) => b.pred.key) }, actor.id);
  if (!viaTodo && a.todo_id) await completeTodo(a.todo_id, actor);
  await afterDone(info.programme, a, actor);
  return { ok: true };
}

/**
 * The gate for ticking a task that is a step of the road to opening, from anywhere (a row tick, the Kanban, the task window).
 * Open predecessors: 409 { code: 'gate_open', blocking: [...] } unless the request carries a reason; block mode refuses
 * non-administrators. A reason is kept as a gate_override event. Tasks that are not steps, and steps already done, pass.
 */
async function gateForTodo(todoId, actor, overrideReason) {
  const a = (await db.query('SELECT * FROM programme_activities WHERE todo_id = $1', [todoId])).rows[0];
  if (!a || a.status === 'done' || a.kind === 'milestone') return null;
  const programme = await programmeRow(a.programme_id);
  const editor = !!actor.editorOf?.has(Number(programme.business_id));
  const info = { admin: isLeader(actor) || editor || !!actor.can?.('manage_businesses') };
  const g = await graph(a.programme_id);
  const blockers = await openBlockers(g, a);
  let reason;
  try { reason = gateCheck(programme, info, blockers, overrideReason); } catch (err) {
    if (err.code === 'gate_open' || err.code === 'gate_blocked') err.blocking = await describeBlockers(programme, blockers);
    throw err;
  }
  if (reason) await logEvent(a.programme_id, 'gate_override', a.id, { reason, open: blockers.map((b) => b.pred.key), via: 'task' }, actor.id);
  return reason || null;
}

async function logDelay(programmeId, activityId, days, delay, actorId) {
  await db.query('INSERT INTO programme_delays (programme_id, activity_id, days, reason, note, logged_by) VALUES ($1, $2, $3, $4, $5, $6)',
    [programmeId, activityId, days, delay.reason, delay.note || null, actorId]);
}

/** Complete the linked task through the normal write path (the task's own completion hook then finds the activity done). */
async function completeTodo(todoId, actor) {
  const { getTodoFor } = require('./todoQueries');
  const { finishTodo } = require('./todoWrites');
  const t = await getTodoFor(todoId, actor.id, actor);
  if (t && !t.is_done) await finishTodo(t, actor, { skipGate: true });
}

/** What just became ready, who hears about it, and the new dates. */
async function afterDone(programme, a, actor) {
  const before = await readyIds(programme.id);
  try { await require('./programmeExtras').paymentsDue(programme.id, a.id, actor.id); } catch (err) { console.error('[programme] payments:', err.message); }
  await recalc(programme.id, { actorId: actor.id, reason: `done ${a.key}` });
  const after = await readyIds(programme.id);
  const fresh = after.filter((r) => !before.includes(r.id) && r.todo_id !== a.todo_id);
  const codes = await codesOf(programme.business_id);
  const editors = await editorIds(programme.business_id);
  const names = [];
  for (const r of fresh.filter((x) => x.kind !== 'milestone')) {
    const code = r.todo_id ? codes.get(r.todo_id) : null;
    names.push(`${code ? code + ' ' : ''}${r.name}`);
    await db.query('UPDATE programme_activities SET ready_notified_at = NOW() WHERE id = $1 AND ready_notified_at IS NULL', [r.id]);
  }
  if (names.length) {
    await notify(editors, { type: 'programme_ready', title: names.length === 1 ? `Ready: ${names[0]}` : `Ready: ${names.length} steps can start`, body: names.slice(0, 5).join('\n'),
      data: { screen: 'Departments', businessId: programme.business_id, view: 'road', activityKey: fresh[0]?.key } }, { exclude: [actor.id] });
  }
  await announce(programme.id, 'done', { activityId: a.id, unblocked: names });
  return names;
}

async function readyIds(programmeId) {
  const g = await graph(programmeId);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  return g.activities.filter((a) => a.status === 'open' && !blockingPreds(a, g, byId).length).map((a) => ({ id: a.id, key: a.key, name: a.name, kind: a.kind, todo_id: a.todo_id }));
}

async function reopen(actor, programmeId, activityId) {
  await forActor(actor, programmeId);
  const a = await loadActivity(programmeId, activityId);
  if (a.status === 'open') return { ok: true };
  await db.query(`UPDATE programme_activities SET status = 'open', actual_finish = NULL, actual_start = NULL, percent_complete = NULL, remaining_days = NULL, updated_at = NOW() WHERE id = $1`, [a.id]);
  if (a.todo_id) {
    const { getTodoFor } = require('./todoQueries');
    const { reopenTodo } = require('./todoWrites');
    const t = await getTodoFor(a.todo_id, actor.id, actor);
    if (t && t.is_done) await reopenTodo(t, actor);
  }
  await logEvent(programmeId, 'activity_done', a.id, { reopened: true }, actor.id);
  scheduleRecalc(programmeId, { actorId: actor.id, reason: `reopened ${a.key}` });
  return { ok: true };
}

/** A linked task was ticked (or unticked) somewhere else: the activity follows. Never throws, never loops. */
async function onTodoDone(todoId, actor) {
  try {
    const a = (await db.query('SELECT * FROM programme_activities WHERE todo_id = $1', [todoId])).rows[0];
    if (!a || a.status === 'done') return;
    const programme = await programmeRow(a.programme_id);
    const when = todayInAppZone();
    await db.query(`UPDATE programme_activities SET status = 'done', actual_finish = $2, actual_start = COALESCE(actual_start, $2), remaining_days = 0, percent_complete = 100, updated_at = NOW() WHERE id = $1`, [a.id, when]);
    await logEvent(a.programme_id, 'activity_done', a.id, { date: when, via: 'task' }, actor?.id);
    await afterDone(programme, a, actor || { id: null });
  } catch (err) { console.error('[programme] task done sync failed:', err.message); }
}

async function onTodoReopened(todoId, actor) {
  try {
    const a = (await db.query('SELECT * FROM programme_activities WHERE todo_id = $1', [todoId])).rows[0];
    if (!a || a.status !== 'done') return;
    await db.query(`UPDATE programme_activities SET status = 'open', actual_finish = NULL, actual_start = NULL, percent_complete = NULL, remaining_days = NULL, updated_at = NOW() WHERE id = $1`, [a.id]);
    await logEvent(a.programme_id, 'activity_done', a.id, { reopened: true, via: 'task' }, actor?.id);
    scheduleRecalc(a.programme_id, { actorId: actor?.id, reason: `reopened ${a.key}` });
  } catch (err) { console.error('[programme] task reopen sync failed:', err.message); }
}

// ---------------------------------------------------------------------------------------------------------------- edits

async function patchActivity(actor, programmeId, activityId, body) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can change this');
  const a = await loadActivity(programmeId, activityId);
  const set = []; const vals = [a.id];
  const add = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };
  const events = [];
  if (body.duration_days != null || body.duration != null) {
    const d = Math.max(0, Math.min(2000, parseInt(body.duration_days ?? body.duration, 10)));
    if (!Number.isFinite(d)) throw httpError(400, 'Duration must be a number of working days');
    add('duration_days', d); add('is_estimate', true);
    if (d !== a.duration_days) events.push(['duration_changed', { from: a.duration_days, to: d }]);
  }
  if (body.remaining_days !== undefined) add('remaining_days', body.remaining_days == null ? null : Math.max(0, parseInt(body.remaining_days, 10)));
  if (body.percent_complete !== undefined) add('percent_complete', body.percent_complete == null ? null : Math.max(0, Math.min(100, parseInt(body.percent_complete, 10))));
  if (body.snet !== undefined) add('snet', body.snet || null);
  if (body.note !== undefined) add('note', String(body.note || '').slice(0, 2000) || null);
  // Fixing a wrong step: its name, kind, floor, and the department and work category it belongs to (its task follows).
  const afterSave = [];
  if (body.name !== undefined) {
    const nm = String(body.name || '').trim().slice(0, 300);
    if (!nm) throw httpError(400, 'A step needs a name');
    if (nm !== a.name) { add('name', nm); events.push(['activity_renamed', { from: a.name, to: nm }]); if (a.todo_id) afterSave.push(() => db.query('UPDATE todos SET title = $2, updated_at = NOW() WHERE id = $1', [a.todo_id, nm.slice(0, 500)])); }
  }
  if (body.kind !== undefined && body.kind !== a.kind) {
    if (a.kind === 'milestone' || body.kind === 'milestone' || !NEW_KINDS.includes(body.kind)) throw httpError(400, a.kind === 'milestone' ? 'A milestone stays a milestone' : 'Kind must be work, decision, approval, order, delivery or gate');
    add('kind', body.kind); events.push(['activity_kind_changed', { from: a.kind, to: body.kind }]);
  }
  if (body.floor_code !== undefined) {
    const fl = body.floor_code ? (await db.query('SELECT id FROM programme_floors WHERE programme_id = $1 AND code = $2', [programmeId, String(body.floor_code)])).rows[0] : null;
    if (body.floor_code && !fl) throw httpError(400, 'That floor is not in this plan');
    add('floor_id', fl ? fl.id : null);
  }
  if (body.department_id !== undefined || body.category_todo_id !== undefined) {
    const deptId = parseInt(body.department_id ?? a.department_id, 10) || 0;
    const dept = (await db.query('SELECT id FROM departments WHERE id = $1 AND business_id = $2 AND archived_at IS NULL', [deptId, info.programme.business_id])).rows[0];
    if (!dept) throw httpError(400, 'Pick one of the departments of this business');
    if (dept.id !== a.department_id) { add('department_id', dept.id); events.push(['activity_department_changed', { from: a.department_id, to: dept.id }]); }
    if (body.category_todo_id !== undefined && a.todo_id) {
      const cat = (await db.query(
        `SELECT t.id FROM todos t JOIN task_classifications c ON c.todo_id = t.id WHERE t.id = $1 AND c.department_id = $2 AND t.parent_id IS NULL AND t.business_id = $3`,
        [parseInt(body.category_todo_id, 10) || 0, dept.id, info.programme.business_id])).rows[0];
      if (!cat) throw httpError(400, 'Pick a work category of that department');
      afterSave.push(async () => {
        await db.query('UPDATE todos SET parent_id = $2, updated_at = NOW() WHERE id = $1 AND parent_id IS DISTINCT FROM $2', [a.todo_id, cat.id]);
        await db.query('DELETE FROM department_positions WHERE todo_id = $1', [a.todo_id]); // it goes to the end of its new category
        taskCodes.clear(info.programme.business_id);
      });
    }
  }
  if (!set.length && !afterSave.length) return { ok: true };
  // Moving dates (a longer duration, a later earliest start): when it now finishes later than the baseline, say why.
  let lateDays = 0;
  if (body.duration_days != null || body.duration != null || body.snet !== undefined) {
    const programme = info.programme;
    const g = await graph(programmeId);
    const input = engineInput(g, programme, todayInAppZone());
    const mine = input.activities.find((x) => x.id === a.id);
    if (body.duration_days != null || body.duration != null) mine.duration = Math.max(0, Math.min(2000, parseInt(body.duration_days ?? body.duration, 10)));
    if (body.snet !== undefined) mine.snet = body.snet || null;
    const sim = schedule(input);
    const base = (await baselineMap(programmeId)).get(a.id);
    const ef = sim.byId?.get(a.id)?.early_finish;
    if (base && base.ef && ef) lateDays = Math.max(0, makeCalendar(programme.work_days, g.holidays).between(toNum(base.ef), toNum(ef)));
    if (lateDays > 0 && !body.delay?.reason) throw httpError(409, `This finishes ${lateDays} working days after the baseline. What caused it?`, { code: 'delay_reason', days: lateDays });
  }
  if (set.length) await db.query(`UPDATE programme_activities SET ${set.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
  for (const fn of afterSave) await fn();
  if (afterSave.length) taskCodes.clear(info.programme.business_id);
  for (const [kind, payload] of events) await logEvent(programmeId, kind, a.id, { ...payload, delay: body.delay || null }, actor.id);
  if (body.delay?.reason && lateDays > 0) await logDelay(programmeId, a.id, lateDays, body.delay, actor.id);
  scheduleRecalc(programmeId, { actorId: actor.id, reason: `edited ${a.key}` });
  return { ok: true };
}

async function addLink(actor, programmeId, { pred_id, succ_id, type = 'FS', lag_days = 0, note = null }) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can change the links');
  if (!['FS', 'SS', 'FF'].includes(type)) throw httpError(400, 'Type must be FS, SS or FF');
  const pair = (await db.query('SELECT id FROM programme_activities WHERE programme_id = $1 AND id = ANY($2::int[])', [programmeId, [pred_id, succ_id]])).rows;
  if (pair.length !== (pred_id === succ_id ? 1 : 2)) throw httpError(404, 'Activity not found');
  const links = (await db.query('SELECT pred_id AS pred, succ_id AS succ FROM programme_links WHERE programme_id = $1', [programmeId])).rows;
  if (wouldCycle(links, Number(pred_id), Number(succ_id))) throw httpError(409, 'That link would make a loop', { code: 'cycle' });
  const r = await db.query(
    `INSERT INTO programme_links (programme_id, pred_id, succ_id, type, lag_days, note) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (pred_id, succ_id, type) DO UPDATE SET lag_days = EXCLUDED.lag_days RETURNING id`, [programmeId, pred_id, succ_id, type, parseInt(lag_days, 10) || 0, note]);
  await logEvent(programmeId, 'link_added', r.rows[0].id, { pred_id, succ_id, type, lag_days }, actor.id);
  scheduleRecalc(programmeId, { actorId: actor.id, reason: 'link added' });
  return { id: r.rows[0].id };
}

async function removeLink(actor, programmeId, { pred_id, succ_id, type = 'FS' }) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can change the links');
  const r = await db.query('DELETE FROM programme_links WHERE programme_id = $1 AND pred_id = $2 AND succ_id = $3 AND type = $4 RETURNING id', [programmeId, pred_id, succ_id, type]);
  if (r.rowCount) { await logEvent(programmeId, 'link_removed', r.rows[0].id, { pred_id, succ_id, type }, actor.id); scheduleRecalc(programmeId, { actorId: actor.id, reason: 'link removed' }); }
  return { removed: r.rowCount };
}

/**
 * Take a step out of the plan (a wrong or duplicate one). Its task goes to the recycle bin (restorable). With `reconnect`
 * (the default) every step before it is linked to every step after it, so the chain stays whole and nothing is cut loose.
 * Not for a milestone, the opening, or a step that is already done (reopen it first if it was a mistake).
 */
async function removeActivity(actor, programmeId, activityId, { reconnect = true } = {}) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can remove a step');
  const a = await loadActivity(programmeId, activityId);
  if (a.is_opening || a.kind === 'milestone') throw httpError(400, 'A milestone cannot be removed');
  if (a.status === 'done') throw httpError(409, 'It is already done. Reopen it first if it was a mistake', { code: 'already_done' });
  const into = (await db.query('SELECT pred_id FROM programme_links WHERE succ_id = $1', [a.id])).rows.map((r) => r.pred_id);
  const out = (await db.query('SELECT succ_id FROM programme_links WHERE pred_id = $1', [a.id])).rows.map((r) => r.succ_id);
  const client = await db.pool.connect();
  let joined = 0;
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM programme_links WHERE pred_id = $1 OR succ_id = $1', [a.id]);
    if (reconnect) {
      for (const p of into) for (const s of out) {
        if (p === s) continue;
        const r = await client.query(`INSERT INTO programme_links (programme_id, pred_id, succ_id, type, lag_days) VALUES ($1, $2, $3, 'FS', 0) ON CONFLICT DO NOTHING`, [programmeId, p, s]);
        joined += r.rowCount;
      }
    }
    await client.query('DELETE FROM programme_activities WHERE id = $1', [a.id]);
    if (a.todo_id) await client.query('DELETE FROM todos WHERE id = $1', [a.todo_id]); // the normal delete: kept in the recycle bin
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
  taskCodes.clear(info.programme.business_id);
  await logEvent(programmeId, 'activity_removed', null, { key: a.key, name: a.name, todo_id: a.todo_id, reconnected: joined, before: into.length, after: out.length }, actor.id);
  const res = await recalc(programmeId, { actorId: actor.id, reason: `removed ${a.name}` });
  await announce(programmeId, 'activity_removed', { activityId: a.id });
  return { ok: true, reconnected: joined, opening: res.opening };
}

const NEW_KINDS = ['work', 'decision', 'approval', 'order', 'delivery', 'gate'];

/**
 * Add a step the plan missed: the step in the network AND its task (under a work category of the department) together,
 * with what it waits for and what waits for it, then the whole network is worked out again. Leadership and department
 * editors only. A step with nothing after it cannot move the opening (the answer says so), so link it to what needs it.
 * body: { name, department_id, category_todo_id, kind?, duration_days?, floor_code?, note?, waits_for?: [activityId], unblocks?: [activityId] }
 */
async function addActivity(actor, programmeId, body = {}) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can add a step to the plan');
  const programme = info.programme;
  const name = String(body.name || '').trim().slice(0, 300);
  if (!name) throw httpError(400, 'Give the step a name');
  const dept = (await db.query('SELECT id FROM departments WHERE id = $1 AND business_id = $2 AND archived_at IS NULL', [parseInt(body.department_id, 10) || 0, programme.business_id])).rows[0];
  if (!dept) throw httpError(400, 'Pick one of the departments of this business');
  const cat = (await db.query(
    `SELECT t.id, t.board_id FROM todos t JOIN task_classifications c ON c.todo_id = t.id
      WHERE t.id = $1 AND c.department_id = $2 AND t.parent_id IS NULL AND t.business_id = $3`, [parseInt(body.category_todo_id, 10) || 0, dept.id, programme.business_id])).rows[0];
  if (!cat) throw httpError(400, 'Pick a work category of that department');
  const kind = body.kind || 'work';
  if (!NEW_KINDS.includes(kind)) throw httpError(400, 'Kind must be work, decision, approval, order, delivery or gate');
  const duration = Math.max(0, Math.min(2000, body.duration_days == null || body.duration_days === '' ? 1 : parseInt(body.duration_days, 10)));
  if (!Number.isFinite(duration)) throw httpError(400, 'Duration must be a number of working days');
  const floor = body.floor_code ? (await db.query('SELECT id FROM programme_floors WHERE programme_id = $1 AND code = $2', [programmeId, String(body.floor_code)])).rows[0] : null;
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 30);
  const preds = ids(body.waits_for); const succs = ids(body.unblocks);
  const known = new Set((await db.query('SELECT id FROM programme_activities WHERE programme_id = $1 AND id = ANY($2::int[])', [programmeId, [...preds, ...succs]])).rows.map((r) => r.id));
  if ([...preds, ...succs].some((x) => !known.has(x))) throw httpError(404, 'A step you picked is not in this plan');
  const links = (await db.query('SELECT pred_id AS pred, succ_id AS succ FROM programme_links WHERE programme_id = $1', [programmeId])).rows;
  for (const p of preds) for (const s of succs) if (p === s || wouldCycle(links, p, s)) throw httpError(409, 'Those links would make a loop', { code: 'cycle' });

  const client = await db.pool.connect();
  let activityId; let todoId;
  try {
    await client.query('BEGIN');
    const n = (await client.query(`SELECT COALESCE(MAX(SUBSTRING(key FROM 5)::int), 0) + 1 AS n FROM programme_activities WHERE programme_id = $1 AND key ~ '^NEW\\.[0-9]+$'`, [programmeId])).rows[0].n;
    todoId = (await client.query(
      `INSERT INTO todos (created_by, title, notes, parent_id, business_id, board_id, labels, status, priority, is_done, review_state, item_type)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY['Hospital'], 'todo', 3, FALSE, 'accepted', 'task') RETURNING id`,
      [actor.id, name.slice(0, 500), String(body.note || '').slice(0, 2000), cat.id, programme.business_id, cat.board_id])).rows[0].id;
    activityId = (await client.query(
      `INSERT INTO programme_activities (programme_id, key, no, name, department_id, floor_id, kind, duration_days, status, todo_id, note, is_estimate, feeds_opening)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', $9, $10, TRUE, TRUE) RETURNING id`,
      [programmeId, `NEW.${n}`, `N${String(n).padStart(4, '0')}`, name, dept.id, floor ? floor.id : null, kind, duration, todoId, String(body.note || '').slice(0, 2000) || null])).rows[0].id;
    for (const p of preds) await client.query(`INSERT INTO programme_links (programme_id, pred_id, succ_id, type, lag_days) VALUES ($1, $2, $3, 'FS', 0) ON CONFLICT DO NOTHING`, [programmeId, p, activityId]);
    for (const s of succs) await client.query(`INSERT INTO programme_links (programme_id, pred_id, succ_id, type, lag_days) VALUES ($1, $2, $3, 'FS', 0) ON CONFLICT DO NOTHING`, [programmeId, activityId, s]);
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }

  taskCodes.clear(programme.business_id);
  await logEvent(programmeId, 'activity_added', activityId, { name, kind, duration, waits_for: preds, unblocks: succs }, actor.id);
  const out = await recalc(programmeId, { actorId: actor.id, reason: `added ${name}` });
  const a = (await db.query('SELECT * FROM programme_activities WHERE id = $1', [activityId])).rows[0];
  // Its due date is its work date (the early finish), like the other steps; the latest allowed date stays on the activity (can_slip_to).
  if (a.early_finish) await db.query('UPDATE todos SET due_date = $2 WHERE id = $1', [todoId, a.early_finish]);
  await announce(programmeId, 'activity_added', { activityId });
  const codes = await codesOf(programme.business_id);
  return {
    id: activityId, key: a.key, todo_id: todoId, code: codes.get(todoId) || null, early_start: day(a.early_start), early_finish: day(a.early_finish),
    late_finish: day(a.late_finish), total_float: a.total_float, is_critical: a.is_critical,
    opening: out.opening, moves_the_opening: succs.length > 0,
    note: succs.length ? null : 'Nothing waits for this step yet, so it cannot move the opening. Link what needs it to finish first.',
  };
}

const SETTINGS = {
  opening_date: (v) => v, data_date: (v) => v, site_start_date: (v) => v || null, site_start_confirmed: Boolean,
  gate_mode: (v) => { if (!['warn', 'block'].includes(v)) throw httpError(400, 'Gate mode is warn or block'); return v; },
  cost_per_day: (v) => (v == null || v === '' ? null : Math.max(0, Number(v))), cost_per_day_note: (v) => String(v || '').slice(0, 1000) || null,
  work_days: (v) => { const a = [...new Set((v || []).map(Number).filter((n) => n >= 0 && n <= 6))]; if (!a.length) throw httpError(400, 'Pick at least one working day'); return a; },
  lookahead_days: (v) => Math.max(1, Math.min(180, parseInt(v, 10))), rain_days: (v) => Math.max(0, Math.min(120, parseInt(v, 10) || 0)),
};

async function updateSettings(actor, programmeId, body) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can change the settings');
  const set = []; const vals = [programmeId]; const changed = {};
  for (const [k, fn] of Object.entries(SETTINGS)) {
    if (body[k] === undefined) continue;
    const v = fn(body[k]);
    vals.push(v); set.push(`${k} = $${vals.length}`); changed[k] = v;
  }
  if (set.length) {
    await db.query(`UPDATE programmes SET ${set.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
    await logEvent(programmeId, 'setting_changed', null, changed, actor.id);
  }
  if (Array.isArray(body.conditions)) {
    for (const c of body.conditions) {
      await db.query('UPDATE programme_conditions SET is_on = $3 WHERE programme_id = $1 AND key = $2', [programmeId, c.key, !!c.is_on]);
      await logEvent(programmeId, 'setting_changed', null, { condition: c.key, is_on: !!c.is_on }, actor.id);
    }
  }
  const out = await recalc(programmeId, { actorId: actor.id, reason: 'settings changed' });
  await announce(programmeId, 'settings', out);
  return out;
}

async function takeBaseline(actor, programmeId, name) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can take a baseline');
  const label = String(name || '').trim() || `Baseline ${new Date().toISOString().slice(0, 10)}`;
  const b = await db.query('INSERT INTO programme_baselines (programme_id, name, taken_by) VALUES ($1, $2, $3) ON CONFLICT (programme_id, name) DO UPDATE SET taken_at = NOW(), taken_by = $3 RETURNING id', [programmeId, label, actor.id]);
  await db.query('DELETE FROM programme_baseline_rows WHERE baseline_id = $1', [b.rows[0].id]);
  await db.query('INSERT INTO programme_baseline_rows (baseline_id, activity_id, early_start, early_finish) SELECT $1, id, early_start, early_finish FROM programme_activities WHERE programme_id = $2', [b.rows[0].id, programmeId]);
  await logEvent(programmeId, 'setting_changed', b.rows[0].id, { baseline: label }, actor.id);
  return { id: b.rows[0].id, name: label };
}

// ---------------------------------------------------------------------------------------------------------------- text lookups (assistants)

const FLOOR_WORDS = [
  [/\b(cellar|basement)\b/, 'CEL'], [/\b(ground|gf|g\.f)\b/, 'GF'], [/\b(1st|first|f1)\b/, 'F1'], [/\b(2nd|second|f2)\b/, 'F2'],
  [/\b(3rd|third|f3)\b/, 'F3'], [/\b(4th|fourth|f4)\b/, 'F4'], [/\broof\b/, 'ROOF'],
];

/** Find activities from words: a code (C12.16), a key (H193), a floor and a topic ("2nd floor slab"), or "opening". */
async function resolveTarget(programmeId, text, { limit = 5 } = {}) {
  const programme = await programmeRow(programmeId);
  const q = String(text || '').trim();
  if (!q) return [];
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const byCode = new Map([...codes].map(([id, c]) => [c.toUpperCase(), id]));
  const out = [];
  const code = q.match(/\b[A-Za-z]\d{1,3}\.\d{1,3}(\.\d+)?\b/);
  if (code && byCode.has(code[0].toUpperCase())) {
    const a = g.activities.find((x) => x.todo_id === byCode.get(code[0].toUpperCase()));
    if (a) return [a];
  }
  const key = q.match(/\bH\d{3}\b/i);
  if (key) { const a = g.activities.find((x) => x.key.toUpperCase() === key[0].toUpperCase()); if (a) return [a]; }
  if (/\b(opening|open the hospital|soft opening)\b/i.test(q)) { const a = g.activities.find((x) => x.is_opening); if (a) return [a]; }
  const lower = q.toLowerCase();
  const floor = FLOOR_WORDS.find(([re]) => re.test(lower))?.[1];
  const stop = new Set(['the', 'a', 'an', 'of', 'for', 'floor', 'level', 'what', 'is', 'why', 'cant', "can't", 'we', 'start', 'blocking', 'to', 'and', 'in', 'on', 'my']);
  const words = lower.replace(/[^a-z0-9. ]/g, ' ').split(/\s+/).filter((w) => w && !stop.has(w) && !/^(1st|2nd|3rd|4th|first|second|third|fourth|ground|cellar|basement|roof|gf|f\d)$/.test(w));
  // Plain names people use for the equipment packages: a CT or MRI is bought as "Radiology and imaging".
  const SYN = { ct: ['radiology', 'imaging'], mri: ['radiology', 'imaging'], xray: ['radiology', 'imaging'], 'x-ray': ['radiology', 'imaging'], cath: ['radiology', 'imaging'], scanner: ['radiology', 'imaging'] };
  for (const w of [...words]) for (const x of SYN[w] || []) if (!words.includes(x)) words.push(x);
  const scored = g.activities.filter((a) => a.kind !== 'milestone' || /structure|building|licen/i.test(q)).map((a) => {
    const hay = `${a.name} ${a.area || ''} ${a.block_name || ''}`.toLowerCase();
    let s = 0;
    // Short words (CT, MRI, OT) must be whole words; longer ones match from the start of a word ("lift" finds "lifts").
    for (const w of words) {
      const re = new RegExp(w.length < 4 ? `\\b${w.replace(/\./g, '\\.')}\\b` : `\\b${w.replace(/\./g, '\\.')}`);
      if (re.test(hay)) s += 2;
    }
    if (floor && a.floor_code === floor) s += 3; else if (floor && a.floor_code && a.floor_code !== floor) s -= 4;
    if (a.status !== 'done') s += 0.5;
    // What kind of step the words ask for: a decision, an order, an approval, the pour of a slab.
    if (/\b(decision|decide)\b/.test(lower) && a.kind === 'decision') s += 3;
    if (/\b(order|buy|purchase)\b/.test(lower) && (a.kind === 'order' || /purchase order|order placed/i.test(a.name))) s += 3;
    if (/\b(approval|licen[cs]e|noc|permission|permit)\b/.test(lower) && a.kind === 'approval') s += 3;
    if (words.includes('slab') && /\bpour\b/.test(a.name.toLowerCase()) && !/checklist/i.test(a.name)) s += 1.5;
    s -= Math.min(1, a.name.length / 400); // between equals, the plainer name wins
    return { a, s };
  }).filter((x) => x.s > (words.length ? 1 : 2)).sort((x, y) => y.s - x.s || (day(x.a.early_start) || '').localeCompare(day(y.a.early_start) || ''));
  for (const x of scored.slice(0, limit)) out.push(x.a);
  return out;
}

async function codeList(programme) { return codesOf(programme.business_id); }

// ---------------------------------------------------------------------------------------------------------------- proposals

async function proposals(actor, programmeId) {
  await forActor(actor, programmeId);
  const programme = await programmeRow(programmeId);
  const codes = await codesOf(programme.business_id);
  const rows = (await db.query(
    `SELECT p.id, p.todo_id, p.from_date, p.to_date, p.reason, p.status, t.title FROM programme_date_proposals p JOIN todos t ON t.id = p.todo_id
      WHERE p.programme_id = $1 AND p.status = 'proposed' ORDER BY p.to_date, p.id`, [programmeId])).rows;
  return rows.map((r) => ({ ...r, code: codes.get(r.todo_id) || null, from_date: day(r.from_date), to_date: day(r.to_date) }));
}

/** Apply proposals through the same write path as a person editing the date (task timeline, reminders and dependencies run). */
async function applyProposals(actor, programmeId, ids) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can change due dates');
  const { getTodoFor } = require('./todoQueries');
  const { updateTodo } = require('./todoWrites');
  const rows = (await db.query(`SELECT * FROM programme_date_proposals WHERE programme_id = $1 AND status = 'proposed' AND id = ANY($2::int[])`, [programmeId, ids || []])).rows;
  let applied = 0; const failed = [];
  for (const p of rows) {
    const todo = await getTodoFor(p.todo_id, actor.id, actor);
    if (!todo) { failed.push(p.id); continue; }
    const out = await updateTodo(actor, todo, { due_date: day(p.to_date) });
    if (out.status >= 400) { failed.push(p.id); continue; }
    await db.query(`UPDATE programme_date_proposals SET status = 'applied', decided_by = $2, decided_at = NOW() WHERE id = $1`, [p.id, actor.id]);
    await logEvent(programmeId, 'date_applied', p.id, { todo_id: p.todo_id, to: day(p.to_date) }, actor.id);
    applied++;
  }
  return { applied, failed };
}

async function dismissProposals(actor, programmeId, ids) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can dismiss proposals');
  const r = await db.query(`UPDATE programme_date_proposals SET status = 'dismissed', decided_by = $3, decided_at = NOW() WHERE programme_id = $1 AND status = 'proposed' AND id = ANY($2::int[]) RETURNING id`, [programmeId, ids || [], actor.id]);
  for (const x of r.rows) await logEvent(programmeId, 'date_dismissed', x.id, {}, actor.id);
  return { dismissed: r.rowCount };
}

// ---------------------------------------------------------------------------------------------------------------- board

/**
 * Everything the Road to Opening views draw, in one read: every step with its status, what it waits for, who is responsible
 * (the task's assignee, else the step's owner, else the department's manager), planned, forecast and actual dates, and what
 * being late does to the opening. Nothing is stored: a tick, a new link or a new duration shows on the next read.
 */
async function board(actor, programmeId, { today = todayInAppZone() } = {}) {
  await forActor(actor, programmeId);
  await ensureFresh(programmeId);
  const programme = await programmeRow(programmeId);
  const g = await graph(programmeId);
  const codes = await codesOf(programme.business_id);
  const base = await baselineMap(programmeId);
  const cal = calendarOf(programme, g.holidays);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const todoIds = g.activities.map((a) => a.todo_id).filter(Boolean);
  const [tasks, subs, people, managers] = await Promise.all([
    db.query(`SELECT t.id, t.priority, t.assignee_id, u.name AS assignee, p.title AS category FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
                LEFT JOIN todos p ON p.id = t.parent_id WHERE t.id = ANY($1::int[])`, [todoIds]),
    db.query('SELECT id, parent_id, title, is_done FROM todos WHERE parent_id = ANY($1::int[]) ORDER BY id', [todoIds]),
    db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [g.activities.map((a) => a.owner_id).filter(Boolean)]),
    db.query(`SELECT m.department_id, u.name FROM department_members m JOIN users u ON u.id = m.user_id
               WHERE m.is_manager AND m.department_id = ANY($1::int[]) ORDER BY m.added_at`, [g.departments.map((d) => d.id)]),
  ]);
  const task = new Map(tasks.rows.map((r) => [r.id, r]));
  const owner = new Map(people.rows.map((r) => [r.id, r.name]));
  const manager = new Map();
  for (const m of managers.rows) if (!manager.has(m.department_id)) manager.set(m.department_id, m.name);
  const subtasks = new Map();
  for (const s of subs.rows) { if (!subtasks.has(s.parent_id)) subtasks.set(s.parent_id, []); subtasks.get(s.parent_id).push({ id: s.id, title: s.title, done: s.is_done }); }
  const links = g.links.map((l) => ({ pred: l.pred_id, succ: l.succ_id, type: l.type, lag: l.lag_days }));
  const dependents = new Map();
  for (const l of links) { if (!dependents.has(l.pred)) dependents.set(l.pred, []); dependents.get(l.pred).push(l.succ); }
  const downstream = insights.downstreamCounts(g.activities, links);
  const conditionOn = new Map(g.conditions.map((c) => [c.key, c.is_on]));
  const person = (a) => {
    const t = a.todo_id ? task.get(a.todo_id) : null;
    if (t?.assignee) return { name: t.assignee, source: 'task' };
    if (a.owner_id && owner.get(a.owner_id)) return { name: owner.get(a.owner_id), source: 'step' };
    if (manager.get(a.department_id)) return { name: manager.get(a.department_id), source: 'department manager' };
    return null;
  };

  const activities = g.activities.map((a) => {
    const s = slim(a, codes);
    const b = base.get(a.id);
    const off = !!a.condition_key && !conditionOn.get(a.condition_key);
    s.feeds_opening = off ? false : a.feeds_opening;
    s.switched_off = off;
    s.planned_start = b?.es || null;
    s.planned_finish = b?.ef || null;
    s.slip_days = b && b.ef && s.early_finish ? cal.between(toNum(b.ef), toNum(s.early_finish)) : 0;
    const waiting = a.status === 'done' ? [] : blockingPreds(a, g, byId).map((x) => x.pred.id);
    // The plan's start marker (a milestone with no task and nothing before it) has simply happened; it is not late work.
    const marker = a.kind === 'milestone' && !a.todo_id && !g.links.some((l) => l.succ_id === a.id) && s.early_start <= today;
    Object.assign(s, marker ? { state: 'done', risk_reason: null } : insights.stateOf(s, { today, blocked: waiting.length > 0, plannedFinish: s.planned_finish }));
    s.can_work = !off && a.status !== 'done' && (a.status === 'in_progress' || (!waiting.length && !(s.snet && s.snet > today))) && (a.kind !== 'milestone' || !!a.todo_id);
    s.waiting_on = waiting;
    s.dependents = dependents.get(a.id) || [];
    s.holds_up = downstream.get(a.id) || 0;
    s.responsible = person(a);
    s.priority = (a.todo_id && task.get(a.todo_id)?.priority) || null;
    s.assignee_id = (a.todo_id && task.get(a.todo_id)?.assignee_id) || null;
    s.category = (a.todo_id && task.get(a.todo_id)?.category) || null;
    s.subtasks = (a.todo_id && subtasks.get(a.todo_id)) || [];
    s.impact = insights.impactOf(s);
    return s;
  });

  const inPlan = activities.filter((a) => !a.switched_off);
  const openingDate = day(programme.opening_date);
  const counts = { done: 0, ready: 0, progress: 0, blocked: 0, risk: 0 };
  for (const a of inPlan) if (a.kind !== 'milestone') counts[a.state] += 1;
  const building = activities.find((a) => a.key === 'MS.BUILDING');
  const floors = g.floors.map((f) => {
    const rows = inPlan.filter((a) => a.floor === f.code && a.kind !== 'milestone');
    const n = { done: 0, ready: 0, progress: 0, blocked: 0, risk: 0 };
    for (const a of rows) n[a.state] += 1;
    return { code: f.code, name: f.name, total: rows.length, counts: n, ...insights.progressOf(rows, today) };
  }).filter((f) => f.total);

  return {
    business_id: programme.business_id,
    summary: {
      target_date: openingDate, days_left: toNum(openingDate) - toNum(today), forecast_date: day(programme.early_opening),
      buffer_working_days: programme.opening_float, construction_forecast_date: building?.early_finish || null,
      progress: insights.progressOf(inPlan, today), counts,
      critical_delays: inPlan.filter((a) => a.is_critical && a.status !== 'done' && a.kind !== 'milestone' && (a.state === 'risk' || a.slip_days > 0)).length,
      could_affect: inPlan.filter((a) => a.status !== 'done' && a.kind !== 'milestone' && a.feeds_opening && a.total_float != null && a.total_float <= 10).length,
    },
    today,
    floors,
    activities,
    links,
  };
}

// ---------------------------------------------------------------------------------------------------- proposed links

async function openSuggestions(programmeId) {
  const g = await graph(programmeId);
  const rows = g.activities.map((a) => ({ id: a.id, key: a.key, name: a.name, area: a.area, floor: a.floor_code, kind: a.kind, status: a.status }));
  // Decisions are kept in programme_link_decisions. Where that table has not been created, nothing is proposed.
  const stored = await db.query('SELECT pred_id, succ_id FROM programme_link_decisions WHERE programme_id = $1', [programmeId])
    .catch((e) => { if (e.code === '42P01') return null; throw e; });
  if (!stored) return { rows, open: [] };
  const decided = new Set(stored.rows.map((r) => `${r.pred_id}:${r.succ_id}`));
  return { rows, open: insights.suggestLinks(rows, g.links.map((l) => ({ pred: l.pred_id, succ: l.succ_id }))).filter((s) => !decided.has(`${s.pred_id}:${s.succ_id}`)) };
}

async function suggestions(actor, programmeId) {
  await forActor(actor, programmeId);
  const { rows, open } = await openSuggestions(programmeId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const name = (id) => (id ? { id, name: byId.get(id).name, floor: byId.get(id).floor } : null);
  return { suggestions: open.map((s) => ({ ...s, pred: name(s.pred_id), succ: name(s.succ_id), drop: name(s.drop_pred_id) })) };
}

async function decideSuggestion(actor, programmeId, { pred_id, succ_id, approve }) {
  const info = await forActor(actor, programmeId);
  if (!info.leader) throw httpError(403, 'Only leadership and department editors can approve a dependency');
  const { open } = await openSuggestions(programmeId);
  const s = open.find((x) => x.pred_id === Number(pred_id) && x.succ_id === Number(succ_id));
  if (!s) throw httpError(404, 'That suggestion is no longer open');
  if (approve) {
    await addLink(actor, programmeId, { pred_id: s.pred_id, succ_id: s.succ_id, note: s.reason });
    if (s.drop_pred_id) await removeLink(actor, programmeId, { pred_id: s.drop_pred_id, succ_id: s.succ_id });
  }
  await db.query(
    `INSERT INTO programme_link_decisions (programme_id, pred_id, succ_id, decision, decided_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT DO NOTHING`, [programmeId, s.pred_id, s.succ_id, approve ? 'approved' : 'rejected', actor.id]);
  return { ok: true, approved: !!approve };
}

module.exports = {
  board, suggestions, decideSuggestion,
  current, forActor, programmeRow, graph, engineInput, recalc, scheduleRecalc, ensureFresh, road, listActivities, whyBlocked, unblocks,
  addActivity, removeActivity, gateForTodo, delayCost, whatIf, targetOpening, slipPastTarget, start, done, reopen, onTodoDone, onTodoReopened, patchActivity, addLink, removeLink, updateSettings, takeBaseline,
  resolveTarget, proposals, applyProposals, dismissProposals, announce, logEvent, editorIds, readyIds, slim, blockingPreds, codeList,
  baselineMap, day, httpError, afterDone,
};
