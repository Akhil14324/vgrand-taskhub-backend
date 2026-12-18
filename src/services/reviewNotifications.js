const db = require('../db');
const { loadActor } = require('../utils/org');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { getIO, visit } = require('../utils/notify');
const { sendPushToUsers } = require('../utils/push');
const { publish } = require('../utils/automation/bus');
const { managerOf } = require('./taskReviews');
const { managedIds } = require('./departments');
const { closeStale } = require('./reviewState');
const { EVERY_MS, dueNotice, whenLabel, wording } = require('../utils/reviewReminders');

/**
 * Tells reviewers about a submitted task and reminds them every 5 hours until it is decided.
 *
 * Each round is written in one database transaction holding a lock on the review: the in-app notifications, the
 * review_notices rows (unique per review, person and round) and the review's reminder clock. So a round happens
 * completely or not at all, never twice (also with two servers), and a decision made meanwhile waits for it and ends
 * the cycle. The live update and the device push follow once it is committed; a push that fails is tried again.
 * Everything is driven from the database, so it carries on after a restart whether or not anyone is signed in.
 */

const PUSH_TRIES = 3;
const PUSH_WINDOW = '30 minutes';

/** A review that still waits: nothing about the task has moved on since it was submitted. */
const WAITING = `r.status = 'pending' AND NOT t.is_done AND t.status = 'in_review' AND t.review_state <> 'rejected'
  AND (t.submitted_at IS NULL OR t.submitted_at <= r.submitted_at) AND COALESCE(t.assignee_id, t.created_by) = r.submitted_by`;

const DEPARTMENT_JOINS = `
  LEFT JOIN task_classifications tc ON tc.todo_id = t.id
  LEFT JOIN task_classifications pc ON pc.todo_id = t.parent_id
  LEFT JOIN departments d ON d.id = COALESCE(tc.department_id, pc.department_id) AND d.archived_at IS NULL
    AND d.business_id = COALESCE(t.business_id, tc.business_id, pc.business_id)`;

/**
 * Who hears about this review: the chosen reviewer, and for a business task the others who may decide it and run that
 * part of the business (its leads and managers, and its department's managers). Never the person who submitted, and
 * nobody twice.
 */
async function reviewersOf(row) {
  const wanted = new Set();
  if (row.reviewer_id) wanted.add(row.reviewer_id);
  if (row.business_id) {
    const others = (await db.query(
      `SELECT user_id FROM user_businesses WHERE business_id = $1 AND designation IN ('head', 'manager')
       UNION SELECT user_id FROM department_members WHERE department_id = $2 AND is_manager`,
      [row.business_id, row.department_id || 0]
    )).rows;
    for (const { user_id: id } of others) {
      if (wanted.has(id)) continue;
      const actor = await loadActor(id);
      if (actor && managerOf(actor, row, await managedIds(id))) wanted.add(id);
    }
  }
  wanted.delete(row.submitted_by);
  if (!wanted.size) return [];
  const active = await db.query("SELECT id FROM users WHERE id = ANY($1::int[]) AND status <> 'inactive'", [[...wanted]]);
  return active.rows.map((u) => u.id);
}

/** The review with its task, or null once it no longer waits. */
async function waitingReview(q, reviewId, lock = '') {
  return (await q.query(
    `SELECT r.id, r.todo_id, r.reviewer_id, r.submitted_by, r.submitter_name, r.submitted_at, r.notified_at, r.last_reminder_at, r.reminder_count,
            r.submit_note, jsonb_array_length(COALESCE(r.attachment_ids, '[]'::jsonb)) AS file_count,
            COALESCE((SELECT p.status IN ('changes_requested', 'rejected') FROM task_reviews p
               WHERE p.todo_id = r.todo_id AND p.id < r.id AND p.status <> 'withdrawn' ORDER BY p.id DESC LIMIT 1), FALSE) AS resubmitted,
            t.title, t.notes, t.business_id, d.id AS department_id, d.name AS department_name,
            su.role AS _submitter_role, su.org_level AS _submitter_org_level, sub.designation AS _submitter_designation
     FROM task_reviews r
     JOIN todos t ON t.id = r.todo_id
     LEFT JOIN users su ON su.id = r.submitted_by
     LEFT JOIN user_businesses sub ON sub.user_id = r.submitted_by AND sub.business_id = t.business_id
     ${DEPARTMENT_JOINS}
     WHERE r.id = $1 AND ${WAITING} ${lock}`,
    [reviewId]
  )).rows[0] || null;
}

/** Writes whatever is due for one review at `now`. Returns what to deliver, or null when nothing was due. */
async function record(reviewId, now) {
  const first = await waitingReview(db, reviewId);
  if (!first || !dueNotice(first, now)) return null;
  const people = await reviewersOf(first);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // Checked again under a lock. SKIP LOCKED: another server (or a decision) is busy with it, so leave it to them.
    const row = await waitingReview(client, reviewId, 'FOR UPDATE OF r SKIP LOCKED');
    const due = row && dueNotice(row, now);
    if (!due) { await client.query('ROLLBACK'); return null; }

    const { title, message } = wording(due, { task: row.title, employee: row.submitter_name, submittedAt: row.submitted_at, resubmitted: row.resubmitted });
    const data = {
      todoId: row.todo_id, reviewId: row.id, screen: 'Review', reminder: due.cycle,
      review: {
        task: row.title,
        employee: row.submitter_name,
        department: row.department_name || null,
        submitted_at: new Date(row.submitted_at).toISOString(),
        submitted_label: whenLabel(row.submitted_at, APP_TIMEZONE),
        description: String(row.notes || '').slice(0, 300),
        comment: String(row.submit_note || '').slice(0, 500),
        ...(row.file_count ? { files: row.file_count } : {}),
      },
    };
    const type = due.kind === 'initial' ? 'approval_request' : 'review_reminder';
    const sent = [];
    for (const userId of people) {
      const notice = (await client.query(
        `INSERT INTO review_notices (review_id, user_id, cycle, due_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (review_id, user_id, cycle) DO NOTHING RETURNING id`,
        [row.id, userId, due.cycle, due.at]
      )).rows[0];
      if (!notice) continue;
      const saved = (await client.query(
        `INSERT INTO notifications (user_id, type, title, message, data) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, user_id, type, title, message, data, is_read, created_at`,
        [userId, type, title, message, data]
      )).rows[0];
      await client.query('UPDATE review_notices SET notification_id = $2 WHERE id = $1', [notice.id, saved.id]);
      sent.push({ noticeId: notice.id, row: saved });
    }
    // The clock moves even when nobody can be told (reviewer gone), so it is not retried every minute.
    if (due.kind === 'initial') await client.query('UPDATE task_reviews SET notified_at = $2 WHERE id = $1', [row.id, now]);
    else {
      await client.query(
        'UPDATE task_reviews SET last_reminder_at = $2, reminder_count = $3, notified_at = COALESCE(notified_at, $4) WHERE id = $1',
        [row.id, due.at, due.cycle, now]
      );
    }
    await client.query('COMMIT');
    if (!people.length) console.warn(`[review-notices] review ${row.id}: nobody to tell (is the reviewer still active?)`);
    return { reviewId: row.id, submittedBy: row.submitted_by, due, sent };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** One device push for a stored notice, counted so that a failure can be tried again. */
async function push(noticeId, notification) {
  const { todoId, reviewId, screen } = notification.data || {};
  let ok = false;
  try {
    ok = (await sendPushToUsers([notification.user_id], notification.title, notification.message, { type: notification.type, todoId, reviewId, screen })) !== false;
  } catch (err) {
    console.error(`[review-notices] push for notice ${noticeId} failed:`, err.message);
  }
  await db.query('UPDATE review_notices SET push_attempts = push_attempts + 1, pushed_at = CASE WHEN $2::boolean THEN NOW() END WHERE id = $1', [noticeId, ok]);
  return ok;
}

/** Records what is due for one review and delivers it. Safe to call any number of times. */
async function sendDue(reviewId, now = new Date()) {
  const out = await record(reviewId, now);
  if (!out) return null;
  const io = getIO();
  for (const { row } of out.sent) {
    if (io) io.to(`user:${row.user_id}`).emit('notification:new', row);
    publish('notification', { userId: row.user_id, type: row.type, title: row.title || '', text: row.message || '' });
  }
  if (out.due.kind === 'initial' && out.sent.length) {
    visit(out.sent.map((s) => s.row.user_id), out.submittedBy, 'approval_request', { todoId: out.sent[0].row.data.todoId }).catch(() => {});
  }
  // The request that submitted the task does not wait for the devices.
  out.pushed = Promise.all(out.sent.map((s) => push(s.noticeId, s.row).catch((e) => console.error('[review-notices] push bookkeeping failed:', e.message))));
  if (out.sent.length) console.log(`[review-notices] review ${out.reviewId}: ${out.due.kind === 'initial' ? 'new review' : `reminder ${out.due.cycle}`} to ${out.sent.length}`);
  return out;
}

/** Pushes that failed, tried again while they are fresh and the review is still waiting. */
async function retryPushes() {
  const rows = (await db.query(
    `SELECT v.id AS notice_id, n.id, n.user_id, n.type, n.title, n.message, n.data
     FROM review_notices v
     JOIN notifications n ON n.id = v.notification_id
     JOIN task_reviews r ON r.id = v.review_id
     JOIN todos t ON t.id = r.todo_id
     WHERE v.pushed_at IS NULL AND v.push_attempts < $1 AND v.created_at > NOW() - INTERVAL '${PUSH_WINDOW}'
       AND (v.push_attempts > 0 OR v.created_at < NOW() - INTERVAL '1 minute') AND ${WAITING}
     ORDER BY v.id LIMIT 100`,
    [PUSH_TRIES]
  )).rows;
  for (const row of rows) await push(row.notice_id, row);
  return rows.length;
}

/**
 * One scheduler pass: closes reviews whose task moved on, then announces or reminds every waiting review that is due.
 * A review that fails is logged and picked up by the next pass.
 */
async function runDue(now = new Date()) {
  await closeStale();
  const rows = (await db.query(
    `SELECT r.id FROM task_reviews r JOIN todos t ON t.id = r.todo_id
     WHERE ${WAITING}
       AND ((r.notified_at IS NULL AND r.last_reminder_at IS NULL) OR COALESCE(r.last_reminder_at, r.submitted_at) <= $1::timestamptz)
     ORDER BY COALESCE(r.last_reminder_at, r.submitted_at) LIMIT 500`,
    [new Date(new Date(now).getTime() - EVERY_MS)]
  )).rows;
  const results = [];
  for (const { id } of rows) {
    try {
      const out = await sendDue(id, now);
      if (out) results.push(out);
    } catch (err) {
      console.error(`[review-notices] review ${id} failed, will retry:`, err.message);
    }
  }
  await retryPushes().catch((err) => console.error('[review-notices] push retry failed:', err.message));
  return results;
}

module.exports = { reviewersOf, sendDue, retryPushes, runDue };
