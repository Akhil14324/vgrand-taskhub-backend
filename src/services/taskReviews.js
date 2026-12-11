// The rules of Review & Approval (routes/reviews.js, table task_reviews). Pure functions, so they are tested
// without a database.

const { BUSINESS_MANAGER_LEVEL, actorLevelIn, managesBusiness, levelWithDesignation } = require('../utils/org');

// A reviewer approves, asks for rework, or pushes the task to tomorrow. Both of the last two send it back.
// "reject" and "changes" are what older apps send for sending work back: they ask for rework.
const REWORK = { status: 'changes_requested', kind: 'rework', needsNote: true, missing: 'Explain what needs to be changed' };
const DECISIONS = {
  approve: { status: 'approved', kind: null, needsNote: false },
  rework: REWORK,
  push: { status: 'changes_requested', kind: 'push', needsNote: true, missing: 'Explain why the task continues tomorrow' },
  reject: REWORK,
  changes: REWORK,
};

/**
 * Whether `actor` may decide a review as a manager of its task (besides the chosen reviewer). Business tasks only:
 * a department or business label on a private to-do gives nobody a say in it. A business manager has to outrank the
 * person who submitted. A department's manager (an appointment, whatever their title) decides its tasks, except work
 * of a business manager or leader who is senior to them. Nobody decides their own work.
 * row: { business_id, department_id, submitted_by, _submitter_role, _submitter_org_level, _submitter_designation }
 */
function managerOf(actor, row, managedDepartments = new Set()) {
  if (!actor || !row.business_id || row.submitted_by === actor.id) return false;
  const mine = actorLevelIn(actor, row.business_id);
  const theirs = levelWithDesignation({ role: row._submitter_role, org_level: row._submitter_org_level }, row._submitter_designation);
  if (managesBusiness(actor, row.business_id) && mine < theirs) return true;
  const inBusiness = actor.memberships.has(Number(row.business_id));
  const seniorManager = theirs <= BUSINESS_MANAGER_LEVEL && theirs < mine;
  return !!row.department_id && managedDepartments.has(row.department_id) && inBusiness && !seniorManager;
}

/** The task owner: the person it is assigned to, or its creator when nobody is. */
const ownerIdOf = (todo) => todo.assignee_id || todo.created_by;
const isOwner = (todo, userId) => ownerIdOf(todo) === userId;

/** The newest round was sent back and the task is still open and mine: I may send it again. */
const canResubmit = (r, userId) => ['rejected', 'changes_requested'].includes(r.status) && !!r.is_latest && !r.task_done && r.task_owner_id === userId;

/** Why `userId` may not send this task for review, or null when they may. `todo` is the row as they see it. */
function submitProblem(todo, userId, hasPending) {
  if (!isOwner(todo, userId)) return { status: 403, error: 'Only the person the task belongs to can send it for review' };
  if (todo.permissions && !todo.permissions.can_change_status) return { status: 403, error: 'You cannot update this task' };
  if (todo.review_state && todo.review_state !== 'accepted') return { status: 400, error: 'This task is still waiting to be accepted' };
  if (todo.is_done) return { status: 400, error: 'This task is already done. Reopen it first.' };
  if (hasPending) return { status: 409, error: 'This task is already with a reviewer' };
  return null;
}

/** Why `userId` may not decide this review, or null when they may: the chosen reviewer, or a manager of the task. */
function decideProblem(review, userId, decision, note, { isManager = false } = {}) {
  const rule = DECISIONS[decision];
  if (!rule) return { status: 400, error: 'Unknown decision' };
  if (review.reviewer_id !== userId && !isManager) return { status: 403, error: `Only the reviewer (${review.reviewer_name}) or a manager of this task can decide this` };
  if (review.submitted_by === userId) return { status: 403, error: 'You cannot review your own work' };
  if (review.status !== 'pending') return { status: 409, error: 'This review was already decided or withdrawn' };
  if (rule.needsNote && !note) return { status: 400, error: rule.missing };
  return null;
}

/**
 * The lists of the Review page, from the review rows a person takes part in (as sender, reviewer or manager).
 * `may_decide` on a row says this person may decide it as a manager.
 * `is_latest` marks the newest round of its task: an older "changes requested" disappears from that list once
 * the task was sent again, and stays in the history.
 */
function groupReviews(rows, userId) {
  const items = rows
    .map((r) => ({
      ...r,
      can_decide: r.status === 'pending' && r.submitted_by !== userId && (r.reviewer_id === userId || !!r.may_decide),
      can_resubmit: canResubmit(r, userId),
    }))
    .sort((a, b) => b.id - a.id);
  const latest = (status) => items.filter((r) => r.is_latest && r.status === status);
  const lists = {
    pending: items.filter((r) => r.can_decide),
    submitted: items.filter((r) => r.status === 'pending' && r.submitted_by === userId),
    approved: latest('approved'),
    changes_requested: latest('changes_requested'),
    rejected: latest('rejected'),
    history: items,
  };
  return { ...lists, counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])) };
}

module.exports = { DECISIONS, ownerIdOf, isOwner, managerOf, canResubmit, submitProblem, decideProblem, groupReviews };
