/**
 * Automatic work carry-forward and daily follow-up (migration 107). Pure rules, no database; the job
 * (jobs/carryForward.js) and the routes use them, and carryForward.test.js checks them.
 *
 * At the end of the day every open department task or step that should go on tomorrow gets one `work_carry` row:
 *   stopped     - the person pressed "Stop for today" and wrote where they stopped and what comes next
 *   in_progress - it was being worked on and is not finished
 *   due         - it was due today and is not finished
 *   overdue     - it is already late (only when `include_overdue`)
 * Work that cannot go on is not carried: finished, waiting for approval, blocked by another task or an open blocker,
 * Stuck or On hold, or not due to start yet. Blocked work has its own lists and alerts.
 * The next working day the person responsible is reminded (once), nudged in the afternoon if they did not touch it,
 * and after `escalate_after` days in a row (and every as many days after) the people above them are told.
 */

const DEFAULTS = Object.freeze({
  enabled: true,
  carry_hour: 19,      // the day is closed from this hour (app time zone)
  remind_hour: 9,      // morning reminder
  followup_hour: 15,   // afternoon nudge when the carried work was not touched
  escalate_after: 3,   // days in a row before the people above are told
  include_overdue: true,
  skip_sundays: false, // when on, work stopped on Saturday is reminded on Monday
});

const REASONS = ['stopped', 'in_progress', 'due', 'overdue'];
const REASON_TEXT = {
  stopped: 'stopped for the day',
  in_progress: 'was in progress and not finished',
  due: 'was due and not finished',
  overdue: 'is late and still open',
};

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const parse = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (ymd, n) => fmt(parse(ymd) + n * 86400000);
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const weekday = (ymd) => new Date(parse(ymd)).getUTCDay(); // 0 = Sunday

function int(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback;
}

/** The settings as stored (anything missing or wrong falls back to the default). */
function cleanCarrySettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const out = {
    enabled: s.enabled === undefined ? DEFAULTS.enabled : !!s.enabled,
    carry_hour: int(s.carry_hour, 12, 23, DEFAULTS.carry_hour),
    remind_hour: int(s.remind_hour, 5, 12, DEFAULTS.remind_hour),
    followup_hour: int(s.followup_hour, 10, 20, DEFAULTS.followup_hour),
    escalate_after: int(s.escalate_after, 2, 14, DEFAULTS.escalate_after),
    include_overdue: s.include_overdue === undefined ? DEFAULTS.include_overdue : !!s.include_overdue,
    skip_sundays: s.skip_sundays === undefined ? DEFAULTS.skip_sundays : !!s.skip_sundays,
  };
  if (out.followup_hour <= out.remind_hour) out.followup_hour = Math.min(20, out.remind_hour + 4);
  return out;
}

/** The next working day after `ymd` (Sunday skipped when the settings say so). */
function nextWorkday(ymd, settings = DEFAULTS) {
  let d = addDays(ymd, 1);
  if (settings.skip_sundays && weekday(d) === 0) d = addDays(d, 1);
  return d;
}

const dueOf = (t) => {
  const dates = [t.due_date, t.deadline_date].filter(isYmd);
  return dates.length ? dates.sort()[0] : null;
};

/** Can this work go on at all? (finished, in review, blocked, stuck, on hold or not started yet: no) */
function canGoOn(t, nextDay) {
  if (!t || t.is_done) return false;
  if (t.status === 'in_review' || t.status === 'blocked' || t.status === 'on_hold') return false;
  if (t.dep_state === 'blocked' || (t.open_blocker_count || 0) > 0) return false;
  if (isYmd(t.start_date) && nextDay && t.start_date > nextDay) return false;
  return true;
}

/**
 * Why this task is carried from `today`, or null. `stop` is the person's own "Stop for today" row for today.
 */
function carryReason(t, { today, settings = DEFAULTS, stop = null } = {}) {
  const s = cleanCarrySettings(settings);
  // Someone who stopped it by hand was working on it, whatever its start date says.
  if (stop) return canGoOn(t, null) ? 'stopped' : null;
  if (!canGoOn(t, nextWorkday(today, s))) return null;
  if (t.status === 'in_progress') return 'in_progress';
  const due = dueOf(t);
  if (due === today) return 'due';
  if (due && due < today && s.include_overdue) return 'overdue';
  return null;
}

/** Days in a row: one more than the row that carried it into today, else 1. */
function streakAfter(prev, today) {
  return prev && prev.to_day === today && Number(prev.streak) > 0 ? Number(prev.streak) + 1 : 1;
}

/** Tell the people above at `escalate_after` days, then again every as many days. */
function shouldEscalate(streak, settings = DEFAULTS) {
  const every = cleanCarrySettings(settings).escalate_after;
  return streak >= every && (streak - every) % every === 0;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const quote = (s, n = 80) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}...` : t; };

/** One line about one carried item, for messages: where it stopped and what is next. */
function lineOf(item) {
  const bits = [];
  if (item.note) bits.push(`stopped at: ${quote(item.note)}`);
  if (item.next_step) bits.push(`next: ${quote(item.next_step)}`);
  if (!bits.length) bits.push(REASON_TEXT[item.reason] || 'not finished');
  if (item.streak > 1) bits.push(`carried ${plural(item.streak, 'day')}`);
  return `${item.title} (${bits.join('; ')})`;
}

/** The morning reminder for one person and one place: { title, body }. `place` names the department. */
function reminderOf(items, place = null) {
  if (!items.length) return null;
  if (items.length === 1) {
    const it = items[0];
    const from = isYmd(it.day) && isYmd(it.to_day) && daysBetween(it.day, it.to_day) > 1 ? it.day : 'yesterday';
    return { title: `Continue today: ${quote(it.title, 60)}`, body: `Carried from ${from}: ${lineOf(it)}.` };
  }
  const shown = items.slice(0, 3).map(lineOf).join('; ');
  return {
    title: `Continue today: ${plural(items.length, 'task')}${place ? ` in ${place}` : ''}`,
    body: `${shown}${items.length > 3 ? `; and ${items.length - 3} more` : ''}.`,
  };
}

/** The afternoon nudge when carried work was not touched since the morning. */
function followupOf(items, place = null) {
  if (!items.length) return null;
  if (items.length === 1) return { title: `Still waiting: ${quote(items[0].title, 60)}`, body: `Nothing has moved on it since this morning's reminder. ${lineOf(items[0])}.` };
  return {
    title: `Still waiting: ${plural(items.length, 'carried task')}${place ? ` in ${place}` : ''}`,
    body: `Nothing has moved on these since this morning: ${items.slice(0, 3).map((i) => i.title).join(', ')}${items.length > 3 ? ` and ${items.length - 3} more` : ''}.`,
  };
}

/** The message to the people above when work keeps being carried. */
function escalationOf(item) {
  return {
    title: `Carried forward ${plural(item.streak, 'day')} in a row`,
    body: `${item.title} (${item.person_name || 'no owner'})${item.note ? `, last stopped at: ${quote(item.note)}` : ''}.`,
  };
}

/** Text of a "Stop for today" entry, trimmed. */
function cleanStop(body = {}, { today, settings = DEFAULTS } = {}) {
  const note = String(body.note || '').trim().slice(0, 1000);
  const nextStep = String(body.next_step || '').trim().slice(0, 500);
  const fallback = nextWorkday(today, cleanCarrySettings(settings));
  let resume = isYmd(body.resume_on) ? body.resume_on : fallback;
  if (resume <= today) return { error: 'Pick a day after today to go on' };
  if (daysBetween(today, resume) > 60) return { error: 'Pick a day within the next two months' };
  return { note: note || null, next_step: nextStep || null, resume_on: resume };
}

module.exports = {
  DEFAULTS, REASONS, REASON_TEXT,
  cleanCarrySettings, nextWorkday, carryReason, canGoOn, streakAfter, shouldEscalate,
  reminderOf, followupOf, escalationOf, lineOf, cleanStop, dueOf, addDays, daysBetween,
};
