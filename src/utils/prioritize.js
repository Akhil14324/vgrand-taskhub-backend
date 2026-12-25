/**
 * Smart prioritisation (migration 105): which task to do first, what is important now, what can wait.
 * Pure, so it can be tested (prioritize.test.js). GET /api/me/plan feeds it the person's open tasks, each with
 *   dependents   [{ id, title, priority, assignee_id, assignee_name, other_open }]  open tasks that wait for it directly
 *   blockers     [{ id, kind, note, blocked_by_user_id, blocked_by_user_name, blocked_by_name,
 *                   blocked_by_todo_id, blocked_by_todo_title, blocked_by_todo_assignee_id }] open blockers on it
 *   override     { move, boost, reason, by_id, by_name, at } a manager's change of its place, or null
 *   parent_open  open steps under its parent (this one included), when it is a step
 *   parent_title, coordinator_name
 * and gets back the same tasks with importance, urgency, readiness, category, score, rank and the reasons, plus the
 * sections of the daily plan. Nothing is stored: the plan is worked out again on every request, so finishing a task,
 * a new date, an approval or a finished prerequisite changes it at once.
 *
 * Importance  Critical / High / Medium / Low: the task's priority, raised when it holds up critical work.
 * Urgency     Overdue / Immediate (due within IMMEDIATE_HOURS) / Today / This week (7 days) / Later.
 * Readiness   Ready / Blocked (waits for an open task, has an open blocker, is Stuck or On hold) /
 *             Scheduled (its start date is still ahead) / Completed.
 * Category    Do now: important, urgent and ready. Schedule: important, not urgent (or not ready yet).
 *             Delegate: urgent, not important. Do later: the rest.
 * A blocked or scheduled task never gets a rank: what is recommended instead is its prerequisite or the action
 * that clears it (`action`).
 */
const { dueOf, daysBetween, followUpDue } = require('./workflowInfo');

const IMPORTANCE = ['critical', 'high', 'medium', 'low'];
const LABELS = {
  importance: { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' },
  urgency: { overdue: 'Overdue', immediate: 'Immediate', today: 'Today', this_week: 'This week', later: 'Later' },
  readiness: { ready: 'Ready', blocked: 'Blocked', scheduled: 'Scheduled', completed: 'Completed' },
  category: { do_now: 'Do now', schedule: 'Schedule', delegate: 'Delegate', do_later: 'Do later' },
};
const IMMEDIATE_HOURS = 3;
// A manager's change of place: a large boost pins a task above (or below) everything ready; up / down nudge it.
const MOVES = { first: 1000, up: 25, down: -25, last: -1000 };
const MOVE_WORDS = { first: 'put it first', up: 'moved it up', down: 'moved it down', last: 'put it last' };

const IMP_W = { critical: 40, high: 28, medium: 16, low: 6 };
const DEP_W = { 1: 8, 2: 5, 3: 2, 4: 1 };
const IMPACT_CAP = 40;

const importanceOfPriority = (p) => IMPORTANCE[(Number(p) || 4) - 1] || 'low';
const levelOf = (imp) => IMPORTANCE.indexOf(imp);
const isImportant = (imp) => imp === 'critical' || imp === 'high';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The carry-forward row that brought this open task into today (migration 107), or null. */
const carriedIn = (t, today) => {
  if (!t || t.is_done || !t.carry) return null;
  const c = (Array.isArray(t.carry) ? t.carry : [t.carry]).find((r) => r && r.day < today);
  return c && c.to_day === today ? c : null;
};

/** 'Mon 21 Dec' for a YYYY-MM-DD date (no time zone involved). */
function dayLabel(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!Number.isFinite(dt.getTime())) return String(ymd);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()]} ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`;
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** The earliest moment it is due (due or deadline, with its time; a date without a time ends at 23:59). */
function dueAtOf(t) {
  const xs = [t.due_at, t.deadline_at].filter(Boolean).map((x) => new Date(x).getTime()).filter(Number.isFinite);
  return xs.length ? Math.min(...xs) : null;
}
const timeOf = (t) => {
  const due = dueOf(t);
  if (!due) return null;
  if (due === t.deadline_date && t.deadline_time && (!t.due_date || t.deadline_date <= t.due_date)) return t.deadline_time;
  return due === t.due_date ? t.due_time || null : null;
};

function urgencyOf(t, today, now) {
  if (t.is_done) return 'later';
  const due = dueOf(t);
  if (!due) return 'later';
  if (due < today) return 'overdue';
  if (due === today) {
    const at = dueAtOf(t);
    if (at != null && at <= now) return 'overdue';
    if (at != null && at - now <= IMMEDIATE_HOURS * 3600000) return 'immediate';
    return 'today';
  }
  return daysBetween(today, due) <= 7 ? 'this_week' : 'later';
}

function readinessOf(t, today) {
  if (t.is_done) return 'completed';
  if (t.dep_state === 'blocked' || (t.open_blocker_count || 0) > 0 || t.status === 'blocked' || t.status === 'on_hold') return 'blocked';
  if (t.start_date && t.start_date > today) return 'scheduled';
  return 'ready';
}

const openDependents = (t) => (t.dependents || []).filter((d) => !d.is_done);

/** Its priority, raised when it holds up critical work: two critical tasks make it critical, one makes it high. */
function importanceOf(t) {
  const base = importanceOfPriority(t.priority);
  const deps = openDependents(t);
  const crit = deps.filter((d) => d.priority === 1).length;
  const high = deps.filter((d) => d.priority === 2).length;
  let to = base;
  let reason = null;
  if (crit >= 2) { to = 'critical'; reason = `It holds up ${crit} critical tasks`; }
  else if (crit === 1) { to = levelOf(base) > 1 ? 'high' : base; reason = 'It holds up a critical task'; }
  else if (crit + high >= 2) { to = levelOf(base) > 1 ? 'high' : base; reason = `It holds up ${crit + high} high-priority tasks`; }
  return levelOf(to) < levelOf(base) ? { importance: to, raised: { from: base, reason } } : { importance: base, raised: null };
}

/** How much other work it holds up: each open task waiting for it by its priority, plus what waits further down. */
function impactOf(t) {
  const deps = openDependents(t);
  const direct = deps.reduce((n, d) => n + (DEP_W[d.priority] || 1), 0);
  const further = Math.max(0, (t.downstream_count || 0) - deps.length);
  return Math.min(IMPACT_CAP, direct + further);
}

function categoryOf(importance, urgency, readiness) {
  const important = isImportant(importance);
  const urgent = urgency === 'overdue' || urgency === 'immediate' || urgency === 'today';
  if (important && urgent && readiness === 'ready') return 'do_now';
  if (important) return 'schedule';
  if (urgent) return 'delegate';
  return 'do_later';
}

function urgencyWeight(t, urgency, today) {
  const due = dueOf(t);
  if (urgency === 'overdue') return 40 + Math.min(due && due < today ? daysBetween(due, today) : 0, 10) * 2;
  if (urgency === 'immediate') return 38;
  if (urgency === 'today') return 30;
  if (urgency === 'this_week') return Math.max(4, 20 - 2 * daysBetween(today, due));
  return due ? 2 : 0;
}

/** Plain reasons, most important first. */
function reasonsOf(t, x, today) {
  const out = [];
  const due = dueOf(t);
  const time = timeOf(t);
  if (x.override) out.push(`${x.override.by_name || 'A manager'} ${MOVE_WORDS[x.override.move] || 'changed its place'}: ${x.override.reason}`);
  if (x.urgency === 'overdue') {
    out.push(due < today ? `It is ${plural(daysBetween(due, today), 'day')} late` : `It was due at ${time || 'the end of today'}`);
  } else if (x.urgency === 'immediate') out.push(`It is due within ${IMMEDIATE_HOURS} hours${time ? `, at ${time}` : ''}`);
  else if (x.urgency === 'today') out.push(`It is due today${time ? ` at ${time}` : ''}`);
  else if (x.urgency === 'this_week') out.push(`It is due in ${plural(daysBetween(today, due), 'day')}`);
  if (x.raised) out.push(`${x.raised.reason}, so it counts as ${LABELS.importance[x.importance]}`);
  else if (x.importance === 'critical') out.push('It is critical');
  else if (x.importance === 'high') out.push('It is high priority');
  const deps = openDependents(t);
  if (deps.length) {
    const names = deps.slice(0, 2).map((d) => `"${d.title}"`).join(' and ');
    out.push(`${plural(deps.length, 'task')} wait${deps.length === 1 ? 's' : ''} for it: ${names}${deps.length > 2 ? ` and ${deps.length - 2} more` : ''}`);
  } else if ((t.downstream_count || 0) > 0) out.push(`${plural(t.downstream_count, 'task')} wait${t.downstream_count === 1 ? 's' : ''} for it further down`);
  if (x.readiness === 'ready' && t.dep_state === 'ready') out.push('Everything it waited for is done');
  if (t.status === 'in_progress') out.push('It is already started');
  const carry = carriedIn(t, today);
  if (carry) {
    out.push(`It was carried forward${carry.streak > 1 ? ` ${plural(carry.streak, 'day')} in a row` : ' from yesterday'}${carry.note ? `; you stopped at: ${carry.note}` : ''}${carry.next_step ? `; next: ${carry.next_step}` : ''}`);
  } else if (due && due === addDays(today, -1)) out.push('It was left over from yesterday');
  if (x.readiness === 'ready' && !out.length) out.push('It is the most useful open task you can start now');
  return out;
}

/** Who to talk to: the vendor contact, then the coordinator, then the person who gave the task. */
function contactOf(t) {
  const w = t.workflow || {};
  if (w.contact_name || w.vendor || w.contact_phone || w.contact_email) {
    return { name: w.contact_name || w.vendor, vendor: w.vendor || null, phone: w.contact_phone || null, email: w.contact_email || null, role: 'Vendor contact', status: w.contact_status || null };
  }
  if (w.coordinator_id && w.coordinator_id !== t.assignee_id) return { id: w.coordinator_id, name: t.coordinator_name || 'The coordinator', role: 'Coordinator' };
  if (t.assigned_by_id && t.assigned_by_id !== t.assignee_id) return { id: t.assigned_by_id, name: t.assigned_by_name, role: 'Gave you this task' };
  return null;
}

/** What finishing it sets off. */
function afterOf(t, personId) {
  const deps = openDependents(t);
  const unlocks = deps.filter((d) => !(d.other_open > 0)).map((d) => ({ id: d.id, title: d.title, owner: d.assignee_id === personId ? null : d.assignee_name || null, yours: d.assignee_id === personId, priority: d.priority }));
  const still = deps.filter((d) => d.other_open > 0).map((d) => ({ id: d.id, title: d.title, owner: d.assignee_name || null, waits_more: d.other_open }));
  const text = [];
  for (const u of unlocks) text.push(`"${u.title}" becomes ready to start${u.yours ? ' for you' : u.owner ? ` and ${u.owner} is told` : ''}`);
  for (const s of still) text.push(`"${s.title}" still waits for ${plural(s.waits_more, 'other task')}`);
  if (t.needs_review) text.push(`It goes to ${t.assigned_by_name || 'the person who gave it'} for review before it counts as done`);
  if (t.parent_id && t.parent_open === 1 && t.parent_title) text.push(`Every step of "${t.parent_title}" is then done`);
  if (!text.length) text.push('Nothing else waits for it');
  return { unlocks, still_waiting: still, text };
}

/** For blocked or scheduled work: what to do instead, so the person is never told to start something they cannot. */
function actionsOf(t, x, personId) {
  if (x.readiness === 'scheduled') return [{ kind: 'wait', text: `It starts on ${dayLabel(t.start_date)}`, date: t.start_date }];
  if (x.readiness !== 'blocked') return [];
  const out = [];
  for (const d of (t.depends_on || []).filter((p) => !p.is_done)) {
    if (d.assignee_id === personId) out.push({ kind: 'do', todo_id: d.id, text: `Finish "${d.title}" first` });
    else if (d.assignee_id) out.push({ kind: 'ask', todo_id: d.id, person: { id: d.assignee_id, name: d.assignee_name }, text: `Ask ${d.assignee_name} to finish "${d.title}"` });
    else out.push({ kind: 'assign', todo_id: d.id, text: `"${d.title}" has nobody on it: give it to someone` });
  }
  if (t.dep_state === 'blocked' && !(t.depends_on || []).some((p) => !p.is_done)) {
    out.push({ kind: 'ask', text: 'It waits for a task you cannot see: ask the person who gave it to you' });
  }
  for (const b of t.blockers || []) {
    const note = b.note ? `: ${b.note}` : '';
    if (b.blocked_by_todo_id) {
      out.push(b.blocked_by_todo_assignee_id === personId
        ? { kind: 'do', todo_id: b.blocked_by_todo_id, text: `Finish "${b.blocked_by_todo_title}" first` }
        : { kind: 'ask', todo_id: b.blocked_by_todo_id, text: `Get "${b.blocked_by_todo_title}" finished${note}` });
    } else if (b.blocked_by_user_id || b.blocked_by_name) {
      const name = b.blocked_by_user_name || b.blocked_by_name;
      out.push({ kind: 'ask', person: b.blocked_by_user_id ? { id: b.blocked_by_user_id, name } : null, text: `Ask ${name}${note || ' to do their part'}` });
    } else out.push({ kind: 'clear', blocker_id: b.id, text: `Clear what it is stuck on${note}` });
  }
  if (t.status === 'on_hold') out.push({ kind: 'resume', text: 'It is on hold: take it off hold when you can go ahead' });
  else if (t.status === 'blocked' && !(t.blockers || []).length) out.push({ kind: 'clear', text: 'It is marked Stuck: say why, or clear it' });
  return out;
}

/** One task, worked out. */
function assess(t, { today, now, personId }) {
  const readiness = readinessOf(t, today);
  const urgency = urgencyOf(t, today, now);
  const { importance, raised } = importanceOf(t);
  const category = categoryOf(importance, urgency, readiness);
  const impact = impactOf(t);
  const override = t.override && MOVES[t.override.move] ? { ...t.override, boost: MOVES[t.override.move] } : null;
  const score = IMP_W[importance] + urgencyWeight(t, urgency, today) + impact
    + (t.dep_state === 'ready' ? 4 : 0) + (t.status === 'in_progress' ? 3 : 0) + (override ? override.boost : 0);
  const x = { importance, raised, urgency, readiness, category, impact, score, override };
  const due = dueOf(t);
  return {
    ...x,
    why: reasonsOf(t, x, today),
    responsible: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
    contact: contactOf(t),
    when: due ? { date: due, time: timeOf(t), deadline: !!t.deadline_date && due === t.deadline_date } : null,
    blocking: openDependents(t).map((d) => ({ id: d.id, title: d.title, priority: d.priority, owner: d.assignee_name || null })),
    after: afterOf(t, personId),
    actions: actionsOf(t, x, personId),
    follow_up: followUpDue(t.workflow, today),
  };
}

const byScore = (a, b) => b.plan.score - a.plan.score
  || String(dueOf(a) || '9999').localeCompare(String(dueOf(b) || '9999'))
  || (a.priority || 4) - (b.priority || 4) || (a.id || 0) - (b.id || 0);

/**
 * The daily plan. `tasks` are open tasks (not in review). Returns { items, order, first, sections, counts }:
 * items carry `plan` (see assess) and `plan.rank` (1 = do first) when they can be started now.
 */
function buildPlan(tasks, { today, now = Date.now(), personId = null } = {}) {
  const items = tasks.map((t) => ({ ...t, plan: assess(t, { today, now, personId }) }));
  const ready = items.filter((t) => t.plan.readiness === 'ready').sort(byScore);
  ready.forEach((t, i) => { t.plan.rank = i + 1; });
  const waiting = items.filter((t) => t.plan.readiness !== 'ready').sort(byScore);
  for (const t of waiting) t.plan.rank = null;
  const order = [...ready, ...waiting].map((t) => t.id);

  // First: the top task that can be started. With nothing ready, the most pressing blocked task's way out.
  let first = null;
  if (ready.length) first = { kind: 'task', id: ready[0].id };
  else {
    const stuck = waiting.find((t) => t.plan.readiness === 'blocked' && t.plan.actions.length);
    if (stuck) first = { kind: 'unblock', id: stuck.id, action: stuck.plan.actions[0] };
  }

  const yesterday = addDays(today, -1);
  const ids = (list) => list.map((t) => t.id);
  const inOrder = [...ready, ...waiting];
  const sections = {
    do_now: ids(ready.filter((t) => t.plan.category === 'do_now')),
    yesterday: ids(inOrder.filter((t) => dueOf(t) === yesterday || !!carriedIn(t, today))),
    today: ids(inOrder.filter((t) => ['immediate', 'today'].includes(t.plan.urgency) || (t.plan.urgency === 'overdue' && dueOf(t) === today))),
    important_later: ids(inOrder.filter((t) => t.plan.category === 'schedule' && t.plan.readiness !== 'blocked')),
    upcoming: ids(inOrder.filter((t) => t.plan.urgency === 'this_week' || t.plan.readiness === 'scheduled')),
    blocked: ids(waiting.filter((t) => t.plan.readiness === 'blocked')),
    follow_ups: ids(inOrder.filter((t) => t.plan.follow_up)),
    later: ids(inOrder.filter((t) => t.plan.category === 'do_later' || t.plan.category === 'delegate')),
  };
  const counts = { category: {}, importance: {}, urgency: {}, readiness: {} };
  for (const t of items) {
    for (const k of Object.keys(counts)) counts[k][t.plan[k]] = (counts[k][t.plan[k]] || 0) + 1;
  }
  return { items, order, first, sections, counts };
}

/** A manager's change of place: { move, reason } -> { value } or { error }. */
function cleanOverride(input) {
  const move = input?.move;
  if (!MOVES[move]) return { error: 'Choose first, up, down or last' };
  const reason = typeof input.reason === 'string' ? input.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (reason.length < 3) return { error: 'Say why the order changes' };
  return { value: { move, reason } };
}

module.exports = {
  IMPORTANCE, LABELS, MOVES, MOVE_WORDS, IMMEDIATE_HOURS,
  importanceOfPriority, urgencyOf, readinessOf, importanceOf, impactOf, categoryOf, assess, buildPlan, cleanOverride, addDays, dayLabel,
};
