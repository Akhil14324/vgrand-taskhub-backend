process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert/strict');

// Replace notify() before the job loads it, so no database or push is touched.
const sent = [];
const notifyPath = require.resolve('../utils/notify');
require.cache[notifyPath] = { id: notifyPath, filename: notifyPath, loaded: true, exports: { notify: async (ids, n) => { sent.push({ ids, n }); } } };
const { notifyWithActions } = require('./todoReminders');
const { readTodoAction } = require('../utils/quickAction');

const tokenOf = (url) => decodeURIComponent(new URL(url).searchParams.get('t'));

test('every person on a reminder gets a notification with their own Done and Snooze links', async () => {
  sent.length = 0;
  await notifyWithActions([5, 7, 5], { type: 'todo_reminder', title: 'Reminder · 5:30', body: 'Ship APK', data: { todoId: 11 } });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((s) => s.ids), [[5], [7]]);
  for (const { ids, n } of sent) {
    assert.equal(n.title, 'Reminder · 5:30');
    assert.equal(n.data.todoId, 11);
    assert.deepEqual(readTodoAction(tokenOf(n.data.doneUrl), 'todo-done'), { todoId: 11, userId: ids[0] });
    assert.deepEqual(readTodoAction(tokenOf(n.data.snoozeUrl), 'todo-snooze'), { todoId: 11, userId: ids[0] });
  }
});

test('a notice with no to-do id is sent as it is, without links', async () => {
  sent.length = 0;
  await notifyWithActions([5], { type: 'todo_deadline', title: 'x', body: 'y', data: {} });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].n.data.doneUrl, undefined);
});

test('nobody to tell sends nothing', async () => {
  sent.length = 0;
  await notifyWithActions([], { type: 'todo_reminder', title: 'x', body: 'y', data: { todoId: 1 } });
  assert.equal(sent.length, 0);
});
