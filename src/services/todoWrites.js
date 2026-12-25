// Write operations on to-dos that the web routes and the MCP server share. Each function holds the logic that used to
// sit inside its Express handler, moved here unchanged. It returns { status, body } where the handler used to answer
// with res.status(status).json(body), so both callers give the same answers. Every function takes its collaborators as
// a last `d` argument (defaults to the real ones) so tests can inject fakes.
const db = require('../db');
const { notify } = require('../utils/notify');
const { sanitizeText } = require('../middleware/sanitize');
const { resolveMentions } = require('../utils/mentions');
const {
  audienceIds, descendantIds, memberIds, getTodoFor, depthOf, heightOf,
} = require('./todoQueries');
const { clearWarnings } = require('./todoGovernance');
const { completionSnapshot } = require('../utils/timeline');
const { todayInAppZone, nextOccurrence } = require('../utils/recurrence');
const { stepGoUrl } = require('../utils/quickAction');
const { isLeader } = require('../utils/org');
const { reviewersFor, MAX_DEPTH, isAssignable } = require('./todoGovernance');
const { followDueChange } = require('./dependencies');
const {
  RECURRENCES, parsePriority, parseDate, parseTime, parseDuration, parseReminder, parseOffsets,
} = require('./todoInput');
const { parseLabels, resolvePlacement } = require('./listWrites');
const {
  logEvent, assignTodo, setStatus, resolveOpenBlockers, releaseDependents,
} = require('./todoTimeline');
const { announce, announceTo } = require('./realtime');
const { completionProblem } = require('./reviewRule');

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
  depthOf, heightOf, isAssignable, resolvePlacement, followDueChange,
  setStatus, isLeader, reopenTodo, submitForReview, finishTodo, requestStepReview, completionProblem,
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
async function finishTodo(existing, actor, { doneBy = actor.id, reviewed = false, overrideReason = null, skipGate = false } = {}) {
  // The last gate: however finishing was asked for, a task that needs review is only finished by its approval.
  const refused = await completionProblem(existing.id, actor.id, { reviewed });
  if (refused) throw Object.assign(new Error(refused.error), { statusCode: refused.status });
  // A step of the road to opening with steps still open before it: warn (409 gate_open) unless a reason came with the tick.
  if (!reviewed && !skipGate) await require('./programme').gateForTodo(existing.id, actor, overrideReason);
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
  // A task that is a step of a programme (the hospital's road to opening) finishes its activity too. Never blocks a tick.
  await require('./programme').onTodoDone(existing.id, actor);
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
  await require('./programme').onTodoReopened(existing.id, actor);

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
async function toggleTodo(actor, existing, d = real, { overrideReason = null } = {}) {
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

  // Ticking never completes a task that needs review, and does not send it for review either (that includes
  // choosing a reviewer: POST /api/reviews).
  if (!existing.is_done && existing.status !== 'in_review') {
    const refused = await d.completionProblem(existing.id, actor.id);
    // Work that goes to the older approval flow below is not completed here, so open steps do not stop it.
    const toApproval = existing.business_id && existing.requires_approval && !existing.permissions.can_edit && !d.isLeader(actor);
    if (refused && (refused.code === 'review_required' || !toApproval)) {
      return { status: refused.status, body: { error: refused.error, code: refused.code } };
    }
  }

  let rolledTo = null;
  if (existing.is_done) {
    await d.reopenTodo(existing, actor);
  } else if (existing.status === 'in_review') {
    if (existing.needs_review && existing.submitted_by && existing.submitted_by !== actor.id) {
      return { status: 403, body: { error: 'Approve or reject it on the Review page. Only the person who submitted it can take it back.', code: 'review_required' } };
    }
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
    rolledTo = await d.finishTodo(existing, actor, { overrideReason });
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

/**
 * PUT /api/todos/:id — edit; list_id / section_id only move it in *my* lists (personal to-dos).
 * `input` is the request body. `existing` is the to-do as getTodoFor() returns it for `actor`.
 */
async function updateTodo(actor, existing, input, d = real) {
  if (!existing.permissions.can_edit) {
    return { status: 403, body: { error: 'Only the person who set this, or someone senior to them, can edit it' } };
  }

  const title = input.title !== undefined ? sanitizeText(input.title, 500) : existing.title;
  if (!title) return { status: 400, body: { error: 'Title cannot be empty' } };
  const notes = input.notes !== undefined ? sanitizeText(input.notes, 5000) : existing.notes;
  const dueDate = input.due_date !== undefined ? parseDate(input.due_date) : existing.due_date;
  const dueTime = input.due_time !== undefined ? parseTime(input.due_time) : existing.due_time;
  const priority = input.priority !== undefined ? parsePriority(input.priority, existing.priority) : existing.priority;
  const recurrence = input.recurrence !== undefined
    ? (RECURRENCES.includes(input.recurrence) ? input.recurrence : null)
    : existing.recurrence;
  const labels = input.labels !== undefined ? parseLabels(input.labels) : existing.labels;
  const deadline = input.deadline_date !== undefined ? parseDate(input.deadline_date) : existing.deadline_date;
  const deadlineTime = !deadline ? null : input.deadline_time !== undefined ? parseTime(input.deadline_time) : (existing.deadline_time || null);
  const startDate = input.start_date !== undefined ? parseDate(input.start_date) : (existing.start_date || null);
  const duration = input.duration_minutes !== undefined ? parseDuration(input.duration_minutes) : existing.duration_minutes;
  const offsets = dueTime
    ? (input.reminder_offsets !== undefined ? parseOffsets(input.reminder_offsets) : existing.reminder_offsets)
    : [];
  const requiresApproval = existing.business_id && !existing.parent_id && input.requires_approval !== undefined
    ? !!input.requires_approval
    : existing.requires_approval;
  let businessSectionId = existing.business_section_id || null;
  if (existing.business_id && input.business_section_id !== undefined) {
    const wanted = parseInt(input.business_section_id, 10) || null;
    if (wanted !== businessSectionId) {
      if (!(existing.permissions.can_edit || existing.permissions.can_assign)) return { status: 403, body: { error: 'You cannot move this one' } };
      if (wanted) {
        const ok = await d.db.query('SELECT 1 FROM todo_sections WHERE id = $1 AND business_id = $2', [wanted, existing.business_id]);
        if (!ok.rows.length) return { status: 404, body: { error: 'Section not found' } };
      }
      businessSectionId = wanted;
    }
  }
  const remind = parseReminder(input, existing);
  const remindChanged = remind.date !== (existing.remind_date || null) || remind.time !== (existing.remind_time || null)
    || remind.repeat !== (existing.remind_repeat || null);
  const scheduleChanged = dueDate !== existing.due_date || dueTime !== existing.due_time;
  const offsetsChanged = JSON.stringify(offsets) !== JSON.stringify(existing.reminder_offsets);

  // Validate placement / nesting / assignment before touching anything.
  const touchesPlacement = !existing.business_id && (input.list_id !== undefined || input.section_id !== undefined);
  let place = null;
  if (touchesPlacement) {
    const listId = input.list_id !== undefined ? (parseInt(input.list_id, 10) || null) : existing.list_id;
    const sectionId = input.section_id !== undefined
      ? (parseInt(input.section_id, 10) || null)
      : (listId === existing.list_id ? existing.section_id : null);
    place = await d.resolvePlacement(actor.id, listId, sectionId);
    if (place.error) return { status: 404, body: { error: place.error } };
  }

  let newParent;
  if (input.parent_id !== undefined) {
    newParent = parseInt(input.parent_id, 10) || null;
    if (newParent) {
      if (newParent === existing.id) return { status: 400, body: { error: 'A to-do cannot be its own sub-task' } };
      const parent = await d.getTodoFor(newParent, actor.id, actor);
      if (!parent) return { status: 404, body: { error: 'To-do not found' } };
      if (!parent.permissions.can_add_subtask) return { status: 403, body: { error: 'You cannot add to that to-do' } };
      if ((parent.business_id || null) !== (existing.business_id || null)) {
        return { status: 400, body: { error: 'A to-do cannot move between personal and business' } };
      }
      if ((await d.descendantIds(existing.id)).includes(parent.id)) {
        return { status: 400, body: { error: 'A to-do cannot go inside its own sub-tasks' } };
      }
      if ((await d.depthOf(parent.id)) + 1 + (await d.heightOf(existing.id)) > MAX_DEPTH) {
        return { status: 400, body: { error: `Sub-tasks can go ${MAX_DEPTH} levels deep` } };
      }
      if (!existing.business_id) place = { listId: parent.list_id, sectionId: parent.section_id };
    }
  }

  let newAssignee = null;
  if (input.assigned_user_id !== undefined && existing.business_id) {
    newAssignee = parseInt(input.assigned_user_id, 10) || null;
    if (newAssignee !== existing.assignee_id) {
      if (!existing.permissions.can_assign) return { status: 403, body: { error: 'You cannot give this to someone else' } };
      // Dropping my own name would turn work I was given into work anyone can tick.
      if (!newAssignee && existing.needs_review && existing.assignee_id === actor.id) {
        return { status: 403, body: { error: 'This task was given to you. Submit it for review, decline it or hand it to someone else.', code: 'review_required' } };
      }
      if (newAssignee && !(await d.isAssignable(newAssignee, existing.business_id))) {
        return { status: 400, body: { error: 'That person is not part of this business' } };
      }
      if (newAssignee && !(await d.isAssignable(newAssignee, existing.business_id, { actorId: actor.id, todoId: existing.id }))) {
        return { status: 403, body: { error: 'That person is in another branch. A manager of this task can give it to them.' } };
      }
    }
  }

  await d.db.query(
    `UPDATE todos SET title = $1, notes = $2, due_date = $3, due_time = $4, priority = $5, recurrence = $6,
       labels = $7, deadline_date = $8, duration_minutes = $9, reminder_offsets = $10, requires_approval = $14,
       reminded_at = CASE WHEN $11::boolean THEN NULL ELSE reminded_at END,
       last_overdue_notification_at = CASE WHEN $11::boolean THEN NULL ELSE last_overdue_notification_at END,
       reminders_sent = CASE WHEN $11::boolean OR $12::boolean THEN '{}'::int[] ELSE reminders_sent END,
       remind_date = $15, remind_time = $16, remind_repeat = $17,
       remind_sent_at = CASE WHEN $18::boolean THEN NULL ELSE remind_sent_at END,
       business_section_id = $19, start_date = $20, deadline_time = $21
     WHERE id = $13`,
    [title, notes || '', dueDate, dueTime, priority, recurrence, labels, deadline, duration, offsets,
      scheduleChanged, offsetsChanged, existing.id, requiresApproval,
      remind.date, remind.time, remind.repeat, remindChanged, businessSectionId, startDate, deadlineTime]
  );
  // The tasks that wait for this one move with it.
  if (dueDate !== existing.due_date) await d.followDueChange(existing, existing.due_date, dueDate, actor.id);
  if (startDate !== (existing.start_date || null)) {
    await d.logEvent({ todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id, kind: 'start_changed', from: existing.start_date || null, to: startDate });
  }
  if (newParent !== undefined) {
    await d.db.query('UPDATE todos SET parent_id = $1 WHERE id = $2', [newParent, existing.id]);
  }

  // Timeline: schedule and priority changes are what a manager asks about ("why was this moved?").
  const when = (d, t) => (d ? `${d}${t ? ` ${t}` : ''}` : null);
  const evt = { todoId: existing.id, userId: actor.id, subjectId: existing.assignee_id };
  if (scheduleChanged) {
    await d.logEvent({ ...evt, kind: 'due_changed', from: when(existing.due_date, existing.due_time), to: when(dueDate, dueTime) });
  }
  if (deadline !== existing.deadline_date) {
    await d.logEvent({ ...evt, kind: 'deadline_changed', from: existing.deadline_date, to: deadline });
  }
  if (priority !== existing.priority) {
    // A manager says why (workflow, migration 104): the reason is kept on the activity entry and shown with it.
    const why = typeof input.priority_reason === 'string' ? input.priority_reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    await d.logEvent({ ...evt, kind: 'priority_changed', from: `P${existing.priority}`, to: `P${priority}`, ...(why ? { note: why } : {}) });
  }
  if (title !== existing.title || (notes || '') !== (existing.notes || '')) {
    await d.logEvent({ ...evt, kind: 'edited', note: title !== existing.title ? 'Title changed' : 'Description changed' });
  }

  if (place) {
    await d.db.query(
      'UPDATE todo_members SET list_id = $1, section_id = $2 WHERE todo_id = $3 AND user_id = $4',
      [place.listId, place.sectionId, existing.id, actor.id]
    );
    // Sub-tasks, however deep, stay with their parent in my lists.
    await d.db.query(
      'UPDATE todo_members SET list_id = $1, section_id = $2 WHERE user_id = $3 AND todo_id = ANY($4::int[])',
      [place.listId, place.sectionId, actor.id, await d.descendantIds(existing.id)]
    );
  }

  if (existing.business_id && input.assigned_user_id !== undefined && newAssignee !== existing.assignee_id) {
    if (newAssignee) await d.assignTodo({ id: existing.id, title }, newAssignee, actor);
    else {
      await d.db.query('UPDATE todos SET assignee_id = NULL, assigned_at = NULL, started_at = NULL WHERE id = $1', [existing.id]);
      await d.logEvent({ ...evt, kind: 'assigned', from: existing.assignee_name, to: null, note: 'Open to the business' });
    }
  }

  await d.addMentionedMembers({ id: existing.id, title }, `${title} ${notes || ''}`, input.mention_ids, actor);

  await d.announce(existing.id);
  return { status: 200, body: { todo: await d.getTodoFor(existing.id, actor.id, actor) } };
}

/**
 * Move personal to-dos into one of MY lists, all or none. Only where they sit in my lists changes
 * (todo_members.list_id / section_id of my own row, and of its sub-tasks, which stay with their parent as in
 * updateTodo): no title, status, date, assignee, comment or sub-task is touched. A section belongs to its list, so
 * a to-do that changes list leaves its section; one already in that list stays where it is.
 * Every to-do is checked first with the web app's own rule for editing it; when any fails, nothing is written.
 * Returns { status, body: { moved, list_id, results } }; results has one entry per id, in order:
 * { todo_id, status: 'moved' | 'unchanged' | 'not_moved' | 'failed', from_list_id?, error? }.
 */
async function moveTodosToList(actor, todoIds, listId, d = real) {
  const place = await d.resolvePlacement(actor.id, listId, null);
  if (!listId || place.error) return { status: 404, body: { error: 'List not found' } };

  const results = [];
  const plan = [];
  let denied = false;
  const seen = new Set();
  for (const id of todoIds) {
    const r = { todo_id: id };
    results.push(r);
    const fail = (error) => { r.status = 'failed'; r.error = error; };
    if (seen.has(id)) { fail('Listed more than once'); continue; }
    seen.add(id);
    const todo = await d.getTodoFor(id, actor.id, actor);
    if (!todo) { fail('To-do not found'); continue; }
    if (todo.business_id) { fail('A business task stays in its business; only personal to-dos go into your lists'); continue; }
    if (todo.parent_id) { fail('This is a sub-task: it stays with its parent. Move the parent instead'); continue; }
    if (!todo.permissions.can_edit) { denied = true; fail('Only the person who set this, or someone senior to them, can edit it'); continue; }
    const mine = (await d.db.query('SELECT list_id, section_id FROM todo_members WHERE todo_id = $1 AND user_id = $2', [id, actor.id])).rows[0];
    if (!mine) { fail('This to-do is not on your lists'); continue; }
    r.from_list_id = mine.list_id ?? null;
    r.to_list_id = listId;
    if (mine.list_id === listId) { r.status = 'unchanged'; continue; }
    r.status = 'moved';
    plan.push({ id, from: { list_id: mine.list_id ?? null, section_id: mine.section_id ?? null } });
  }

  if (results.some((r) => r.status === 'failed')) {
    for (const r of results) if (r.status !== 'failed') r.status = 'not_moved';
    return { status: denied ? 403 : 400, body: { moved: false, list_id: listId, results } };
  }

  for (const p of plan) {
    await d.db.query('UPDATE todo_members SET list_id = $1, section_id = NULL WHERE todo_id = $2 AND user_id = $3', [listId, p.id, actor.id]);
    const below = await d.descendantIds(p.id);
    if (below.length) {
      await d.db.query('UPDATE todo_members SET list_id = $1, section_id = NULL WHERE user_id = $2 AND todo_id = ANY($3::int[])', [listId, actor.id, below]);
    }
  }
  if (plan.length) d.announceTo([actor.id], 0, 'updated');
  return { status: 200, body: { moved: true, list_id: listId, results, changed: plan } };
}

/** POST /api/todos/reorder — { ids }: my own order for these to-dos (at most 500). */
async function reorderTodos(actor, input, d = real) {
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(Number).filter(Boolean))].slice(0, 500);
  if (!ids.length) return { status: 200, body: { reordered: 0 } };
  await d.db.query(
    `UPDATE todo_members tm SET sort_order = o.ord::int
     FROM unnest($2::int[]) WITH ORDINALITY AS o(id, ord)
     WHERE tm.todo_id = o.id AND tm.user_id = $1`,
    [actor.id, ids]
  );
  return { status: 200, body: { reordered: ids.length } };
}

/**
 * DELETE /api/collab/attachments/:id — the uploader, the to-do's creator, or whoever may edit it.
 */
async function deleteAttachment(actor, attachmentId, d = real) {
  const found = await d.db.query('SELECT id, todo_id, user_id, review_id, draft FROM todo_attachments WHERE id = $1', [attachmentId]);
  const row = found.rows[0];
  const todo = row ? await d.getTodoFor(row.todo_id, actor.id, actor) : null;
  if (!row || !todo) return { status: 404, body: { error: 'File not found' } };
  if (row.user_id !== actor.id && todo.created_by !== actor.id && !todo.permissions.can_edit) {
    return { status: 403, body: { error: 'You can only remove your own files' } };
  }
  // A reviewer's evidence for a decision that was sent stays with that round of review.
  if (row.review_id && !row.draft) return { status: 409, body: { error: 'This file explains a review decision, so it stays in the review history' } };
  // What was sent for review stays, so every earlier submission can still be seen as it was.
  const sent = await d.db.query('SELECT 1 FROM task_reviews WHERE todo_id = $1 AND attachment_ids @> to_jsonb($2::int) LIMIT 1', [row.todo_id, row.id]);
  if (sent.rows.length) return { status: 409, body: { error: 'This file was sent for review, so it stays in the review history' } };
  await d.db.query('DELETE FROM todo_attachments WHERE id = $1', [row.id]);
  await d.announce(row.todo_id, 'commented');
  return { status: 200, body: { deleted: true } };
}

const ATTACHMENT_COLUMNS = 'id, todo_id, comment_id, user_id, url, filename, mime, size_bytes AS size, created_at';

/**
 * A file that already lives at a web address, attached to a to-do. Same rule as uploading: whoever can see the
 * to-do may attach. Only https addresses (no credentials, at most 2000 characters) are accepted, and the app
 * never fetches them.
 */
async function addAttachmentByUrl(actor, todo, input, d = real) {
  let url;
  try { url = new URL(String(input.url || '').trim()); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.href.length > 2000) {
    return { status: 400, body: { error: 'Give a full https:// address for the file' } };
  }
  const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  const filename = sanitizeText(input.filename, 255) || sanitizeText(last, 255) || 'file';
  const mime = sanitizeText(input.mime, 120) || null;
  const row = await d.db.query(
    `INSERT INTO todo_attachments (todo_id, user_id, url, filename, mime, size_bytes, draft)
     VALUES ($1, $2, $3, $4, $5, NULL, FALSE) RETURNING ${ATTACHMENT_COLUMNS}`,
    [todo.id, actor.id, url.href, filename, mime]
  );
  await d.announce(todo.id);
  return { status: 201, body: { attachment: row.rows[0] } };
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
      'UPDATE todo_attachments SET comment_id = $1, draft = FALSE WHERE id = ANY($2::int[]) AND todo_id = $3 AND user_id = $4 AND comment_id IS NULL AND review_id IS NULL',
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
  moveTodosToList, deleteTodo, addComment, deleteComment, toggleTodo, updateTodo, reorderTodos, deleteAttachment, addAttachmentByUrl, ensureMember, addMentionedMembers, COMMENT_SELECT,
  finishTodo, reopenTodo, submitForReview, requestStepReview,
};
