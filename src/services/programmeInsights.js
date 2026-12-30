'use strict';
/**
 * Pure rules behind the Road to Opening views (no database): the one status each step shows, what a late step does to the
 * opening, planned versus actual progress, and the dependencies worth proposing to a manager. Dates are 'YYYY-MM-DD'.
 */
const { toNum, wouldCycle } = require('./programmeSchedule');

/**
 * One status per step, in this order: done; risk (overdue, too late to start, or past the opening); progress; blocked
 * (something it waits for is open, or it may not start yet); ready. The app colours these green, red, orange, grey, blue.
 * `a`: { status, late_start, late_finish, total_float, snet, feeds_opening }, `planned_finish` from the baseline.
 */
function stateOf(a, { today, blocked, plannedFinish = null }) {
  if (a.status === 'done') return { state: 'done', risk_reason: null };
  let why = null;
  if (a.feeds_opening && a.total_float != null && a.total_float < 0) why = 'It now finishes too late for the opening date';
  else if (plannedFinish && plannedFinish < today) why = 'Past its planned finish';
  else if (a.late_finish && a.late_finish < today) why = 'Past the latest date it can finish';
  else if (a.status === 'open' && a.late_start && a.late_start < today) why = 'Past the latest date it can start';
  if (why) return { state: 'risk', risk_reason: why };
  if (a.status === 'in_progress') return { state: 'progress', risk_reason: null };
  if (blocked || (a.snet && a.snet > today)) return { state: 'blocked', risk_reason: null };
  return { state: 'ready', risk_reason: null };
}

/** What lateness here does to the opening, in words. */
function impactOf(a) {
  if (a.status === 'done') return 'Done: no effect';
  if (!a.feeds_opening || a.total_float == null) return 'Does not affect the opening date';
  const f = a.total_float;
  if (f < 0) return `Puts the opening ${-f} working day${f === -1 ? '' : 's'} late`;
  if (f === 0) return 'No slack: every day late moves the opening past the target';
  return `${a.is_critical ? 'Critical path: ' : ''}${f} working day${f === 1 ? '' : 's'} of slack before the opening moves`;
}

/**
 * Planned versus actual, weighted by working days of effort (milestones carry none). `planned` is where the baseline says
 * the work should be today (null when no baseline was taken); `actual` counts done work and the reported part of the rest.
 */
function progressOf(rows, today) {
  let total = 0; let actual = 0; let planned = 0; let based = 0;
  const t = toNum(today);
  for (const a of rows) {
    const w = a.kind === 'milestone' ? 0 : Math.max(0, a.duration_days || 0);
    total += w;
    if (a.status === 'done') actual += w;
    else if (a.status === 'in_progress') actual += w * Math.min(100, a.percent_complete || 0) / 100;
    if (!a.planned_finish) continue;
    based += w;
    const s = toNum(a.planned_start || a.planned_finish); const f = toNum(a.planned_finish);
    if (t > f) planned += w;
    else if (t > s) planned += w * (t - s) / (f - s + 1);
  }
  const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
  return { actual: pct(actual, total), planned: based ? pct(planned, based) : null };
}

/** Every step downstream of each step's direct successors, counted once, done steps left out. */
function downstreamCounts(rows, links) {
  const out = new Map();
  for (const l of links) { if (!out.has(l.pred)) out.set(l.pred, []); out.get(l.pred).push(l.succ); }
  const open = new Set(rows.filter((r) => r.status !== 'done').map((r) => r.id));
  const counts = new Map();
  for (const r of rows) {
    const seen = new Set();
    const stack = [...(out.get(r.id) || [])];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const n of out.get(id) || []) stack.push(n);
    }
    counts.set(r.id, [...seen].filter((id) => open.has(id)).length);
  }
  return counts;
}

const PHYSICAL = /\binstall|testing and calibration|commissioning/i;
const PAPER = /\bquote|\border\b|order placed|contract|negotiat|compare|approval|delivery|training|requirement/i;
const NEEDS_POWER = /commissioning|testing and calibration|balancing|medical gas testing/i;
const NEEDS_WATER = /(dialysis|sterilisation|laundry|kitchen|laboratory).*testing and calibration/i;

/**
 * Dependencies that look missing. Nothing is applied: a manager approves or rejects each. Only physical work is looked at,
 * so consultation, design, quotes, negotiation and orders are never made to wait for the building.
 * `rows`: { id, key, name, area, floor, kind, status }, `links`: { pred, succ }.
 * Returns [{ pred_id, succ_id, drop_pred_id, rule, reason }].
 */
function suggestLinks(rows, links) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const preds = new Map();
  for (const l of links) { if (!preds.has(l.succ)) preds.set(l.succ, []); preds.get(l.succ).push(l.pred); }
  const upstream = (id) => {
    const seen = new Set(); const stack = [...(preds.get(id) || [])];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      for (const p of preds.get(x) || []) stack.push(p);
    }
    return seen;
  };
  const found = [];
  const propose = (pred, a, rule, reason, drop = null) => {
    if (!pred || pred.id === a.id || found.some((s) => s.pred_id === pred.id && s.succ_id === a.id)) return;
    if (wouldCycle(links, pred.id, a.id)) return;
    found.push({ pred_id: pred.id, succ_id: a.id, drop_pred_id: drop ? drop.id : null, rule, reason });
  };

  for (const a of rows) {
    if (a.status !== 'open' || a.kind !== 'work' || !(PHYSICAL.test(a.name) || NEEDS_POWER.test(a.name))) continue;
    if (PAPER.test(a.name.replace(/testing and calibration/i, ''))) continue;
    const up = upstream(a.id);
    const ups = [...up].map((id) => byId.get(id)).filter(Boolean);
    const ready = a.floor ? byKey.get(`READY.${a.floor}`) : null;
    const whole = byKey.get('MS.BUILDING');

    if (ready && whole && (preds.get(a.id) || []).includes(whole.id)) {
      propose(ready, a, 'floor_not_building', `It is on floor ${a.floor}, so it can start when that floor is ready instead of waiting for the whole building`, whole);
    } else if (ready && !ups.some((u) => u.floor === a.floor)) {
      propose(ready, a, 'floor_ready', `It is installed on floor ${a.floor} but waits for nothing on that floor`);
    }
    if (PHYSICAL.test(a.name) && !ups.some((u) => /drawing/i.test(u.name))) {
      const drawing = rows.find((r) => r.area === a.area && /drawing/i.test(r.name)) || byKey.get('D.COORD');
      propose(drawing, a, 'approved_drawing', 'Nothing before it includes an approved drawing');
    }
    const power = byKey.get('MS.POWER');
    if (power && NEEDS_POWER.test(a.name) && !up.has(power.id)) propose(power, a, 'power', 'Testing needs the HT power supply to be energised');
    const water = byKey.get('W.TEST');
    if (water && NEEDS_WATER.test(a.name) && !up.has(water.id)) propose(water, a, 'water', 'Testing needs tested water supply');
  }
  return found;
}

module.exports = { stateOf, impactOf, progressOf, downstreamCounts, suggestLinks };
