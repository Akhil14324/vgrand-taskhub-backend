const db = require('../db');
const { needsReviewSql } = require('./reviewRule');

// Keeping review rows true to their tasks. Used by the Review routes and the reminder scheduler.

/**
 * A task can be moved by the ordinary task screens while it is with a reviewer (taken back, finished with its
 * parent, ...). Such a review is closed as "withdrawn", so the lists never show work that is no longer waiting. So is
 * one whose task has since been given to someone else: their work was not what was submitted.
 */
async function closeStale() {
  await db.query(
    `UPDATE task_reviews r SET status = 'withdrawn', decided_at = NOW(),
            decision_note = CASE WHEN r.reviewer_id IS NULL THEN 'The reviewer is no longer registered' ELSE 'The task was changed outside the review' END
     FROM todos t
     WHERE r.todo_id = t.id AND r.status = 'pending'
       AND (r.reviewer_id IS NULL OR t.is_done OR t.status <> 'in_review' OR t.submitted_at > r.submitted_at
         OR COALESCE(t.assignee_id, t.created_by) <> r.submitted_by)`
  );
  await adoptWaiting();
}

/**
 * Work that was waiting for approval before review became mandatory (sent through the older approval step) gets a
 * review round, addressed to whoever gave the task, so it can still be approved or rejected here. Adds rows only.
 */
async function adoptWaiting() {
  await db.query(
    `INSERT INTO task_reviews (todo_id, round, submitted_by, submitter_name, reviewer_id, reviewer_name, submitted_at)
     SELECT t.id, (SELECT COUNT(*) + 1 FROM task_reviews x WHERE x.todo_id = t.id), s.id, s.name, g.id, g.name, t.submitted_at
     FROM todos t
     JOIN users s ON s.id = t.submitted_by
     JOIN LATERAL (
       SELECT u.id, u.name FROM users u
       WHERE u.id = COALESCE(
           (SELECT e.user_id FROM todo_events e WHERE e.todo_id = t.id AND e.kind = 'assigned' AND e.user_id IS NOT NULL
              AND e.user_id <> t.submitted_by ORDER BY e.created_at DESC LIMIT 1),
           t.created_by)
         AND u.id <> t.submitted_by AND u.status <> 'inactive'
     ) g ON TRUE
     WHERE t.status = 'in_review' AND NOT t.is_done AND t.submitted_at IS NOT NULL AND t.submitted_by = t.assignee_id
       AND ${needsReviewSql('t')}
       AND NOT EXISTS (SELECT 1 FROM task_reviews x WHERE x.todo_id = t.id AND (x.status = 'pending' OR x.submitted_at >= t.submitted_at))
     ON CONFLICT DO NOTHING`
  );
}

module.exports = { closeStale, adoptWaiting };
