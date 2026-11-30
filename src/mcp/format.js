// Shared bits of the MCP tools: how a to-do is shown, cursors, and how answers are wrapped.
const { asTaskData } = require('../utils/taskBrief');

const PRIORITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Medium', 4: 'Low' };
const PRIORITY_NUMBERS = { Critical: 1, High: 2, Medium: 3, Low: 4 };
const PRIORITY_ENUM = ['Critical', 'High', 'Medium', 'Low'];

/** What the app calls each stored status, in the words a person uses. */
const STATUS_LABELS = { todo: 'Not started', in_progress: 'Working on it', blocked: 'Blocked', in_review: 'In review', on_hold: 'On hold', done: 'Done' };

/** An error whose message is safe to show to the agent as it is. */
const toolError = (message) => Object.assign(new Error(message), { expose: true });

/** A service answer { status, body }: its body when it worked, a clear error when it did not. */
function okBody(out) {
  if (out && out.status >= 400) throw toolError(out.body?.error || out.error || 'That did not work');
  return out.body || out;
}

const dayOf = (v) => (v ? String(v).slice(0, 10) : null);

/** The to-do as an agent sees it: plain fields, the status in both words, and what this person may do with it. */
function todoView(t) {
  if (!t) return null;
  const status = t.is_done ? 'done' : t.status;
  return {
    id: t.id,
    title: t.title,
    notes: t.notes || '',
    status,
    status_label: STATUS_LABELS[status] || status,
    is_done: !!t.is_done,
    review_state: t.review_state,
    due_date: dayOf(t.due_date),
    due_time: t.due_time || null,
    deadline_date: dayOf(t.deadline_date),
    start_date: dayOf(t.start_date),
    priority: PRIORITY_NAMES[t.priority] || null,
    labels: t.labels || [],
    parent_id: t.parent_id || null,
    business: t.business_id ? { id: t.business_id, name: t.business_name } : null,
    assignee: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
    created_by: { id: t.created_by, name: t.created_by_name },
    list_id: t.list_id ?? null,
    section_id: t.section_id ?? null,
    business_section_id: t.business_section_id ?? null,
    sub_tasks: t.subtask_count ? { done: t.subtask_done_count, total: t.subtask_count } : null,
    open_blockers: t.open_blocker_count || 0,
    comments: t.comment_count || 0,
    recurrence: t.recurrence || null,
    duration_minutes: t.duration_minutes || null,
    updated_at: t.updated_at,
    can: t.permissions ? {
      edit: !!t.permissions.can_edit, delete: !!t.permissions.can_delete, assign: !!t.permissions.can_assign,
      change_status: !!t.permissions.can_change_status, comment: !!t.permissions.can_comment, add_subtask: !!t.permissions.can_add_subtask,
    } : undefined,
  };
}

/** What goes into the audit trail for a to-do: the editable facts, not the computed extras. */
function todoSnapshot(t) {
  if (!t) return null;
  const v = todoView(t);
  delete v.can; delete v.updated_at; delete v.comments; delete v.sub_tasks; delete v.open_blockers;
  v.assignee_id = t.assignee_id || null;
  v.remind = { date: dayOf(t.remind_date), time: t.remind_time || null, repeat: t.remind_repeat || null };
  v.due_time = t.due_time || null;
  return v;
}

const encodeCursor = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function decodeCursor(text) {
  if (!text) return null;
  try {
    const obj = JSON.parse(Buffer.from(String(text), 'base64url').toString());
    if (obj && Number.isInteger(obj.id) && obj.id > 0) return obj;
  } catch { /* fall through */ }
  throw toolError('That cursor is not valid. Start again without one.');
}

/** An answer: everything in it may contain text typed by TaskHub users, so it is marked as data. */
const asJson = (value) => asTaskData(JSON.stringify(value, null, 1));

/** Escape LIKE wildcards in what a person typed. */
const like = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

module.exports = {
  PRIORITY_NAMES, PRIORITY_NUMBERS, PRIORITY_ENUM, STATUS_LABELS, toolError, okBody, todoView, todoSnapshot,
  encodeCursor, decodeCursor, asJson, like, dayOf,
};
