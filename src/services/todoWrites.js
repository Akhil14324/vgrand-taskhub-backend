// Write operations on to-dos that the web routes and the MCP server share. Each function holds the logic that used to
// sit inside its Express handler, moved here unchanged. It returns { status, body } where the handler used to answer
// with res.status(status).json(body), so both callers give the same answers. Every function takes its collaborators as
// a last `d` argument (defaults to the real ones) so tests can inject fakes.
const db = require('../db');
const { notify } = require('../utils/notify');
const { sanitizeText } = require('../middleware/sanitize');
const { resolveMentions } = require('../utils/mentions');
const { audienceIds, descendantIds, memberIds, getTodoFor } = require('./todoQueries');
const { clearWarnings } = require('./todoGovernance');
const { completionSnapshot } = require('../utils/timeline');
const { todayInAppZone, nextOccurrence } = require('../utils/recurrence');
const { stepGoUrl } = require('../utils/quickAction');
const { isLeader } = require('../utils/org');
const { reviewersFor } = require('./todoGovernance');
const {
  logEvent, assignTodo, setStatus, resolveOpenBlockers, releaseDependents,
} = require('./todoTimeline');
const { announce, announceTo } = require('./realtime');

/** Put someone on a to-do (and optionally everything below it) without touching their list placement. */
async function ensureMember(todoId, userId, addedBy, { withDescendants = false } = {}) {
  const ids = [todoId, ...(withDescendants ? await descendantIds(todoId) : [])];
  await db.query(
    `INSERT INTO todo_members (todo_id, user_id, list_id, added_by)
     SELECT d, $2::int, NULL::int, $3::int FROM unnest($1::int[]) AS d ON CONFLICT DO NOTHING`,
    [ids, userId, addedBy]
  );
}

/** Add @mentioned people to a to-do (and everything below it) and tell them about it. Returns added user ids. */
async function addMentionedMembers(todo, text, explicitIds, actor, { quietFor = null } = {}) {
  const mentioned = await resolveMentions(text, explicitIds);
  const existing = new Set(await memberIds(todo.id));
  const added = mentioned.filter((m) => !existing.has(m.id) && m.id !== actor.id);
  const subject = (await db.query('SELECT assignee_id FROM todos WHERE id = $1', [todo.id])).rows[0]?.assignee_id;
  for (const m of added) {
    await ensureMember(todo.id, m.id, actor.id, { withDescendants: true });
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: subject, kind: 'shared', to: m.name, meta: { user_id: m.id } });
  }
  if (added.length) {
    await notify(added.map((m) => m.id).filter((id) => id !== quietFor), {
      type: 'todo_shared',
      title: `${actor.name} added a to-do for you`,
      body: todo.title,
      data: { todoId: todo.id },
    });
  }
  return added.map((m) => m.id);
}

const real = {
  db, notify, audienceIds, descendantIds, clearWarnings, logEvent, assignTodo, announceTo, announce,
  memberIds, getTodoFor, resolveMentions, addMentionedMembers, ensureMember,
  setStatus, isLeader, reopenTodo, submitForReview, finishTodo, requestStepReview,
};

/**
 * DELETE /api/todos/:id — personal: the creator deletes for everyone, others just leave it.
 * Business: whoever set it or is senior to them deletes; everyone else asks (see request-delete).
 * `existing` is the to-do as getTodoFor() returns it for `actor`.
 */
async function deleteTodo(actor, existing, d = real) {
  const audience = await d.audienceIds(existing.id);
  const evtMeta = {
    title: existing.title, status: existing.status, was_done: existing.is_done,
    created_at: existing.created_at, due_date: existing.due_date, business_id: existing.business_id,
  };

  if (existing.business_id) {
    if (!existing.permissions.can_delete) {
      return {
        status: 403,
        body: {
          error: 'Only the person who set this, or someone senior, can delete it. You can ask for it to be deleted instead.',
          can_request: existing.permissions.can_request_delete,
        },
      };
    }
    // The log outlives the to-do: deleting does not erase the record of it.
    await d.logEvent({ todoId: null, userId: actor.id, subjectId: existing.assignee_id, kind: 'deleted', meta: evtMeta });
    await d.clearWarnings(existing.id);
    await d.db.query('DELETE FROM todos WHERE id = $1', [existing.id]);
    await d.notify([existing.assignee_id, existing.created_by], {
      type: 'task_deleted',
      title: `${actor.name} deleted a task`,
      body: existing.title,
      data: {},
    }, { exclude: [actor.id] });
    d.announceTo(audience, existing.id, 'deleted');
    return { status: 200, body: { deleted: true } };
  }

  if (existing.created_by === actor.id) {
    await d.logEvent({ todoId: null, userId: actor.id, subjectId: existing.assignee_id, kind: 'deleted', meta: evtMeta });
    await d.db.query('DELETE FROM todos WHERE id = $1', [existing.id]);
    d.announceTo(audience, existing.id, 'deleted');
    return { status: 200, body: { deleted: true } };
  }
  await d.logEvent({
    todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id, kind: 'left',
    meta: { title: existing.title },
  });
  await d.db.query(
    'DELETE FROM todo_members WHERE user_id = $2 AND todo_id = ANY($1::int[])',
    [[existing.id, ...(await d.descendantIds(existing.id))], actor.id]
  );
  // Someone who walks away from a to-do cannot stay accountable for it: it goes back to its creator.
  if (existing.assignee_id === actor.id) {
    await d.assignTodo({ id: existing.id, title: existing.title }, existing.created_by, actor);
  }
  d.announceTo(audience, existing.id);
  return { status: 200, body: { left: true } };
}

/**
 * Mark a to-do finished (or, when it repeats, roll it to its next date and start every clock again).
 * Everything below it is finished too. Returns the next due date for a repeating to-do, else null.
 */
async function finishTodo(existing, actor, { doneBy = actor.id } = {}) {
  const evt = { todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id };
  const below = await descendantIds(existing.id);
  const snapshot = completionSnapshot(existing);

  if (existing.recurrence) {
    const rolledTo = nextOccurrence(existing.due_date || todayInAppZone(), existing.recurrence, todayInAppZone());
    await db.query(
      `UPDATE todos SET due_date = $1, reminded_at = NULL, reminders_sent = '{}', done_at = NOW(), done_by = $2,
         submitted_by = NULL, submitted_at = NULL, approved_by = NULL, approved_at = NULL
       WHERE id = $3`,
      [rolledTo, doneBy, existing.id]
    );
    await resolveOpenBlockers(existing.id, actor.id, 'Completed');
    // A new round starts: sub-tasks are unticked again and every clock restarts.
    await db.query(
      `UPDATE todos SET status = 'todo', status_since = NOW(), status_seconds = '{}'::jsonb, started_at = NULL, assigned_at = NOW()
       WHERE id = $1`,
      [existing.id]
    );
    await db.query(
      `UPDATE todos SET is_done = FALSE, done_at = NULL, done_by = NULL, status = 'todo', status_since = NOW(),
              status_seconds = '{}'::jsonb, started_at = NULL
       WHERE id = ANY($1::int[])`,
      [below]
    );
    await logEvent({ ...evt, kind: 'completed', meta: { ...snapshot, recurring: true, next_due: rolledTo } });
    return rolledTo;
  }

  await db.query('UPDATE todos SET is_done = TRUE, done_at = NOW(), done_by = $1 WHERE id = $2', [doneBy, existing.id]);
  await setStatus(existing.id, 'done');
  await resolveOpenBlockers(existing.id, actor.id, 'Completed');
  await db.query(
    `UPDATE todos SET is_done = TRUE, done_at = NOW(), done_by = $1, status = 'done', status_since = NOW()
     WHERE id = ANY($2::int[]) AND is_done = FALSE`,
    [doneBy, below]
  );
  await clearWarnings(existing.id);
  await logEvent({ ...evt, kind: 'completed', meta: snapshot });
  await releaseDependents(existing.id, actor);
  return null;
}

/**
 * A finished step (a direct sub-task of a top-level to-do) waits for the person who set the work to decide:
 * go on, redo, stop, hand over or raise a roadblock (POST /:id/step-review in todoTimeline.js).
 */
async function requestStepReview(step, actor) {
  if (!step.parent_id) return;
  const parent = (await db.query('SELECT id, title, parent_id, created_by FROM todos WHERE id = $1', [step.parent_id])).rows[0];
  if (!parent || parent.parent_id) return;
  await db.query("UPDATE todos SET step_state = 'awaiting_review', step_since = NOW(), step_chased_at = NULL WHERE id = $1", [step.id]);
  await logEvent({ todoId: step.id, userId: actor.id, subjectId: step.assignee_id, kind: 'step_done', note: 'Waiting for a decision' });
  if (parent.created_by && parent.created_by !== actor.id) {
    await notify([parent.created_by], {
      type: 'step_review',
      title: `${actor.name} finished a step`,
      body: `${step.title} (${parent.title}): go on, redo or stop?`,
      data: { todoId: parent.id, stepId: step.id, quickUrl: stepGoUrl(step.id, parent.created_by) },
    });
  }
}

/** Reopen a finished to-do; a finished parent (at any level above) is reopened with it. */
async function reopenTodo(existing, actor) {
  const target = existing.started_at ? 'in_progress' : 'todo';
  await db.query(
    `UPDATE todos SET is_done = FALSE, done_at = NULL, done_by = NULL, approved_by = NULL, approved_at = NULL,
            submitted_by = NULL, submitted_at = NULL, step_state = NULL WHERE id = $1`,
    [existing.id]
  );
  await setStatus(existing.id, target);
  await logEvent({ todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id, kind: 'reopened', to: target });

  let parentId = existing.parent_id;
  while (parentId) {
    const parent = (await db.query(
      'SELECT id, parent_id, assignee_id, started_at, is_done FROM todos WHERE id = $1', [parentId]
    )).rows[0];
    if (!parent || !parent.is_done) break;
    await db.query(
      'UPDATE todos SET is_done = FALSE, done_at = NULL, done_by = NULL, approved_by = NULL, approved_at = NULL WHERE id = $1',
      [parent.id]
    );
    const parentTarget = parent.started_at ? 'in_progress' : 'todo';
    await setStatus(parent.id, parentTarget);
    await logEvent({
      todoId: parent.id, userId: actor.id, subjectId: parent.assignee_id, kind: 'reopened', to: parentTarget,
      note: 'A sub-task was reopened',
    });
    parentId = parent.parent_id;
  }
}

/** Hand finished work to a reviewer instead of closing it. */
async function submitForReview(existing, actor) {
  await db.query(
    `UPDATE todos SET submitted_by = $1, submitted_at = NOW(), approved_by = NULL, approved_at = NULL WHERE id = $2`,
    [actor.id, existing.id]
  );
  await resolveOpenBlockers(existing.id, actor.id, 'Sent for review');
  const moved = await setStatus(existing.id, 'in_review');
  await logEvent({
    todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id, kind: 'submitted',
    from: moved.from, to: 'in_review',
  });
  await notify(await reviewersFor(existing, actor), {
    type: 'approval_request',
    title: `${actor.name} finished a task and needs your review`,
    body: existing.title,
    data: { todoId: existing.id },
  }, { exclude: [actor.id] });
}

/**
 * POST /api/todos/:id/toggle — tick / untick. Recurring to-dos roll forward; business work that needs
 * review goes "in review" instead of closing. Ticking a parent ticks everything below it; reopening a
 * sub-task reopens its finished parents. `existing` is the to-do as getTodoFor() returns it for `actor`.
 */
async function toggleTodo(actor, existing, d = real) {
  if (!existing.permissions.can_change_status) {
    return { status: 403, body: { error: 'You cannot update this one' } };
  }
  if (existing.review_state !== 'accepted') {
    return { status: 400, body: { error: 'This is still waiting for review' } };
  }
  // Required board columns (F-MORE-04): an item is not finished while one of them is still empty.
  if (!existing.is_done && existing.status !== 'in_review' && existing.board_id) {
    const empty = (await d.db.query(
      `SELECT c.title FROM board_columns c
       WHERE c.board_id = $1 AND c.archived_at IS NULL AND c.system_key IS NULL AND (c.settings->>'required')::boolean
         AND NOT EXISTS (SELECT 1 FROM item_values v WHERE v.column_id = c.id AND v.todo_id = $2)
       ORDER BY c.sort_order`,
      [existing.board_id, existing.id]
    )).rows.map((r) => r.title);
    if (empty.length) return { status: 400, body: { error: `Fill ${empty.join(', ')} before marking it done` } };
  }

  let rolledTo = null;
  if (existing.is_done) {
    await d.reopenTodo(existing, actor);
  } else if (existing.status === 'in_review') {
    // Pull finished work back out of review (the person who sent it, or the reviewer).
    if (existing.submitted_by !== actor.id && !existing.permissions.can_approve) {
      return { status: 403, body: { error: 'Only the person who sent it, or a reviewer, can take it back' } };
    }
    const target = existing.started_at ? 'in_progress' : 'todo';
    await d.db.query('UPDATE todos SET submitted_by = NULL, submitted_at = NULL WHERE id = $1', [existing.id]);
    await d.setStatus(existing.id, target);
    await d.logEvent({
      todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id, kind: 'reopened', to: target,
      note: 'Taken back from review',
    });
  } else if (existing.business_id && existing.requires_approval && !existing.permissions.can_edit && !d.isLeader(actor)) {
    await d.submitForReview(existing, actor);
  } else {
    rolledTo = await d.finishTodo(existing, actor);
    if (existing.business_id) await d.ensureMember(existing.id, actor.id, actor.id);
    if (!rolledTo) await d.requestStepReview(existing, actor);
  }

  const finished = !existing.is_done && existing.status !== 'in_review';
  if (finished && !(existing.business_id && existing.requires_approval && !existing.permissions.can_edit)) {
    const people = [...new Set([...(await d.memberIds(existing.id)), existing.created_by, existing.assignee_id].filter(Boolean))];
    if (existing.business_id) {
      await d.notify(people, {
        type: 'task_completed',
        title: `${actor.name} completed a task`,
        body: existing.title,
        data: { todoId: existing.id },
      }, { exclude: [actor.id] });
    } else if (people.length > 1) {
      await d.notify(people, {
        type: 'todo_done',
        title: `${actor.name} ticked off a shared to-do`,
        body: existing.title,
        data: { todoId: existing.id },
      }, { exclude: [actor.id] });
    }
  }

  await d.announce(existing.id);
  return { status: 200, body: { todo: await d.getTodoFor(existing.id, actor.id, actor), rolled_to: rolledTo } };
}

const COMMENT_SELECT = `
  SELECT c.id, c.todo_id, c.user_id, c.body, c.kind, c.parent_id, c.created_at,
         u.name AS user_name, u.username AS user_username, u.profile_picture AS user_picture,
         COALESCE((SELECT json_agg(json_build_object('kind', r.kind, 'count', r.n, 'mine', r.mine) ORDER BY r.first)
                   FROM (SELECT kind, COUNT(*)::int AS n, BOOL_OR(user_id = $2) AS mine, MIN(created_at) AS first
                         FROM todo_comment_reactions WHERE comment_id = c.id GROUP BY kind) r), '[]'::json) AS reactions,
         COALESCE((SELECT json_agg(json_build_object('id', a.id, 'url', a.url, 'filename', a.filename, 'mime', a.mime, 'size', a.size_bytes) ORDER BY a.id)
                   FROM todo_attachments a WHERE a.comment_id = c.id), '[]'::json) AS attachments
  FROM todo_comments c LEFT JOIN users u ON u.id = c.user_id`;

/**
 * POST /api/todos/:id/comments — input is { body, mention_ids?, parent_id?, attachment_ids? }
 * A reply names the comment it answers; replying to a reply joins the same thread.
 */
async function addComment(actor, existing, input, d = real) {
  const body = sanitizeText(input.body, 3000) || '';
  const attachmentIds = (Array.isArray(input.attachment_ids) ? input.attachment_ids : []).map(Number).filter(Number.isInteger).slice(0, 10);
  if (!body && !attachmentIds.length) return { status: 400, body: { error: 'Write a comment first' } };

  let parent = null;
  if (input.parent_id) {
    const p = await d.db.query('SELECT id, user_id, parent_id FROM todo_comments WHERE id = $1 AND todo_id = $2', [Number(input.parent_id), existing.id]);
    if (!p.rows.length) return { status: 400, body: { error: 'The comment you are replying to is gone' } };
    parent = { id: p.rows[0].parent_id || p.rows[0].id, author: p.rows[0].user_id };
  }

  const inserted = await d.db.query(
    'INSERT INTO todo_comments (todo_id, user_id, body, parent_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [existing.id, actor.id, body, parent?.id || null]
  );
  if (attachmentIds.length) {
    await d.db.query(
      'UPDATE todo_attachments SET comment_id = $1, draft = FALSE WHERE id = ANY($2::int[]) AND todo_id = $3 AND user_id = $4 AND comment_id IS NULL',
      [inserted.rows[0].id, attachmentIds, existing.id, actor.id]
    );
  }
  const mentioned = await d.addMentionedMembers({ id: existing.id, title: existing.title }, body, input.mention_ids, actor);
  // Everyone named with @ hears about it, even if they were already on the to-do.
  const named = (await d.resolveMentions(body, input.mention_ids)).map((m) => m.id).filter((id) => id !== actor.id);
  const stillToTell = named.filter((id) => !mentioned.includes(id));
  if (stillToTell.length) {
    await d.notify(stillToTell, {
      type: 'todo_mention',
      title: `${actor.name} mentioned you`,
      body: `${existing.title}: ${body.slice(0, 120)}`,
      data: { todoId: existing.id },
    });
  }
  // The person being replied to is told too, unless a mention already did.
  const replyTo = parent && parent.author && parent.author !== actor.id && !named.includes(parent.author) ? parent.author : null;
  if (replyTo) {
    await d.notify([replyTo], {
      type: 'todo_reply',
      title: `${actor.name} replied to you`,
      body: `${existing.title}: ${body.slice(0, 120)}`,
      data: { todoId: existing.id },
    });
  }

  const members = await d.memberIds(existing.id);
  // People who asked a question (e.g. a manager monitoring) hear about the answer too.
  const askers = (await d.db.query(
    `SELECT DISTINCT user_id FROM todo_comments WHERE todo_id = $1 AND kind = 'question' AND user_id IS NOT NULL`,
    [existing.id]
  )).rows.map((r) => r.user_id);
  await d.notify([...members, ...askers, existing.created_by, existing.assignee_id].filter(Boolean), {
    type: 'todo_comment',
    title: `${actor.name} commented`,
    body: `${existing.title}: ${body.slice(0, 120)}`,
    data: { todoId: existing.id },
  }, { exclude: [actor.id, ...mentioned, ...named, ...(replyTo ? [replyTo] : [])] });
  await d.announce(existing.id, 'commented');

  const comment = await d.db.query(`${COMMENT_SELECT} WHERE c.id = $1`, [inserted.rows[0].id, actor.id]);
  return { status: 201, body: { comment: comment.rows[0] } };
}

/** DELETE /api/todos/comments/:commentId — the author, whoever may edit the to-do, or its creator */
async function deleteComment(actor, commentId, d = real) {
  const found = await d.db.query('SELECT id, user_id, todo_id FROM todo_comments WHERE id = $1', [commentId]);
  const row = found.rows[0];
  const todo = row ? await d.getTodoFor(row.todo_id, actor.id, actor) : null;
  if (!row || !todo) return { status: 404, body: { error: 'Comment not found' } };
  if (row.user_id !== actor.id && todo.created_by !== actor.id && !todo.permissions.can_edit) {
    return { status: 403, body: { error: 'You can only delete your own comments' } };
  }
  await d.db.query('DELETE FROM todo_comments WHERE id = $1', [row.id]);
  await d.announce(row.todo_id, 'commented');
  return { status: 200, body: { deleted: true } };
}

module.exports = {
  deleteTodo, addComment, deleteComment, toggleTodo, ensureMember, addMentionedMembers, COMMENT_SELECT,
  finishTodo, reopenTodo, submitForReview, requestStepReview,
};
