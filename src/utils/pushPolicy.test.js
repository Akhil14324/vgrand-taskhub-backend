const test = require('node:test');
const assert = require('node:assert');
const { PUSH_TYPES, shouldPush } = require('./pushPolicy');

test('reminders, deadlines, assignments, mentions and reviews buzz the phone', () => {
  for (const type of ['todo_reminder', 'todo_deadline', 'todo_assigned', 'todo_mention', 'mention', 'step_review', 'approval_request', 'task_approved', 'task_rework', 'task_pushed', 'automation']) {
    assert.equal(shouldPush(type), true, type);
  }
});

test('comments and replies stay in the bell, not the phone', () => {
  assert.equal(shouldPush('todo_comment'), false);
  assert.equal(shouldPush('todo_reply'), false);
});

test('only reminders and deadlines are important, and get a marked title', () => {
  const { isImportant, markTitle } = require('./pushPolicy');
  assert.equal(isImportant('todo_reminder'), true);
  assert.equal(isImportant('todo_deadline'), true);
  assert.equal(isImportant('todo_assigned'), false);
  assert.match(markTitle('todo_deadline', 'Today is your deadline'), /^\uD83D\uDEA8 Today/);
  assert.equal(markTitle('todo_assigned', 'New task'), 'New task');
  assert.equal(markTitle('todo_reminder', '\u23F0 x'), '\u23F0 x');
});

test('noise stays inside the app', () => {
  for (const type of ['todo_roast', 'daily_digest', 'daily_brief', 'weekly_recap', 'kudos', 'sprint_started', 'sprint_completed', 'user_joined', 'goal_new', 'standup_nudge', 'timebox', 'overdue', 'process_stalled', 'todo_added', 'claude_run', 'todo_nudge', 'todo_question', 'erp_approval', 'review_comment', 'review_reply']) {
    assert.equal(shouldPush(type), false, type);
  }
});

test('unknown or empty types never push', () => {
  assert.equal(shouldPush('something_new'), false);
  assert.equal(shouldPush(''), false);
  assert.equal(shouldPush(undefined), false);
  assert.equal(shouldPush(null), false);
});

test('the list holds only plain lower-case type names', () => {
  for (const type of PUSH_TYPES) assert.match(type, /^[a-z_]+$/);
});
