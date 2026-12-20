const db = require('../db');
const { NOT_DEPT_TASK } = require('../services/todoQueries');
const { formatOverdueMessage } = require('../utils/dates');
const { notify } = require('../utils/notify');
const { levelWithDesignation } = require('../utils/org');

const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

function delayUntilMidnight() {
  const now = new Date();
  const nextMidnight = new Date(now);
  nextMidnight.setHours(24, 0, 0, 0);
  return nextMidnight - now;
}

async function sendOverdueNotifications() {
  try {
    // Business to-dos that are overdue (due date is in the past), not finished, not on hold or in
    // review, accepted, and have not already received an overdue notification. Personal to-dos have
    // their own reminders (todoReminders.js).
    // CURRENT_DATE is evaluated in Postgres's session timezone; this assumes the DB
    // server and the application agree on what "today" is.
    const overdueTasks = await db.query(
      `SELECT t.id, t.title, t.due_date, t.assignee_id, t.business_id, t.created_by, t.site_id, t.project_id,
              b.name AS business_name
       FROM todos t
       JOIN businesses b ON b.id = t.business_id
       WHERE ${NOT_DEPT_TASK('t')} AND t.due_date < CURRENT_DATE
         AND t.is_done = FALSE
         AND t.status NOT IN ('done', 'on_hold', 'in_review')
         AND t.review_state = 'accepted'
         AND t.last_overdue_notification_at IS NULL`
    );

    if (overdueTasks.rows.length === 0) {
      console.log('[overdue] No overdue tasks to notify about.');
      return;
    }

    console.log(`[overdue] Notifying for ${overdueTasks.rows.length} overdue task(s).`);

    const leaders = await db.query(
      `SELECT id FROM users WHERE role IN ('super_admin', 'admin') AND status != 'inactive'`
    );
    const leaderIds = leaders.rows.map((r) => r.id);

    for (const task of overdueTasks.rows) {
      const message = formatOverdueMessage(task);
      const data = { todoId: task.id };

      // People who have to act: the assignee (or the whole business if unassigned),
      // whoever raised it, and the business heads/managers.
      const members = await db.query(
        `SELECT u.id, u.role, u.org_level, ub.designation FROM users u
         JOIN user_businesses ub ON ub.user_id = u.id
         WHERE ub.business_id = $1 AND u.status != 'inactive'`,
        [task.business_id]
      );
      const managers = members.rows.filter((m) => levelWithDesignation(m, m.designation) <= 5).map((m) => m.id);
      // An unassigned branch task is for the people who may see it, not the whole business.
      let everyone = members.rows.map((m) => m.id);
      if (!task.assignee_id && task.site_id) {
        everyone = (await db.query(
          'SELECT id FROM unnest($1::int[]) AS id WHERE hierarchy_can_see(id, $2, $3, $4)',
          [everyone, task.business_id, task.site_id, task.project_id]
        )).rows.map((r) => r.id);
      }
      const doers = task.assignee_id ? [task.assignee_id] : everyone;
      const actNow = [...new Set([...doers, task.created_by, ...managers])];

      await notify(actNow, { type: 'overdue', title: 'Task overdue', body: message, data });
      // Leadership sees it in their feed without a buzz for every task.
      await notify(leaderIds, { type: 'overdue', title: 'Task overdue', body: message, data }, { push: false, exclude: actNow });

      // Mark as notified
      await db.query(
        `UPDATE todos SET last_overdue_notification_at = NOW() WHERE id = $1`,
        [task.id]
      );
    }
  } catch (err) {
    console.error('[overdue] Error sending overdue notifications:', err.message);
  }
}

function scheduleOverdueNotifications() {
  // Run once shortly after startup to cover missed days
  setTimeout(() => {
    sendOverdueNotifications();

    // Schedule the next run at midnight, then recursively every 24h
    const scheduleNext = () => {
      const delay = delayUntilMidnight();
      setTimeout(() => {
        sendOverdueNotifications();
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  }, 5000);
}

module.exports = { scheduleOverdueNotifications, sendOverdueNotifications };
