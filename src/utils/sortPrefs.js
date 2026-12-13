/** What saved sort preferences may contain. Pure (no database), unit-tested. */

// A column: the task name, comments, a task field with no column of its own, or a board column's id.
const COLUMN = /^(name|comments|v:(progress|description|department|dependency)|[1-9]\d{0,9})$/;
// Which option of that column, e.g. "az", "overdue", "custom". The app owns the list.
const OPTION = /^[a-z_]{1,20}$/;
const MAX_LEVELS = 8;
const MAX_GROUPS = 200;
const MAX_ORDER = 200;
const MAX_TEXT = 120;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** A list of { col, by, order? }, one per column, or null when it is not one. */
function cleanConditions(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_LEVELS) return null;
  const out = [];
  for (const c of raw) {
    if (!isPlainObject(c) || typeof c.col !== 'string' || typeof c.by !== 'string') return null;
    if (!COLUMN.test(c.col) || !OPTION.test(c.by)) return null;
    if (out.some((x) => x.col === c.col)) continue;
    const level = { col: c.col, by: c.by };
    if (c.order !== undefined) {
      if (!Array.isArray(c.order) || c.order.length > MAX_ORDER) return null;
      if (c.order.some((k) => typeof k !== 'string' || k.length > MAX_TEXT)) return null;
      level.order = [...new Set(c.order)];
    }
    out.push(level);
  }
  return out;
}

/**
 * The preferences to store: { board?: [...], groups?: { gid: [...] } }. An empty list is kept (it means "unsorted
 * here", which is not the same as "use the default"). {} means nothing to store; null means the input is not valid.
 */
function cleanSortPrefs(raw) {
  if (raw === null) return {};
  if (!isPlainObject(raw)) return null;
  const out = {};
  if (raw.board !== undefined) {
    const board = cleanConditions(raw.board);
    if (!board) return null;
    out.board = board;
  }
  if (raw.groups !== undefined) {
    if (!isPlainObject(raw.groups)) return null;
    const keys = Object.keys(raw.groups);
    if (keys.length > MAX_GROUPS) return null;
    const groups = [];
    for (const key of keys) {
      const list = cleanConditions(raw.groups[key]);
      if (!list || !key || key.length > MAX_TEXT) return null;
      groups.push([key, list]);
    }
    if (groups.length) out.groups = Object.fromEntries(groups);
  }
  return out;
}

module.exports = { cleanSortPrefs, MAX_LEVELS };
