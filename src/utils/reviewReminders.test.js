const test = require('node:test');
const assert = require('node:assert');
const { EVERY_MS, dueNotice, whenLabel, wording } = require('./reviewReminders');

const HOUR = 60 * 60 * 1000;
const IST = 'Asia/Kolkata';
const at = (day, hour, minute = 0) => new Date(Date.UTC(2026, 10, day, hour, minute) - 5.5 * HOUR); // company time
const submitted = at(2, 9);
const fresh = { submitted_at: submitted, notified_at: null, last_reminder_at: null, reminder_count: 0 };

test('a new submission is announced at once, and only once', () => {
  assert.deepStrictEqual(dueNotice(fresh, submitted), { kind: 'initial', cycle: 0, at: submitted });
  assert.strictEqual(dueNotice({ ...fresh, notified_at: submitted }, at(2, 9, 1)), null);
});

test('a 9:00 AM submission is chased at 2 PM, 7 PM, 12 AM and 5 AM', () => {
  const review = { ...fresh, notified_at: submitted };
  const sent = [];
  for (let now = submitted.getTime(); now <= at(3, 5).getTime(); now += 60 * 1000) {
    const due = dueNotice(review, new Date(now));
    if (!due) continue;
    sent.push(due.at.getTime());
    review.last_reminder_at = due.at;
    review.reminder_count = due.cycle;
  }
  assert.deepStrictEqual(sent, [at(2, 14), at(2, 19), at(3, 0), at(3, 5)].map((d) => d.getTime()));
  assert.strictEqual(review.reminder_count, 4);
});

test('nothing is due before 5 hours', () => {
  assert.strictEqual(dueNotice({ ...fresh, notified_at: submitted }, new Date(submitted.getTime() + EVERY_MS - 1000)), null);
});

test('a late check does not shift later reminders', () => {
  assert.deepStrictEqual(dueNotice({ ...fresh, notified_at: submitted }, at(2, 14, 7)).at, at(2, 14));
});

test('after an outage one reminder goes out, then the cycle carries on', () => {
  const review = { ...fresh, notified_at: submitted, last_reminder_at: at(2, 14), reminder_count: 1 };
  const due = dueNotice(review, at(3, 11)); // 7 PM, 12 AM, 5 AM and 10 AM were missed
  assert.deepStrictEqual(due, { kind: 'reminder', cycle: 2, at: at(3, 10) });
  const after = { ...review, last_reminder_at: due.at, reminder_count: 2 };
  assert.strictEqual(dueNotice(after, at(3, 11, 1)), null);
  assert.deepStrictEqual(dueNotice(after, at(3, 15)).at, at(3, 15));
});

test('work already waiting longer than 5 hours gets a reminder, not a "new review"', () => {
  assert.strictEqual(dueNotice(fresh, at(4, 9)).kind, 'reminder');
});

test('messages', () => {
  const info = { task: 'Monthly report', employee: 'Asha', submittedAt: submitted };
  assert.strictEqual(wording({ kind: 'initial' }, info).message,
    'New Task Review Required: Asha has submitted Monthly report for your review.');
  assert.strictEqual(wording({ kind: 'reminder', cycle: 1, at: at(2, 14) }, info).message,
    'Review Reminder: Monthly report submitted by Asha has been waiting for your approval for 5 hours. Please review it.');
  assert.strictEqual(wording({ kind: 'reminder', cycle: 2, at: at(2, 19) }, info).message,
    'Pending Review Alert: Monthly report is still awaiting your review. Please take action.');
  assert.match(wording({ kind: 'reminder', cycle: 1, at: at(5, 9) }, info).message, /for 3 days\./);
});

test('times are written in the company time zone', () => {
  assert.strictEqual(whenLabel(at(2, 14), IST), '2 Nov 2026, 2:00 PM IST');
});

test('work sent again after rework is announced as resubmitted', () => {
  assert.strictEqual(wording({ kind: 'initial' }, { task: 'Monthly report', employee: 'Asha', submittedAt: submitted, resubmitted: true }).message,
    'Task Resubmitted for Review: Asha has resubmitted Monthly report for your review.');
});
