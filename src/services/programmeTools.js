const db = require('../db');
const prog = require('./programme');
const extras = require('./programmeExtras');
const taskCodes = require('./taskCodes');
const { schedule, toNum, toStr, makeCalendar } = require('./programmeSchedule');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * Read tools for the text and voice assistants (migration 115): schedule, sequence, "why can't we start", approvals and
 * orders. They use services/programme.js with the same access rules (someone outside the business gets "no programme").
 * Department tasks have no owner, so none is reported. Estimates are labelled as estimates.
 */
const fn = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const PROGRAMME_TOOLS = [
  fn('road_status', 'The hospital\'s road to opening: days to opening, the early opening date, working days of float, the critical road and how many steps are late. Use first for schedule questions.'),
  fn('whats_blocking', 'Why a step cannot start: the open steps it waits for, the one that sets its date first, with codes, names, dates and float. Target is free text: "2nd floor slab", "F2 ceiling", "CT", "fire NOC", "opening" or a code like C12.16.', { target: { type: 'string' } }, ['target']),
  fn('what_it_unblocks', 'What finishing a step lets others start: the steps that wait for it, how many are downstream, critical ones first. Same kind of target as whats_blocking.', { target: { type: 'string' } }, ['target']),
  fn('why_step', 'WHY a step exists and why it sits where it does in the plan (why it is first, why it comes before or after others, why it matters for the opening). Returns the facts from the plan: what it waits for, what waits for it (with departments), how many steps and critical steps depend on it, float, whether it feeds the opening, its checks and any note. Use it for every "why is X needed / important / first / before Y / required" question, then add the engineering reason from your general knowledge of hospital building (see the rules).', { target: { type: 'string', description: 'the step in words or a code like C12.16' } }, ['target']),
  fn('department_links', 'Which other departments a department waits for and which wait for it, with link counts and the most urgent open links. Without a department: all of them.', { department: { type: 'string' } }),
  fn('due_this_week', 'Steps starting or due soon, approvals, orders and checks, in the next N days (default 7).', { days: { type: 'integer' }, person: { type: 'string' } }),
  fn('cost_of_delay', 'If a step slips by N days: how far the opening moves and about what it costs (an estimate), plus the checks that cannot be fixed later. For the slab cycle give scenario "slab_cycle" and days per floor.', {
    target: { type: 'string' }, days: { type: 'integer' }, scenario: { type: 'string', enum: ['slab_cycle'] },
  }),
  fn('delay_log', 'The delays people logged with their reasons (rain, labour, material late ...), totals by reason and department.', { days: { type: 'integer' }, reason: { type: 'string' } }),
];
const PROGRAMME_NAMES = new Set(PROGRAMME_TOOLS.map((t) => t.function.name));

const WHY_RULES = `WHY questions ("why is X needed", "why first", "why before Y", "why important", "technical reason"): call why_step, then answer in two parts. PART 1 "In the plan": only what the tool returned (what it waits for or nothing, what waits for it and in which departments, how many steps and critical steps follow, float, whether it feeds the opening, its checks). PART 2 "Technical reason": the engineering reason, from standard hospital-building practice, linking the step to the steps that wait for it (what information, space, size, position or approval it fixes for them, and what rework or delay a late answer causes). Say plainly that part 2 is general practice and not stored in TaskHub, and never invent project numbers (room sizes, station counts, specifications, quantities) that no tool or document gave: if a number matters, say who decides it or look in the documents. If a step has no predecessor, say that is why it can start first. If a step has float, say it is not urgent; if it has none, say any slip moves the opening.`;
const PROGRAMME_RULES = `${WHY_RULES} Schedule, sequence, "why can't we start", approval or order questions: use road_status, whats_blocking, what_it_unblocks, why_step, department_links, due_this_week, cost_of_delay and delay_log first (and search_documents for files). Quote dates exactly as the tool gives them. Durations, lead times and the cost per day are ESTIMATES: say so. Never call something done unless its status is done. Department tasks have no owner: do not name one.`;

const label = (a) => `${a.code ? a.code + ' ' : ''}${a.name}`;
const trim = (a) => ({ code: a.code, name: a.name, status: a.status, kind: a.kind, department: a.department, floor: a.floor, early_start: a.early_start, early_finish: a.early_finish, late_finish: a.late_finish, float_working_days: a.total_float, critical: a.is_critical, estimate_days: a.duration_days });

async function mine(actor) {
  const id = await prog.current(actor, null);
  if (!id) return null;
  await prog.ensureFresh(id);
  return id;
}

const { whatIf } = prog;

async function run(actor, name, args = {}) {
  const P = await mine(actor);
  if (!P) return { note: 'No programme is set up for the businesses you can see.' };
  const programme = await prog.programmeRow(P);
  const codes = await taskCodes.codesFor(programme.business_id);
  const today = todayInAppZone();

  if (name === 'road_status') {
    const r = await prog.road(P);
    return {
      programme: r.programme.name, opening_date: r.programme.opening_date, days_to_opening: r.days_to_opening, early_opening: r.early_opening,
      float_working_days: r.float_working_days, status: r.status, vs_baseline_working_days: r.vs_baseline_working_days,
      steps_done: r.counts.done, steps_total: r.counts.activities, critical_steps: r.counts.critical, late_steps: r.late.length,
      critical_road_next: r.critical_road.slice(0, 6).map(trim), late: r.late.slice(0, 6).map(trim), decide_now: r.decide_now.slice(0, 6).map(trim),
      note: 'Dates and durations are estimates from a standard schedule, edited weekly. Calendar is Monday to Saturday.',
    };
  }

  if (name === 'whats_blocking' || name === 'what_it_unblocks') {
    const found = await prog.resolveTarget(P, args.target, { limit: 3 });
    if (!found.length) return { note: `Nothing matched "${args.target}". Try a code like C12.16, a floor and a topic, or a department.` };
    const a = found[0];
    if (name === 'whats_blocking') {
      const why = await prog.whyBlocked(P, a.id, { depth: 2 });
      const checks = (await db.query(
        `SELECT c.title, c.status, c.due_on, t.impact FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id WHERE c.gate_activity_id = $1 AND c.status = 'open' ORDER BY c.due_on NULLS LAST LIMIT 8`, [a.id])).rows;
      const issues = (await db.query(`SELECT code, title, status FROM programme_issues WHERE programme_id = $1 AND status <> 'closed' AND (title ILIKE '%' || $2 || '%') LIMIT 5`, [P, String(args.target).split(' ')[0]])).rows;
      const strip = (b) => ({ ...trim(b), driving: b.driving || undefined, waits_for: (b.waits_for || []).map((x) => ({ ...trim(x), waits_for: (x.waits_for || []).map(trim) })) });
      return { step: trim(prog.slim(a, codes)), ready_to_start: why.ready, open_predecessors_driving_first: why.blockers.map(strip), open_checks_gating_it: checks.map((c) => ({ title: c.title, impact_if_missed: c.impact, due_on: prog.day(c.due_on) })), open_drawing_points: issues, other_matches: found.slice(1).map((x) => label(prog.slim(x, codes))) };
    }
    const u = await prog.unblocks(P, a.id);
    return { step: trim(u.activity), direct_successors_critical_first: u.direct.slice(0, 12).map(trim), downstream_open_steps: u.downstream_count, downstream_critical_steps: u.downstream_critical, other_matches: found.slice(1).map((x) => label(prog.slim(x, codes))) };
  }

  if (name === 'why_step') {
    const found = await prog.resolveTarget(P, args.target, { limit: 3 });
    if (!found.length) return { note: `Nothing matched "${args.target}". Try a code like C12.16 or the step's words.` };
    const a = found[0];
    const g = await prog.graph(P);
    const byId = new Map(g.activities.map((x) => [x.id, x]));
    const notes = (await db.query('SELECT pred_id, succ_id, note FROM programme_links WHERE programme_id = $1 AND (pred_id = $2 OR succ_id = $2) AND note IS NOT NULL', [P, a.id])).rows;
    const noteOf = (p, sId) => notes.find((n) => n.pred_id === p && n.succ_id === sId)?.note || undefined;
    const real = (x) => x && !(x.kind === 'milestone' && !x.todo_id && /start|data date/i.test(x.name));
    const preds = g.links.filter((l) => l.succ_id === a.id).map((l) => ({ x: byId.get(l.pred_id), l }));
    const succs = g.links.filter((l) => l.pred_id === a.id).map((l) => ({ x: byId.get(l.succ_id), l }));
    const onlyStart = preds.length > 0 && preds.every((p) => !real(p.x));
    const u = await prog.unblocks(P, a.id);
    const me = prog.slim(a, codes);
    // Does anything that waits for it, at any depth, feed the opening?
    const out = new Map();
    for (const l of g.links) { if (!out.has(l.pred_id)) out.set(l.pred_id, []); out.get(l.pred_id).push(l.succ_id); }
    const seen = new Set(); const stack = [a.id]; let reachesOpening = !!a.is_opening;
    while (stack.length) { const id = stack.pop(); for (const n of out.get(id) || []) { if (seen.has(n)) continue; seen.add(n); if (byId.get(n)?.is_opening) reachesOpening = true; stack.push(n); } }
    const depts = new Set(succs.map((s) => s.x?.department_name).filter(Boolean));
    const checks = (await db.query(`SELECT c.title, c.status, t.impact, t.if_missed FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id WHERE c.gate_activity_id = $1 ORDER BY c.due_on NULLS LAST LIMIT 8`, [a.id])).rows;
    return {
      step: trim(prog.slim(a, codes)), step_note: a.note || undefined, step_type: a.kind, area: a.area || undefined, estimate_only: a.is_estimate,
      waits_for: preds.filter((p) => real(p.x)).map((p) => ({ ...trim(prog.slim(p.x, codes)), link: p.l.type, lag_days: p.l.lag_days, why: noteOf(p.x.id, a.id) })),
      waits_for_nothing_but_the_project_start: preds.length === 0 || onlyStart,
      what_waits_for_it: succs.filter((s) => real(s.x)).slice(0, 12).map((s) => ({ ...trim(prog.slim(s.x, codes)), link: s.l.type, lag_days: s.l.lag_days, why: noteOf(a.id, s.x.id) })),
      departments_that_wait_for_it: [...depts], downstream_open_steps: u.downstream_count, downstream_critical_steps: u.downstream_critical,
      feeds_the_opening: reachesOpening, on_the_critical_path: !!me.is_critical, float_working_days: me.total_float,
      checks_tied_to_it: checks.map((c) => ({ title: c.title, status: c.status, impact_if_missed: c.impact, if_missed: c.if_missed })),
      other_matches: found.slice(1).map((x) => label(prog.slim(x, codes))),
      how_to_explain: 'Part 1 from these facts, part 2 the engineering reason from general hospital-building practice, marked as general practice. No project numbers that are not here.',
    };
  }

  if (name === 'department_links') {
    const g = await prog.graph(P);
    const byId = new Map(g.activities.map((a) => [a.id, a]));
    const dname = new Map(g.departments.map((d) => [d.id, d.name]));
    const want = args.department ? g.departments.find((d) => d.name.toLowerCase().includes(String(args.department).toLowerCase())) : null;
    if (args.department && !want) return { note: `No department matches "${args.department}".`, departments: g.departments.map((d) => d.name) };
    const pairs = new Map();
    for (const l of g.links) {
      const p = byId.get(l.pred_id); const s = byId.get(l.succ_id);
      if (!p || !s || p.department_id === s.department_id || p.status === 'done') continue;
      if (want && p.department_id !== want.id && s.department_id !== want.id) continue;
      const k = `${p.department_id}>${s.department_id}`;
      if (!pairs.has(k)) pairs.set(k, { from: dname.get(p.department_id), to: dname.get(s.department_id), links: 0, urgent: [] });
      const e = pairs.get(k); e.links++;
      e.urgent.push({ first: label(prog.slim(p, codes)), first_late_start: prog.day(p.late_start), then: label(prog.slim(s, codes)) });
    }
    const list = [...pairs.values()].map((e) => ({ ...e, urgent: e.urgent.sort((a, b) => (a.first_late_start || '').localeCompare(b.first_late_start || '')).slice(0, 3) })).sort((a, b) => b.links - a.links);
    return want
      ? { department: want.name, waits_for: list.filter((e) => e.to === want.name), others_wait_for_it: list.filter((e) => e.from === want.name) }
      : { links_between_departments: list.slice(0, 20) };
  }

  if (name === 'due_this_week') {
    const days = Math.max(1, Math.min(60, parseInt(args.days, 10) || 7));
    const end = toStr(toNum(today) + days);
    const list = await prog.listActivities(P, {});
    const open = list.activities.filter((a) => a.status !== 'done' && a.kind !== 'milestone');
    const starting = open.filter((a) => a.status === 'open' && a.early_start >= today && a.early_start <= end).sort((a, b) => a.early_start.localeCompare(b.early_start));
    const underway = open.filter((a) => a.status === 'in_progress');
    const approvals = open.filter((a) => a.kind === 'approval' && a.early_start <= end);
    const checks = (await extras.listChecks(actor, P, { status: 'open' })).filter((c) => c.due_on && c.due_on <= end);
    const orders = (await extras.listLongLead(actor, P)).filter((l) => l.status === 'not_ordered' && l.order_by && l.order_by <= end);
    return {
      window: `${today} to ${end}`, starting: starting.slice(0, 15).map(trim), under_way: underway.slice(0, 10).map(trim), approvals: approvals.slice(0, 10).map(trim),
      checks_due: checks.slice(0, 10).map((c) => ({ title: c.title, due_on: c.due_on, impact_if_missed: c.impact })), orders_due: orders.map((o) => ({ item: o.item, order_by: o.order_by, lead_weeks_estimate: o.lead_weeks })),
      note: args.person ? 'Department tasks have no owner, so this is the whole hospital.' : undefined,
    };
  }

  if (name === 'cost_of_delay') {
    const perDay = programme.cost_per_day == null ? null : Number(programme.cost_per_day);
    if (args.scenario === 'slab_cycle') {
      const days = Math.max(0, parseInt(args.days, 10) || 0);
      const slabs = (await db.query(`SELECT id, key FROM programme_activities WHERE programme_id = $1 AND key ~ '^C\\.L[2-6]\\.RBR$'`, [P])).rows;
      const w = await whatIf(P, slabs.map((s) => ({ id: s.id, days })));
      return { scenario: `Each slab from the 1st floor up takes ${days} working days longer (reinforcement step, estimate)`, new_early_opening: w.early_opening, float_working_days: w.float, opening_moves_working_days: w.moved_working_days, opening_date: prog.day(programme.opening_date), cost_per_day: perDay, opening_slip_past_target_working_days: w.slip_past_target, target_opening: w.target_opening, rupees_estimate: perDay != null && w.slip_past_target > 0 ? Math.round(w.slip_past_target * perDay) : 0, cost_note: programme.cost_per_day_note, is_estimate: true };
    }
    const found = await prog.resolveTarget(P, args.target, { limit: 2 });
    if (!found.length) return { note: `Nothing matched "${args.target}".` };
    const days = parseInt(args.days, 10) || 30;
    const cost = await prog.delayCost(P, found[0].id, days);
    return { step: trim(cost.activity), delay_days_assumed: days, float_working_days_on_this_path: cost.float_days, opening_slip_working_days: cost.opening_slip_days, target_opening: cost.target_opening, new_early_opening: cost.new_early_opening, rupees_estimate: cost.rupees, cost_per_day: cost.cost_per_day, cost_note: cost.cost_note, formula: cost.formula, checks_that_cannot_be_fixed_later: cost.cannot_fix_checks, is_estimate: true };
  }

  if (name === 'delay_log') return extras.delayLog(actor, P, { days: args.days, reason: args.reason });
  return { error: 'Unknown tool' };
}

module.exports = { PROGRAMME_TOOLS, PROGRAMME_NAMES, PROGRAMME_RULES, runProgrammeTool: run, whatIf };
