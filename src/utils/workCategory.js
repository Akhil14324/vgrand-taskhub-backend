/**
 * Work categories of a department's tasks. Pure rules, unit-tested. Computed on every read from the task records
 * (nothing is copied, moved or re-parented), so a task made anywhere appears at once.
 *
 * Every task and step counts exactly once and lands in one category, or in "Needs classification":
 *   1. a manager's choice on it or on a task above it
 *   2. the top task it sits under (a top task with steps is a work category)
 *   3. for a loose task, the one trade or kind of work its title names
 */

const NEEDS = 'Needs classification';

// Trades win over kinds of work: "Fire NOC application" is Fire Safety work, not just an approval.
const TRADES = [
  ['Electrical', /\b(electric\w*|wiring|transformer|dg set)\b/i],
  ['Fire Safety', /\b(fire|sprinkler\w*|hydrant\w*)\b/i],
  ['Plumbing', /\b(plumb\w*|drainage|sewage|sanitary)\b/i],
  ['Medical Oxygen', /\b(oxygen|medical gas|mgps)\b/i],
  ['HVAC', /\b(hvac|air[ -]?condition\w*|ventilation|ahu|chiller\w*)\b/i],
];
const KINDS = [
  ['Architecture', /\b(architect\w*)\b/i],
  ['Civil Construction', /\b(civil|foundation|excavation|brickwork|masonry|plaster\w*|slab|concrete)\b/i],
  ['Equipment Procurement', /\b(equipment|icu|radiology|x-?ray|ultrasound|laboratory|ventilator\w*|procure\w*)\b/i],
  ['Permissions and Licences', /\b(permission\w*|permit\w*|licen[cs]\w*|noc|approval from|certificate|authori[sz]ation)\b/i],
  ['Interiors and Handover', /\b(interior\w*|flooring|ceiling|painting|furniture|signage|snag\w*|handover)\b/i],
  ['Administration', /\b(admin\w*|stationery|housekeeping)\b/i],
];

const only = (list, text) => {
  const hits = list.filter(([, rx]) => rx.test(text || ''));
  return hits.length === 1 ? hits[0] : hits.length ? null : undefined;
};
/** The one group a title names: [name, rx], or null when it names none or several. */
function groupOf(title) {
  const trade = only(TRADES, title);
  if (trade !== undefined) return trade;
  return only(KINDS, title) || null;
}

/**
 * items: [{ id, parent_id, title, chosen }] (`chosen` = a manager's category). Returns Map id -> { category, source },
 * category null when it needs classification.
 */
function categorize(items) {
  const byId = new Map(items.map((t) => [t.id, t]));
  const parents = new Set(items.map((t) => t.parent_id).filter((id) => byId.has(id)));
  const chain = (t) => {
    const up = [t];
    const seen = new Set([t.id]);
    let at = t;
    while (at.parent_id && byId.has(at.parent_id) && !seen.has(at.parent_id)) {
      at = byId.get(at.parent_id);
      seen.add(at.id);
      up.push(at);
    }
    return up;
  };

  const out = new Map();
  for (const t of items) {
    const up = chain(t);
    const chosen = up.find((x) => x.chosen);
    if (chosen) { out.set(t.id, { category: chosen.chosen, source: 'chosen' }); continue; }
    // Under a general task ("Construction"), the trade's own task with steps is the category.
    const root = [...up].reverse().find((x) => parents.has(x.id) && only(TRADES, x.title)) || up[up.length - 1];
    const g = groupOf(root.title);
    if (parents.has(root.id)) {
      out.set(t.id, { category: g ? g[0] : root.title.trim(), source: 'structure' });
    } else if (g) {
      out.set(t.id, { category: g[0], source: 'title' });
    } else {
      out.set(t.id, { category: null, source: null });
    }
  }
  return out;
}

const day = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

/** May this task be worked on today? (A task with open steps is worked on through its steps.) */
function actionable(t, today, openParents) {
  return !t.is_done && !openParents.has(t.id) && t.dep_state !== 'blocked' && !t.open_blocker_count
    && !['blocked', 'on_hold', 'in_review'].includes(t.status) && !(day(t.start_date) && day(t.start_date) > today);
}

const order = (a, b) => (a.priority || 4) - (b.priority || 4)
  || (day(a.due_date) || '9999').localeCompare(day(b.due_date) || '9999') || a.id - b.id;

/**
 * The department's categories: [{ name, needs_classification, total, todo: [ids], pending: [ids], done: [ids] }],
 * plus `category` on each item. todo = the three to do now; pending = every other unfinished one.
 */
function buildCategories(items, today) {
  const map = categorize(items);
  const openParents = new Set(items.filter((t) => !t.is_done && t.parent_id).map((t) => t.parent_id));
  const groups = new Map();
  for (const t of items) {
    const name = map.get(t.id).category;
    const key = name ? name.toLowerCase() : '';
    if (!groups.has(key)) groups.set(key, { name: name || NEEDS, needs_classification: !name, items: [] });
    groups.get(key).items.push(t);
  }
  const categories = [...groups.values()].map((g) => {
    const top = g.items.filter((t) => actionable(t, today, openParents)).sort(order).slice(0, 3).map((t) => t.id);
    return {
      name: g.name,
      needs_classification: g.needs_classification,
      total: g.items.length,
      todo: top,
      pending: g.items.filter((t) => !t.is_done && !top.includes(t.id)).sort(order).map((t) => t.id),
      done: g.items.filter((t) => t.is_done).map((t) => t.id),
    };
  }).sort((a, b) => Number(b.needs_classification) - Number(a.needs_classification) || a.name.localeCompare(b.name));
  const tasks = items.map((t) => ({ ...t, category: map.get(t.id).category, category_source: map.get(t.id).source }));
  return { categories, tasks };
}

module.exports = { NEEDS, groupOf, categorize, actionable, buildCategories };
