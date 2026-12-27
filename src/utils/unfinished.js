/**
 * What a day's report is made of, and which items need a reason. Pure; the server decides this, never the client.
 *   box   - the day's timebox (Top 3 and schedule blocks)
 *   tasks - the person's tasks that matter for `day`: open and due on or before it or being worked on, those finished
 *           that day, and every task the box links to
 *   last  - Map todo_id -> { reason, next_step } from earlier reports
 */
const MIN_REASON = 3;
const clip = (v) => String(v ?? '').trim().slice(0, 1000);
const hasReason = (v) => clip(v).length >= MIN_REASON;

const keyOf = (todoId, text) => (todoId ? `t${todoId}` : `x:${String(text || '').trim().toLowerCase()}`);

function reportItems({ day, box = {}, tasks = [], last = new Map() }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const items = new Map();
  const add = (todoId, text, done) => {
    const task = todoId ? byId.get(todoId) : null;
    const key = keyOf(task ? todoId : null, task ? '' : text);
    if (!task && !String(text || '').trim()) return;
    const item = items.get(key) || { key, todo_id: task ? task.id : null, text: task ? task.title : String(text).trim(), done: false };
    item.done = item.done || done || !!task?.is_done;
    items.set(key, item);
  };
  for (const p of box.priorities || []) add(p.todo_id, p.text, p.done === true);
  for (const b of box.blocks || []) add(b.todo_id, b.text, b.done === true);
  // A typed line that names a task is the same item.
  for (const t of tasks) {
    const typed = items.get(keyOf(null, t.title));
    if (typed) { items.delete(keyOf(null, t.title)); add(t.id, t.title, typed.done); }
  }
  for (const t of tasks) {
    const open = !t.is_done && t.status !== 'in_review' && (t.status === 'in_progress' || (t.due_date && t.due_date <= day));
    if (open || t.finished_on_day) add(t.id, t.title, !!t.finished_on_day);
  }
  return [...items.values()].map((item) => {
    if (item.done) return item;
    const task = item.todo_id ? byId.get(item.todo_id) : null;
    const before = item.todo_id ? last.get(item.todo_id) : null;
    const overdue = !!(task?.due_date && task.due_date < day);
    return {
      ...item,
      overdue,
      // A blocked or paused task already has its reason written down; an older one is offered for one tap.
      reason: clip(task?.recorded_reason),
      same_reason: clip(before?.reason),
      next_step: clip(before?.next_step),
    };
  });
}

/**
 * Put the reasons given ([{ key, reason, next_step }]) on the unfinished items (a recorded reason stands when none is
 * given). `missing` lists those still without one.
 */
function applyReasons(items, given = []) {
  const byKey = new Map((Array.isArray(given) ? given : []).filter(Boolean).map((g) => [String(g.key), g]));
  const out = items.map((item) => {
    if (item.done) return { ...item, reason: null, next_step: null };
    const g = byKey.get(item.key);
    return { ...item, reason: hasReason(g?.reason) ? clip(g.reason) : item.reason, next_step: clip(g?.next_step) || null };
  });
  return { items: out, missing: out.filter((i) => !i.done && !hasReason(i.reason)).map((i) => ({ key: i.key, todo_id: i.todo_id, text: i.text })) };
}

module.exports = { reportItems, applyReasons, keyOf, hasReason, MIN_REASON };
