/** What a saved group filter may contain. Pure (no database), unit-tested. The app decides what each rule means. */

// A column: the task name, comments, a task field with no column of its own, or a board column's id.
const COLUMN = /^(name|comments|v:(progress|description|department|dependency)|[1-9]\d{0,9})$/;
const OPERATOR = /^[a-z0-9_]{1,20}$/;
const RULE_ID = /^[a-z0-9]{1,24}$/;
const MAX_RULES = 20;
const MAX_PICKS = 200;
const MAX_TEXT = 200;
const MAX_GROUP_KEY = 160;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max = MAX_TEXT) => typeof v === 'string' && v.length <= max;

const isGroupKey = (key) => isText(key, MAX_GROUP_KEY) && key.length > 0;

/** A typed value, a [from, to] pair, or picked values [{ key, label, color? }]; undefined when it is none of these. */
function cleanValue(v) {
  if (isText(v)) return v;
  if (!Array.isArray(v) || v.length > MAX_PICKS) return undefined;
  if (v.every((x) => isText(x))) return v;
  const picks = [];
  for (const p of v) {
    if (!isPlainObject(p) || !isText(p.key) || !isText(p.label)) return undefined;
    picks.push({ key: p.key, label: p.label, ...(isText(p.color, 30) ? { color: p.color } : {}) });
  }
  return picks;
}

const FLAGS = ['mine', 'overdue', 'week', 'hide_done'];
const COLUMN_ID = /^(name|[1-9]\d{0,9})$/;
const MAX_COLUMNS = 100;
const MAX_TICKS = 2000; // "Select all" on the task name ticks every task in the group
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * The board's own filters as kept for one group: { mine, overdue, week, hide_done, people, assign, done, cols }.
 * undefined when nothing is on; null means it is not one.
 */
function cleanView(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const k of FLAGS) if (raw[k] === true) out[k] = true;
  if (raw.people !== undefined) {
    if (!Array.isArray(raw.people) || raw.people.length > MAX_PICKS || !raw.people.every((id) => Number.isInteger(id) && id > 0)) return null;
    if (raw.people.length) out.people = raw.people;
  }
  if (raw.assign) {
    if (!['to_me', 'by_me', 'declined'].includes(raw.assign)) return null;
    out.assign = raw.assign;
  }
  if (raw.done) {
    if (isText(raw.done, 20)) out.done = raw.done;
    else if (isPlainObject(raw.done) && isDay(raw.done.from) && isDay(raw.done.to)) out.done = { from: raw.done.from, to: raw.done.to };
    else return null;
  }
  if (raw.cols !== undefined) {
    if (!isPlainObject(raw.cols) || Object.keys(raw.cols).length > MAX_COLUMNS) return null;
    const cols = {};
    for (const [id, keys] of Object.entries(raw.cols)) {
      if (!COLUMN_ID.test(id) || !Array.isArray(keys) || keys.length > MAX_TICKS || !keys.every((k) => isText(k))) return null;
      if (keys.length) cols[id] = keys;
    }
    if (Object.keys(cols).length) out.cols = cols;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The filter to store: { join, rules: [{ id, col, op, value? }], view? }. {} means nothing to store (no conditions);
 * null means the input is not a filter.
 */
function cleanGroupFilter(raw) {
  if (raw === null) return {};
  if (!isPlainObject(raw) || !Array.isArray(raw.rules) || raw.rules.length > MAX_RULES) return null;
  if (!['and', 'or'].includes(raw.join)) return null;
  const rules = [];
  for (const r of raw.rules) {
    if (!isPlainObject(r) || !RULE_ID.test(String(r.id)) || !COLUMN.test(String(r.col)) || !OPERATOR.test(String(r.op))) return null;
    const rule = { id: String(r.id), col: String(r.col), op: String(r.op) };
    if (r.value !== undefined && r.value !== null) {
      const value = cleanValue(r.value);
      if (value === undefined) return null;
      rule.value = value;
    }
    rules.push(rule);
  }
  const view = cleanView(raw.view);
  if (view === null) return null;
  if (view) return { join: raw.join, rules, view };
  return rules.length ? { join: raw.join, rules } : {};
}

module.exports = { cleanGroupFilter, isGroupKey, MAX_RULES };
