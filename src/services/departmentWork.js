const db = require('../db');
const { listTodos } = require('./todoQueries');
const { buildCategories, NEEDS } = require('../utils/workCategory');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * Every task and step of a department, by work category (utils/workCategory.js). No limit on how many, and nothing is
 * left out for its status, priority, owner, dates or for sitting in someone's Dump. Only what the viewer may see.
 */

const NONE_DEPT = `hd.department_id IS NULL AND (t.business_id = $5 OR EXISTS
  (SELECT 1 FROM task_classifications nc WHERE nc.todo_id = t.id AND nc.business_id = $5))`;

const fetchAll = (actor, where, params) => listTodos(actor.id, {
  actor, watching: 'any', dumped: 'any', where: `t.review_state <> 'rejected' AND (${where})`, params, tail: 'ORDER BY t.id',
});

// A manager's own category choices live in a table that not every database has yet (migration 111). Without it
// every category is worked out and no choice can be saved. Only "yes" is remembered, so adding it needs no restart.
let choicesReady = false;
async function canStoreChoices() {
  if (!choicesReady) choicesReady = !!(await db.query("SELECT to_regclass('task_work_categories') AS t")).rows[0].t;
  return choicesReady;
}

async function chosenFor(ids) {
  if (!ids.length || !(await canStoreChoices())) return new Map();
  return new Map((await db.query('SELECT todo_id, category FROM task_work_categories WHERE todo_id = ANY($1::int[])', [ids]))
    .rows.map((r) => [r.todo_id, r.category]));
}

const shape = (t, chosen) => ({
  id: t.id,
  parent_id: t.parent_id || null,
  title: t.title,
  status: t.status,
  is_done: !!t.is_done,
  priority: t.priority,
  due_date: t.due_date,
  start_date: t.start_date || null,
  done_at: t.done_at,
  assignee_id: t.assignee_id,
  assignee_name: t.assignee_name || null,
  dep_state: t.dep_state || null,
  open_blocker_count: t.open_blocker_count || 0,
  waits_for: (t.depends_on || []).filter((d) => !d.is_done).map((d) => d.title).slice(0, 3),
  goal_title: t.goal_title || null,
  can_edit: !!t.permissions?.can_edit,
  chosen: chosen.get(t.id) || null,
});

/** departmentId null = the business's tasks that have no department yet. */
async function departmentWork(actor, { businessId, departmentId }) {
  const rows = departmentId
    ? await fetchAll(actor, 'hd.department_id = $5', [departmentId])
    : await fetchAll(actor, NONE_DEPT, [businessId]);
  const chosen = await chosenFor(rows.map((t) => t.id));
  const today = todayInAppZone();
  const out = buildCategories(rows.map((t) => shape(t, chosen)), today);
  return { today, total: out.tasks.length, can_save_category: await canStoreChoices(), ...out };
}

/**
 * Database records against what the Department screens account for, per company and department. Administrators only:
 * the counts come straight from the tables.
 */
async function reconciliation(actor) {
  const [records, departments, broken] = await Promise.all([
    db.query(
      `SELECT t.id, t.parent_id, t.title, t.review_state, COALESCE(t.business_id, c.business_id) AS business_id,
              hierarchy_task_department(t.id) AS department_id
         FROM todos t LEFT JOIN task_classifications c ON c.todo_id = t.id
        WHERE COALESCE(t.business_id, c.business_id) IS NOT NULL`
    ),
    db.query('SELECT b.id AS business_id, b.name AS business, d.id, d.name, d.archived_at FROM businesses b LEFT JOIN departments d ON d.business_id = b.id'),
    db.query(
      `SELECT c.todo_id, t.title, CASE WHEN d.archived_at IS NOT NULL THEN 'Its department was removed' ELSE 'Its department is in another company' END AS problem
         FROM task_classifications c JOIN todos t ON t.id = c.todo_id JOIN departments d ON d.id = c.department_id
        WHERE d.archived_at IS NOT NULL OR (t.business_id IS NOT NULL AND d.business_id <> t.business_id)`
    ),
  ]);
  const businessName = new Map(departments.rows.map((r) => [r.business_id, r.business]));
  const departmentName = new Map(departments.rows.filter((r) => r.id).map((r) => [r.id, r.name]));
  const groups = new Map();
  for (const r of records.rows) {
    const key = `${r.business_id}:${r.department_id || 'none'}`;
    if (!groups.has(key)) groups.set(key, { business_id: r.business_id, department_id: r.department_id, rows: [] });
    groups.get(key).rows.push(r);
  }
  const report = [];
  for (const g of groups.values()) {
    const work = await departmentWork(actor, { businessId: g.business_id, departmentId: g.department_id });
    const reachable = new Set(work.tasks.map((t) => t.id));
    const titles = new Map();
    for (const r of g.rows) {
      const k = `${r.parent_id || 0}:${r.title.trim().toLowerCase()}`;
      titles.set(k, [...(titles.get(k) || []), r.id]);
    }
    const unclassified = work.categories.filter((c) => c.needs_classification).reduce((n, c) => n + c.total, 0);
    report.push({
      business: businessName.get(g.business_id),
      business_id: g.business_id,
      department: g.department_id ? departmentName.get(g.department_id) : 'No department yet',
      department_id: g.department_id,
      total: g.rows.length,
      categorized: work.total - unclassified,
      needs_classification: unclassified,
      missing: g.rows.filter((r) => !reachable.has(r.id)).map((r) => ({ id: r.id, title: r.title, why: r.review_state === 'rejected' ? 'Rejected proposal' : 'Not visible to you' })),
      duplicates: [...titles.values()].filter((ids) => ids.length > 1),
    });
  }
  report.sort((a, b) => a.business.localeCompare(b.business) || a.department.localeCompare(b.department));
  return { departments: report, broken_mappings: broken.rows };
}

module.exports = { departmentWork, reconciliation, canStoreChoices, NEEDS };
