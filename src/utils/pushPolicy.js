/**
 * Which notifications may buzz a phone.
 *
 * Every notification is still stored and shown inside the app (the bell and the Notifications page). Only the types
 * listed here are also sent as a device push, so the lock screen is not filled with things nobody has to act on
 * (daily digests, kudos, sprint news, roasts, ...). Chat messages are pushed by services/chatDelivery.js, and review
 * notifications by services/reviewNotifications.js; neither goes through this list.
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
  'todo_comment',
  'todo_reply',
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

function shouldPush(type) {
  return PUSH_TYPES.has(String(type || ''));
}

module.exports = { PUSH_TYPES, shouldPush };
