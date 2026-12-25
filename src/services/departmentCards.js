const db = require('../db');
const { listTodos } = require('./todoQueries');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * What the Departments screen's "Work" view needs for one department, in one light answer: every task and step the
 * viewer may see (only the fields the cards, header chips and lists use), and per work category (the top task) the
 * quote counts and open decisions. The app builds the cards and counts from this with the shared rules in
 * src/utils/workflow.js, so a chip and the list it opens always agree. Steps are opened per category on demand
 * through GET /api/departments/steps.
 */

const NONE_DEPT = `hd.department_id IS NULL AND (t.business_id = $5 OR EXISTS
  (SELECT 1 FROM task_classifications nc WHERE nc.todo_id = t.id AND nc.business_id = $5))`;

const WORKFLOW_KEYS = ['next_action', 'vendor', 'vendor_id', 'last_response', 'pending', 'follow_up', 'contact_status', 'committed_date', 'contact_name', 'contact_phone'];

const slimWorkflow = (w) => {
  if (!w) return null;
  const out = {};
  for (const k of WORKFLOW_KEYS) if (w[k] !== undefined && w[k] !== '' && !(Array.isArray(w[k]) && !w[k].length)) out[k] = w[k];
  return Object.keys(out).length ? out : null;
};

const slim = (t) => ({
  id: t.id,
  parent_id: t.parent_id || null,
  title: t.title,
  status: t.status,
  is_done: !!t.is_done,
  priority: t.priority,
  due_date: t.due_date || null,
  deadline_date: t.deadline_date || null,
  assignee_id: t.assignee_id || null,
  assignee_name: t.assignee_name || null,
  assignee_picture: t.assignee_picture || null,
  dep_state: t.dep_state || null,
  open_blocker_count: t.open_blocker_count || 0,
  waits_for: (t.depends_on || []).filter((d) => !d.is_done).map((d) => d.title).slice(0, 3),
  in_review: t.status === 'in_review',
  carry: t.carry || null,
  workflow: slimWorkflow(t.workflow),
  business_id: t.business_id || null,
  department_id: t.department_id || null,
  created_by: t.created_by || null,
  subtask_count: t.subtask_count || 0,
  subtask_done_count: t.subtask_done_count || 0,
  downstream_count: t.downstream_count || 0,
  depends_on: (t.depends_on || []).filter((d) => !d.is_done).slice(0, 5).map((d) => ({ id: d.id, title: d.title, assignee_name: d.assignee_name || null, is_done: false })),
  // What the task's own controls (tick, status, owner, priority) need, as in GET /departments/steps.
  needs_review: !!t.needs_review,
  pending_review_id: t.pending_review_id || null,
  rework_state: t.rework_state || null,
  review_state: t.review_state || null,
  can_edit: !!t.permissions?.can_edit,
  can_change_status: !!t.permissions?.can_change_status,
  can_hold: !!(t.permissions?.can_hold || t.permissions?.can_change_status),
  can_assign: !!t.permissions?.can_assign,
  can_add_subtask: !!(t.permissions?.can_add_subtask ?? t.permissions?.can_edit),
});

const rootOf = (id, byId) => {
  let t = byId.get(id);
  for (let i = 0; t && t.parent_id && byId.has(t.parent_id) && i < 30; i += 1) t = byId.get(t.parent_id);
  return t ? t.id : null;
};

/** departmentId null = the business's tasks that have no department yet. */
async function departmentCards(actor, { businessId, departmentId }) {
  const rows = await listTodos(actor.id, {
    actor, watching: 'any', dumped: 'any',
    where: `t.review_state <> 'rejected' AND (${departmentId ? 'hd.department_id = $5' : NONE_DEPT})`,
    params: [departmentId || businessId], tail: 'ORDER BY t.id',
  });
  const items = rows.map(slim);
  const byId = new Map(items.map((t) => [t.id, t]));
  const ids = items.map((t) => t.id);

  const quotes = {};
  const decisions = {};
  if (ids.length) {
    const [q, d] = await Promise.all([
      db.query(`SELECT todo_id, status, vendor_name FROM task_quotes WHERE todo_id = ANY($1::int[])`, [ids]),
      db.query(`SELECT todo_id, status FROM task_decisions WHERE todo_id = ANY($1::int[])`, [ids]),
    ]);
    for (const r of q.rows) {
      const root = rootOf(r.todo_id, byId);
      if (!root) continue;
      const s = quotes[root] || (quotes[root] = { total: 0, received: 0, awaited: 0, shortlisted: 0, selected: 0, rejected: 0, expired: 0, selected_vendor: null });
      s.total += 1;
      if (s[r.status] !== undefined) s[r.status] += 1;
      if (r.status === 'selected') s.selected_vendor = r.vendor_name;
    }
    for (const r of d.rows) {
      const root = rootOf(r.todo_id, byId);
      if (!root) continue;
      const s = decisions[root] || (decisions[root] = { total: 0, open: 0 });
      s.total += 1;
      if (r.status !== 'decided') s.open += 1;
    }
  }
  return { today: todayInAppZone(), items, quotes, decisions };
}

module.exports = { departmentCards };
