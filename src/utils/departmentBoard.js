/**
 * The department board: which column a task stands in, what its review looks like, and the filters of
 * GET /api/departments/tasks. Pure rules, unit-tested; nothing here reads the database.
 */

/** The four columns, in order. */
const STAGES = ['todo', 'progress', 'review', 'completed'];
const DUE_FILTERS = ['overdue', 'today', 'week', 'month', 'none'];
const STATUS_FILTERS = [...STAGES, 'active', 'overdue'];

/** To do = not started or on hold; In progress includes stuck work; Pending review = submitted and waiting. */
function stageOf(task) {
  if (task.is_done) return 'completed';
  if (task.status === 'in_review') return 'review';
  return task.status === 'in_progress' || task.status === 'blocked' ? 'progress' : 'todo';
}

const isOverdue = (task, today) => !task.is_done && !!task.due_date && String(task.due_date).slice(0, 10) < today;

/**
 * What the card says about review, or null when review has nothing to do with the task.
 * A task sent back stays in its department's To do / In progress with the reviewer's reason; it only moves to
 * Pending review while it waits for a decision.
 */
function reviewOf(task) {
  const last = task.last_review || null;
  if (task.status === 'in_review' && !task.is_done) return { key: 'awaiting', label: 'Awaiting review', by: null, note: null };
  if (task.is_done) return last?.status === 'approved' ? { key: 'approved', label: 'Approved', by: last.by || null, note: last.note || null } : null;
  if (last?.status === 'changes_requested') {
    const pushed = last.kind === 'push';
    return { key: pushed ? 'pushed' : 'changes_requested', label: pushed ? 'Continues tomorrow' : 'Changes requested', by: last.by || null, note: last.note || null };
  }
  return task.needs_review ? { key: 'required', label: 'Review required', by: null, note: null } : null;
}

const toInt = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 && String(n) === String(v).trim() ? n : null;
};

/** "3", "3,15,27" or "none" (also mixed: "3,none") into { ids, none }, or null when it is not valid. */
function readIdList(value) {
  const parts = String(value).split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 60) return null;
  const ids = [];
  let none = false;
  for (const part of parts) {
    if (part === 'none') { none = true; continue; }
    const id = toInt(part);
    if (!id) return null;
    ids.push(id);
  }
  return { ids: [...new Set(ids)], none };
}

/**
 * The query string of GET /api/departments/tasks as { filters } or { error }.
 *   department_id / business_id   ids (comma separated) and / or "none"
 *   assignee_id                   an id or "none" (nobody assigned)
 *   status                        todo | progress | review | completed | active | overdue
 *   priority                      1 (critical) to 4 (low)
 *   due                           overdue | today | week | month | none
 *   q                             words looked for in the title, the assignee, the department and the business
 */
function readFilters(query = {}) {
  const filters = {};
  const text = (key) => (query[key] === undefined || query[key] === '' ? null : String(query[key]));
  for (const [param, key, label] of [['department_id', 'department', 'department'], ['business_id', 'business', 'business']]) {
    const raw = text(param);
    if (raw === null) continue;
    const list = readIdList(raw);
    if (!list) return { error: `That ${label} is not valid` };
    filters[key] = list;
  }
  const assignee = text('assignee_id');
  if (assignee !== null) {
    const id = assignee === 'none' ? 'none' : toInt(assignee);
    if (!id) return { error: 'That employee is not valid' };
    filters.assignee = id;
  }
  const status = text('status');
  if (status !== null) {
    if (!STATUS_FILTERS.includes(status)) return { error: `Status can be ${STATUS_FILTERS.join(', ')}` };
    filters.status = status;
  }
  const priority = text('priority');
  if (priority !== null) {
    const p = toInt(priority);
    if (!p || p > 4) return { error: 'Priority is 1 (critical) to 4 (low)' };
    filters.priority = p;
  }
  const due = text('due');
  if (due !== null) {
    if (!DUE_FILTERS.includes(due)) return { error: `Due can be ${DUE_FILTERS.join(', ')}` };
    filters.due = due;
  }
  const q = text('q');
  if (q !== null) {
    const words = q.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);
    if (words) filters.q = words;
  }
  return { filters };
}

const addDays = (ymd, days) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Today and the end of the 7-day window, in the company's timezone (the caller says which day it is). */
const dayContext = (today) => ({ today, weekEnd: addDays(today, 7) });

const inList = (list, value) => (value ? list.ids.includes(value) : list.none);

/**
 * Does a shaped task (see services/departments shapeTask) pass the filters? `skip` leaves some out, which is how the
 * department counts ignore the department itself.
 */
function matches(task, filters, { today, weekEnd }, { skip = [] } = {}) {
  const on = (key) => filters[key] !== undefined && !skip.includes(key);
  if (on('department') && !inList(filters.department, task.department_id)) return false;
  if (on('business') && !inList(filters.business, task.business_id)) return false;
  if (on('assignee') && (filters.assignee === 'none' ? !!task.assignee_id : task.assignee_id !== filters.assignee)) return false;
  if (on('status')) {
    if (filters.status === 'overdue') { if (!isOverdue(task, today)) return false; }
    else if (filters.status === 'active') { if (task.is_done) return false; }
    else if (stageOf(task) !== filters.status) return false;
  }
  if (on('priority') && (task.priority || 4) !== filters.priority) return false;
  if (on('due')) {
    const due = task.due_date ? String(task.due_date).slice(0, 10) : null;
    if (filters.due === 'overdue' && !isOverdue(task, today)) return false;
    if (filters.due === 'today' && due !== today) return false;
    if (filters.due === 'week' && !(due && due >= today && due <= weekEnd)) return false;
    if (filters.due === 'month' && !(due && due.slice(0, 7) === today.slice(0, 7))) return false;
    if (filters.due === 'none' && due) return false;
  }
  if (on('q')) {
    const haystack = [task.title, task.assignee_name, task.department_name, task.business_name].join(' ').toLowerCase();
    if (!filters.q.split(' ').every((word) => haystack.includes(word))) return false;
  }
  return true;
}

/** Open and total tasks of everything given, and of each department ("none" = no department). */
function countDepartments(tasks) {
  const bump = (entry, task) => { entry.total += 1; if (!task.is_done) entry.active += 1; };
  const all = { active: 0, total: 0 };
  const by = {};
  for (const task of tasks) {
    bump(all, task);
    const key = String(task.department_id || 'none');
    by[key] = by[key] || { active: 0, total: 0 };
    bump(by[key], task);
  }
  return { all, by_department: by };
}

module.exports = { STAGES, stageOf, isOverdue, reviewOf, readFilters, dayContext, matches, countDepartments };
