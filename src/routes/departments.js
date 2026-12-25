const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor } = require('../utils/org');
const { isAssignable } = require('../services/todoGovernance');
const departments = require('../services/departments');
const { departmentPlan } = require('../services/departmentPlan');
const rules = require('../utils/classify');
const board = require('../utils/departmentBoard');
const { departmentWork, reconciliation, canStoreChoices } = require('../services/departmentWork');
const { departmentCards } = require('../services/departmentCards');

/**
 * /api/departments: Business & department classification (migration 079). The rules are in services/departments.js.
 *   GET    /structure                     businesses, their departments and people
 *   POST   /                              { business_id, name }                       administrators, business managers
 *   PATCH  /:id                           { name?, sort_order? }                      administrators, business managers
 *   DELETE /:id?move_to=                  remove; its tasks move there or become Unclassified   administrators, business managers
 *   PUT    /:id/members                   { members: [{ user_id, is_manager }] }      administrators, business managers
 *   POST   /members/move                  { user_id, from_department_id?, to_department_id }   administrators, business managers
 *   GET    /tasks                         my visible tasks with their business / department / review / suggestion, and the
 *                                         department counts. Filters: department_id, business_id (ids, comma separated, or
 *                                         "none"), assignee_id, status (todo|progress|review|completed|active|overdue),
 *                                         priority (1-4), due (overdue|today|week|month|none), q (search)
 *   GET    /tasks/:todoId                 one task's classification
 *   GET    /steps?ids=1,2                 every step (sub-task at any depth) under those tasks that I may see, flat
 *   PUT    /tasks/:todoId                 { business_id?, department_id? }
 *   POST   /classify                      { ids, business_id?, department_id? }       bulk
 *   POST   /approve                       { ids }                                     accept the suggestions
 *   POST   /dismiss                       { ids }                                     leave them Unclassified
 *   POST   /analyze                       { again?, ids? }                            suggest for unplaced tasks
 *   POST   /suggest                       { title, notes?, business_id?, assignee_id? }  for a task being written
 */
const router = express.Router();
const int = (v) => parseInt(v, 10) || null;

router.use(authenticate, async (req, res, next) => {
  try {
    req.actor = await loadActor(req.user.id);
    if (!req.actor) return res.status(401).json({ error: 'User not found' });
    next();
  } catch (err) {
    next(err);
  }
});

const route = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); next(err); }
};

const MANAGE_DENIED = 'Only an administrator or a manager of this business can change its departments';

async function activeDepartment(req, res) {
  const row = (await db.query('SELECT * FROM departments WHERE id = $1 AND archived_at IS NULL', [int(req.params.id) || 0])).rows[0];
  if (!row) res.status(404).json({ error: 'Department not found' });
  return row || null;
}

// The same name may be used again in another branch: those are separate departments.
const nameTaken = async (businessId, name, except = 0, siteId = null) => !!(await db.query(
  'SELECT 1 FROM departments WHERE business_id = $1 AND LOWER(name) = LOWER($2) AND archived_at IS NULL AND id <> $3 AND site_id IS NOT DISTINCT FROM $4', [businessId, name, except, siteId]
)).rows.length;

router.get('/structure', route(async (req, res) => res.json(await departments.structure(req.actor))));

router.post('/', route(async (req, res) => {
  const businessId = int(req.body.business_id);
  if (!departments.mayManage(req.actor, businessId)) return res.status(403).json({ error: MANAGE_DENIED });
  const name = sanitizeText(req.body.name, 80);
  if (!name) return res.status(400).json({ error: 'Name the department' });
  if (!(await db.query('SELECT 1 FROM businesses WHERE id = $1', [businessId || 0])).rows.length) return res.status(404).json({ error: 'Business not found' });
  if (name.toLowerCase() === 'unclassified') return res.status(400).json({ error: 'Unclassified is kept for tasks without a department' });
  await departments.ensureDefaults();
  if (await nameTaken(businessId, name)) return res.status(409).json({ error: 'That business already has a department with this name' });
  const row = (await db.query(
    `INSERT INTO departments (business_id, name, sort_order, created_by)
     VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM departments WHERE business_id = $1), $3) RETURNING id, business_id, name, sort_order`,
    [businessId, name, req.actor.id]
  )).rows[0];
  await require('../services/departmentDefaults').ensureDepartmentDefaults(row.id);
  res.status(201).json({ department: row });
}));

router.patch('/:id(\\d+)', route(async (req, res) => {
  const found = await activeDepartment(req, res);
  if (!found) return;
  if (!departments.mayManage(req.actor, found.business_id)) return res.status(403).json({ error: MANAGE_DENIED });
  const name = req.body.name === undefined ? found.name : sanitizeText(req.body.name, 80);
  if (!name) return res.status(400).json({ error: 'Name the department' });
  if (name.toLowerCase() === 'unclassified') return res.status(400).json({ error: 'Unclassified is kept for tasks without a department' });
  if (await nameTaken(found.business_id, name, found.id, found.site_id)) return res.status(409).json({ error: 'That business already has a department with this name' });
  const order = Number.isInteger(req.body.sort_order) ? req.body.sort_order : found.sort_order;
  const row = (await db.query('UPDATE departments SET name = $2, sort_order = $3 WHERE id = $1 RETURNING id, business_id, name, sort_order', [found.id, name, order])).rows[0];
  res.json({ department: row });
}));

router.delete('/:id(\\d+)', route(async (req, res) => {
  const found = await activeDepartment(req, res);
  if (!found) return;
  if (!departments.mayManage(req.actor, found.business_id)) return res.status(403).json({ error: MANAGE_DENIED });
  const moveTo = int(req.query.move_to);
  if (moveTo) {
    const ok = (await db.query('SELECT 1 FROM departments WHERE id = $1 AND business_id = $2 AND archived_at IS NULL AND id <> $3 AND (site_id IS NULL OR site_id IS NOT DISTINCT FROM $4)', [moveTo, found.business_id, found.id, found.site_id])).rows.length;
    if (!ok) return res.status(400).json({ error: 'Move the tasks to another department of the same business' });
  }
  // Every task that was in it gets a history entry; none of the tasks themselves change.
  await db.query(
    `INSERT INTO todo_events (todo_id, user_id, subject_id, kind, from_value, to_value, note)
     SELECT t.id, $2, t.assignee_id, 'classified', b.name || ' › ' || $3::text,
            b.name || ' › ' || COALESCE((SELECT name FROM departments WHERE id = $4), 'Unclassified'), 'Department removed'
     FROM task_classifications c JOIN todos t ON t.id = c.todo_id JOIN businesses b ON b.id = $5
     WHERE c.department_id = $1`,
    [found.id, req.actor.id, found.name, moveTo, found.business_id]
  );
  // Moved: the choice stays confirmed in the new place. Not moved: the task is open to be placed again.
  const moved = await db.query(
    `UPDATE task_classifications SET department_id = $2,
            confirmed_at = CASE WHEN $2::int IS NULL THEN NULL ELSE confirmed_at END,
            suggested_at = CASE WHEN $2::int IS NULL THEN NULL ELSE suggested_at END
     WHERE department_id = $1`,
    [found.id, moveTo]
  );
  await db.query('UPDATE task_classifications SET suggested_department_id = NULL, suggested_at = NULL WHERE suggested_department_id = $1', [found.id]);
  await db.query('UPDATE departments SET archived_at = NOW() WHERE id = $1', [found.id]);
  res.json({ removed: found.id, tasks: moved.rowCount });
}));

router.put('/:id(\\d+)/members', route(async (req, res) => {
  const found = await activeDepartment(req, res);
  if (!found) return;
  if (!departments.mayManage(req.actor, found.business_id)) return res.status(403).json({ error: MANAGE_DENIED });
  const members = new Map();
  for (const m of (Array.isArray(req.body.members) ? req.body.members : []).slice(0, 300)) {
    const id = int(m?.user_id);
    if (id) members.set(id, !!m.is_manager);
  }
  for (const id of members.keys()) {
    if (!(await isAssignable(id, found.business_id))) return res.status(400).json({ error: 'Everyone in a department must be part of its business' });
  }
  await db.query('DELETE FROM department_members WHERE department_id = $1', [found.id]);
  for (const [id, manager] of members) {
    await db.query('INSERT INTO department_members (department_id, user_id, is_manager) VALUES ($1, $2, $3)', [found.id, id, manager]);
    if (found.site_id) await db.query('INSERT INTO site_members (site_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [found.site_id, id]);
  }
  res.json({ members: members.size });
}));

// Moving a person from one department to another of the same business. Their tasks stay where they are (a task's
// department is its own, kept in its history), so nothing already assigned changes.
router.post('/members/move', route(async (req, res) => {
  const userId = int(req.body.user_id);
  const to = (await db.query('SELECT * FROM departments WHERE id = $1 AND archived_at IS NULL', [int(req.body.to_department_id) || 0])).rows[0];
  if (!userId) return res.status(400).json({ error: 'Choose the person to move' });
  if (!to) return res.status(404).json({ error: 'Department not found' });
  if (!departments.mayManage(req.actor, to.business_id)) return res.status(403).json({ error: MANAGE_DENIED });
  let from = null;
  if (req.body.from_department_id) {
    from = (await db.query('SELECT * FROM departments WHERE id = $1 AND archived_at IS NULL', [int(req.body.from_department_id) || 0])).rows[0];
    if (!from) return res.status(404).json({ error: 'The department they are moving from was not found' });
    if (from.business_id !== to.business_id) return res.status(400).json({ error: 'Move people between departments of the same business' });
    if (from.id === to.id) return res.status(400).json({ error: 'They are already in that department' });
  }
  if (!(await isAssignable(userId, to.business_id))) return res.status(400).json({ error: 'Everyone in a department must be part of its business' });
  if (from) {
    const left = await db.query('DELETE FROM department_members WHERE department_id = $1 AND user_id = $2', [from.id, userId]);
    if (!left.rowCount) return res.status(400).json({ error: 'That person is not in the department they are being moved from' });
  }
  await db.query('INSERT INTO department_members (department_id, user_id, is_manager) VALUES ($1, $2, FALSE) ON CONFLICT DO NOTHING', [to.id, userId]);
  res.json({ moved: true, user_id: userId, from_department_id: from ? from.id : null, to_department_id: to.id });
}));

router.get('/tasks', route(async (req, res) => {
  const { filters, error } = board.readFilters(req.query);
  if (error) return res.status(400).json({ error });
  res.json(await departments.overview(req.actor, filters));
}));

// Every task and step of one department, by work category (services/departmentWork.js). department_id "none" =
// the company's tasks that have no department yet.
router.get('/work', route(async (req, res) => {
  const businessId = int(req.query.business_id);
  const departmentId = req.query.department_id === 'none' ? null : int(req.query.department_id);
  if (!businessId || (!departmentId && req.query.department_id !== 'none')) return res.status(400).json({ error: 'Pick a department' });
  res.json(await departmentWork(req.actor, { businessId, departmentId }));
}));

// The Work view of one department in one light answer (services/departmentCards.js): items, quote counts, open decisions.
router.get('/cards', route(async (req, res) => {
  const businessId = int(req.query.business_id);
  const departmentId = req.query.department_id === 'none' ? null : int(req.query.department_id);
  if (!businessId || (!departmentId && req.query.department_id !== 'none')) return res.status(400).json({ error: 'Pick a department' });
  res.json(await departmentCards(req.actor, { businessId, departmentId }));
}));

router.get('/reconciliation', route(async (req, res) => {
  if (!departments.isAdmin(req.actor)) return res.status(403).json({ error: 'Only an administrator can see the reconciliation report' });
  res.json(await reconciliation(req.actor));
}));

// A manager puts a task in a work category; an empty category goes back to the worked-out one.
router.put('/tasks/:todoId(\\d+)/category', route(async (req, res) => {
  const id = int(req.params.todoId);
  const found = await departments.classificationOf(req.actor, id);
  if (!found) return res.status(404).json({ error: 'To-do not found' });
  if (!found.can_classify && !departments.mayManage(req.actor, found.business_id)) return res.status(403).json({ error: 'You cannot move this task' });
  if (!(await canStoreChoices())) return res.status(409).json({ error: 'Saving a category is not switched on yet' });
  const category = sanitizeText(req.body.category, 80);
  if (category) {
    await db.query(
      `INSERT INTO task_work_categories (todo_id, category, set_by) VALUES ($1, $2, $3)
       ON CONFLICT (todo_id) DO UPDATE SET category = $2, set_by = $3, set_at = NOW()`, [id, category, req.actor.id]
    );
  } else {
    await db.query('DELETE FROM task_work_categories WHERE todo_id = $1', [id]);
  }
  res.json({ todo_id: id, category: category || null });
}));

router.get('/steps', route(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((n) => n > 0);
  res.json(await departments.stepsUnder(req.actor, ids));
}));

// Smart execution order of the Workflow view: the tasks on screen (`ids`) and their steps (services/departmentPlan.js).
router.get('/plan', route(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map((v) => parseInt(v, 10)).filter((n) => n > 0);
  res.json(await departmentPlan(req.actor, ids));
}));

router.get('/tasks/:todoId(\\d+)', route(async (req, res) => {
  const found = await departments.classificationOf(req.actor, int(req.params.todoId));
  if (!found) return res.status(404).json({ error: 'To-do not found' });
  res.json(found);
}));

router.put('/tasks/:todoId(\\d+)', route(async (req, res) => {
  const id = int(req.params.todoId);
  const out = await departments.classifyMany(req.actor, [id], () => ({ business_id: req.body.business_id, department_id: req.body.department_id }));
  if (!out.done.length) {
    const error = out.skipped[0]?.error || 'Could not move it';
    return res.status(error === 'Task not found' ? 404 : error === 'You cannot move this task' ? 403 : 400).json({ error });
  }
  res.json(await departments.classificationOf(req.actor, id));
}));

router.post('/classify', route(async (req, res) => {
  const { business_id: businessId, department_id: departmentId } = req.body;
  // In bulk, "this department" applies to every task chosen; business tasks of another business are skipped.
  res.json(await departments.classifyMany(req.actor, req.body.ids, () => ({ business_id: businessId, department_id: departmentId })));
}));

router.post('/approve', route(async (req, res) => {
  res.json(await departments.classifyMany(req.actor, req.body.ids, (todo, row, all) => rules.pendingSuggestion(todo, row, all)));
}));

router.post('/dismiss', route(async (req, res) => {
  // "Leave it Unclassified": confirmed as it stands, so it is not suggested again.
  res.json(await departments.classifyMany(req.actor, req.body.ids, (todo, row) => ({ business_id: todo.business_id ? null : row?.business_id || null, department_id: null })));
}));

router.post('/analyze', route(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(int).filter(Boolean).slice(0, 500) : null;
  res.json(await departments.analyze(req.actor, { again: !!req.body?.again, ids }));
}));

router.post('/suggest', route(async (req, res) => {
  const title = sanitizeText(req.body.title, 500);
  if (!title) return res.status(400).json({ error: 'Write the task first' });
  const assigneeId = int(req.body.assignee_id);
  const assignee = assigneeId ? (await db.query('SELECT name FROM users WHERE id = $1', [assigneeId])).rows[0] : null;
  const businessId = int(req.body.business_id);
  if (businessId && !departments.mayLabel(req.actor, businessId)) return res.status(403).json({ error: 'You are not part of that business' });
  const task = {
    id: 0, title, notes: sanitizeText(req.body.notes, 2000) || '', labels: (Array.isArray(req.body.labels) ? req.body.labels : []).slice(0, 10).map((l) => sanitizeText(l, 40)),
    assignee_id: assigneeId, assignee_name: assignee?.name || null, business_id: businessId,
  };
  const out = await departments.suggestFor(req.actor, [task], { useAi: !!req.body.ai });
  res.json({ suggestion: out.suggestions.get(0), ai: out.ai, ai_error: out.ai_error });
}));

module.exports = router;
