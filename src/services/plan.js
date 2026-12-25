const db = require('../db');
const { listTodos } = require('./todoQueries');
const { monitorablePeople } = require('./monitor');
const { managesBusiness } = require('../utils/org');
const { todayInAppZone } = require('../utils/recurrence');
const { buildPlan } = require('../utils/prioritize');
const { followUpDue } = require('../utils/workflowInfo');
const { topThree } = require('../utils/executionOrder');

/**
 * A person's daily plan (GET /api/me/plan, utils/prioritize.js): their open tasks with what the engine needs
 * (what waits for each, its open blockers, a manager's change of place, its parent's open steps), worked out.
 * The viewer sees the person's work as the viewer may: a manager looking at someone sees the business work they can see.
 */

/** May `actor` change where a task sits in its owner's order? Managers of the person or the business, the giver. */
function mayReorder(actor, todo, monitoredIds) {
  if (!todo || todo.is_done) return false;
  if (actor.global === 0) return true;
  if (!todo.assignee_id || todo.assignee_id === actor.id) return false;
  if (monitoredIds.has(todo.assignee_id)) return true;
  if (todo.business_id && managesBusiness(actor, todo.business_id)) return true;
  return todo.created_by === actor.id || todo.assigned_by_id === actor.id;
}

async function monitoredSet(actorId) {
  try {
    const { people } = await monitorablePeople(actorId);
    return { ids: new Set(people.map((p) => p.id)), people };
  } catch (_) {
    return { ids: new Set(), people: [] };
  }
}

async function extrasFor(ids, viewerId) {
  if (!ids.length) return { dependents: [], blockers: [], overrides: [], parents: [], coordinators: [] };
  const [dependents, blockers, overrides] = await Promise.all([
    db.query(
      `SELECT d.depends_on_id AS of_id, w.id, w.title, w.priority, w.assignee_id, u.name AS assignee_name, w.is_done,
              (SELECT COUNT(*)::int FROM todo_dependencies d2 JOIN todos p ON p.id = d2.depends_on_id
                WHERE d2.todo_id = w.id AND NOT p.is_done AND p.id <> d.depends_on_id) AS other_open
         FROM todo_dependencies d JOIN todos w ON w.id = d.todo_id LEFT JOIN users u ON u.id = w.assignee_id
        WHERE d.depends_on_id = ANY($1::int[]) AND NOT w.is_done
          AND hierarchy_can_see($2, w.business_id, w.site_id, w.project_id)
        ORDER BY w.priority, w.id`,
      [ids, viewerId]
    ),
    db.query(
      `SELECT b.todo_id, b.id, b.kind, b.note, b.blocked_by_user_id, bu.name AS blocked_by_user_name, b.blocked_by_name,
              b.blocked_by_todo_id, bt.title AS blocked_by_todo_title, bt.assignee_id AS blocked_by_todo_assignee_id
         FROM todo_blockers b LEFT JOIN users bu ON bu.id = b.blocked_by_user_id LEFT JOIN todos bt ON bt.id = b.blocked_by_todo_id
        WHERE b.todo_id = ANY($1::int[]) AND b.resolved_at IS NULL
        ORDER BY b.id`,
      [ids]
    ),
    db.query(
      `SELECT o.todo_id, o.move, o.reason, o.set_by AS by_id, u.name AS by_name, o.set_at AS at
         FROM task_order_overrides o LEFT JOIN users u ON u.id = o.set_by WHERE o.todo_id = ANY($1::int[])`,
      [ids]
    ).catch(() => ({ rows: [] })), // before migration 105 has run
  ]);
  return { dependents: dependents.rows, blockers: blockers.rows, overrides: overrides.rows };
}

async function parentsAndNames(tasks) {
  const parentIds = [...new Set(tasks.map((t) => t.parent_id).filter(Boolean))];
  const coordIds = [...new Set(tasks.map((t) => Number(t.workflow?.coordinator_id)).filter(Boolean))];
  const [parents, names] = await Promise.all([
    parentIds.length ? db.query(
      `SELECT p.id, p.title, COUNT(c.id) FILTER (WHERE NOT c.is_done)::int AS open
         FROM todos p JOIN todos c ON c.parent_id = p.id WHERE p.id = ANY($1::int[]) GROUP BY p.id`,
      [parentIds]
    ) : { rows: [] },
    coordIds.length ? db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [coordIds]) : { rows: [] },
  ]);
  return { parents: new Map(parents.rows.map((r) => [r.id, r])), names: new Map(names.rows.map((r) => [r.id, r.name])) };
}

function group(rows, key) {
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r[key])) out.set(r[key], []);
    out.get(r[key]).push(r);
  }
  return out;
}

/**
 * The plan of `personId` as `actor` sees it. Throws { status: 403 } when the actor may not look at that person.
 */
async function planFor(actor, personId) {
  const self = personId === actor.id;
  const monitored = await monitoredSet(actor.id);
  if (!self && actor.global !== 0 && !monitored.ids.has(personId)) {
    const err = new Error('You can only see the plan of people you manage');
    err.status = 403;
    throw err;
  }
  const today = todayInAppZone();
  const now = Date.now();
  // Mine: given to me, or a personal to-do I am on that nobody in particular holds. Also what I coordinate,
  // which only adds follow-ups.
  const open = await listTodos(actor.id, {
    actor, personal: true,
    where: `NOT t.is_done AND (t.assignee_id = $5
      OR (t.business_id IS NULL AND t.assignee_id IS NULL AND EXISTS (SELECT 1 FROM todo_members pm
            WHERE pm.todo_id = t.id AND pm.user_id = $5 AND pm.dumped_at IS NULL AND NOT COALESCE(pm.watching, FALSE)))
      OR (t.workflow->>'coordinator_id') = $5::text)`,
    params: [personId],
    tail: 'ORDER BY LEAST(t.due_date, t.deadline_date) NULLS LAST, t.priority, t.id LIMIT 800',
  });
  const isOwn = (t) => t.assignee_id === personId || (!t.business_id && !t.assignee_id);
  const own = open.filter(isOwn);
  // A task whose steps are mine is done through those steps: the steps are planned, not the task itself.
  const parentsOfMine = new Set(own.filter((t) => t.parent_id).map((t) => t.parent_id));
  const inReview = own.filter((t) => t.status === 'in_review');
  const work = own.filter((t) => t.status !== 'in_review' && !parentsOfMine.has(t.id));
  const coordinated = open.filter((t) => !isOwn(t) && t.status !== 'in_review' && followUpDue(t.workflow, today));

  const all = [...work, ...coordinated];
  const ids = all.map((t) => t.id);
  const [extra, more] = await Promise.all([extrasFor(ids, actor.id), parentsAndNames(all)]);
  const deps = group(extra.dependents, 'of_id');
  const blocks = group(extra.blockers, 'todo_id');
  const overrides = new Map(extra.overrides.map((o) => [o.todo_id, o]));
  const enrich = (t) => {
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
  };

  const plan = buildPlan(work.map(enrich), { today, now, personId });
  // Follow-ups on tasks someone else does but this person coordinates: listed, never ranked.
  if (coordinated.length) {
    const side = buildPlan(coordinated.map(enrich), { today, now, personId });
    for (const t of side.items) {
      t.plan.rank = null;
      t.plan.coordinating = true;
      plan.items.push(t);
      plan.sections.follow_ups.push(t.id);
    }
  }
  for (const t of plan.items) t.plan.can_override = mayReorder(actor, t, monitored.ids);

  const person = self ? { id: actor.id, name: actor.name } : (monitored.people.find((p) => p.id === personId)
    || (await db.query('SELECT id, name FROM users WHERE id = $1', [personId])).rows[0] || { id: personId });
  return {
    today,
    computed_at: new Date(now).toISOString(),
    person,
    self,
    may_view_others: actor.global === 0 || monitored.people.length > 0,
    ...plan,
    // The person's top three: department work to do now, in order (the same list My to-dos puts first and the voice
    // assistant reads). Personal to-dos never take a place; neither does blocked, scheduled, stopped-for-today,
    // vendor-waiting or in-review work.
    ...topThree(plan.items, today),
    awaiting_approval: inReview,
  };
}

module.exports = { planFor, mayReorder, monitoredSet, extrasFor, parentsAndNames, group };
