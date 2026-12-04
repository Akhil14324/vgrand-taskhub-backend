const test = require('node:test');
const assert = require('node:assert');
const { PUSH_TYPES, shouldPush } = require('./pushPolicy');

test('reminders, deadlines, assignments, comments and reviews buzz the phone', () => {
  for (const type of ['todo_reminder', 'todo_deadline', 'todo_assigned', 'todo_comment', 'todo_reply', 'todo_mention', 'mention', 'step_review', 'approval_request', 'todo_nudge', 'automation']) {
    assert.equal(shouldPush(type), true, type);
  }
});

test('noise stays inside the app', () => {
  for (const type of ['todo_roast', 'daily_digest', 'daily_brief', 'weekly_recap', 'kudos', 'sprint_started', 'sprint_completed', 'user_joined', 'goal_new', 'standup_nudge', 'timebox', 'overdue', 'process_stalled', 'todo_added', 'claude_run']) {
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
