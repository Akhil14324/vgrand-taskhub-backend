const test = require('node:test');
const assert = require('node:assert');
const {
  cleanCarrySettings, nextWorkday, carryReason, streakAfter, shouldEscalate, reminderOf, followupOf, escalationOf, cleanStop, DEFAULTS,
} = require('./carryForward');

const today = '2026-12-17'; // a Thursday
const open = (over = {}) => ({ id: 1, title: 'Fire safety: site readiness', is_done: false, status: 'todo', ...over });

test('settings fall back to the defaults and keep the nudge after the reminder', () => {
  assert.deepStrictEqual(cleanCarrySettings(null), { ...DEFAULTS });
  const s = cleanCarrySettings({ carry_hour: 99, remind_hour: 11, followup_hour: 10, escalate_after: 'x', enabled: false });
  assert.strictEqual(s.carry_hour, DEFAULTS.carry_hour);
  assert.strictEqual(s.remind_hour, 11);
  assert.strictEqual(s.followup_hour, 15);
  assert.strictEqual(s.escalate_after, 3);
  assert.strictEqual(s.enabled, false);
});

test('the next working day skips Sunday only when asked', () => {
  assert.strictEqual(nextWorkday('2026-12-19'), '2026-12-20');
  assert.strictEqual(nextWorkday('2026-12-19', { skip_sundays: true }), '2026-12-21');
});

test('what is carried: stopped, in progress, due today, late', () => {
  assert.strictEqual(carryReason(open(), { today, stop: { note: 'x' } }), 'stopped');
  assert.strictEqual(carryReason(open({ status: 'in_progress' }), { today }), 'in_progress');
  assert.strictEqual(carryReason(open({ due_date: today }), { today }), 'due');
  assert.strictEqual(carryReason(open({ due_date: '2026-12-10' }), { today }), 'overdue');
  assert.strictEqual(carryReason(open({ due_date: '2026-12-10' }), { today, settings: { include_overdue: false } }), null);
  assert.strictEqual(carryReason(open({ due_date: '2026-12-20' }), { today }), null, 'not due yet and not started');
  assert.strictEqual(carryReason(open({ deadline_date: today, due_date: '2026-12-30' }), { today }), 'due', 'the earlier of due and deadline');
});

test('work that cannot go on is never carried, even when stopped by hand', () => {
  const stop = { note: 'x' };
  assert.strictEqual(carryReason(open({ is_done: true }), { today, stop }), null);
  assert.strictEqual(carryReason(open({ status: 'in_review' }), { today, stop }), null);
  assert.strictEqual(carryReason(open({ status: 'on_hold', due_date: today }), { today }), null);
  assert.strictEqual(carryReason(open({ dep_state: 'blocked', status: 'in_progress' }), { today }), null);
  assert.strictEqual(carryReason(open({ open_blocker_count: 1, due_date: today }), { today }), null);
  assert.strictEqual(carryReason(open({ start_date: '2026-12-25', status: 'in_progress' }), { today }), null);
  assert.strictEqual(carryReason(open({ start_date: '2026-12-18', status: 'in_progress' }), { today }), 'in_progress');
  assert.strictEqual(carryReason(open({ start_date: '2026-12-25' }), { today, stop }), 'stopped', 'a hand stop counts before the start date');
});

test('the streak grows only when yesterday carried it into today', () => {
  assert.strictEqual(streakAfter(null, today), 1);
  assert.strictEqual(streakAfter({ to_day: today, streak: 2 }, today), 3);
  assert.strictEqual(streakAfter({ to_day: '2026-12-15', streak: 5 }, today), 1);
});

test('the people above hear at 3 days, then every 3 days', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6, 9].map((n) => shouldEscalate(n)), [false, false, true, false, false, true, true]);
  assert.strictEqual(shouldEscalate(2, { escalate_after: 2 }), true);
});

test('messages say what to continue, where it stopped and what is next', () => {
  const one = reminderOf([{ title: 'Pour slab', note: 'Half the shuttering done', next_step: 'Finish shuttering', reason: 'stopped', streak: 1, day: '2026-12-16', to_day: today }]);
  assert.strictEqual(one.title, 'Continue today: Pour slab');
  assert.match(one.body, /Carried from yesterday: Pour slab \(stopped at: Half the shuttering done; next: Finish shuttering\)/);
  const weekend = reminderOf([{ title: 'A', reason: 'due', streak: 2, day: '2026-12-12', to_day: '2026-12-14' }]);
  assert.match(weekend.body, /Carried from 2026-12-12: A \(was due and not finished; carried 2 days\)/);
  const many = reminderOf([1, 2, 3, 4].map((i) => ({ title: `T${i}`, reason: 'in_progress', streak: 1 })), 'Hospital');
  assert.strictEqual(many.title, 'Continue today: 4 tasks in Hospital');
  assert.match(many.body, /and 1 more/);
  assert.strictEqual(reminderOf([]), null);
  assert.match(followupOf([{ title: 'A', reason: 'due', streak: 1 }]).title, /Still waiting: A/);
  assert.match(escalationOf({ title: 'A', streak: 3, person_name: 'Ashok' }).title, /3 days in a row/);
});

test('a stop needs a day after today, within two months', () => {
  assert.deepStrictEqual(cleanStop({ note: ' Halfway ', next_step: '' }, { today }), { note: 'Halfway', next_step: null, resume_on: '2026-12-18' });
  assert.ok(cleanStop({ resume_on: today }, { today }).error);
  assert.ok(cleanStop({ resume_on: '2027-06-01' }, { today }).error);
  assert.strictEqual(cleanStop({ resume_on: '2026-12-21' }, { today }).resume_on, '2026-12-21');
});
