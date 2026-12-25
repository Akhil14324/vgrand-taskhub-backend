/**
 * Smart execution order for a department's Workflow view (GET /api/departments/plan). Pure, tested in
 * executionOrder.test.js. It sits on top of the prioritiser (utils/prioritize.js `buildPlan`), which works out
 * importance, urgency, readiness, the reasons, who to contact and what finishing a task sets off; this adds:
 *
 *   step       the execution step from the dependencies: 1 = waits for nothing open, otherwise one step after the
 *              latest open thing it waits for. Tasks on the same step can run side by side. A task with open steps
 *              of its own (a work category) starts at its first step and ends after its last.
 *   rank       1 = do first: only for work that can be done now (ready, not stopped for today, not just waiting for a
 *              vendor's answer). Yesterday's carried work and a vendor follow-up that is due count a little extra.
 *   indicator  { key, label, tone }: do_first, do_now, continue_today, ready, important_later, scheduled,
 *              continues (stopped for today), waiting_vendor, awaiting_approval, blocked, has_steps, completed.
 *   action     the one thing to do now; for blocked work what clears it, never "start it".
 *
 * Nothing is stored: finishing a task, an approval or a finished prerequisite changes it on the next request.
 */
const { dueOf, followUpDue, SETTLED } = require('./workflowInfo');
const { dayLabel } = require('./prioritize');

const INDICATORS = {
  // Tones are names from the label palette (theme.js PALETTE).
  do_first: ['Do first', 'dark_orange'],
  do_now: ['Do now', 'orange'],
  continue_today: ['Continue today', 'yellow'],
  ready: ['Ready to start', 'green'],
  important_later: ['Important but not now', 'purple'],
  scheduled: ['Scheduled for later', 'sky'],
  continues: ['Continues later', 'blue'],
  waiting_vendor: ['Waiting for vendor', 'aquamarine'],
  awaiting_approval: ['Waiting for approval', 'indigo'],
  blocked: ['Blocked by dependency', 'red'],
  has_steps: ['Steps waiting', 'grey'],
  completed: ['Completed', 'dark_green'],
};
const NOT_NOW = new Set(['blocked', 'scheduled', 'continues', 'waiting_vendor', 'awaiting_approval', 'completed', 'has_steps']);
const WAITING_STATUSES = new Set(['contacted', 'awaiting_response', 'meeting_scheduled', 'follow_up_required']);
const CARRY_BOOST = 8;
const FOLLOW_UP_BOOST = 5;

const look = (key, label) => ({ key, label: label || INDICATORS[key][0], tone: INDICATORS[key][1] });
const rowsOf = (carry) => (Array.isArray(carry) ? carry : carry ? [carry] : []);

/** The carry that brought it into today, and today's "stop for today" (backend migration 107). */
const carriedIn = (t, today) => {
  const c = rowsOf(t.carry).find((r) => r && r.day < today);
  return c && c.to_day === today ? c : null;
};
const stoppedToday = (t, today) => rowsOf(t.carry).find((r) => r && r.day === today && r.reason === 'stopped') || null;

/** It has a vendor or contractor and is waiting on what they say. */
function vendorWait(t) {
  const w = t.workflow || {};
  const who = w.vendor || w.contact_name || (w.vendor_id || w.contractor_id ? 'the vendor' : null);
  if (!who || SETTLED.has(w.contact_status) || !WAITING_STATUSES.has(w.contact_status)) return null;
  return { who, contact: w.contact_name || w.vendor || who, status: w.contact_status, follow_up: w.follow_up || null };
}

/**
 * What can be done now, best first: ready (no open prerequisite or blocker, started or startable today), not stopped
 * for today, not just waiting for a vendor's answer (a due follow-up counts). Yesterday's carried work and a due
 * follow-up count a little extra; a manager's order override is already in the score. Used for a department's order
 * and for each person's top three (services/plan.js `top`).
 */
function doableOrder(planned, today) {
  const doable = planned.filter((t) => {
    if (!t.plan || t.plan.readiness !== 'ready' || t.plan.coordinating || stoppedToday(t, today)) return false;
    const v = vendorWait(t);
    return !v || t.plan.follow_up;
  });
  const orderScore = (t) => t.plan.score + (carriedIn(t, today) ? CARRY_BOOST : 0) + (t.plan.follow_up ? FOLLOW_UP_BOOST : 0);
  return doable.sort((a, b) => orderScore(b) - orderScore(a) || (a.plan.rank || 999) - (b.plan.rank || 999) || a.id - b.id);
}

const TOP = 3;
/** Department work: a business task (or step) that sits in a department, directly or through its task. */
const isDepartmentWork = (t) => !!(t.business_id && t.department_id);

/**
 * A person's top three (services/plan.js `top`, the rows My to-dos puts first and the voice assistant reads): the
 * first three department tasks of doableOrder. Personal to-dos and business work outside a department never take a
 * place. Returns { top: [{ id, rank }], top_queue } (top_queue: how many more department tasks could be done now).
 */
function topThree(items, today) {
  const doable = doableOrder(items.filter(isDepartmentWork), today);
  return { top: doable.slice(0, TOP).map((t, i) => ({ id: t.id, rank: i + 1 })), top_queue: Math.max(0, doable.length - TOP) };
}

/** Steps from the dependencies, over every open task. Map id -> { start, end }. */
function stepsOf(rows) {
  const open = rows.filter((r) => !r.is_done);
  const byId = new Map(open.map((r) => [r.id, r]));
  const kids = new Map();
  for (const r of open) {
    if (r.parent_id && byId.has(r.parent_id)) {
      if (!kids.has(r.parent_id)) kids.set(r.parent_id, []);
      kids.get(r.parent_id).push(r.id);
    }
  }
  const memo = new Map();
  const visiting = new Set();
  const span = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return { start: 1, end: 1 }; // a loop cannot be saved; draw it flat rather than hang
    visiting.add(id);
    let out;
    const children = kids.get(id);
    if (children && children.length) {
      const spans = children.map(span);
      out = { start: Math.min(...spans.map((s) => s.start)), end: Math.max(...spans.map((s) => s.end)) };
    } else {
      const pre = (byId.get(id).depends_on || []).filter((d) => !d.is_done && byId.has(d.id)).map((d) => span(d.id).end);
      const start = pre.length ? Math.max(...pre) + 1 : 1;
      out = { start, end: start };
    }
    visiting.delete(id);
    memo.set(id, out);
    return out;
  };
  for (const r of open) span(r.id);
  return memo;
}

function actionOf(key, t, ctx) {
  const { today, vendor, carry, stop, plan } = ctx;
  const due = dueOf(t);
  switch (key) {
    case 'completed': return 'Nothing: it is done';
    case 'has_steps': return ctx.nextStep ? `Next step: "${ctx.nextStep.title}"` : 'Its steps are waiting: see them below';
    case 'awaiting_approval': return `Wait for ${t.assigned_by_name || 'the reviewer'} to approve it`;
    case 'blocked': return plan?.actions?.[0]?.text || 'Clear what holds it up';
    case 'scheduled': return `It starts on ${dayLabel(t.start_date)}`;
    case 'continues': return `Goes on ${stop.to_day === today ? 'today' : dayLabel(stop.to_day)}${stop.next_step ? `: ${stop.next_step}` : ''}`;
    case 'waiting_vendor':
      return plan?.follow_up
        ? `Follow up with ${vendor.contact} today`
        : `Wait for ${vendor.who} to answer${vendor.follow_up ? `; follow up on ${dayLabel(vendor.follow_up)}` : ''}`;
    default:
      if (plan?.follow_up && vendor) return `Follow up with ${vendor.contact}, then go on`;
      if (carry) return carry.next_step ? `Go on: ${carry.next_step}` : 'Go on from where it stopped yesterday';
      if (t.status === 'in_progress') return 'Finish it';
      if (key === 'important_later') return due ? `Start it before ${dayLabel(due)}` : 'Plan when to start it';
      return 'Start it';
  }
}

/**
 * `rows`: every task and step in the view (done ones too), with depends_on, carry, workflow, parent_id, status.
 * `planned`: buildPlan(...).items for the open work (not in review, no open steps of its own), each with `plan`.
 * Returns { items: { [id]: info }, first, parallel, counts, steps }.
 */
function executionOrder({ rows, planned, today }) {
  const spans = stepsOf(rows);
  const plans = new Map(planned.map((t) => [t.id, t]));
  const openKids = new Map();
  for (const r of rows) if (!r.is_done && r.parent_id) openKids.set(r.parent_id, (openKids.get(r.parent_id) || 0) + 1);

  const doable = doableOrder(planned, today);
  const rank = new Map(doable.map((t, i) => [t.id, i + 1]));

  const items = {};
  const counts = {};
  for (const r of rows) {
    const p = plans.get(r.id);
    const plan = p ? p.plan : null;
    const carry = !r.is_done ? carriedIn(r, today) : null;
    const stop = !r.is_done ? stoppedToday(r, today) : null;
    const vendor = !r.is_done ? vendorWait(r) : null;
    let key;
    if (r.is_done) key = 'completed';
    else if (openKids.get(r.id)) key = 'has_steps';
    else if (r.status === 'in_review') key = 'awaiting_approval';
    else if (plan?.readiness === 'blocked') key = 'blocked';
    else if (plan?.readiness === 'scheduled') key = 'scheduled';
    else if (stop) key = 'continues';
    else if (rank.get(r.id) === 1) key = 'do_first';
    else if (vendor) key = 'waiting_vendor';
    else if (carry || r.status === 'in_progress') key = 'continue_today';
    else if (plan?.category === 'do_now') key = 'do_now';
    else if (r.dep_state === 'ready') key = 'ready';
    else if (plan?.category === 'schedule') key = 'important_later';
    else key = 'ready';
    const label = key === 'blocked' && r.dep_state !== 'blocked'
      ? (r.status === 'on_hold' ? 'On hold' : 'Blocked')
      : key === 'continues' ? `Continues ${stop.to_day === today ? 'today' : dayLabel(stop.to_day)}` : null;
    const span = spans.get(r.id) || null;
    items[r.id] = {
      id: r.id,
      step: span ? span.start : null,
      step_end: span && span.end !== span.start ? span.end : null,
      rank: rank.get(r.id) || null,
      indicator: look(key, label),
      actionable: !NOT_NOW.has(key),
      action: null,
      why: plan ? plan.why : r.status === 'in_review' ? ['It was sent for approval'] : [],
      responsible: plan ? plan.responsible : r.assignee_id ? { id: r.assignee_id, name: r.assignee_name } : null,
      contact: plan ? plan.contact : null,
      when: plan ? plan.when : dueOf(r) ? { date: dueOf(r), time: null, deadline: false } : null,
      blocking: plan ? plan.blocking : [],
      after: plan ? plan.after : null,
      actions: plan ? plan.actions : [],
      follow_up: plan ? !!plan.follow_up : followUpDue(r.workflow, today),
      vendor,
      importance: plan ? plan.importance : null,
      urgency: plan ? plan.urgency : null,
      readiness: plan ? plan.readiness : r.is_done ? 'completed' : null,
      category: plan ? plan.category : null,
      override: plan ? plan.override : null,
      carried: carry ? { streak: carry.streak, note: carry.note || null, next_step: carry.next_step || null } : null,
      continues: stop ? { on: stop.to_day, note: stop.note || null, next_step: stop.next_step || null } : null,
    };
    counts[key] = (counts[key] || 0) + 1;
  }

  // A work category's next step is its best-ranked open step.
  const byParent = new Map();
  for (const r of rows) {
    const it = items[r.id];
    if (!r.parent_id || !it.rank) continue;
    const best = byParent.get(r.parent_id);
    if (!best || it.rank < best.rank) byParent.set(r.parent_id, { id: r.id, title: r.title, rank: it.rank });
  }
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const it = items[r.id];
    if (it.indicator.key === 'has_steps' && byParent.get(r.id)) it.indicator = look('has_steps', 'Next step ready');
    it.action = actionOf(it.indicator.key, r, {
      today, plan: plans.get(r.id)?.plan, vendor: it.vendor,
      carry: r.is_done ? null : carriedIn(r, today), stop: r.is_done ? null : stoppedToday(r, today),
      nextStep: byParent.get(r.id) || null,
    });
    // Deep in a chain: what it waits for is not workable either, so point at that step rather than repeat its problem.
    if (it.indicator.key === 'blocked' && r.dep_state === 'blocked') {
      const pre = (r.depends_on || []).filter((d) => !d.is_done && items[d.id]);
      if (pre.length && pre.every((d) => !items[d.id].actionable && items[d.id].indicator.key !== 'awaiting_approval')) {
        const d = pre.sort((a, b) => (items[b.id].step || 0) - (items[a.id].step || 0))[0];
        it.action = `Comes after "${rowById.get(d.id)?.title || d.title}"${items[d.id].step ? ` (step ${items[d.id].step})` : ''}, which is not ready yet`;
        it.chained = true;
      }
    }
  }

  let first = null;
  if (doable.length) first = { kind: 'task', id: doable[0].id };
  else {
    const stuck = planned.filter((t) => t.plan.readiness === 'blocked' && t.plan.actions.length)
      .sort((a, b) => b.plan.score - a.plan.score)[0];
    if (stuck) first = { kind: 'unblock', id: stuck.id, action: stuck.plan.actions[0] };
  }
  // What can run at the same time as the first task: the other doable work on step 1, best first.
  const parallel = doable.slice(1).filter((t) => (items[t.id].step || 1) === 1).slice(0, 6).map((t) => t.id);
  const steps = Math.max(0, ...Object.values(items).filter((i) => i.step).map((i) => i.step_end || i.step));
  return { items, first, parallel, counts, steps };
}

module.exports = { INDICATORS, executionOrder, doableOrder, topThree, isDepartmentWork, TOP, stepsOf, vendorWait, carriedIn, stoppedToday };
