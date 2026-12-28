/**
 * Daily accountability rules (migration 118). Pure: every function that depends on the time takes "now" as an argument.
 * While `enabled` is false nothing here changes what the app does.
 */
const { APP_TIMEZONE } = require('./recurrence');

const DEFAULTS = Object.freeze({
  enabled: false,
  start_date: null,                // set when turned on; nothing before it counts as missed
  lock_time: '22:00',
  own_time: '11:00',               // one reminder to say what of today's plate is yours
  remind_times: ['20:00', '21:15'],
  manager_alert_time: '22:05',
  working_days: [1, 2, 3, 4, 5, 6], // ISO: 1 = Monday ... 7 = Sunday
  dept_tasks_on_lead_list: true,
  followup_after_days: 2,
  exempt_user_ids: [],
});

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const isoDay = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay() || 7;

const ints = (v, lo, hi) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= lo && n <= hi))].sort((a, b) => a - b);

/** The settings as stored (anything missing or wrong falls back to the default). */
function cleanReportSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const time = (v, d) => (typeof v === 'string' && TIME.test(v) ? v : d);
  const days = ints(s.working_days, 1, 7);
  const reminds = Array.isArray(s.remind_times) ? [...new Set(s.remind_times.filter((t) => typeof t === 'string' && TIME.test(t)))].sort() : null;
  const after = Number(s.followup_after_days);
  return {
    enabled: s.enabled === true,
    start_date: typeof s.start_date === 'string' && DATE.test(s.start_date) ? s.start_date : null,
    lock_time: time(s.lock_time, DEFAULTS.lock_time),
    own_time: time(s.own_time, DEFAULTS.own_time),
    remind_times: reminds ? reminds : [...DEFAULTS.remind_times],
    manager_alert_time: time(s.manager_alert_time, DEFAULTS.manager_alert_time),
    working_days: days.length ? days : [...DEFAULTS.working_days],
    dept_tasks_on_lead_list: s.dept_tasks_on_lead_list !== false,
    followup_after_days: Number.isInteger(after) && after >= 1 && after <= 14 ? after : DEFAULTS.followup_after_days,
    exempt_user_ids: ints(s.exempt_user_ids, 1, 2 ** 31 - 1),
  };
}

/** The server's clock, in one place so tests can set it. */
const clock = { now: () => new Date() };

/** `instant` as the app's time zone sees it: { date: 'YYYY-MM-DD', minutes: since midnight }. */
function nowIn(instant = clock.now(), timeZone = APP_TIMEZONE) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const isWorkingDay = (ymd, s) => s.working_days.includes(isoDay(ymd));

/** The next / previous working day. */
function workingDayFrom(ymd, s, step) {
  const d = new Date(`${ymd}T00:00:00Z`);
  do { d.setUTCDate(d.getUTCDate() + step); } while (!isWorkingDay(d.toISOString().slice(0, 10), s));
  return d.toISOString().slice(0, 10);
}
const nextWorkingDay = (ymd, s) => workingDayFrom(ymd, s, 1);

/** Does a report count on this day? */
const countsOn = (ymd, s) => !!s.enabled && !!s.start_date && ymd >= s.start_date && isWorkingDay(ymd, s);

/**
 * What is due right now. `remind`: the reminder slots already reached and not past the lock (the job sends one
 * message for all of them, so a server that was down never sends two at once). `manager`: time to tell managers.
 */
function dueNotices(now, s) {
  if (!countsOn(now.date, s)) return { remind: [], manager: false };
  const before = now.minutes < minutesOf(s.lock_time);
  return {
    remind: before ? s.remind_times.filter((t) => now.minutes >= minutesOf(t)) : [],
    manager: now.minutes >= minutesOf(s.manager_alert_time),
  };
}

/** Nobody can reopen a locked day. This is the only place that decides it. */
const canReopen = () => false;

/**
 * Is `ymd` closed for changes? After `lock_time` on a day, that day and every earlier one are. Days not yet reached
 * stay open for planning. Never while accountability is off.
 */
function isLocked(ymd, now, s) {
  if (!s.enabled || canReopen()) return false;
  return ymd < now.date || (ymd === now.date && now.minutes >= minutesOf(s.lock_time));
}

/** The working days from `start_date` to the last locked one, oldest first (at most the last `back` days). */
function lockedDays(now, s, back = 31) {
  if (!s.enabled || !s.start_date) return [];
  const out = [];
  for (let d = new Date(`${now.date}T00:00:00Z`), i = 0; i < back; i += 1, d.setUTCDate(d.getUTCDate() - 1)) {
    const ymd = d.toISOString().slice(0, 10);
    if (ymd < s.start_date) break;
    if (isLocked(ymd, now, s) && isWorkingDay(ymd, s)) out.unshift(ymd);
  }
  return out;
}

module.exports = { nextWorkingDay, clock, canReopen, isLocked, lockedDays, DEFAULTS, cleanReportSettings, nowIn, isWorkingDay, countsOn, dueNotices, minutesOf, isoDay };
