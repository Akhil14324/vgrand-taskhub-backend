// Pure readers for the fields of a to-do. Moved out of routes/todos.js unchanged so the web routes, the MCP server and
// the services read input the same way.
const RECURRENCES = ['daily', 'weekdays', 'weekly', 'monthly'];
// Minutes before the due time at which an extra reminder may fire.
const REMINDER_OFFSETS = [5, 10, 15, 30, 60, 120, 1440, 2880];

function parsePriority(value, fallback = 4) {
  const n = parseInt(value, 10);
  return n >= 1 && n <= 4 ? n : fallback;
}

function parseDate(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parseTime(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseDuration(value) {
  if (value === null || value === '' || value === undefined) return null;
  const n = parseInt(value, 10);
  return n >= 1 && n <= 14400 ? n : null;
}

const REMIND_REPEATS = ['daily', 'weekly', 'monthly'];

/** The stand-alone reminder: a date, a time, and an optional repeat. Needs both date and time to count. */
function parseReminder(body, current = {}) {
  const date = body.remind_date !== undefined ? parseDate(body.remind_date) : (current.remind_date || null);
  const time = body.remind_time !== undefined ? parseTime(body.remind_time) : (current.remind_time || null);
  const repeat = body.remind_repeat !== undefined
    ? (REMIND_REPEATS.includes(body.remind_repeat) ? body.remind_repeat : null)
    : (current.remind_repeat || null);
  if (!date || !time) return { date: null, time: null, repeat: null };
  return { date, time, repeat };
}

function parseOffsets(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((n) => REMINDER_OFFSETS.includes(n)))].sort((a, b) => a - b);
}

module.exports = {
  RECURRENCES, REMINDER_OFFSETS, parsePriority, parseDate, parseTime, parseDuration, parseReminder, parseOffsets,
};
