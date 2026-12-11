const jwt = require('jsonwebtoken');

// A short-lived link inside a notification that lets someone approve a step with one tap, without opening
// the app. It only ever carries "go ahead" for one step and one person; anything else (redo, stop, ...)
// needs a note, so those open the app.
const base = () => (process.env.PUBLIC_API_URL || 'https://vgrand-taskhub-backend-production.up.railway.app').replace(/\/+$/, '');

function stepGoUrl(stepId, userId) {
  const token = jwt.sign({ kind: 'step-go', stepId, userId }, process.env.JWT_SECRET, { expiresIn: '3d' });
  return `${base()}/api/quick/step-go?t=${encodeURIComponent(token)}`;
}

function readStepGo(token) {
  const p = jwt.verify(token, process.env.JWT_SECRET);
  if (p.kind !== 'step-go') throw new Error('Wrong link');
  return { stepId: p.stepId, userId: p.userId };
}

// The "Done" and "Snooze" buttons on a reminder or deadline notification. Each link is for one to-do and one
// person and lasts a day; "done" and "snooze" are different kinds, so one can never be used as the other.
const TODO_ACTIONS = ['todo-done', 'todo-snooze'];

function todoActionUrl(kind, todoId, userId) {
  if (!TODO_ACTIONS.includes(kind)) throw new Error('Unknown action');
  const token = jwt.sign({ kind, todoId: Number(todoId), userId: Number(userId) }, process.env.JWT_SECRET, { expiresIn: '1d' });
  return `${base()}/api/quick/${kind}?t=${encodeURIComponent(token)}`;
}

function readTodoAction(token, kind) {
  const p = jwt.verify(token, process.env.JWT_SECRET);
  if (p.kind !== kind || !p.todoId || !p.userId) throw new Error('Wrong link');
  return { todoId: p.todoId, userId: p.userId };
}

/** The button links for one person's reminder or deadline notification. */
function todoActionLinks(todoId, userId) {
  return { doneUrl: todoActionUrl('todo-done', todoId, userId), snoozeUrl: todoActionUrl('todo-snooze', todoId, userId) };
}

module.exports = { stepGoUrl, readStepGo, todoActionUrl, readTodoAction, todoActionLinks };
