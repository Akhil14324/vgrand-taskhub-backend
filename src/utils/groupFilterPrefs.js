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

/**
 * The filter to store: { join, rules: [{ id, col, op, value? }] }. {} means nothing to store (no conditions);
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
  return rules.length ? { join: raw.join, rules } : {};
}

module.exports = { cleanGroupFilter, isGroupKey, MAX_RULES };
