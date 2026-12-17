const db = require('../db');
const { isLeader, managesBusiness } = require('../utils/org');
const { listTodos, getTodoFor, audienceIds } = require('./todoQueries');
const { logEvent } = require('./todoTimeline');
const { emitToUsers, notify } = require('../utils/notify');
const { sanitizeText } = require('../middleware/sanitize');
const departments = require('./departments');
const rules = require('../utils/classify');
const gb = require('../utils/goalBoard');
const { goalPace } = require('../utils/insights');
const { daysBetween } = require('../utils/templates');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * Goal-based department boards (migration 103): Company goal -> Department -> Goal -> Tasks -> Sub-tasks.
 *
 * Goals are the goals of migration 038 (a department goal is a business goal with a department); departments and a
 * task's department are migration 079's. A task serves at most one goal (goal_tasks), its sub-tasks follow it.
 * Nothing here lets anyone see a task they could not see before: every task list goes through listTodos.
 *
 * Who may do what:
 *   - leadership, administrators and a business's managers set and change the goals of its departments; a department's
 *     manager those of their department; a goal's owner their goal. Company (strategic) goals: leadership.
 *   - whoever may change a goal may put tasks under it and take them out; so may whoever may edit the task.
 *   - the restructure (preview, confirm, undo) is for the same people, for the departments they look after. It only
 *     ever touches unfinished, accepted, top-level tasks that are not under a goal yet. Completed tasks are never moved.
 */

const TASK_LIMIT = 3000;
const APPLY_LIMIT = 1000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const fail = (status, message) => Object.assign(new Error(message), { status });
const toId = (v) => { const n = Number.parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : null; };

/** Goals this person may see (as in routes/goals.js): the company's, their businesses', their own. */
const VISIBLE = `(
  g.scope = 'company'
  OR g.owner_id = $1
  OR (g.scope = 'business' AND ($2::boolean OR g.business_id IN (SELECT business_id FROM user_businesses WHERE user_id = $1)))
)`;

/** Everything the rules need about the person, loaded once per request. */
async function contextFor(actor) {
  await departments.ensureDefaults();
  const [deps, managed] = await Promise.all([departments.allDepartments(), departments.managedIds(actor.id)]);
  return { actor, deps, managed, leader: isLeader(actor), admin: departments.isAdmin(actor) };
}

/** May this person set the goals of this department? */
const mayPlan = (ctx, department) => !!department && !department.archived_at
  && (ctx.leader || ctx.admin || managesBusiness(ctx.actor, department.business_id) || ctx.managed.has(department.id));

/** May this person change this goal (and put tasks under it)? */
function mayManageGoal(ctx, goal) {
  if (goal.owner_id === ctx.actor.id) return true;
  if (goal.scope === 'company') return ctx.leader;
  if (goal.scope !== 'business') return false;
  if (ctx.leader || ctx.admin || managesBusiness(ctx.actor, goal.business_id)) return true;
  return !!goal.department_id && ctx.managed.has(goal.department_id);
}

/** Goals with their owner and department, as rows. */
async function goalRows(ctx, { where = 'TRUE', params = [] } = {}) {
  return (await db.query(
    `SELECT g.id, g.title, g.description, g.keywords, g.scope, g.business_id, b.name AS business_name, g.department_id,
            d.name AS department_name, d.site_id AS department_site_id, g.parent_id, pg.title AS parent_title,
            g.owner_id, u.name AS owner_name, u.profile_picture AS owner_picture, g.starts_on, g.ends_on, g.status, g.created_at
     FROM goals g
     LEFT JOIN businesses b ON b.id = g.business_id
     LEFT JOIN departments d ON d.id = g.department_id
     LEFT JOIN goals pg ON pg.id = g.parent_id
     LEFT JOIN users u ON u.id = g.owner_id
     WHERE ${VISIBLE} AND (${where})
     ORDER BY (g.status = 'active') DESC, g.ends_on ASC, g.id`,
    [ctx.actor.id, ctx.leader || ctx.admin, ...params]
  )).rows;
}

/** Task counts of each goal: every task under it, also those this person cannot open (only the numbers show). */
async function goalCounts(goalIds, today) {
  if (!goalIds.length) return new Map();
  const rows = (await db.query(
    `SELECT gt.goal_id, t.id, t.is_done, t.due_date
     FROM goal_tasks gt JOIN todos t ON t.id = gt.todo_id AND t.parent_id IS NULL
     WHERE gt.goal_id = ANY($1::int[])`,
    [goalIds]
  )).rows;
  const by = new Map(goalIds.map((id) => [id, []]));
  for (const r of rows) by.get(r.goal_id)?.push(r);
  return new Map([...by].map(([id, tasks]) => [id, gb.goalNumbers(tasks, today)]));
}

function shapeGoal(ctx, g, numbers, today) {
  const n = numbers || gb.goalNumbers([], today);
  return {
    ...g,
    ...n,
    pace: g.status === 'achieved' ? 'done' : goalPace(n.progress / 100, g.starts_on, g.ends_on, today, daysBetween),
    days_left: daysBetween(today, g.ends_on),
    can_manage: mayManageGoal(ctx, g),
  };
}

/** Steps (lowest-level sub-tasks) of each task and how many are finished. */
async function stepsOf(ids) {
  if (!ids.length) return new Map();
  const rows = (await db.query(
    `WITH RECURSIVE tree AS (
       SELECT c.id, c.parent_id AS root FROM todos c WHERE c.parent_id = ANY($1::int[])
       UNION ALL
       SELECT c.id, tree.root FROM todos c JOIN tree ON c.parent_id = tree.id
     )
     SELECT tree.root, COUNT(*)::int AS steps, COUNT(*) FILTER (WHERE t.is_done)::int AS steps_done
     FROM tree JOIN todos t ON t.id = tree.id
     WHERE NOT EXISTS (SELECT 1 FROM todos k WHERE k.parent_id = t.id)
     GROUP BY tree.root`,
    [ids]
  )).rows;
  return new Map(rows.map((r) => [r.root, r]));
}

const linksOf = async (ids) => (ids.length
  ? new Map((await db.query('SELECT todo_id, goal_id, source FROM goal_tasks WHERE todo_id = ANY($1::int[])', [ids])).rows.map((r) => [r.todo_id, r]))
  : new Map());

/** The tasks of the goal board, shaped for a card. */
function shapeTask(ctx, todo, place, link, steps, names, today) {
  const s = steps || { steps: 0, steps_done: 0 };
  const owners = todo.owners?.length ? todo.owners : todo.assignee_id ? [{ id: todo.assignee_id, name: todo.assignee_name, profile_picture: todo.assignee_picture }] : [];
  return {
    id: todo.id,
    title: todo.title,
    notes: todo.notes ? String(todo.notes).slice(0, 300) : '',
    status: todo.status,
    stage: gb.stageOf(todo),
    is_done: todo.is_done,
    done_at: todo.done_at,
    priority: todo.priority,
    due_date: todo.due_date,
    deadline_date: todo.deadline_date,
    owners,
    assignee_id: todo.assignee_id,
    personal: !todo.business_id,
    business_id: place.business_id,
    business_name: names.get(place.business_id) || null,
    department_id: place.department_id,
    site_id: todo.site_id,
    goal_id: link?.goal_id || null,
    steps: s.steps,
    steps_done: s.steps_done,
    progress: gb.taskProgress({ is_done: todo.is_done, ...s }),
    overdue: !todo.is_done && !!todo.due_date && String(todo.due_date).slice(0, 10) < today,
    rework_note: gb.stageOf(todo) === 'rework' ? (todo.last_review?.note || null) : null,
    can_link: !todo.is_done && (!!todo.permissions?.can_edit || mayLinkByPlace(ctx, place)),
  };
}

/** Whether this person looks after the place a task is in (and so may put it under a goal there). */
function mayLinkByPlace(ctx, place) {
  if (!place.business_id) return false;
  if (ctx.leader || ctx.admin || managesBusiness(ctx.actor, place.business_id)) return true;
  if (place.department_id) return ctx.managed.has(place.department_id);
  return [...ctx.managed].some((id) => ctx.deps.get(id)?.business_id === place.business_id);
}

/** Business names by id. */
const businessNames = async () => new Map((await db.query('SELECT id, name FROM businesses')).rows.map((b) => [b.id, b.name]));

/**
 * The goal board: department goals and company goals the person may see, their numbers, and the tasks: every visible
 * task under a goal (finished ones too, struck out on screen), and the unfinished business tasks not under a goal yet
 * (the "Unassigned goal" section of each department).
 */
async function board(actor) {
  const ctx = await contextFor(actor);
  const today = todayInAppZone();
  const [shape, goals, names] = await Promise.all([
    departments.structure(actor),
    goalRows(ctx, { where: "g.department_id IS NOT NULL OR g.scope = 'company'" }),
    businessNames(),
  ]);
  const found = await listTodos(actor.id, {
    actor,
    watching: 'any',
    where: `t.parent_id IS NULL AND t.review_state = 'accepted'
            AND (EXISTS (SELECT 1 FROM goal_tasks gl WHERE gl.todo_id = t.id) OR NOT t.is_done)`,
    tail: `ORDER BY t.is_done, t.due_date ASC NULLS LAST, t.priority, t.id DESC LIMIT ${TASK_LIMIT + 1}`,
  });
  const todos = found.slice(0, TASK_LIMIT);
  const ids = todos.map((t) => t.id);
  const [rows, links, steps, counts] = await Promise.all([
    departments.rowsFor(ids), linksOf(ids), stepsOf(ids), goalCounts(goals.map((g) => g.id), today),
  ]);
  const tasks = [];
  for (const todo of todos) {
    const place = rules.placement(todo, rows.get(todo.id), ctx.deps);
    const link = links.get(todo.id);
    // A personal to-do that is not part of a business, and not under a goal, has no place on a department board.
    if (!link && !place.business_id) continue;
    tasks.push(shapeTask(ctx, todo, place, link, steps.get(todo.id), names, today));
  }
  const shaped = goals.map((g) => shapeGoal(ctx, g, counts.get(g.id), today));
  // A company goal's numbers are those of the department goals that serve it.
  for (const g of shaped.filter((x) => x.scope === 'company')) {
    const kids = shaped.filter((x) => x.parent_id === g.id);
    const total = kids.reduce((s, k) => s + k.total, 0);
    const completed = kids.reduce((s, k) => s + k.completed, 0);
    Object.assign(g, { children: kids.length, total, completed, pending: total - completed, progress: total ? Math.round((completed / total) * 100) : 0 });
    g.pace = g.status === 'achieved' ? 'done' : goalPace(g.progress / 100, g.starts_on, g.ends_on, today, daysBetween);
  }
  const visibleBusinesses = shape.businesses.filter((b) => b.mine || b.can_manage || ctx.leader || ctx.admin || tasks.some((t) => t.business_id === b.id)
    || shaped.some((g) => g.business_id === b.id));
  return {
    today,
    can_company: ctx.leader,
    can_restructure: canRestructure(ctx),
    stages: gb.STAGES.map((key) => ({ key, label: gb.STAGE_LABELS[key] })),
    businesses: visibleBusinesses.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      departments: b.departments.map((d) => ({ id: d.id, name: d.name, site_id: d.site_id, site_name: d.site_name, can_plan: mayPlan(ctx, ctx.deps.get(d.id)) })),
    })),
    goals: shaped,
    tasks,
    truncated: found.length > TASK_LIMIT,
  };
}

const canRestructure = (ctx) => ctx.leader || ctx.admin || ctx.managed.size > 0
  || [...ctx.actor.memberships.keys()].some((id) => managesBusiness(ctx.actor, id));

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

async function loadGoal(ctx, id) {
  const row = (await goalRows(ctx, { where: 'g.id = $3', params: [id] }))[0];
  if (!row) return null;
  const counts = await goalCounts([row.id], todayInAppZone());
  return shapeGoal(ctx, row, counts.get(row.id), todayInAppZone());
}

/** Checks the owner: an active person who works in the business (leadership may own any goal). */
async function checkOwner(ownerId, businessId) {
  const row = (await db.query(
    `SELECT u.id FROM users u WHERE u.id = $1 AND u.status <> 'inactive'
       AND ($2::int IS NULL OR u.org_level IS NOT NULL OR u.role IN ('admin', 'super_admin')
            OR EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = u.id AND ub.business_id = $2))`,
    [ownerId, businessId]
  )).rows[0];
  if (!row) throw fail(400, 'The goal owner must be someone who works in this business');
}

/** Validates the fields of a goal; `existing` for a change. Returns the values to store. */
async function cleanGoal(ctx, body, existing = null) {
  const company = existing ? existing.scope === 'company' : body.kind === 'company';
  const title = body.title !== undefined ? sanitizeText(body.title, 160) : existing?.title;
  if (!title) throw fail(400, 'Give the goal a name');
  const description = body.description !== undefined ? sanitizeText(body.description, 1000) : (existing?.description || '');
  const keywords = body.keywords !== undefined ? sanitizeText(body.keywords, 400) : (existing?.keywords || '');
  const startsOn = body.starts_on !== undefined && YMD.test(String(body.starts_on)) ? body.starts_on : (existing?.starts_on || todayInAppZone());
  const endsOn = body.ends_on !== undefined ? (YMD.test(String(body.ends_on)) ? body.ends_on : null) : existing?.ends_on;
  if (!endsOn) throw fail(400, 'Choose the deadline');
  if (endsOn < startsOn) throw fail(400, 'The deadline must be on or after the start date');
  const status = ['active', 'achieved', 'dropped'].includes(body.status) ? body.status : (existing?.status || 'active');

  if (company) {
    if (!ctx.leader) throw fail(403, 'Only leadership can set a company goal');
    const ownerId = toId(body.owner_id) || existing?.owner_id || ctx.actor.id;
    await checkOwner(ownerId, null);
    return { scope: 'company', business_id: null, department_id: null, parent_id: null, title, description, keywords, starts_on: startsOn, ends_on: endsOn, status, owner_id: ownerId };
  }

  const departmentId = body.department_id !== undefined ? toId(body.department_id) : existing?.department_id;
  const department = departmentId ? ctx.deps.get(departmentId) : null;
  if (!department || department.archived_at) throw fail(400, 'Choose the department');
  if (!mayPlan(ctx, department) && !(existing && existing.owner_id === ctx.actor.id && existing.department_id === departmentId)) {
    throw fail(403, 'Only leadership, an administrator or a manager of this business or department can set its goals');
  }
  if (existing && existing.department_id !== departmentId && existing.total > 0) {
    throw fail(400, 'This goal has tasks. Take them out first, or make a new goal in the other department.');
  }
  const ownerId = body.owner_id !== undefined ? toId(body.owner_id) : (existing?.owner_id || ctx.actor.id);
  if (!ownerId) throw fail(400, 'Choose the goal owner');
  await checkOwner(ownerId, department.business_id);
  let parentId = body.parent_id !== undefined ? toId(body.parent_id) : (existing?.parent_id || null);
  if (parentId) {
    const parent = (await goalRows(ctx, { where: "g.id = $3 AND g.scope = 'company'", params: [parentId] }))[0];
    if (!parent) throw fail(400, 'That company goal no longer exists');
    parentId = parent.id;
  }
  return {
    scope: 'business', business_id: department.business_id, department_id: department.id, parent_id: parentId,
    title, description, keywords, starts_on: startsOn, ends_on: endsOn, status, owner_id: ownerId,
  };
}

async function createGoal(actor, body) {
  const ctx = await contextFor(actor);
  const v = await cleanGoal(ctx, body);
  const row = (await db.query(
    `INSERT INTO goals (title, description, keywords, scope, business_id, department_id, parent_id, owner_id, starts_on, ends_on, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [v.title, v.description, v.keywords, v.scope, v.business_id, v.department_id, v.parent_id, v.owner_id, v.starts_on, v.ends_on, v.status]
  )).rows[0];
  // The department's people (or, for a company goal, everyone) hear about a new goal; the owner always.
  const audience = v.scope === 'company'
    ? (await db.query("SELECT id FROM users WHERE status <> 'inactive'")).rows.map((r) => r.id)
    : (await db.query('SELECT user_id AS id FROM department_members WHERE department_id = $1', [v.department_id])).rows.map((r) => r.id);
  await notify([...new Set([...audience, v.owner_id])], {
    type: 'goal_new',
    title: v.scope === 'company' ? 'New company goal' : `New goal for ${ctx.deps.get(v.department_id)?.name || 'your department'}`,
    body: `${v.title} · by ${v.ends_on}`,
    data: { goalId: row.id, screen: 'Departments', businessId: v.business_id || null, departmentId: v.department_id || null },
  }, { exclude: [actor.id] });
  return loadGoal(ctx, row.id);
}

async function updateGoal(actor, id, body) {
  const ctx = await contextFor(actor);
  const existing = await loadGoal(ctx, id);
  if (!existing) throw fail(404, 'Goal not found');
  if (!existing.can_manage) throw fail(403, 'Only its owner or a manager can change this goal');
  const v = await cleanGoal(ctx, body, existing);
  await db.query(
    `UPDATE goals SET title = $2, description = $3, keywords = $4, business_id = $5, department_id = $6, parent_id = $7, owner_id = $8,
            starts_on = $9, ends_on = $10, status = $11, updated_at = NOW()
     WHERE id = $1`,
    [id, v.title, v.description, v.keywords, v.business_id, v.department_id, v.parent_id, v.owner_id, v.starts_on, v.ends_on, v.status]
  );
  if (v.owner_id !== existing.owner_id) {
    await notify([v.owner_id], { type: 'goal_new', title: 'You own a goal now', body: v.title, data: { goalId: id, screen: 'Departments', businessId: v.business_id || null, departmentId: v.department_id || null } }, { exclude: [actor.id] });
  }
  return loadGoal(ctx, id);
}

/** Deleting a goal takes nothing else with it: its tasks stay as they are and show under "Unassigned goal" again. */
async function deleteGoal(actor, id) {
  const ctx = await contextFor(actor);
  const existing = await loadGoal(ctx, id);
  if (!existing) throw fail(404, 'Goal not found');
  if (!existing.can_manage) throw fail(403, 'Only its owner or a manager can delete this goal');
  const ids = (await db.query('SELECT todo_id FROM goal_tasks WHERE goal_id = $1', [id])).rows.map((r) => r.todo_id);
  await db.query('DELETE FROM goals WHERE id = $1', [id]);
  await tellAudience(ids);
  return { deleted: true, released: ids.length };
}

// ---------------------------------------------------------------------------
// Putting tasks under goals
// ---------------------------------------------------------------------------

async function tellAudience(todoIds) {
  const audience = new Map();
  for (const id of todoIds) for (const userId of await audienceIds(id)) audience.set(userId, id);
  for (const [userId, todoId] of audience) emitToUsers([userId], 'todo:changed', { todoId, action: 'updated' });
}

/**
 * Can `todo` (with its placement) go under `goal`? Returns { error } or { setDepartment } (the department to give a
 * task that has none, else null).
 */
function checkLink(ctx, todo, place, goal, { trusted = false } = {}) {
  if (todo.parent_id) return { error: 'A sub-task follows its main task\'s goal' };
  if (!goal || goal.scope !== 'business' || !goal.department_id) return { error: 'Choose a department goal' };
  if (goal.status !== 'active') return { error: 'That goal is not active' };
  if (!trusted && !mayManageGoal(ctx, goal) && !todo.permissions?.can_edit) return { error: 'You cannot put this task under that goal' };
  if (!place.business_id || place.business_id !== goal.business_id) return { error: `This task is not part of ${goal.business_name || 'that business'}` };
  const department = ctx.deps.get(goal.department_id);
  if (!department || department.archived_at) return { error: 'That goal\'s department no longer exists' };
  if (department.site_id && todo.business_id && department.site_id !== todo.site_id) return { error: 'That department belongs to another branch' };
  if (place.department_id && place.department_id !== goal.department_id) {
    return { error: `This task is in ${ctx.deps.get(place.department_id)?.name || 'another department'}. Move it to ${department.name} first.` };
  }
  return { setDepartment: place.department_id ? null : goal.department_id };
}

/** Gives a task without a department the goal's department. Returns the classification row as it was before. */
async function placeInDepartment(ctx, todo, departmentId) {
  const before = (await db.query('SELECT * FROM task_classifications WHERE todo_id = $1', [todo.id])).rows[0] || null;
  const placement = rules.placement(todo, before, ctx.deps);
  const checked = departments.checkPlacement(ctx.actor, todo, ctx.deps, { department_id: departmentId });
  if (checked.error) throw fail(checked.status || 400, checked.error);
  await departments.save(ctx.actor, todo, placement, checked);
  return before;
}

async function goalTitle(id) {
  return id ? (await db.query('SELECT title FROM goals WHERE id = $1', [id])).rows[0]?.title || null : null;
}

/**
 * Puts one top-level task under a goal (goalId) or takes it out (null). The person needs to be able to change the
 * goal, or edit the task; taking it out of a goal needs the same about the goal it leaves.
 */
async function setTaskGoal(actor, todoId, goalId, { ctx: given = null, source = 'manual' } = {}) {
  const ctx = given || await contextFor(actor);
  const todo = await getTodoFor(todoId, actor.id, actor);
  if (!todo) throw fail(404, 'Task not found');
  if (todo.parent_id) throw fail(400, 'A sub-task follows its main task\'s goal');
  // Finished tasks stay exactly as they were: their goal is not changed (reopen the task first).
  if (todo.is_done || todo.status === 'done') throw fail(400, 'A finished task keeps its goal. Reopen it to change the goal.');
  const current = (await db.query('SELECT goal_id FROM goal_tasks WHERE todo_id = $1', [todo.id])).rows[0] || null;
  if ((current?.goal_id || null) === (goalId || null)) return taskGoal(actor, todo.id, ctx);
  if (current) {
    const old = await loadGoal(ctx, current.goal_id);
    if (!(old ? old.can_manage : false) && !todo.permissions?.can_edit) throw fail(403, 'You cannot take this task out of its goal');
  }
  let goal = null;
  if (goalId) {
    goal = await loadGoal(ctx, goalId);
    if (!goal) throw fail(404, 'Goal not found');
    const row = (await departments.rowsFor([todo.id])).get(todo.id);
    const place = rules.placement(todo, row, ctx.deps);
    const check = checkLink(ctx, todo, place, goal);
    if (check.error) throw fail(400, check.error);
    if (check.setDepartment) await placeInDepartment(ctx, todo, check.setDepartment);
    await db.query(
      `INSERT INTO goal_tasks (todo_id, goal_id, linked_by, source) VALUES ($1, $2, $3, $4)
       ON CONFLICT (todo_id) DO UPDATE SET goal_id = $2, linked_by = $3, linked_at = NOW(), source = $4, run_id = NULL`,
      [todo.id, goal.id, actor.id, source]
    );
  } else {
    await db.query('DELETE FROM goal_tasks WHERE todo_id = $1', [todo.id]);
  }
  await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'goal', from: await goalTitle(current?.goal_id), to: goal?.title || null });
  await tellAudience([todo.id]);
  return taskGoal(actor, todo.id, ctx);
}

/** Several tasks under one goal (or out of their goals with goalId null). Returns { done, skipped: [{ id, error }] }. */
async function setManyGoal(actor, ids, goalId) {
  const ctx = await contextFor(actor);
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(toId).filter(Boolean))].slice(0, 200);
  const done = [];
  const skipped = [];
  for (const id of wanted) {
    try { await setTaskGoal(actor, id, goalId, { ctx }); done.push(id); } catch (err) {
      if (!err.status) throw err;
      skipped.push({ id, error: err.message });
    }
  }
  return { done, skipped };
}

/** One task's goal, for its window: the goal, whether it comes from the main task, and the goals it could go under. */
async function taskGoal(actor, todoId, given = null) {
  const ctx = given || await contextFor(actor);
  const todo = await getTodoFor(todoId, actor.id, actor);
  if (!todo) return null;
  const top = todo.parent_id ? (await db.query('SELECT task_goal($1) AS goal_id', [todo.id])).rows[0] : null;
  const own = (await db.query('SELECT goal_id FROM goal_tasks WHERE todo_id = $1', [todo.id])).rows[0];
  const goalId = own?.goal_id || top?.goal_id || null;
  const goal = goalId ? await loadGoal(ctx, goalId) : null;
  const row = (await departments.rowsFor([todo.id])).get(todo.id);
  const place = rules.placement(todo, row, ctx.deps);
  let options = [];
  if (!todo.parent_id && place.business_id) {
    const goals = await goalRows(ctx, { where: "g.scope = 'business' AND g.status = 'active' AND g.department_id IS NOT NULL AND g.business_id = $3", params: [place.business_id] });
    options = goals
      .filter((g) => !checkLink(ctx, todo, place, { ...g, total: 0 }).error)
      .map((g) => ({ id: g.id, title: g.title, department_id: g.department_id, department_name: g.department_name, ends_on: g.ends_on }));
  }
  const mayLeave = !goal || goal.can_manage || !!todo.permissions?.can_edit;
  return {
    todo_id: todo.id,
    goal: goal ? { id: goal.id, title: goal.title, department_name: goal.department_name, business_name: goal.business_name, ends_on: goal.ends_on, progress: goal.progress } : null,
    inherited: !own && !!goalId,
    options,
    can_change: !todo.parent_id && !todo.is_done && todo.status !== 'done' && mayLeave && (options.length > 0 || !!own),
  };
}

// ---------------------------------------------------------------------------
// Restructure: put existing unfinished tasks under their goals, with a preview, a confirmation and an undo
// ---------------------------------------------------------------------------

/** Whether this person may restructure the tasks of this place. */
function inScope(ctx, place) {
  if (!place.business_id) return false;
  if (ctx.leader || ctx.admin || managesBusiness(ctx.actor, place.business_id)) return true;
  if (place.department_id) return ctx.managed.has(place.department_id);
  return [...ctx.managed].some((id) => ctx.deps.get(id)?.business_id === place.business_id);
}

/** The open, accepted, top-level tasks (not on an archived board, not dumped) that the restructure may look at. */
const RESTRUCTURABLE = `t.parent_id IS NULL AND NOT t.is_done AND t.status <> 'done' AND t.review_state = 'accepted'
  AND NOT EXISTS (SELECT 1 FROM boards ab WHERE ab.id = t.board_id AND ab.archived_at IS NOT NULL)`;

/** Goal ids each task is already counted in through a key result (migration 038). */
async function keyResultGoals(ids) {
  if (!ids.length) return new Map();
  const rows = (await db.query(
    `SELECT r.todo_id, array_agg(DISTINCT k.goal_id) AS goal_ids
     FROM goal_key_result_todos r JOIN goal_key_results k ON k.id = r.key_result_id
     WHERE r.todo_id = ANY($1::int[]) GROUP BY r.todo_id`,
    [ids]
  )).rows;
  return new Map(rows.map((r) => [r.todo_id, r.goal_ids]));
}

/**
 * Where each unfinished task would go: its department (as it is, else a high-confidence suggestion, else the goal's)
 * and the goal that fits it, or "Unassigned goal" when nothing fits clearly. Nothing is changed.
 */
async function preview(actor) {
  const ctx = await contextFor(actor);
  const today = todayInAppZone();
  const goals = (await goalRows(ctx, { where: "g.scope = 'business' AND g.status = 'active' AND g.department_id IS NOT NULL" }))
    .map((g) => ({ ...g, can_manage: mayManageGoal(ctx, g) }))
    .filter((g) => g.can_manage);
  const found = await listTodos(actor.id, {
    actor,
    watching: 'any',
    where: RESTRUCTURABLE,
    tail: `ORDER BY t.business_id NULLS LAST, t.due_date ASC NULLS LAST, t.id LIMIT ${TASK_LIMIT + 1}`,
  });
  const todos = found.slice(0, TASK_LIMIT);
  const ids = todos.map((t) => t.id);
  const [rows, links, context, krGoals, names] = await Promise.all([
    departments.rowsFor(ids), linksOf(ids), departments.projectNames(ids, actor.id), keyResultGoals(ids), businessNames(),
  ]);
  const items = [];
  let already = 0;
  let personal = 0;
  let outside = 0;
  for (const todo of todos) {
    if (links.has(todo.id)) { already += 1; continue; }
    const row = rows.get(todo.id);
    const place = rules.placement(todo, row, ctx.deps);
    if (!place.business_id) { personal += 1; continue; }
    if (!inScope(ctx, place)) { outside += 1; continue; }
    // A department nobody has confirmed may come from a confident suggestion; it is shown as such.
    let departmentId = place.department_id;
    let departmentFrom = departmentId ? 'task' : null;
    const suggestion = !departmentId ? rules.pendingSuggestion(todo, row, ctx.deps) : null;
    if (suggestion?.confidence === 'high') { departmentId = suggestion.department_id; departmentFrom = 'suggestion'; }
    const department = departmentId ? ctx.deps.get(departmentId) : null;
    const fits = (g) => g.business_id === place.business_id && (!departmentId || g.department_id === departmentId)
      && !checkLink(ctx, todo, { ...place, department_id: departmentFrom === 'task' ? departmentId : null }, g, { trusted: true }).error;
    const candidates = goals.filter(fits);
    // What the person may still pick by hand: any goal of the business the task can go under.
    const options = goals.filter((g) => !checkLink(ctx, todo, place, g, { trusted: true }).error).map((g) => g.id);
    const facts = { title: todo.title, notes: todo.notes, project: context.get(todo.id), key_result_goal_ids: krGoals.get(todo.id) || [] };
    const s = gb.suggestGoal(facts, candidates);
    const goal = s.goal_id ? goals.find((g) => g.id === s.goal_id) : null;
    items.push({
      todo_id: todo.id,
      title: todo.title,
      stage: gb.stageOf(todo),
      status: todo.status,
      due_date: todo.due_date,
      assignee_name: todo.assignee_name,
      business_id: place.business_id,
      business_name: names.get(place.business_id) || null,
      department_id: place.department_id,
      department_name: place.department_id ? ctx.deps.get(place.department_id)?.name || null : null,
      suggested_department_id: departmentFrom === 'suggestion' ? departmentId : null,
      suggested_department_name: departmentFrom === 'suggestion' ? department?.name || null : null,
      goal_id: goal?.id || null,
      confidence: goal ? s.confidence : null,
      reason: s.reason,
      alternatives: s.alternatives,
      options,
      // The department the task will be given when it goes under its goal (it has none yet).
      sets_department: goal && !place.department_id ? goal.department_id : null,
    });
  }
  const mapped = items.filter((i) => i.goal_id).length;
  return {
    today,
    goals: goals.map((g) => ({ id: g.id, title: g.title, business_id: g.business_id, business_name: g.business_name, department_id: g.department_id, department_name: g.department_name, ends_on: g.ends_on })),
    items,
    summary: {
      looked_at: todos.length, mapped, unassigned: items.length - mapped, already_under_goal: already,
      personal_left_alone: personal, outside_your_departments: outside, truncated: found.length > TASK_LIMIT,
    },
  };
}

/**
 * Applies a confirmed preview: items [{ todo_id, goal_id }] (goal_id null = leave it in Unassigned goal, nothing to
 * do). Each task is checked again: it must still be unfinished, accepted, top level and not under a goal, so running
 * the same confirmation twice changes nothing the second time. Every change is recorded for undo.
 */
async function apply(actor, items) {
  const ctx = await contextFor(actor);
  const wanted = new Map();
  for (const item of Array.isArray(items) ? items.slice(0, APPLY_LIMIT) : []) {
    const todoId = toId(item?.todo_id);
    const goalId = toId(item?.goal_id);
    if (todoId && goalId) wanted.set(todoId, goalId);
  }
  if (!wanted.size) throw fail(400, 'Nothing to put under a goal');
  const goals = new Map((await goalRows(ctx, { where: "g.scope = 'business' AND g.department_id IS NOT NULL" }))
    .map((g) => [g.id, { ...g, can_manage: mayManageGoal(ctx, g) }]));
  const todos = await listTodos(actor.id, {
    actor, watching: 'any', where: `t.id = ANY($5::int[]) AND ${RESTRUCTURABLE}`, params: [[...wanted.keys()]],
  });
  const byId = new Map(todos.map((t) => [t.id, t]));
  const [rows, links] = await Promise.all([departments.rowsFor([...wanted.keys()]), linksOf([...wanted.keys()])]);
  const run = (await db.query('INSERT INTO goal_restructure_runs (run_by) VALUES ($1) RETURNING id, created_at', [actor.id])).rows[0];
  const done = [];
  const skipped = [];
  let placed = 0;
  for (const [todoId, goalId] of wanted) {
    const todo = byId.get(todoId);
    if (!todo) { skipped.push({ id: todoId, error: 'Not an open task you can see (finished, archived or a sub-task): left as it is' }); continue; }
    if (links.has(todoId)) { skipped.push({ id: todoId, error: 'Already under a goal' }); continue; }
    const goal = goals.get(goalId);
    const place = rules.placement(todo, rows.get(todoId), ctx.deps);
    if (!goal || !goal.can_manage) { skipped.push({ id: todoId, error: 'You cannot put tasks under that goal' }); continue; }
    if (!inScope(ctx, place)) { skipped.push({ id: todoId, error: 'This task is outside the departments you look after' }); continue; }
    const check = checkLink(ctx, todo, place, goal);
    if (check.error) { skipped.push({ id: todoId, error: check.error }); continue; }
    try {
      const inserted = await db.query(
        `INSERT INTO goal_tasks (todo_id, goal_id, linked_by, source, run_id) VALUES ($1, $2, $3, 'restructure', $4)
         ON CONFLICT (todo_id) DO NOTHING RETURNING todo_id`,
        [todoId, goal.id, actor.id, run.id]
      );
      if (!inserted.rows.length) { skipped.push({ id: todoId, error: 'Already under a goal' }); continue; }
      let prev = null;
      if (check.setDepartment) { prev = await placeInDepartment(ctx, todo, check.setDepartment); placed += 1; }
      await db.query(
        `INSERT INTO goal_restructure_items (run_id, todo_id, goal_id, department_id, prev_classification) VALUES ($1, $2, $3, $4, $5)`,
        [run.id, todoId, goal.id, check.setDepartment || null, check.setDepartment && prev ? JSON.stringify(prev) : null]
      );
      await logEvent({ todoId, userId: actor.id, subjectId: todo.assignee_id, kind: 'goal', from: null, to: goal.title, note: 'Restructure' });
      done.push(todoId);
    } catch (err) {
      if (!err.status) throw err;
      await db.query('DELETE FROM goal_tasks WHERE todo_id = $1 AND run_id = $2', [todoId, run.id]);
      skipped.push({ id: todoId, error: err.message });
    }
  }
  await db.query('UPDATE goal_restructure_runs SET linked = $2, placed = $3, skipped = $4 WHERE id = $1', [run.id, done.length, placed, skipped.length]);
  await tellAudience(done);
  return { run_id: run.id, linked: done.length, placed, done, skipped };
}

/** Restructure runs this person made (everyone's for leadership and administrators). */
async function runs(actor) {
  const ctx = await contextFor(actor);
  return (await db.query(
    `SELECT r.id, r.created_at, r.linked, r.placed, r.skipped, r.undone_at, r.run_by, u.name AS run_by_name, uu.name AS undone_by_name,
            (SELECT COUNT(*)::int FROM goal_restructure_items i JOIN goal_tasks gt ON gt.todo_id = i.todo_id AND gt.run_id = r.id
             WHERE i.run_id = r.id) AS still_linked
     FROM goal_restructure_runs r
     LEFT JOIN users u ON u.id = r.run_by
     LEFT JOIN users uu ON uu.id = r.undone_by
     WHERE r.linked > 0 AND ($2::boolean OR r.run_by = $1)
     ORDER BY r.id DESC LIMIT 30`,
    [actor.id, ctx.leader || ctx.admin]
  )).rows.map((r) => ({ ...r, can_undo: !r.undone_at && (r.run_by === actor.id || ctx.leader || ctx.admin) }));
}

/**
 * Undoes a run: takes out of their goal the tasks it put there (unless someone has moved them since), and gives back
 * the department a task had before when the run set it (unless it was changed since). History entries stay.
 */
async function undo(actor, runId) {
  const ctx = await contextFor(actor);
  const run = (await db.query('SELECT * FROM goal_restructure_runs WHERE id = $1', [runId])).rows[0];
  if (!run) throw fail(404, 'Restructure not found');
  if (run.undone_at) throw fail(400, 'This restructure was already undone');
  if (run.run_by !== actor.id && !ctx.leader && !ctx.admin) throw fail(403, 'Only whoever ran it, leadership or an administrator can undo it');
  const items = (await db.query(
    `SELECT i.*, g.title AS goal_title FROM goal_restructure_items i LEFT JOIN goals g ON g.id = i.goal_id WHERE i.run_id = $1`, [run.id]
  )).rows;
  const touched = [];
  let released = 0;
  let restored = 0;
  for (const item of items) {
    const del = await db.query('DELETE FROM goal_tasks WHERE todo_id = $1 AND goal_id = $2 AND run_id = $3 RETURNING todo_id', [item.todo_id, item.goal_id, run.id]);
    if (del.rows.length) {
      released += 1;
      await logEvent({ todoId: item.todo_id, userId: actor.id, kind: 'goal', from: item.goal_title, to: null, note: 'Restructure undone' });
    }
    if (item.department_id) {
      const now = (await db.query('SELECT department_id FROM task_classifications WHERE todo_id = $1', [item.todo_id])).rows[0];
      if (now && now.department_id === item.department_id) {
        const prev = item.prev_classification;
        if (!prev) {
          await db.query('DELETE FROM task_classifications WHERE todo_id = $1', [item.todo_id]);
        } else {
          await db.query(
            `UPDATE task_classifications SET business_id = $2, department_id = $3, confirmed_by = $4, confirmed_at = $5,
                    suggested_business_id = $6, suggested_department_id = $7, suggested_source = $8, suggested_confidence = $9,
                    suggested_reason = $10, suggested_at = $11
             WHERE todo_id = $1`,
            [item.todo_id, prev.business_id, prev.department_id, prev.confirmed_by, prev.confirmed_at, prev.suggested_business_id,
              prev.suggested_department_id, prev.suggested_source, prev.suggested_confidence, prev.suggested_reason, prev.suggested_at]
          );
        }
        await logEvent({ todoId: item.todo_id, userId: actor.id, kind: 'classified', from: ctx.deps.get(item.department_id)?.name || 'Department', to: prev?.department_id ? ctx.deps.get(prev.department_id)?.name || 'Unclassified' : 'Unclassified', note: 'Restructure undone' });
        restored += 1;
      }
    }
    touched.push(item.todo_id);
  }
  await db.query('UPDATE goal_restructure_runs SET undone_at = NOW(), undone_by = $2 WHERE id = $1', [run.id, actor.id]);
  await tellAudience(touched);
  return { run_id: run.id, released, departments_restored: restored, unchanged: items.length - released };
}

module.exports = {
  board, createGoal, updateGoal, deleteGoal, setTaskGoal, setManyGoal, taskGoal, preview, apply, runs, undo,
  // for tests
  mayManageGoal, checkLink, inScope,
};
