/**
 * Which notifications may buzz a phone.
 *
 * Every notification is still stored and shown inside the app (the bell and the Notifications page). Only the types
 * listed here are also sent as a device push, so the lock screen is not filled with things nobody has to act on
 * (daily digests, kudos, sprint news, roasts, ...). Chat messages are pushed by services/chatDelivery.js, and review
 * notifications by services/reviewNotifications.js; neither goes through this list.
 *
 * Comments and replies on a task are not pushed (they are in the bell); an @mention still is.
 *
 * To let another type through, add it here. To push something once regardless of the list, pass { push: 'always' }
 * to notify().
 */
const PUSH_TYPES = new Set([
  // Time-critical
  'todo_reminder',
  'todo_deadline',
  // Work handed to me
  'todo_assigned',
  // Conversation on my work
  'todo_mention',
  'mention',
  'todo_question',
  // Something waits for my decision, or my work was judged
  'step_review',
  'step_reviewed',
  'approval_request',
  'erp_approval',
  'todo_review',
  'task_approved',
  'task_rejected',
  // Someone is waiting on me
  'todo_nudge',
  // The person set this up themselves ("notify me" in an automation)
  'automation',
]);

// The ones that must stand out from everything else: a reminder, or a deadline that is today or past. They are sent at
// high urgency with an "important" flag, and a clock / siren in the title, so the phone shows them differently.
const IMPORTANT_TYPES = new Set(['todo_reminder', 'todo_deadline']);
const TITLE_MARK = { todo_reminder: '⏰ ', todo_deadline: '🚨 ' };

function isImportant(type) {
  return IMPORTANT_TYPES.has(String(type || ''));
}

/** Title with a clock / siren in front for important pushes, so they are spotted on the lock screen. */
function markTitle(type, title) {
  const mark = TITLE_MARK[String(type || '')];
  const text = String(title || '');
  return mark && !text.startsWith(mark) ? mark + text : text;
}

function shouldPush(type) {
  return PUSH_TYPES.has(String(type || ''));
}

module.exports = { PUSH_TYPES, IMPORTANT_TYPES, isImportant, markTitle, shouldPush };
