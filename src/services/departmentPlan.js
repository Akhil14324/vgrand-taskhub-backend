const { listTodos } = require('./todoQueries');
const { todayInAppZone } = require('../utils/recurrence');
const { buildPlan } = require('../utils/prioritize');
const { executionOrder } = require('../utils/executionOrder');
const { focusQueue } = require('../utils/focusQueue');
const { extrasFor, parentsAndNames, group, monitoredSet, mayReorder } = require('./plan');

/**
 * Smart order of a department's Workflow view (GET /api/departments/plan?ids=): the department's tasks on screen
 * (`rootIds`) and every step under them that the viewer may see, worked out by the same prioritiser as My work
 * (utils/prioritize.js) plus the execution steps and indicators of utils/executionOrder.js. Worked out again on every
 * request, so a finished task, an approval or a resolved dependency changes it at once.
 *
 * It also returns `focus` (utils/focusQueue.js): per work category the Top 3 to do now, the pending queue with why
 * each task waits, and what is done; every item gets `slot` (1 to 3, or null) and `queue` (why it waits).
 * `seeAll` is for the server's own refresh (services/focusSlots.js), which must see every task of the department.
 */
const ROOT_LIMIT = 100000; // a safety stop only: every task of the department is ordered

async function departmentPlan(actor, rootIds, { seeAll = false } = {}) {
  const ids = [...new Set(rootIds)].filter((n) => n > 0).slice(0, ROOT_LIMIT);
  const today = todayInAppZone();
  const now = Date.now();
  if (!ids.length) return { today, computed_at: new Date(now).toISOString(), items: {}, first: null, parallel: [], counts: {}, steps: 0, focus: { categories: [], limit: 3 } };
  const rows = await listTodos(actor.id, {
    actor,
    seeAll,
    watching: 'any',
    where: `t.review_state <> 'rejected' AND (t.id = ANY($5::int[]) OR t.id IN (
      WITH RECURSIVE tree AS (
        SELECT id, 1 AS depth FROM todos WHERE parent_id = ANY($5::int[])
        UNION ALL
        SELECT c.id, tree.depth + 1 FROM todos c JOIN tree ON c.parent_id = tree.id WHERE tree.depth < 8
      ) SELECT id FROM tree))`,
    params: [ids],
    tail: 'ORDER BY t.id',
  });

  // Planned: open work that is not in review and is not done through open steps of its own.
  const openParents = new Set(rows.filter((r) => !r.is_done && r.parent_id).map((r) => r.parent_id));
  const work = rows.filter((r) => !r.is_done && r.status !== 'in_review' && !openParents.has(r.id));
  const [extra, more, monitored] = await Promise.all([
    extrasFor(work.map((t) => t.id), actor.id), parentsAndNames(work), monitoredSet(actor.id),
  ]);
  const deps = group(extra.dependents, 'of_id');
  const blocks = group(extra.blockers, 'todo_id');
  const overrides = new Map(extra.overrides.map((o) => [o.todo_id, o]));
  const enriched = work.map((t) => {
    const parent = t.parent_id ? more.parents.get(t.parent_id) : null;
    return {
      ...t,
      dependents: deps.get(t.id) || [],
      blockers: blocks.get(t.id) || [],
      override: overrides.get(t.id) || null,
      parent_open: parent ? parent.open : null,
      parent_title: parent ? parent.title : null,
      coordinator_name: more.names.get(Number(t.workflow?.coordinator_id)) || null,
    };
  });
  const plan = buildPlan(enriched, { today, now, personId: actor.id });
  const order = executionOrder({ rows, planned: plan.items, today });
  for (const t of plan.items) {
    const it = order.items[t.id];
    it.can_override = mayReorder(actor, t, monitored.ids);
    // The prioritiser speaks to the person doing the task; here a manager may be reading.
    if (it.contact && it.contact.role === 'Gave you this task') it.contact = { ...it.contact, role: t.assignee_id === actor.id ? 'Gave you this task' : 'Gave this task' };
  }
  const focus = focusQueue({ rows, rootIds: ids, order });
  for (const r of rows) {
    order.items[r.id].slot = focus.slots[r.id] || null;
    order.items[r.id].queue = focus.queue[r.id] || null;
  }
  return { today, computed_at: new Date(now).toISOString(), ...order, focus: { categories: focus.categories, limit: focus.limit } };
}

module.exports = { departmentPlan };
