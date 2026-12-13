/** What a saved column order may contain. Pure (no database), unit-tested. */

// A table view, e.g. "board:12:view:34" or "monitor:7:view:0".
const TABLE_KEY = /^[a-z0-9:_-]{1,80}$/;
// "name" (the task column), "comments", or a board column's id.
const COLUMN_KEY = /^(name|comments|[1-9]\d{0,9})$/;
const MAX_COLUMNS = 300;

const isTableKey = (key) => typeof key === 'string' && TABLE_KEY.test(key);

/** The order to store: [] means "back to the default" (nothing stored); null means the input is not a column order. */
function cleanColumnOrder(raw) {
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_COLUMNS) return null;
  const keys = raw.map((k) => String(k));
  if (keys.some((k) => !COLUMN_KEY.test(k))) return null;
  return [...new Set(keys)];
}

module.exports = { isTableKey, cleanColumnOrder };
