// Write operations on to-dos that the web routes and the MCP server share. Each function holds the logic that used to
// sit inside its Express handler, moved here unchanged. It returns { status, body } where the handler used to answer
// with res.status(status).json(body), so both callers give the same answers. Every function takes its collaborators as
// a last `d` argument (defaults to the real ones) so tests can inject fakes.
const db = require('../db');
const { notify } = require('../utils/notify');
const { audienceIds, descendantIds } = require('./todoQueries');
const { clearWarnings } = require('./todoGovernance');
const { logEvent, assignTodo } = require('./todoTimeline');
const { announceTo } = require('./realtime');

const real = { db, notify, audienceIds, descendantIds, clearWarnings, logEvent, assignTodo, announceTo };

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

module.exports = { deleteTodo };
