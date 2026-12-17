/**
 * Vendor follow-ups (migration 106), pure so they can be tested. Vendors and contractors never use the app: every
 * vendor task has an internal owner (assignee), a person who talks to the vendor (workflow.coordinator_id, else the
 * owner) and maybe an approver (workflow.approver_id). This module decides, for each open vendor task, whether
 * someone has to get in touch, how soon, why, and what other work waits on it. It is used by the Vendor Follow-up
 * Centre (services/vendorCentre.js) and by the hourly alerts (jobs/workflowAlerts.js), so both say the same thing.
 *
 * Communication status (workflow.contact_status) is kept apart from the task's own status: a confirmed or resolved
 * conversation never finishes the task and never unlocks what waits for it. Only finishing (and approving) does.
 */
const { CONTACT_LABELS, SETTLED, daysBetween, dueOf } = require('./workflowInfo');

const CATEGORIES = ['contact_now', 'yesterday', 'today', 'awaiting', 'scheduled', 'important_later', 'later'];
const CATEGORY_LABELS = {
  contact_now: 'Contact immediately',
  yesterday: "Yesterday's pending follow-ups",
  today: 'Contact today',
  awaiting: 'Awaiting vendor response',
  scheduled: 'Scheduled follow-ups',
  important_later: 'Important but not now',
  later: 'Later',
  settled: 'Nothing pending',
};

// Alert kinds; each can be switched off in the reminder settings.
const KINDS = ['needs_contact', 'response_pending', 'follow_up_due', 'commitment_missed', 'coordination_incomplete',
  'document_pending', 'yesterday_unfinished', 'vendor_blocking'];

const DEFAULT_SETTINGS = {
  response_days: 2, // an unanswered message is chased after this many days
  contact_before_days: 7, // a vendor not yet contacted is flagged this long before the task is due
  docs_before_days: 3, // pending drawings / quotations are chased this long before the task is due
  coordination_before_days: 3, // unfinished coordination with partners, this long before the task is due
  from_hour: 9,
  to_hour: 12,
  kinds: Object.fromEntries(KINDS.map((k) => [k, true])),
};

const int = (v, min, max, fallback) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** Reminder settings with defaults filled in; anything unknown or out of range falls back. */
function cleanSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  const out = {
    response_days: int(s.response_days, 1, 30, DEFAULT_SETTINGS.response_days),
    contact_before_days: int(s.contact_before_days, 0, 60, DEFAULT_SETTINGS.contact_before_days),
    docs_before_days: int(s.docs_before_days, 0, 60, DEFAULT_SETTINGS.docs_before_days),
    coordination_before_days: int(s.coordination_before_days, 0, 60, DEFAULT_SETTINGS.coordination_before_days),
    from_hour: int(s.from_hour, 0, 23, DEFAULT_SETTINGS.from_hour),
    to_hour: int(s.to_hour, 1, 24, DEFAULT_SETTINGS.to_hour),
    kinds: {},
  };
  if (out.to_hour <= out.from_hour) out.to_hour = Math.min(24, out.from_hour + 1);
  for (const k of KINDS) out.kinds[k] = s.kinds && typeof s.kinds[k] === 'boolean' ? s.kinds[k] : true;
  return out;
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function dayLabel(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!Number.isFinite(dt.getTime())) return String(ymd);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()]} ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const PRIORITY_WORD = { 1: 'Critical', 2: 'High', 3: 'Medium', 4: 'Low' };

/** Is this a task about an outside vendor or contractor? */
function isVendorTask(t) {
  const w = t?.workflow;
  return !!(w && (w.vendor_id || w.contractor_id || w.vendor || w.contact_name));
}

/** Who to get in touch with: the task's own contact person first, then the vendor profile. */
function whomOf(t) {
  const w = t.workflow || {};
  const v = t.vendor || {};
  const c = t.contractor || {};
  const company = v.name || w.vendor || c.name || null;
  const person = w.contact_name || v.contact_name || null;
  const phone = w.contact_phone || v.phone || c.phone || null;
  return {
    vendor_id: w.vendor_id || null,
    contractor_id: w.contractor_id || null,
    company,
    kind: v.kind || (c.name && !v.name ? 'contractor' : 'vendor'),
    contractor: c.name || null,
    person,
    phone,
    whatsapp: v.whatsapp || phone,
    email: w.contact_email || v.email || c.email || null,
    label: [person, company].filter(Boolean).join(' at ') || 'the vendor',
  };
}

/**
 * Everything the Centre and the alerts need about one vendor task. `t.dependents`: open tasks that wait for it,
 * { id, title, assignee_name, priority, due_date, other_open }. Returns null for a finished task.
 */
function assessFollowUp(t, { today, settings = DEFAULT_SETTINGS } = {}) {
  if (!t || t.is_done) return null;
  const s = cleanSettings(settings);
  const w = t.workflow || {};
  const status = w.contact_status || 'not_contacted';
  const settled = SETTLED.has(status);
  const whom = whomOf(t);
  const who = whom.company || whom.person || 'the vendor';
  const due = dueOf(t);
  const daysToDue = due ? daysBetween(today, due) : null;
  const yesterday = addDays(today, -1);
  const deps = (t.dependents || []).filter((d) => !d.is_done);
  const critical = deps.filter((d) => d.priority === 1);
  const soonDep = deps.find((d) => d.due_date && daysBetween(today, d.due_date) <= 3);
  const overdue = daysToDue != null && daysToDue < 0;
  const missedBy = w.committed_date && w.committed_date < today ? daysBetween(w.committed_date, today) : 0;
  const pendingDocs = (w.pending || []).filter((p) => !p.done && (p.kind === 'drawing' || p.kind === 'quotation'));
  const openPartners = (w.partners || []).filter((p) => !p.done);
  const silentDays = w.last_contact ? daysBetween(w.last_contact, today) : null;
  const reasons = [];
  const add = (kind, level, text) => { if (s.kinds[kind] !== false) reasons.push({ kind, level, text }); };

  if (missedBy > 0) {
    add('commitment_missed', 'now', `${who} promised it for ${dayLabel(w.committed_date)} and missed it by ${plural(missedBy, 'day')}`);
  }
  // Recently contacted with the next step already booked (a follow-up, a promised date or a meeting ahead): the
  // vendor is in hand, so holding up other work is no reason to call again until that day.
  const booked = (w.follow_up && w.follow_up > today) || (w.committed_date && w.committed_date >= today) || (w.meeting_date && w.meeting_date >= today);
  const inHand = !overdue && missedBy === 0 && silentDays != null && silentDays < s.response_days && booked;
  if (deps.length && !inHand && (!settled || overdue || missedBy > 0)) {
    const names = deps.slice(0, 3).map((d) => `"${d.title}"`).join(', ');
    const level = critical.length || soonDep || overdue || missedBy > 0 ? 'now' : 'today';
    add('vendor_blocking', level, `${plural(deps.length, 'task')} cannot start until this is done: ${names}${deps.length > 3 ? '…' : ''}`);
  }
  if (status === 'not_contacted' && (t.status === 'in_progress' || (daysToDue != null ? daysToDue <= s.contact_before_days : deps.length > 0))) {
    add('needs_contact', daysToDue != null && daysToDue <= 1 ? 'now' : 'today',
      `${who} has not been contacted yet${daysToDue != null ? (overdue ? ` and the task is ${plural(-daysToDue, 'day')} late` : `, and the task is due ${daysToDue === 0 ? 'today' : `in ${plural(daysToDue, 'day')}`}`) : ''}`);
  }
  if (!settled && w.follow_up && w.follow_up <= today) {
    const late = daysBetween(w.follow_up, today);
    add('follow_up_due', late > 0 ? 'yesterday' : 'today', late > 0 ? `The follow-up was due ${dayLabel(w.follow_up)} and has not been done` : 'The follow-up is due today');
  } else if (status === 'follow_up_required' && !w.follow_up) {
    add('follow_up_due', 'today', 'A follow-up is marked as required');
  }
  if (status === 'awaiting_response' && silentDays != null && silentDays >= s.response_days && !(w.follow_up && w.follow_up > today)) {
    add('response_pending', 'today', `No answer from ${who} for ${plural(silentDays, 'day')}`);
  }
  if (pendingDocs.length && (overdue || (daysToDue != null && daysToDue <= s.docs_before_days))) {
    add('document_pending', overdue ? 'now' : 'today', `Still waiting for ${pendingDocs.map((p) => `${p.kind === 'drawing' ? 'the drawing' : 'the quotation'} "${p.text}"`).slice(0, 2).join(' and ')}`);
  }
  if (openPartners.length && daysToDue != null && daysToDue <= s.coordination_before_days) {
    add('coordination_incomplete', overdue ? 'now' : 'today', `Coordination is not finished with ${openPartners.map((p) => p.name).slice(0, 3).join(', ')}`);
  }
  if (due === yesterday || (w.follow_up === yesterday && !(w.last_contact && w.last_contact >= yesterday))) {
    add('yesterday_unfinished', 'yesterday', due === yesterday ? 'It was due yesterday and is still open' : "Yesterday's follow-up was not done");
  }

  let category;
  if (reasons.some((r) => r.level === 'now')) category = 'contact_now';
  else if (reasons.some((r) => r.level === 'yesterday')) category = 'yesterday';
  else if (reasons.length) category = 'today';
  else if (status === 'awaiting_response') category = 'awaiting';
  else if ((w.follow_up && w.follow_up > today) || (w.meeting_date && w.meeting_date >= today) || (w.committed_date && w.committed_date >= today)) category = 'scheduled';
  else if (settled) category = 'settled';
  else if ((t.priority || 4) <= 2 || deps.length) category = 'important_later';
  else category = 'later';

  const base = { contact_now: 300, yesterday: 200, today: 150, awaiting: 80, scheduled: 50, important_later: 40, later: 10, settled: 0 }[category];
  const score = base
    + ({ 1: 40, 2: 28, 3: 16, 4: 6 }[t.priority] || 6)
    + Math.min(40, deps.length * 8 + critical.length * 15 + Math.max(0, (t.downstream_count || 0) - deps.length) * 2)
    + Math.min(30, overdue ? -daysToDue * 3 : 0)
    + Math.min(40, missedBy * 4)
    - (daysToDue != null && daysToDue > 0 ? Math.min(14, daysToDue) : 0);

  const urgency = category === 'contact_now' ? 'Immediately' : category === 'yesterday' ? 'Overdue since yesterday'
    : category === 'today' ? 'Today' : category === 'awaiting' ? 'Waiting for them' : category === 'scheduled' ? 'On a set day' : 'No rush';
  const unlocks = deps.filter((d) => !(d.other_open > 0));
  const after = deps.length
    ? `When this task is finished${t.needs_review || w.approver_id ? ' and approved' : ''}, ${unlocks.length ? `${plural(unlocks.length, 'task')} can start (${unlocks.slice(0, 3).map((d) => `"${d.title}"${d.assignee_name ? ` for ${d.assignee_name}` : ''}`).join(', ')}) and their owners are told` : 'the tasks waiting for it still wait for other work'}. Contacting the vendor alone does not start them.`
    : null;

  return {
    category,
    category_label: CATEGORY_LABELS[category],
    urgency,
    score,
    status,
    status_label: CONTACT_LABELS[status] || CONTACT_LABELS.not_contacted,
    reasons,
    why: reasons[0]?.text || (status === 'awaiting_response' ? `Waiting for ${who} to answer` : w.next_action || null),
    whom,
    next_action: nextActionOf(t, { reasons, status, who, pendingDocs }),
    affected: deps.map((d) => ({ id: d.id, title: d.title, owner: d.assignee_name || null, priority: d.priority, due_date: d.due_date || null, waits_for_more: d.other_open || 0 })),
    after,
    missed_by: missedBy,
    due,
    follow_up: w.follow_up || null,
    meeting: w.meeting_date ? { date: w.meeting_date, time: w.meeting_time || null } : null,
    committed_date: w.committed_date || null,
    pending: (w.pending || []).filter((p) => !p.done),
  };
}

/** What to do now, in words; a typed "next action" wins. */
function nextActionOf(t, { reasons, status, who, pendingDocs }) {
  const w = t.workflow || {};
  if (w.next_action) return w.next_action;
  const kinds = new Set(reasons.map((r) => r.kind));
  if (kinds.has('commitment_missed')) return `Ask ${who} for a firm new date`;
  if (kinds.has('document_pending') && pendingDocs[0]) return `Get ${pendingDocs[0].kind === 'drawing' ? 'the drawing' : 'the quotation'} "${pendingDocs[0].text}" from ${who}`;
  if (status === 'not_contacted') return `Contact ${who} and agree what is needed and by when`;
  if (status === 'awaiting_response' || kinds.has('response_pending')) return `Chase ${who} for an answer`;
  if (kinds.has('coordination_incomplete')) return 'Finish the coordination with the partners listed';
  if (status === 'meeting_scheduled') return `Prepare for the meeting with ${who}`;
  return `Follow up with ${who}`;
}

/** One alert for one task: whom to contact, why, how urgent, what else is affected. Null when nothing is due. */
function alertOf(t, a) {
  if (!a || !['contact_now', 'yesterday', 'today'].includes(a.category)) return null;
  const who = a.whom.label;
  const urgent = a.category === 'contact_now' ? 'Contact now' : a.category === 'yesterday' ? 'Overdue follow-up' : 'Contact today';
  const lines = [
    `Why: ${a.reasons.map((r) => r.text).join('; ')}.`,
    `Urgency: ${a.urgency}${t.priority ? ` · ${PRIORITY_WORD[t.priority]} task` : ''}${a.due ? ` · due ${dayLabel(a.due)}` : ''}.`,
    a.affected.length ? `Affects: ${a.affected.slice(0, 3).map((d) => `${d.title}${d.owner ? ` (${d.owner})` : ''}`).join(', ')}${a.affected.length > 3 ? ` and ${a.affected.length - 3} more` : ''}.` : null,
    a.whom.phone ? `Phone: ${a.whom.phone}.` : null,
    `Next: ${a.next_action}.`,
  ].filter(Boolean);
  return {
    title: `${urgent}: ${who}`,
    body: `${t.title}. ${lines.join(' ')}`,
    level: a.category,
    kinds: a.reasons.map((r) => r.kind),
  };
}

/**
 * The Follow-up Centre from vendor tasks (each with dependents, vendor, contractor and people names filled in).
 * Returns { items, order, sections, panels, next, counts }.
 */
function buildCentre(tasks, { today, settings = DEFAULT_SETTINGS } = {}) {
  const items = [];
  for (const t of tasks) {
    if (!isVendorTask(t) || t.is_done) continue;
    const f = assessFollowUp(t, { today, settings });
    if (f) items.push({ ...t, followup: f });
  }
  items.sort((a, b) => b.followup.score - a.followup.score || String(a.followup.due || '9999').localeCompare(String(b.followup.due || '9999')) || a.id - b.id);
  const ids = (pred) => items.filter(pred).map((t) => t.id);
  const sections = Object.fromEntries(CATEGORIES.map((c) => [c, ids((t) => t.followup.category === c)]));
  const in14 = addDays(today, 14);
  const panels = {
    missed: ids((t) => t.followup.missed_by > 0),
    blockers: ids((t) => t.followup.affected.length > 0 && (t.followup.affected.some((d) => d.priority === 1) || t.followup.category === 'contact_now')),
    meetings: items.filter((t) => t.followup.meeting && t.followup.meeting.date >= today && t.followup.meeting.date <= in14)
      .sort((a, b) => `${a.followup.meeting.date} ${a.followup.meeting.time || ''}`.localeCompare(`${b.followup.meeting.date} ${b.followup.meeting.time || ''}`))
      .map((t) => t.id),
    approvals: ids((t) => t.status === 'in_review'),
    today_followups: ids((t) => t.followup.follow_up === today),
  };
  const first = items.find((t) => ['contact_now', 'yesterday', 'today'].includes(t.followup.category)) || items.find((t) => t.followup.category !== 'settled');
  const counts = Object.fromEntries([...CATEGORIES, 'settled'].map((c) => [c, items.filter((t) => t.followup.category === c).length]));
  for (const [k, v] of Object.entries(panels)) counts[k] = v.length;
  return { items, order: items.map((t) => t.id), sections, panels, next: first ? { id: first.id, text: first.followup.next_action, why: first.followup.why } : null, counts };
}

const VENDOR_KINDS = ['vendor', 'contractor', 'consultant'];
const CHANNELS = ['call', 'whatsapp', 'email', 'meeting', 'site_visit', 'other'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()-]{5,20}$/;
const clip = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * A vendor profile from a form. `partial`: only the keys sent change (PATCH). Returns { value } or { error }.
 */
function cleanVendor(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object') return { error: 'Send the vendor details' };
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const out = {};
  if (!partial || has('name')) {
    out.name = clip(input.name, 160);
    if (!out.name) return { error: 'Give the vendor a name' };
  }
  if (!partial || has('kind')) {
    const k = input.kind || 'vendor';
    if (!VENDOR_KINDS.includes(k)) return { error: 'Pick vendor, contractor or consultant' };
    out.kind = k;
  }
  for (const [k, max] of [['trade', 80], ['contact_name', 120]]) if (!partial || has(k)) out[k] = clip(input[k], max) || null;
  if (!partial || has('notes')) out.notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 4000) || null : null;
  for (const k of ['phone', 'whatsapp']) {
    if (partial && !has(k)) continue;
    const v = clip(input[k], 20);
    if (v && !PHONE_RE.test(v)) return { error: `That ${k === 'phone' ? 'phone' : 'WhatsApp'} number does not look right` };
    out[k] = v || null;
  }
  if (!partial || has('email')) {
    const e = clip(input.email, 160);
    if (e && !EMAIL_RE.test(e)) return { error: 'That email address does not look right' };
    out.email = e || null;
  }
  return { value: out };
}

/** Digits for a wa.me link: an Indian 10-digit number gets 91 in front. */
function whatsappDigits(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return null;
  return d.length === 10 ? `91${d}` : d;
}

module.exports = {
  VENDOR_KINDS, CHANNELS, cleanVendor, whatsappDigits,
  CATEGORIES, CATEGORY_LABELS, KINDS, DEFAULT_SETTINGS,
  cleanSettings, isVendorTask, whomOf, assessFollowUp, alertOf, buildCentre, dayLabel, addDays,
};
