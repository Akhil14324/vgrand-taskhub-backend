const db = require('../db');

/**
 * Mandatory review: a task somebody else gave to its assignee is only completed by approving its review
 * (routes/reviews.js). A to-do a person made for themselves is ticked off as before. This is the single definition;
 * every way of finishing a task asks here.
 */

/**
 * SQL: true when the task at alias `t` needs an approval to be completed. Either it was given to its assignee by
 * someone else (they did not make it, or another person assigned it to them at some point; a task declined back to the
 * person who gave it does not count), or a reviewer has sent it back and not approved it since, or it names an approval
 * authority other than its assignee (workflow.approver_id, migration 106: vendor work counts as done only once approved).
 */
const needsReviewSql = (t) => `((${t}.assignee_id IS NOT NULL AND (${t}.created_by <> ${t}.assignee_id OR EXISTS (
    SELECT 1 FROM todo_events ge WHERE ge.todo_id = ${t}.id AND ge.kind = 'assigned' AND ge.subject_id = ${t}.assignee_id
      AND ge.user_id IS NOT NULL AND ge.user_id <> ${t}.assignee_id AND COALESCE(ge.meta->>'declined_back', '') <> 'true')))
  OR (${t}.assignee_id IS NOT NULL AND NULLIF(${t}.workflow->>'approver_id', '')::int <> ${t}.assignee_id)
  OR COALESCE((SELECT sb.status <> 'approved' FROM task_reviews sb
      WHERE sb.todo_id = ${t}.id AND sb.status IN ('approved', 'changes_requested', 'rejected') ORDER BY sb.id DESC LIMIT 1), FALSE))`;

/** The task as the rule sees it now: { id, assignee_id, assignee_name, needs_review }. */
async function ruleFor(todoId) {
  return (await db.query(
    `SELECT t.id, t.assignee_id, u.name AS assignee_name, ${needsReviewSql('t')} AS needs_review
     FROM todos t LEFT JOIN users u ON u.id = t.assignee_id WHERE t.id = $1`, [todoId]
  )).rows[0] || null;
}

/** Open steps under a task that need their own review. `covered`: an assignee whose steps the task's approval covers. */
async function openStepsNeedingReview(todoId, covered = null) {
  return (await db.query(
    `WITH RECURSIVE tree AS (SELECT id FROM todos WHERE parent_id = $1 UNION ALL SELECT c.id FROM todos c JOIN tree ON c.parent_id = tree.id)
     SELECT s.id, s.title FROM todos s JOIN tree ON tree.id = s.id
     WHERE NOT s.is_done AND ${needsReviewSql('s')} AND ($2::int IS NULL OR s.assignee_id <> $2::int)
     ORDER BY s.id`, [todoId, covered]
  )).rows;
}

/**
 * Why finishing this task is refused, or null. `reviewed`: it is being finished by an approved review.
 * Returns { status, error, code }.
 */
async function completionProblem(todoId, actorId, { reviewed = false } = {}) {
  const task = await ruleFor(todoId);
  if (!task) return null;
  if (!reviewed && task.needs_review) {
    return {
      status: 403, code: 'review_required',
      error: !task.assignee_id || task.assignee_id === actorId
        ? 'Submit this task for review. It is completed when the reviewer approves it.'
        : `Only ${task.assignee_name} can submit this task for review, and it is completed when a reviewer approves it.`,
    };
  }
  // An approval covers the approved person's own steps; steps given to anyone else need their own review.
  const steps = await openStepsNeedingReview(todoId, reviewed ? task.assignee_id : null);
  if (steps.length) {
    const named = steps.slice(0, 2).map((s) => `“${s.title}”`).join(', ');
    return {
      status: 400, code: 'steps_need_review',
      error: `${steps.length === 1 ? 'A sub-task still needs' : `${steps.length} sub-tasks still need`} review first: ${named}${steps.length > 2 ? '…' : ''}`,
    };
  }
  return null;
}

module.exports = { needsReviewSql, ruleFor, openStepsNeedingReview, completionProblem };
