const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { emitToUsers, notify } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { getTodoFor, audienceIds } = require('../services/todoQueries');
const { logEvent } = require('../services/todoTimeline');
const { mayUpdate } = require('../utils/taskAccess');
const { cleanDecision, cleanChoice } = require('../utils/taskQuotes');

/**
 * Decisions on a work category or task (migration 112), under /api/todos/:id/decisions: a question with options, the
 * answer and the reason. Same permission rules as PUT /api/todos/:id/workflow.
 *   GET  /:id/decisions                       the open and decided questions
 *   POST /:id/decisions                       { question, options[] }
 *   PUT  /:id/decisions/:did/decide           { chosen, reason }
 *   PUT  /:id/decisions/:did/reopen           { reason? }
 * Each change writes an activity entry and tells the task's owner.
 */
const router = express.Router();

const COLUMNS = `d.id, d.todo_id, d.question, d.options, d.chosen, d.reason, d.decided_by, db.name AS decided_by_name, d.decided_at,
  d.status, d.created_by, cb.name AS created_by_name, d.created_at`;

async function load(req, res, { write = false } = {}) {
  const actor = await loadActor(req.user.id);
  const todo = await getTodoFor(req.params.id, actor.id, actor);
  if (!todo) { res.status(404).json({ error: 'Task not found' }); return {}; }
  if (write && !mayUpdate(todo, actor)) { res.status(403).json({ error: 'Only people on this task can change its decisions' }); return {}; }
  return { actor, todo };
}

async function decisionsOf(todoIds, { id = null } = {}) {
  return (await db.query(
    `SELECT ${COLUMNS} FROM task_decisions d LEFT JOIN users db ON db.id = d.decided_by LEFT JOIN users cb ON cb.id = d.created_by
      WHERE d.todo_id = ANY($1::int[]) AND ($2::int IS NULL OR d.id = $2)
      ORDER BY (d.status = 'decided'), d.created_at DESC, d.id DESC`, [todoIds, id]
  )).rows;
}

const find = async (todo, did) => (await decisionsOf([todo.id], { id: parseInt(did, 10) || -1 }))[0] || null;

async function after(actor, todo, kind, to, note, tell) {
  await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind, to, note });
  const ids = [todo.assignee_id].filter((x) => x && x !== actor.id);
  if (ids.length) await notify(ids, { type: 'todo_adjusted', title: tell, body: `${actor.name}: ${note}`, data: { todoId: todo.id, screen: 'Departments', businessId: todo.business_id || null } });
  emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'decisions' });
}

router.get('/:id(\\d+)/decisions', authenticate, async (req, res, next) => {
  try {
    const { todo } = await load(req, res);
    if (!todo) return;
    res.json({ decisions: await decisionsOf([todo.id]) });
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/decisions', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const out = cleanDecision(req.body);
    if (out.error) return res.status(400).json({ error: out.error });
    const row = (await db.query(
      `INSERT INTO task_decisions (todo_id, question, options, created_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
      [todo.id, out.value.question, JSON.stringify(out.value.options), actor.id]
    )).rows[0];
    await after(actor, todo, 'decision_added', 'Open', `Decision needed: ${out.value.question}`, 'A decision is needed');
    res.status(201).json({ decision: await find(todo, row.id) });
  } catch (err) { next(err); }
});

router.put('/:id(\\d+)/decisions/:did(\\d+)/decide', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const d = await find(todo, req.params.did);
    if (!d) return res.status(404).json({ error: 'Decision not found' });
    const out = cleanChoice(req.body, d);
    if (out.error) return res.status(400).json({ error: out.error });
    await db.query(`UPDATE task_decisions SET chosen = $2, reason = $3, decided_by = $4, decided_at = NOW(), status = 'decided' WHERE id = $1`, [d.id, out.value.chosen, out.value.reason, actor.id]);
    await after(actor, todo, 'decision_decided', out.value.chosen, `Decided "${d.question}": ${out.value.chosen}. ${out.value.reason}`, 'A decision was made');
    res.json({ decision: await find(todo, d.id) });
  } catch (err) { next(err); }
});

router.put('/:id(\\d+)/decisions/:did(\\d+)/reopen', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const d = await find(todo, req.params.did);
    if (!d) return res.status(404).json({ error: 'Decision not found' });
    if (d.status !== 'decided') return res.status(400).json({ error: 'This question is still open' });
    const why = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    await db.query(`UPDATE task_decisions SET status = 'reopened', reason = COALESCE(NULLIF($2, ''), reason) WHERE id = $1`, [d.id, why]);
    await after(actor, todo, 'decision_reopened', 'Reopened', `Reopened "${d.question}"${why ? `: ${why}` : ''} (it was: ${d.chosen})`, 'A decision was reopened');
    res.json({ decision: await find(todo, d.id) });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.decisionsOf = decisionsOf;
