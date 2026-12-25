/** What the review notifications say (everything but "new review" and the reminders: utils/reviewReminders.js). */

const clip = (text, length = 300) => {
  const s = String(text || '').trim();
  return s.length > length ? `${s.slice(0, length - 1)}…` : s;
};

/** 'YYYY-MM-DD' as '1 Dec 2026'. A calendar date: no time zone moves it. */
const dayLabel = (day) => (day
  ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${day}T00:00:00Z`))
  : '');

/** The calendar day after 'YYYY-MM-DD'. */
const dayAfter = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const quoted = (comment) => (comment ? ` “${clip(comment, 200)}”` : '');
/** " 2 files attached." when the reviewer attached evidence to the decision. */
const attached = (files) => (files > 0 ? ` ${files === 1 ? '1 file' : `${files} files`} attached.` : '');

const EVENTS = {
  rework: ({ by, task, comment, files }) => ({
    type: 'task_rework', title: 'Rework Required',
    message: `Rework Required: ${by} asked for changes to ${task}.${quoted(comment)}${attached(files)}`,
  }),
  push: ({ by, task, comment, day, files }) => ({
    type: 'task_pushed', title: 'Task Pushed to Tomorrow',
    message: `Task Pushed to Tomorrow: ${by} moved ${task} to ${dayLabel(day)}.${quoted(comment)}${attached(files)}`,
  }),
  approve: ({ by, task, comment }) => ({
    type: 'task_approved', title: 'Task Approved',
    message: `Task Approved: ${by} approved ${task}.${quoted(comment)}`,
  }),
  comment: ({ by, task, comment }) => ({
    type: 'review_comment', title: 'New Review Comment',
    message: `New Review Comment: ${by} commented on ${task}.${quoted(comment)}`,
  }),
  reply: ({ by, task, comment }) => ({
    type: 'review_reply', title: 'Reply to Review Comments',
    message: `Reply to Review Comments: ${by} replied on ${task}.${quoted(comment)}`,
  }),
};

/**
 * { type, title, body, data } for utils/notify. `info`: { todoId, reviewId, task, by, role, comment, day, files }
 * where `by` is who did it, `role` 'Reviewer' | 'Employee', `day` the new due date of a push and `files` how many
 * files the reviewer attached to a rework or push.
 */
function reviewEvent(event, info) {
  const { type, title, message } = EVENTS[event](info);
  return {
    type,
    title,
    body: message,
    data: {
      todoId: info.todoId,
      reviewId: info.reviewId,
      screen: 'Review',
      review: { task: info.task, by: info.by, by_role: info.role, comment: clip(info.comment, 500), due_label: dayLabel(info.day), ...(info.files ? { files: info.files } : {}) },
    },
  };
}

module.exports = { reviewEvent, dayLabel, dayAfter, clip };
