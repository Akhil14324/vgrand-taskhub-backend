const test = require('node:test');
const assert = require('node:assert/strict');
const { nextReminderDate, deadlinePeople } = require('./todoReminders');

test('a daily reminder moves to the next day', () => {
  assert.equal(nextReminderDate('2026-10-07', 'daily', '2026-10-07'), '2026-10-08');
});

test('a weekly reminder moves a week ahead', () => {
  assert.equal(nextReminderDate('2026-10-07', 'weekly', '2026-10-07'), '2026-10-14');
});

test('a monthly reminder keeps the day and clamps to the end of a short month', () => {
  assert.equal(nextReminderDate('2026-01-31', 'monthly', '2026-01-31'), '2026-02-28');
});

test('a reminder that was missed for weeks skips to the first date that is not in the past', () => {
  assert.equal(nextReminderDate('2026-09-01', 'weekly', '2026-10-08'), '2026-10-13');
});

test('a business task deadline is for the assignee; its creator is only told', () => {
  assert.deepEqual(deadlinePeople({ business_id: 1, assignee_id: 5, created_by: 7 }, []), { doers: [5], givers: [7] });
  assert.deepEqual(deadlinePeople({ business_id: 1, assignee_id: 5, created_by: 5 }, []), { doers: [5], givers: [] });
});

test('a task given to others is theirs; the giver who watches it is only told', () => {
  const members = [{ user_id: 5, watching: false }, { user_id: 6, watching: false }, { user_id: 7, watching: true }];
  assert.deepEqual(deadlinePeople({ business_id: null, assignee_id: 5, created_by: 7 }, members), { doers: [5, 6], givers: [7] });
});
