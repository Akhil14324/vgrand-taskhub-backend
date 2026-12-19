/**
 * Department workflow rules (migration 104), pure so they can be tested. The client mirror is
 * src/utils/workflow.js in the web app: keep CONTACT_STATUSES, readiness and the "next action" order in step.
 */

// Communication with the vendor, kept apart from the task's own status (migration 106 adds follow_up_required and
// resolved). Confirmed / resolved never finish or unlock anything: only finishing (and approving) the task does.
const CONTACT_STATUSES = ['not_contacted', 'contacted', 'awaiting_response', 'follow_up_required', 'meeting_scheduled', 'confirmed', 'resolved'];
const CONTACT_LABELS = {
  not_contacted: 'Not contacted',
  contacted: 'Contacted',
  awaiting_response: 'Awaiting response',
  follow_up_required: 'Follow-up required',
  meeting_scheduled: 'Meeting scheduled',
  confirmed: 'Vendor confirmed',
  resolved: 'Resolved',
};
// Communication that needs nothing more from us.
const SETTLED = new Set(['confirmed', 'resolved']);
const PENDING_KINDS = ['drawing', 'quotation', 'document', 'decision', 'other'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// A vendor who has not answered for this many days counts as a follow-up even without a follow-up date.
const SILENT_DAYS = 3;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()-]{5,20}$/;

function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const userId = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Merge a change into a task's workflow info. Only keys present in `input` change; '' / null clears one.
 * Returns { value } (null when nothing is left) or { error }.
 */
function cleanWorkflow(input, prev = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Send the details to change' };
  const out = { ...(prev && typeof prev === 'object' ? prev : {}) };
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);

  for (const [k, max] of [['contact_name', 120], ['vendor', 160], ['next_action', 300], ['last_response', 500]]) {
    if (has(k)) out[k] = text(input[k], max);
  }
  if (has('contact_phone')) {
    const p = text(input.contact_phone, 20);
    if (p && !PHONE_RE.test(p)) return { error: 'That phone number does not look right' };
    out.contact_phone = p;
  }
  if (has('contact_email')) {
    const e = text(input.contact_email, 160);
    if (e && !EMAIL_RE.test(e)) return { error: 'That email address does not look right' };
    out.contact_email = e;
  }
  if (has('contact_status')) {
    const s = input.contact_status || '';
    if (s && !CONTACT_STATUSES.includes(s)) return { error: 'Pick a contact status from the list' };
    out.contact_status = s;
  }
  for (const k of ['last_contact', 'follow_up', 'committed_date', 'meeting_date']) {
    if (!has(k)) continue;
    const v = input[k] || '';
    if (v && !validDate(v)) return { error: 'Dates must be YYYY-MM-DD' };
    out[k] = v;
  }
  if (has('meeting_time')) {
    const v = input.meeting_time || '';
    if (v && !TIME_RE.test(v)) return { error: 'Meeting time must be HH:MM' };
    out.meeting_time = v;
  }
  for (const k of ['coordinator_id', 'approver_id', 'vendor_id', 'contractor_id']) {
    if (has(k)) out[k] = userId(input[k]);
  }
  if (has('pending')) {
    if (input.pending != null && !Array.isArray(input.pending)) return { error: 'Pending requirements must be a list' };
    out.pending = (input.pending || [])
      .map((p) => ({ text: text(p?.text, 200), kind: PENDING_KINDS.includes(p?.kind) ? p.kind : 'other', done: !!p?.done }))
      .filter((p) => p.text)
      .slice(0, 20);
  }
  if (has('partners')) {
    if (input.partners != null && !Array.isArray(input.partners)) return { error: 'Partners must be a list' };
    out.partners = (input.partners || [])
      .map((p) => ({ name: text(p?.name, 120), role: text(p?.role, 80), done: !!p?.done }))
      .filter((p) => p.name)
      .slice(0, 12);
  }

  // Drop empty values so "nothing filled in" stays NULL.
  for (const [k, v] of Object.entries(out)) {
    if (v === '' || v == null || (Array.isArray(v) && !v.length)) delete out[k];
  }
  return { value: Object.keys(out).length ? out : null };
}

/** Days from a to b ('YYYY-MM-DD'). */
function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/**
 * Is a follow-up due today? The follow-up day has come, or the vendor has been silent for SILENT_DAYS since the
 * last contact while we wait for an answer. A confirmed contact needs no follow-up.
 */
function followUpDue(workflow, today) {
  if (!workflow || SETTLED.has(workflow.contact_status)) return false;
  if (workflow.contact_status === 'follow_up_required' && !workflow.follow_up) return true;
  if (workflow.follow_up && workflow.follow_up <= today) return true;
  if (!workflow.follow_up && workflow.contact_status === 'awaiting_response' && workflow.last_contact) {
    return daysBetween(workflow.last_contact, today) >= SILENT_DAYS;
  }
  return false;
}

/** Earliest of due date and deadline. */
const dueOf = (t) => [t.due_date, t.deadline_date].filter(Boolean).sort()[0] || null;

/**
 * Where a task stands in the workflow:
 *   blocked - a task it depends on is open (or a blocker is open, or its status is Stuck);
 *   ready   - it depended on tasks that are now all done and it has not been started;
 *   null    - nothing special.
 */
function readiness(t) {
  if (!t || t.is_done) return null;
  if (t.dep_state === 'blocked' || (t.open_blocker_count || 0) > 0 || t.status === 'blocked') return 'blocked';
  if (t.dep_state === 'ready') return 'ready';
  return null;
}

/**
 * The order to work in: what can be done now first (blocked work last), then late, critical, due today, blocking
 * others, ready to start, higher priority, earlier date. Returns a new array.
 */
function workOrder(tasks, today) {
  const score = (t) => {
    const due = dueOf(t);
    return [
      readiness(t) === 'blocked' ? 1 : 0,
      due && due < today ? 0 : 1,
      t.priority === 1 ? 0 : 1,
      due === today ? 0 : 1,
      (t.downstream_count || 0) > 0 ? 0 : 1,
      readiness(t) === 'ready' ? 0 : 1,
      t.priority || 4,
      due || '9999-12-31',
      t.id || 0,
    ];
  };
  return [...tasks].sort((a, b) => {
    const x = score(a);
    const y = score(b);
    for (let i = 0; i < x.length; i += 1) {
      if (x[i] < y[i]) return -1;
      if (x[i] > y[i]) return 1;
    }
    return 0;
  });
}

/** One plain sentence saying why a task is the next thing to do. */
function nextReason(t, today) {
  const due = dueOf(t);
  if (due && due < today) {
    const n = daysBetween(due, today);
    return `It is ${n} day${n === 1 ? '' : 's'} late`;
  }
  if (t.priority === 1) return 'It is critical';
  if (due === today) return 'It is due today';
  if ((t.downstream_count || 0) > 0) return `${t.downstream_count} task${t.downstream_count === 1 ? '' : 's'} wait for it`;
  if (readiness(t) === 'ready') return 'Everything it waited for is done';
  return 'It is the most important open task';
}

/** Escalation rules: priority -> days late before the people above are told. Overridable with ESCALATION_RULES='{"1":1,"2":3}'. */
function escalationRules(env = process.env) {
  const base = { 1: 1, 2: 3 };
  try {
    const parsed = env.ESCALATION_RULES ? JSON.parse(env.ESCALATION_RULES) : null;
    if (parsed && typeof parsed === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(parsed)) {
        const p = parseInt(k, 10);
        const d = parseInt(v, 10);
        if (p >= 1 && p <= 4 && d >= 0) out[p] = d;
      }
      return out;
    }
  } catch (_) { /* a broken value keeps the defaults */ }
  return base;
}

module.exports = {
  CONTACT_STATUSES, CONTACT_LABELS, SILENT_DAYS, SETTLED, PENDING_KINDS,
  validDate, cleanWorkflow, followUpDue, readiness, workOrder, nextReason, escalationRules, daysBetween, dueOf,
};
