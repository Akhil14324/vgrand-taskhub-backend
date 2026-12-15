const db = require('../db');

/**
 * The conversation on a task's reviews: what was written when work was sent, the reviewer's decisions, and the comments
 * and replies in between (table review_comments, migration 082). Nothing here is edited or removed.
 */

/** Who may read and write on it: the task's owner, whoever sent or reviews a round, and managers who may decide one. */
const takesPart = (userId, rounds, view) => rounds.some((r) => r.task_owner_id === userId
  || r.reviewer_id === userId || r.submitted_by === userId || r.decided_by === userId || view.manages(r));

/** How a person's words are labelled: the task's owner is the Employee, the other side the Reviewer. */
function roleOf(userId, rounds, view) {
  if (rounds.some((r) => r.task_owner_id === userId)) return 'employee';
  const reviews = rounds.some((r) => r.reviewer_id === userId || r.decided_by === userId || view.manages(r));
  return reviews ? 'reviewer' : 'employee';
}

/**
 * Who hears about a new comment: the task's owner, the current reviewer, whoever decided a round and everyone who has
 * written, except the author. `rounds` oldest first.
 */
function hearers(authorId, rounds, comments) {
  const latest = rounds[rounds.length - 1] || {};
  const ids = [latest.task_owner_id, latest.reviewer_id, ...rounds.map((r) => r.decided_by), ...comments.map((c) => c.user_id)];
  return [...new Set(ids.filter((id) => id && id !== authorId))];
}

/** Everything said about a task's reviews, oldest first. `rounds` are review rows, `comments` review_comments rows. */
function buildThread(rounds, comments) {
  const items = [];
  for (const r of rounds) {
    if (r.submit_note) {
      items.push({ key: `s${r.id}`, at: r.submitted_at, user_id: r.submitted_by, name: r.submitter_name, role: 'employee', kind: 'submitted', body: r.submit_note, round: r.round, files: r.submitted_files || [] });
    } else if (r.submitted_files?.length) {
      // Files sent with no note still show in the conversation, as the employee's submission.
      items.push({ key: `s${r.id}`, at: r.submitted_at, user_id: r.submitted_by, name: r.submitter_name, role: 'employee', kind: 'submitted', body: '', round: r.round, files: r.submitted_files });
    }
    // A withdrawn round's note is written by the app, not by a person.
    if (r.decision_note && r.status !== 'withdrawn') {
      const kind = r.status === 'approved' ? 'approved' : r.decision_kind || (r.status === 'rejected' ? 'rejected' : 'rework');
      items.push({
        key: `d${r.id}`, at: r.decided_at, user_id: r.decided_by || r.reviewer_id, name: r.decided_by_name || r.reviewer_name,
        role: 'reviewer', kind, body: r.decision_note, round: r.round, new_due_date: r.new_due_date || null,
        files: r.decision_files || [],
      });
    }
  }
  const roundOf = new Map(rounds.map((r) => [r.id, r.round]));
  for (const c of comments) {
    items.push({ key: `c${c.id}`, at: c.created_at, user_id: c.user_id, name: c.user_name, role: c.role, kind: 'comment', body: c.body, round: roundOf.get(c.review_id) || null });
  }
  return items.sort((a, b) => new Date(a.at) - new Date(b.at) || a.key.localeCompare(b.key));
}

const commentsOf = async (todoId) => (await db.query(
  'SELECT id, review_id, user_id, user_name, role, body, created_at FROM review_comments WHERE todo_id = $1 ORDER BY id', [todoId]
)).rows;

const addComment = async ({ todoId, reviewId, user, role, body }) => (await db.query(
  `INSERT INTO review_comments (todo_id, review_id, user_id, user_name, role, body) VALUES ($1, $2, $3, $4, $5, $6)
   RETURNING id, review_id, user_id, user_name, role, body, created_at`,
  [todoId, reviewId, user.id, user.name, role, body]
)).rows[0];

module.exports = { takesPart, roleOf, hearers, buildThread, commentsOf, addComment };
