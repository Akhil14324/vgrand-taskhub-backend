const { readTodoAction } = require('../utils/quickAction');

// The "Done" and "Snooze" buttons on a reminder or deadline notification. The signed link is the key (one to-do, one
// person, one day); everything else is decided by the same rules as in the app: "Done" goes through toggleTodo, so a
// to-do that needs a review, has an open step or lacks a required column is refused exactly as it is in the app.
// Each function returns { status, body } and never throws for a bad link.

const SNOOZE_MINUTES = 10;

function realDeps() {
  const db = require('../db');
  const { loadActor } = require('../utils/org');
  const { getTodoFor } = require('./todoQueries');
  const { toggleTodo } = require('./todoWrites');
  return { db, loadActor, getTodoFor, toggleTodo };
}

async function openTodo(token, kind, d) {
  let link;
  try {
    link = readTodoAction(String(token || ''), kind);
  } catch {
    return { problem: { status: 400, body: { ok: false, error: 'This link has expired' } } };
  }
  const actor = await d.loadActor(link.userId);
  const todo = actor ? await d.getTodoFor(link.todoId, actor.id, actor) : null;
  if (!todo) return { problem: { status: 404, body: { ok: false, error: 'Not found' } } };
  return { actor, todo };
}

async function quickDone(token, d = realDeps()) {
  const found = await openTodo(token, 'todo-done', d);
  if (found.problem) return found.problem;
  const { actor, todo } = found;
  // Already finished: nothing to do, and never untick it (toggleTodo would).
  if (todo.is_done) return { status: 200, body: { ok: true, already: true, title: todo.title } };
  const out = await d.toggleTodo(actor, todo);
  if (out.status >= 400) {
    return { status: out.status, body: { ok: false, error: out.body?.error || 'Could not finish it', code: out.body?.code || null, title: todo.title } };
  }
  return { status: 200, body: { ok: true, title: todo.title } };
}

async function quickSnooze(token, d = realDeps(), now = Date.now()) {
  const found = await openTodo(token, 'todo-snooze', d);
  if (found.problem) return found.problem;
  const { actor, todo } = found;
  if (todo.is_done) return { status: 200, body: { ok: true, already: true, title: todo.title } };
  const fireAt = new Date(now + SNOOZE_MINUTES * 60 * 1000);
  // One waiting snooze per person and to-do: snoozing again moves it.
  await d.db.query('DELETE FROM reminder_snoozes WHERE todo_id = $1 AND user_id = $2 AND sent_at IS NULL', [todo.id, actor.id]);
  await d.db.query('INSERT INTO reminder_snoozes (todo_id, user_id, fire_at) VALUES ($1, $2, $3)', [todo.id, actor.id, fireAt]);
  return { status: 200, body: { ok: true, minutes: SNOOZE_MINUTES, title: todo.title } };
}

module.exports = { quickDone, quickSnooze, SNOOZE_MINUTES };
