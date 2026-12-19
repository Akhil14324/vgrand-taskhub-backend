/**
 * Top 3 per work category (department To-do view). Pure, tested in focusQueue.test.js; worked out on every request
 * by services/departmentPlan.js on top of utils/executionOrder.js, so nothing about the order is stored.
 *
 * A work category is a top-level task of the department that has steps under it (Electrical, Fire safety ...).
 * Top-level tasks without steps share one "Other tasks" category (id null). Inside each category:
 *
 *   todo     at most `limit` (3) pieces of work that can be done now, best first: open, no open steps of their own,
 *            and ranked by executionOrder (ready, not stopped for today, not just waiting for a vendor's answer).
 *            A manager's order override moves a task through its score, but never past a dependency: blocked work
 *            has no rank and can never take a place.
 *   pending  every other open piece of work, each with why it waits (`queue[id]`):
 *              slot      can start, waiting for a To-do place ("Number N in line")
 *              blocked   waits for another task, an open blocker or is on hold / stuck
 *              vendor    waits for a vendor's answer (a follow-up that is due makes it eligible instead)
 *              scheduled starts on a later day, or was stopped for today and goes on later
 *              approval  sent for approval; what waits for it stays blocked until it is approved
 *   done     finished work of the category, newest first.
 *
 * Fewer than `limit` eligible tasks: only those are shown; a place is never filled with blocked or scheduled work.
 */
const LIMIT = 3;

const QUEUE = {
  slot: 'Waiting for a To-do place',
  blocked: 'Blocked by another task',
  vendor: 'Waiting for a vendor response',
  scheduled: 'Scheduled for later',
  approval: 'Waiting for approval',
};

function queueOf(it, place) {
  const key = it.indicator.key;
  if (key === 'awaiting_approval') return { kind: 'approval', label: QUEUE.approval, detail: it.action };
  if (key === 'blocked') {
    const label = it.indicator.label === 'Blocked by dependency' ? QUEUE.blocked : it.indicator.label;
    return { kind: 'blocked', label, detail: it.action };
  }
  if (key === 'waiting_vendor' && !it.rank) return { kind: 'vendor', label: QUEUE.vendor, detail: it.action };
  if (key === 'scheduled' || key === 'continues') return { kind: 'scheduled', label: key === 'continues' ? it.indicator.label : QUEUE.scheduled, detail: it.action };
  if (it.rank) return { kind: 'slot', label: QUEUE.slot, detail: place === 1 ? 'Next in line' : `Number ${place} in line`, place };
  return { kind: 'blocked', label: it.indicator.label || QUEUE.blocked, detail: it.action };
}

const KIND_ORDER = { slot: 0, vendor: 1, approval: 2, scheduled: 3, blocked: 4 };

/**
 * `rows`: every task and step of the view (done ones too), `rootIds`: the department's top-level tasks on screen,
 * `order`: executionOrder(...) for those rows. Returns { limit, categories, slots: { id: 1..3 }, queue: { id: info } }.
 */
function focusQueue({ rows, rootIds, order, limit = LIMIT }) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const kids = new Map();
  for (const r of rows) {
    if (!r.parent_id || !byId.has(r.parent_id)) continue;
    if (!kids.has(r.parent_id)) kids.set(r.parent_id, []);
    kids.get(r.parent_id).push(r);
  }
  const roots = [...new Set(rootIds)].map((id) => byId.get(id)).filter(Boolean);
  const under = (id, out = []) => {
    for (const k of kids.get(id) || []) { out.push(k); under(k.id, out); }
    return out;
  };
  const openKids = (id) => (kids.get(id) || []).some((k) => !k.is_done);

  const groups = [];
  const others = [];
  for (const root of roots) {
    if ((kids.get(root.id) || []).length) groups.push({ id: root.id, title: root.title, is_done: !!root.is_done, rows: [root, ...under(root.id)] });
    else others.push(root);
  }
  if (others.length) groups.push({ id: null, title: 'Other tasks', is_done: others.every((r) => r.is_done), rows: others });

  const slots = {};
  const queue = {};
  const categories = groups.map((g) => {
    const open = g.rows.filter((r) => !r.is_done && !openKids(r.id) && order.items[r.id]);
    const eligible = open.filter((r) => order.items[r.id].rank)
      .sort((a, b) => order.items[a.id].rank - order.items[b.id].rank);
    const todo = eligible.slice(0, limit).map((r) => r.id);
    todo.forEach((id, i) => { slots[id] = i + 1; });
    const waiting = eligible.slice(limit).map((r) => r.id);
    const rest = open.filter((r) => !order.items[r.id].rank).map((r) => r.id);
    waiting.forEach((id, i) => { queue[id] = queueOf(order.items[id], i + 1); });
    for (const id of rest) queue[id] = queueOf(order.items[id]);
    const pending = [...waiting, ...rest].sort((a, b) =>
      KIND_ORDER[queue[a].kind] - KIND_ORDER[queue[b].kind]
      || (queue[a].place || 0) - (queue[b].place || 0)
      || (order.items[a].step || 99) - (order.items[b].step || 99)
      || a - b);
    // A category root counts as done work once it is ticked; its steps are listed on their own.
    const done = g.rows.filter((r) => r.is_done && (r.id !== g.id || !(kids.get(r.id) || []).length))
      .sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')) || b.id - a.id)
      .map((r) => r.id);
    const counts = { todo: todo.length, pending: pending.length, done: done.length };
    for (const id of pending) counts[queue[id].kind] = (counts[queue[id].kind] || 0) + 1;
    let note = null;
    if (!open.length) note = done.length ? 'Everything here is done' : null;
    else if (!todo.length) note = 'Nothing here can start yet: see Pending for what holds it up';
    else if (todo.length < limit && pending.length) note = `Only ${todo.length} can start now; the rest are waiting`;
    return { id: g.id, title: g.title, is_done: g.is_done, todo, pending, done, counts, note };
  });
  return { limit, categories, slots, queue };
}

module.exports = { focusQueue, LIMIT, QUEUE };
