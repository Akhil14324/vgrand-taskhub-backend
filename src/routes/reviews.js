const fs = require('fs');
const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor, managesBusiness, isLeader } = require('../utils/org');
const { managedIds } = require('../services/departments');
const { completionProblem } = require('../services/reviewRule');
const { closeStale } = require('../services/reviewState');
const { sendDue } = require('../services/reviewNotifications');
const { notify } = require('../utils/notify');
const { followDueChange } = require('../services/dependencies');
const { todayInAppZone } = require('../utils/recurrence');
const { reviewEvent, dayAfter } = require('../utils/reviewMessages');
const { takesPart, roleOf, hearers, buildThread, commentsOf, addComment } = require('../services/reviewComments');
const { listTodos } = require('../services/todoQueries');
const { logEvent, setStatus, resolveOpenBlockers } = require('../services/todoTimeline');
const {
  DECISIONS, ownerIdOf, managerOf, canResubmit, submitProblem, decideProblem, groupReviews,
} = require('../services/taskReviews');
const { announce, finishTodo } = require('./todos');
const { uploadOne, storeUpload, MAX_SIZE } = require('../utils/uploads');
const evidence = require('../services/reviewEvidence');

// The task's approval authority (workflow.approver_id, migration 106) when it is someone other than the sender.
const approverOf = (t, actorId) => {
  const id = parseInt(t?.workflow?.approver_id, 10);
  return id && id !== actorId ? id : null;
};

// /api/reviews — Review & Approval. The person a task is assigned to sends it to a reviewer; that reviewer, or a
// manager of a business task, approves it (it becomes Done through the normal completion), asks for rework, or pushes it
// to tomorrow. The last two need a comment, send the task back ("Rework required") and the owner submits it again. For
// tasks somebody else assigned, and for any task sent back, approval is the only way to complete them
// (services/reviewRule.js). The task is the ordinary to-do; task_reviews (migrations 076, 080, 082) records the rounds
// and review_comments the conversation.
const router = express.Router();

/** One review row joined with what the lists show about its task. `$1`.. are the caller's. */
const REVIEW_SELECT = `
  SELECT r.id, r.todo_id, r.round, r.status, r.submitted_by, r.submitter_name, r.reviewer_id, r.reviewer_name,
         r.submit_note, r.submitted_at, r.decision_note, r.decided_at, r.attachment_ids, r.decision_attachment_ids,
         r.decision_kind, r.previous_due_date, r.new_due_date,
         r.decided_by, COALESCE(r.decided_by_name, CASE WHEN r.status IN ('approved', 'rejected', 'changes_requested') THEN r.reviewer_name END) AS decided_by_name,
         t.title AS task_title, t.priority, t.status AS task_status, t.is_done AS task_done, t.done_at AS task_done_at, t.due_date,
         COALESCE(t.assignee_id, t.created_by) AS task_owner_id, COALESCE(au.name, cu.name) AS assigned_to,
         t.business_id, b.name AS business_name, d.id AS department_id, d.name AS department_name,
         su.role AS _submitter_role, su.org_level AS _submitter_org_level, sub.designation AS _submitter_designation,
         (r.id = (SELECT MAX(x.id) FROM task_reviews x WHERE x.todo_id = r.todo_id)) AS is_latest
  FROM task_reviews r
  JOIN todos t ON t.id = r.todo_id
  JOIN users cu ON cu.id = t.created_by
  LEFT JOIN users au ON au.id = t.assignee_id
  LEFT JOIN businesses b ON b.id = t.business_id
  LEFT JOIN users su ON su.id = r.submitted_by
  LEFT JOIN user_businesses sub ON sub.user_id = r.submitted_by AND sub.business_id = t.business_id
  -- The task's department (its own, else its main task's), as long as it exists and belongs to the right business.
  LEFT JOIN task_classifications tc ON tc.todo_id = t.id
  LEFT JOIN task_classifications pc ON pc.todo_id = t.parent_id
  LEFT JOIN departments d ON d.id = COALESCE(tc.department_id, pc.department_id) AND d.archived_at IS NULL
    AND d.business_id = COALESCE(t.business_id, tc.business_id, pc.business_id)`;

/** What this person may decide as a manager: their departments, and a test for a row. */
async function managerView(userId) {
  const actor = await loadActor(userId);
  const departments = await managedIds(userId);
  return { actor, departments, manages: (row) => managerOf(actor, row, departments) };
}

/** A review row as sent to the app: the internal columns dropped, with what this person may do with it. */
function shown(row, view) {
  const out = Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_')));
  out.may_decide = view.manages(row);
  out.can_decide = row.status === 'pending' && row.submitted_by !== view.actor.id && (row.reviewer_id === view.actor.id || out.may_decide);
  out.can_resubmit = canResubmit(row, view.actor.id);
  return out;
}

const fail = (res, problem) => res.status(problem.status).json({ error: problem.error, code: problem.code });

/** The to-do as the first of these people who can see it does (the app's own visibility), or null. */
async function todoAsSeenBy(todoId, userIds) {
  for (const uid of userIds.filter(Boolean)) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await listTodos(uid, { where: 't.id = $5', params: [todoId], dumped: 'any', watching: 'any' });
    if (rows[0]) return rows[0];
  }
  return null;
}

const reviewById = async (id) => (await db.query(`${REVIEW_SELECT} WHERE r.id = $1`, [id])).rows[0] || null;
const roundsOf = async (todoId) => (await db.query(`${REVIEW_SELECT} WHERE r.todo_id = $1 ORDER BY r.id`, [todoId])).rows;
/** Every round of a task with the files its reviewer attached to the decision (`decision_files`). */
const roundsWithFiles = async (todoId) => evidence.withEvidence(await roundsOf(todoId));

/** Pushed to tomorrow: the new due date, with the same follow-ups as changing it on the task. */
async function moveDue(todo, day, actorId) {
  const from = todo.due_date || null;
  if (from === day) return;
  await db.query(
    `UPDATE todos SET due_date = $2, reminded_at = NULL, last_overdue_notification_at = NULL, reminders_sent = '{}'::int[] WHERE id = $1`,
    [todo.id, day]
  );
  await followDueChange(todo, from, day, actorId);
  await logEvent({ todoId: todo.id, userId: actorId, subjectId: todo.assignee_id, kind: 'due_changed', from, to: day, note: 'Pushed to tomorrow in review' });
}

// GET /api/reviews — the lists of the Review page, for the signed-in person: what they sent, what was sent to them,
// and the business tasks they may decide as a manager.
router.get('/', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const view = await managerView(req.user.id);
    const { actor } = view;
    const all = isLeader(actor);
    const managed = [...actor.memberships.keys()].filter((id) => managesBusiness(actor, id));
    const rows = (await db.query(
      `${REVIEW_SELECT} WHERE r.submitted_by = $1 OR r.reviewer_id = $1
         OR (t.business_id IS NOT NULL AND ($2::boolean OR t.business_id = ANY($3::int[]) OR d.id = ANY($4::int[])))
       ORDER BY r.id DESC LIMIT 800`, [actor.id, all, managed, [...view.departments]]
    )).rows;
    const mine = rows
      .map((r) => shown(r, view))
      .filter((r) => r.submitted_by === actor.id || r.reviewer_id === actor.id || r.may_decide);
    res.json(groupReviews(mine, actor.id));
  } catch (err) {
    next(err);
  }
});

// GET /api/reviews/people — registered people who can be chosen as reviewer (not me).
router.get('/people', authenticate, async (req, res, next) => {
  try {
    const people = (await db.query(
      `SELECT id, name, username, profile_picture FROM users WHERE status <> 'inactive' AND id <> $1 ORDER BY name`, [req.user.id]
    )).rows;
    res.json({ people });
  } catch (err) {
    next(err);
  }
});

// GET /api/reviews/tasks — my open tasks that can be sent for review, with how their last review ended.
router.get('/tasks', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const actor = await loadActor(req.user.id);
    const rows = await listTodos(actor.id, {
      actor,
      where: `t.is_done = FALSE AND t.review_state = 'accepted' AND COALESCE(t.assignee_id, t.created_by) = $1
        AND NOT EXISTS (SELECT 1 FROM task_reviews r WHERE r.todo_id = t.id AND r.status = 'pending')`,
      tail: 'ORDER BY t.due_date NULLS LAST, t.id DESC LIMIT 500',
    });
    const mine = rows.filter((t) => !submitProblem(t, actor.id, false));
    const ids = mine.map((t) => t.id);
    const last = ids.length ? (await db.query(
      `SELECT DISTINCT ON (todo_id) todo_id, status, decision_note, reviewer_id, reviewer_name
       FROM task_reviews WHERE todo_id = ANY($1::int[]) ORDER BY todo_id, id DESC`, [ids]
    )).rows : [];
    const lastBy = new Map(last.map((r) => [r.todo_id, r]));
    res.json({
      tasks: mine.map((t) => ({
        id: t.id, title: t.title, priority: t.priority, status: t.status, due_date: t.due_date,
        business_name: t.business_name || null, parent_id: t.parent_id, last_review: lastBy.get(t.id) || null,
        needs_review: !!t.needs_review,
        // The task's approval authority, else whoever gave me the task, is the natural reviewer.
        suggested_reviewer_id: approverOf(t, actor.id) || (t.assigned_by_id && t.assigned_by_id !== actor.id ? t.assigned_by_id : null),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/reviews/:id — one review with the complete task details and every round. Only for the people in the
// task's reviews and its owner; it does not change who sees the task anywhere else.
router.get('/:id(\\d+)', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const review = await reviewById(req.params.id);
    if (!review) return res.status(404).json({ error: 'Review not found' });
    const rounds = await roundsWithFiles(review.todo_id);
    const uid = req.user.id;
    const view = await managerView(uid);
    if (!takesPart(uid, rounds, view)) return res.status(404).json({ error: 'Review not found' });

    const [task, subtasks, comments, files, said, sentAs] = await Promise.all([
      db.query(
        `SELECT t.id, t.title, t.notes, t.priority, t.status, t.is_done, t.due_date, t.due_time, t.deadline_date, t.labels, t.recurrence,
                t.created_at, cu.name AS created_by_name, au.name AS assignee_name, b.name AS business_name, p.title AS parent_title
         FROM todos t JOIN users cu ON cu.id = t.created_by LEFT JOIN users au ON au.id = t.assignee_id
         LEFT JOIN businesses b ON b.id = t.business_id LEFT JOIN todos p ON p.id = t.parent_id WHERE t.id = $1`, [review.todo_id]
      ),
      db.query(
        `SELECT s.id, s.title, s.is_done, s.parent_id, u.name AS assignee_name FROM todos s LEFT JOIN users u ON u.id = s.assignee_id
         WHERE s.id IN (WITH RECURSIVE tree AS (SELECT id FROM todos WHERE parent_id = $1 UNION ALL SELECT c.id FROM todos c JOIN tree ON c.parent_id = tree.id) SELECT id FROM tree)
         ORDER BY s.id`, [review.todo_id]
      ),
      db.query(
        `SELECT c.id, c.body, c.created_at, u.name AS author FROM todo_comments c LEFT JOIN users u ON u.id = c.user_id
         WHERE c.todo_id = $1 ORDER BY c.created_at, c.id LIMIT 200`, [review.todo_id]
      ),
      db.query(
        // Rework evidence (review_id) comes with its round instead.
        `SELECT id, comment_id, url, filename, mime, size_bytes, size_bytes AS size FROM todo_attachments
         WHERE todo_id = $1 AND draft = FALSE AND review_id IS NULL ORDER BY id`, [review.todo_id]
      ),
      commentsOf(review.todo_id),
      db.query('SELECT id, submitted_notes FROM task_reviews WHERE todo_id = $1', [review.todo_id]),
    ]);
    const described = new Map(sentAs.rows.map((r) => [r.id, r.submitted_notes]));
    res.json({
      review: shown(review, view),
      task: task.rows[0],
      subtasks: subtasks.rows,
      comments: comments.rows,
      files: files.rows,
      rounds: rounds.map((r) => ({ ...shown(r, view), submitted_notes: described.get(r.id) ?? null })),
      thread: buildThread(rounds, said),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/reviews/task/:todoId — a task's current review and the conversation, for the task's own window.
router.get('/task/:todoId(\\d+)', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const rounds = await roundsWithFiles(req.params.todoId);
    const view = await managerView(req.user.id);
    if (!rounds.length || !takesPart(req.user.id, rounds, view)) return res.status(404).json({ error: 'Review not found' });
    const current = [...rounds].reverse().find((r) => r.status !== 'withdrawn') || rounds[rounds.length - 1];
    res.json({ review: shown(current, view), thread: buildThread(rounds, await commentsOf(req.params.todoId)) });
  } catch (err) {
    next(err);
  }
});

// POST /api/reviews/:id/comments — { body } a review comment, or the employee's reply.
router.post('/:id(\\d+)/comments', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const review = await reviewById(req.params.id);
    const view = await managerView(actor.id);
    const rounds = review ? await roundsOf(review.todo_id) : [];
    if (!review || !takesPart(actor.id, rounds, view)) return res.status(404).json({ error: 'Review not found' });
    const body = sanitizeText(req.body.body, 2000);
    if (!body) return res.status(400).json({ error: 'Write a comment' });

    const before = await commentsOf(review.todo_id);
    const latest = rounds[rounds.length - 1];
    const role = roleOf(actor.id, rounds, view);
    await addComment({ todoId: review.todo_id, reviewId: latest.id, user: actor, role, body });
    await notify(hearers(actor.id, rounds, before), reviewEvent(role === 'employee' ? 'reply' : 'comment', {
      todoId: review.todo_id, reviewId: latest.id, task: latest.task_title, by: actor.name,
      role: role === 'employee' ? 'Employee' : 'Reviewer', comment: body,
    }), { exclude: [actor.id] });
    await announce(review.todo_id);
    res.status(201).json({ thread: buildThread(await evidence.withEvidence(rounds), await commentsOf(review.todo_id)) });
  } catch (err) {
    next(err);
  }
});

// POST /api/reviews — { todo_id, reviewer_id, note? } send (or send again) my task to a reviewer.
router.post('/', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const actor = await loadActor(req.user.id);
    const todoId = parseInt(req.body.todo_id, 10);
    if (!todoId) return res.status(400).json({ error: 'Choose a task' });

    const todo = await todoAsSeenBy(todoId, [actor.id]);
    if (!todo) return res.status(404).json({ error: 'Task not found' });
    // No reviewer named: back to whoever sent it back, else its approval authority, else whoever gave me the task.
    const sentBackBy = ['changes_requested', 'rejected'].includes(todo.last_review?.status) ? todo.last_review.reviewer_id : null;
    const reviewerId = parseInt(req.body.reviewer_id, 10) || sentBackBy || approverOf(todo, actor.id) || (todo.assigned_by_id !== actor.id ? todo.assigned_by_id : null);
    const pending = (await db.query(`SELECT 1 FROM task_reviews WHERE todo_id = $1 AND status = 'pending'`, [todo.id])).rows.length > 0;
    const problem = submitProblem(todo, actor.id, pending);
    if (problem) return fail(res, problem);
    // Anything under it that was given to someone else has to be reviewed first, or approving this could not finish it.
    const waiting = await completionProblem(todo.id, actor.id, { reviewed: true });
    if (waiting) return fail(res, waiting);

    if (!reviewerId) return res.status(400).json({ error: 'Choose a reviewer' });
    if (reviewerId === actor.id) return res.status(400).json({ error: 'Choose someone else as the reviewer' });
    const reviewer = (await db.query(`SELECT id, name FROM users WHERE id = $1 AND status <> 'inactive'`, [reviewerId])).rows[0];
    if (!reviewer) return res.status(404).json({ error: 'That person was not found' });

    // The same rule as ticking a task: required board columns must be filled before it can be finished.
    if (todo.status !== 'in_review' && todo.board_id) {
      const empty = (await db.query(
        `SELECT c.title FROM board_columns c
         WHERE c.board_id = $1 AND c.archived_at IS NULL AND c.system_key IS NULL AND (c.settings->>'required')::boolean
           AND NOT EXISTS (SELECT 1 FROM item_values v WHERE v.column_id = c.id AND v.todo_id = $2)
         ORDER BY c.sort_order`,
        [todo.board_id, todo.id]
      )).rows.map((r) => r.title);
      if (empty.length) return res.status(400).json({ error: `Fill ${empty.join(', ')} before sending it for review` });
    }

    const note = sanitizeText(req.body.note, 2000) || null;
    // Files sent with the work (optional): uploaded to this task by the person submitting it, either as task files or
    // as work evidence from the submit window (`?for=review` drafts, which become visible once this is sent).
    const fileIds = evidence.cleanIds(req.body.attachment_ids);
    if (fileIds.length > 20) return res.status(400).json({ error: 'Send up to 20 files' });
    let draftIds = [];
    if (fileIds.length) {
      const found = (await db.query(
        'SELECT id, draft FROM todo_attachments WHERE id = ANY($1::int[]) AND todo_id = $2 AND user_id = $3 AND review_id IS NULL',
        [fileIds, todo.id, actor.id]
      )).rows;
      if (found.length !== fileIds.length) return res.status(400).json({ error: 'Some attached files were not found. Remove them and attach them again.', code: 'review_files' });
      draftIds = found.filter((f) => f.draft).map((f) => f.id);
    }
    const now = new Date();
    let created;
    try {
      created = (await db.query(
        `INSERT INTO task_reviews (todo_id, round, submitted_by, submitter_name, reviewer_id, reviewer_name, submit_note, submitted_at, attachment_ids, submitted_notes)
         VALUES ($1, (SELECT COUNT(*) + 1 FROM task_reviews WHERE todo_id = $1), $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, round`,
        [todo.id, actor.id, actor.name, reviewer.id, reviewer.name, note, now, JSON.stringify(fileIds), todo.notes || '']
      )).rows[0];
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'This task is already with a reviewer' });
      throw err;
    }

    await evidence.publish(draftIds);
    // The task itself goes "In review", exactly as when finished work is sent for review elsewhere in the app.
    await db.query('UPDATE todos SET submitted_by = $1, submitted_at = $2, approved_by = NULL, approved_at = NULL WHERE id = $3', [actor.id, now, todo.id]);
    await resolveOpenBlockers(todo.id, actor.id, 'Sent for review');
    const moved = await setStatus(todo.id, 'in_review');
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'submitted', from: moved.from, to: 'in_review',
      note: `Reviewer: ${reviewer.name}${note ? `. ${note}` : ''}${fileIds.length ? ` (${fileIds.length === 1 ? '1 file' : `${fileIds.length} files`} attached)` : ''}`,
    });
    await announce(todo.id);
    // Sent for review leaves the person's top three: the next task takes its place (services/focusSlots.js).
    require('../services/focusSlots').refreshSoon(todo.id);
    // Reviewers hear at once. If this fails, the scheduler sends it within a minute: the submission stands either way.
    await sendDue(created.id, new Date()).catch((err) => console.error(`[review-notices] review ${created.id} not announced yet:`, err.message));
    res.status(201).json({ review: shown(await reviewById(created.id), await managerView(actor.id)) });
  } catch (err) {
    next(err);
  }
});

/** A refused upload leaves nothing behind on the server's disk (Cloudinary uploads only happen once accepted). */
const discardUpload = (file) => {
  if (file?.path) fs.promises.unlink(file.path).catch(() => {});
};

// POST /api/reviews/:id/files — multipart "file": a photo or PDF that explains a rework request (or a push to
// tomorrow). Only whoever may decide this round, while it waits. Stored like every task file (todo_attachments,
// utils/uploads.js) as a draft of this round: nobody sees it until the decision that names it is sent.
router.post('/:id(\\d+)/files', authenticate, (req, res, next) => {
  uploadOne(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `Files can be up to ${Math.round(Math.min(MAX_SIZE, evidence.EVIDENCE_MAX_BYTES) / 1048576)} MB` });
    return res.status(400).json({ error: 'Attach photos (JPG, PNG, WebP) or PDF files' });
  });
}, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const review = await reviewById(req.params.id);
    const view = await managerView(actor.id);
    if (!review || !evidence.mayAttach(review, actor.id, view.manages(review))) {
      discardUpload(req.file);
      return res.status(review && review.status !== 'pending' ? 409 : 404).json({
        error: review && review.status !== 'pending' ? 'This review was already decided or withdrawn' : 'Review not found',
      });
    }
    const problem = evidence.evidenceProblem(req.file);
    if (problem) {
      discardUpload(req.file);
      return res.status(400).json({ error: problem });
    }
    const drafts = (await db.query(
      'SELECT COUNT(*)::int AS n FROM todo_attachments WHERE review_id = $1 AND user_id = $2 AND draft = TRUE', [review.id, actor.id]
    )).rows[0].n;
    // Removed and replaced files are deleted, so this only stops runaway uploads (10 are allowed in a decision).
    if (drafts >= evidence.EVIDENCE_MAX_FILES * 3) {
      discardUpload(req.file);
      return res.status(400).json({ error: `Attach up to ${evidence.EVIDENCE_MAX_FILES} files` });
    }
    const stored = await storeUpload(req, 'reviews');
    const row = (await db.query(
      `INSERT INTO todo_attachments (todo_id, user_id, url, filename, mime, size_bytes, draft, review_id)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7) RETURNING ${evidence.FILE_COLUMNS}`,
      [review.todo_id, actor.id, stored.url, stored.filename, stored.mime, stored.size, review.id]
    )).rows[0];
    res.status(201).json({ attachment: row });
  } catch (err) {
    discardUpload(req.file);
    next(err);
  }
});

// DELETE /api/reviews/:id/files/:fileId — take back a file attached to a decision that was not sent yet (the
// uploader only). Files of a sent decision stay in the review history.
router.delete('/:id(\\d+)/files/:fileId(\\d+)', authenticate, async (req, res, next) => {
  try {
    const gone = await db.query(
      'DELETE FROM todo_attachments WHERE id = $1 AND review_id = $2 AND user_id = $3 AND draft = TRUE RETURNING id',
      [req.params.fileId, req.params.id, req.user.id]
    );
    if (!gone.rows.length) return res.status(404).json({ error: 'File not found' });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/reviews/:id/approve { note? } | /rework { note, attachment_ids? } | /push { note, attachment_ids? } — the
// chosen reviewer or a manager of the task. `attachment_ids` are files uploaded to POST /:id/files for this round.
// ("/reject" and "/changes" are accepted from older apps and ask for rework.)
router.post('/:id(\\d+)/:decision(approve|rework|push|changes|reject)', authenticate, async (req, res, next) => {
  try {
    await closeStale();
    const actor = await loadActor(req.user.id);
    const { decision } = req.params;
    const rule = DECISIONS[decision];
    const review = await reviewById(req.params.id);
    const view = await managerView(actor.id);
    const isManager = !!review && view.manages(review);
    // Someone with no part in the review learns nothing about it.
    if (!review || (review.reviewer_id !== actor.id && review.submitted_by !== actor.id && review.task_owner_id !== actor.id && !isManager)) {
      return res.status(404).json({ error: 'Review not found' });
    }
    const note = sanitizeText(req.body.note, 2000);
    const problem = decideProblem(review, actor.id, decision, note, { isManager });
    if (problem) return fail(res, problem);
    if (decision === 'approve') {
      const waiting = await completionProblem(review.todo_id, actor.id, { reviewed: true });
      if (waiting) return fail(res, waiting);
    }
    // Evidence goes with sending work back only. Every named file must be this person's draft for this round: a
    // decision is never sent without the files the reviewer chose.
    const fileIds = decision === 'approve' ? [] : evidence.cleanIds(req.body.attachment_ids);
    const files = await evidence.claimableDrafts(review.id, actor.id, fileIds);
    if (files.error) return res.status(400).json({ error: files.error, code: 'review_files' });

    // Push to tomorrow: due the next calendar day in the company's time zone.
    const tomorrow = rule.kind === 'push' ? dayAfter(todayInAppZone()) : null;
    // Claimed first, so two clicks (or two people) cannot decide the same round twice.
    const claimed = await db.query(
      `UPDATE task_reviews SET status = $1, decision_note = $2, decided_at = NOW(), decided_by = $4, decided_by_name = $5,
              decision_kind = $6, previous_due_date = $7, new_due_date = $8, decision_attachment_ids = $9::jsonb
       WHERE id = $3 AND status = 'pending' RETURNING id`,
      [rule.status, note || null, review.id, actor.id, actor.name, rule.kind, tomorrow ? review.due_date : null, tomorrow, JSON.stringify(fileIds)]
    );
    if (!claimed.rows.length) return res.status(409).json({ error: 'This review was already decided or withdrawn' });

    let rolledTo = null;
    let todo;
    try {
      todo = await todoAsSeenBy(review.todo_id, [review.submitted_by, review.task_owner_id, actor.id]);
      if (!todo) todo = (await db.query('SELECT * FROM todos WHERE id = $1', [review.todo_id])).rows[0];
      if (decision === 'approve') {
        // The normal completion of the app: Done, sub-tasks, repeats, dependents.
        rolledTo = await finishTodo(todo, actor, { doneBy: review.submitted_by || ownerIdOf(todo), reviewed: true });
        if (!rolledTo) await db.query('UPDATE todos SET approved_by = $1, approved_at = NOW() WHERE id = $2', [actor.id, todo.id]);
        await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'approved', note: note || null });
      } else {
        // Back to the owner as "Rework required": not started, until they pick it up and send it again.
        if (tomorrow) await moveDue(todo, tomorrow, actor.id);
        await db.query('UPDATE todos SET submitted_by = NULL, submitted_at = NULL WHERE id = $1', [todo.id]);
        await setStatus(todo.id, 'todo');
        await evidence.publish(fileIds);
        const withFiles = fileIds.length ? ` (${fileIds.length === 1 ? '1 file' : `${fileIds.length} files`} attached)` : '';
        await logEvent({
          todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'changes_requested', from: 'in_review', to: 'todo',
          note: `${tomorrow ? 'Pushed to tomorrow' : 'Rework requested'}: ${note}${withFiles}`,
        });
      }
    } catch (err) {
      // The task could not be updated: the review is still waiting, and its files are drafts again.
      await db.query(
        `UPDATE task_reviews SET status = 'pending', decision_note = NULL, decided_at = NULL, decided_by = NULL, decided_by_name = NULL,
                decision_kind = NULL, previous_due_date = NULL, new_due_date = NULL, decision_attachment_ids = '[]'::jsonb WHERE id = $1`, [review.id]
      );
      await evidence.publish(fileIds, false).catch(() => {});
      throw err;
    }

    const event = rule.kind || 'approve';
    const notice = reviewEvent(event, {
      todoId: todo.id, reviewId: review.id, task: review.task_title, by: actor.name, role: 'Reviewer', comment: note, day: tomorrow,
      files: fileIds.length,
    });
    const told = [review.submitted_by, todo.assignee_id, ...(event === 'approve' ? [todo.created_by] : [])];
    await notify(told, notice, { exclude: [actor.id] });

    // A manager decided in the chosen reviewer's place: tell the reviewer it no longer waits for them.
    if (review.reviewer_id && review.reviewer_id !== actor.id && !told.includes(review.reviewer_id)) {
      const what = { approve: 'approved', rework: 'asked for rework on', push: 'pushed to tomorrow' }[event];
      await notify([review.reviewer_id], { ...notice, title: 'Review Decided', body: `Review Decided: ${actor.name} ${what} ${review.task_title}, which was sent to you.` }, { exclude: [actor.id] });
    }

    await announce(todo.id);
    res.json({ review: shown(await reviewById(review.id), view), rolled_to: rolledTo });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
