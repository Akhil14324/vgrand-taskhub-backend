/**
 * When a pending review is announced and chased, and what it says. Pure rules, unit-tested; the sending is in
 * services/reviewNotifications.js.
 */

const HOUR = 60 * 60 * 1000;
const EVERY_HOURS = 5;
const EVERY_MS = EVERY_HOURS * HOUR;

const time = (v) => new Date(v).getTime();

/**
 * What is due for a pending review at `now`, or null.
 *   { kind: 'initial', cycle: 0, at }    not announced yet and younger than one interval
 *   { kind: 'reminder', cycle: n, at }   an interval or more since the last one (or since it was submitted)
 * Reminder times stay on the 5-hour grid counted from the previous one, so a late check does not push later ones back,
 * and after an outage exactly one reminder goes out rather than one for every interval missed.
 * review: { submitted_at, notified_at, last_reminder_at, reminder_count }
 */
function dueNotice(review, now) {
  const at = time(now);
  const submitted = time(review.submitted_at);
  if (!review.notified_at && !review.last_reminder_at && at - submitted < EVERY_MS) {
    return { kind: 'initial', cycle: 0, at: new Date(submitted) };
  }
  const from = review.last_reminder_at ? time(review.last_reminder_at) : submitted;
  const steps = Math.floor((at - from) / EVERY_MS);
  if (steps < 1) return null;
  return { kind: 'reminder', cycle: (review.reminder_count || 0) + 1, at: new Date(from + steps * EVERY_MS) };
}

/** '30 Nov 2026, 2:00 PM IST' in the company's time zone. */
function whenLabel(value, timeZone) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short',
  }).format(new Date(value)).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}

const waited = (hours) => (hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} hours`);

/** { title, message } of a notice. `task` is the task name, `employee` who submitted it, `resubmitted` after rework. */
function wording(due, { task, employee, submittedAt, resubmitted = false }) {
  if (due.kind === 'initial' && resubmitted) {
    return { title: 'Task Resubmitted for Review', message: `Task Resubmitted for Review: ${employee} has resubmitted ${task} for your review.` };
  }
  if (due.kind === 'initial') {
    return { title: 'New Task Review Required', message: `New Task Review Required: ${employee} has submitted ${task} for your review.` };
  }
  if (due.cycle === 1) {
    const hours = Math.max(EVERY_HOURS, Math.floor((time(due.at) - time(submittedAt)) / HOUR));
    return { title: 'Review Reminder', message: `Review Reminder: ${task} submitted by ${employee} has been waiting for your approval for ${waited(hours)}. Please review it.` };
  }
  return { title: 'Pending Review Alert', message: `Pending Review Alert: ${task} is still awaiting your review. Please take action.` };
}

module.exports = { EVERY_HOURS, EVERY_MS, dueNotice, whenLabel, wording };
