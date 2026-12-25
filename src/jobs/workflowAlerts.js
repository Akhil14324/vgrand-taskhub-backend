const db = require('../db');
const { notify } = require('../utils/notify');
const { APP_TIMEZONE, todayInAppZone } = require('../utils/recurrence');
const { followUpDue, escalationRules, daysBetween, CONTACT_LABELS } = require('../utils/workflowInfo');
const { monitorablePeople, actorCanMonitor } = require('../services/monitor');
const { loadActor } = require('../utils/org');
const { isVendorTask, assessFollowUp, alertOf } = require('../utils/vendorFollowups');
const { enrich, loadSettings, VENDOR_TASK } = require('../services/vendorCentre');

/**
 * Department workflow alerts (migration 104), once an hour between 09:00 and 12:00:
 *   vendor_followup - (migration 106, utils/vendorFollowups.js) one message per vendor task per day when the vendor has
 *                    to be contacted now or today: not contacted yet, no answer, follow-up due or missed yesterday,
 *                    a missed commitment, drawings / quotations pending, coordination unfinished, or other work
 *                    blocked by it. It says whom to contact, why, how urgent and what is affected, and goes to the
 *                    person who talks to the vendor (else the owner), plus the owner when it is urgent. The hours and
 *                    which reasons count are the reminder settings (vendor_settings).
 *   follow_up_due  - the same for a task with a follow-up date that names no vendor or contact.
 *   task_escalated - an open Critical / High task is late by the days ESCALATION_RULES gives (default Critical 1 day,
 *                    High 3 days): the people who may monitor its owner are told, at most once every 3 days.
 * New assignments, overdue tasks, pending reviews and "Ready to start" already have their own messages.
 * workflow_alerts makes each (task, kind, day) send once, even when several servers run the job.
 */
const FROM_HOUR = 9;
const TO_HOUR = 12;
const INTERVAL_MS = 60 * 60 * 1000;
const ESCALATE_EVERY_DAYS = 3;

async function claim(todoId, kind, day) {
  const r = await db.query(
    'INSERT INTO workflow_alerts (todo_id, kind, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING todo_id',
    [todoId, kind, day]
  );
  return r.rows.length > 0;
}

async function followUps(today) {
  const rows = (await db.query(
    `SELECT t.id, t.title, t.assignee_id, t.created_by, t.workflow
       FROM todos t
      WHERE NOT t.is_done AND t.workflow IS NOT NULL
        AND (t.workflow ? 'follow_up' OR t.workflow->>'contact_status' = 'awaiting_response')
      LIMIT 2000`
  )).rows;
  let sent = 0;
  for (const t of rows) {
    if (isVendorTask(t) || !followUpDue(t.workflow, today)) continue;
    if (!(await claim(t.id, 'follow_up', today))) continue;
    const w = t.workflow;
    const who = w.vendor || w.contact_name || 'the vendor';
    const status = CONTACT_LABELS[w.contact_status] ? ` (${CONTACT_LABELS[w.contact_status].toLowerCase()})` : '';
    const body = `${t.title}: follow up with ${who}${status}.${w.next_action ? ` Next: ${w.next_action}` : ''}`;
    const to = [...new Set([t.assignee_id || t.created_by, w.coordinator_id].filter(Boolean))];
    await notify(to, { type: 'follow_up_due', title: 'Follow-up due', body, data: { todoId: t.id } });
    sent += 1;
  }
  return sent;
}

/** One alert per open vendor task that needs contact now or today. */
async function vendorAlerts(today, settings) {
  const rows = (await db.query(
    `SELECT t.id, t.title, t.priority, t.status, t.is_done, t.due_date::text AS due_date, t.deadline_date::text AS deadline_date,
            t.assignee_id, u.name AS assignee_name, t.created_by, t.workflow, t.business_id, hierarchy_task_department(t.id) AS department_id
       FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE NOT t.is_done AND ${VENDOR_TASK}
      ORDER BY t.id LIMIT 3000`
  )).rows;
  if (!rows.length) return 0;
  const tasks = await enrich(rows, null);
  let sent = 0;
  for (const t of tasks) {
    const a = assessFollowUp(t, { today, settings });
    const alert = alertOf(t, a);
    if (!alert) continue;
    const talker = Number(t.workflow?.coordinator_id) || t.assignee_id || t.created_by;
    const to = [...new Set([talker, alert.level === 'contact_now' ? t.assignee_id : null].filter(Boolean))];
    if (!to.length) continue;
    if (!(await claim(t.id, 'vendor', today))) continue;
    await notify(to, {
      type: 'vendor_followup', title: alert.title, body: alert.body,
      // Opens the task's department on its Vendors view (vendor follow-ups live in Departments).
      data: { todoId: t.id, screen: 'Departments', view: 'vendors', businessId: t.business_id, departmentId: t.department_id || null, level: alert.level, kinds: alert.kinds },
    });
    sent += 1;
  }
  return sent;
}

/** viewer -> people they may monitor, built only when something has to be escalated. */
async function watchMap() {
  const ids = (await db.query(`SELECT id FROM users WHERE status != 'inactive'`)).rows.map((r) => r.id);
  const map = new Map();
  for (const id of ids) {
    const actor = await loadActor(id);
    if (!actorCanMonitor(actor)) continue;
    const { people } = await monitorablePeople(id);
    map.set(id, new Set(people.map((p) => p.id)));
  }
  return map;
}

async function escalations(today) {
  const rules = escalationRules();
  const priorities = Object.keys(rules).map(Number);
  if (!priorities.length) return 0;
  const rows = (await db.query(
    `SELECT t.id, t.title, t.priority, t.assignee_id, u.name AS assignee_name,
            LEAST(t.due_date, t.deadline_date)::text AS due
       FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE NOT t.is_done AND t.assignee_id IS NOT NULL AND t.business_id IS NOT NULL
        AND t.priority = ANY($1::int[]) AND LEAST(t.due_date, t.deadline_date) < $2::date
        AND NOT EXISTS (SELECT 1 FROM workflow_alerts a WHERE a.todo_id = t.id AND a.kind = 'escalate'
                          AND a.day > $2::date - $3::int)
      LIMIT 500`,
    [priorities, today, ESCALATE_EVERY_DAYS]
  )).rows.filter((t) => daysBetween(t.due, today) >= rules[t.priority]);
  if (!rows.length) return 0;
  const watchers = await watchMap();
  let sent = 0;
  for (const t of rows) {
    const above = [...watchers.entries()].filter(([viewer, people]) => viewer !== t.assignee_id && people.has(t.assignee_id)).map(([v]) => v);
    if (!above.length) continue;
    if (!(await claim(t.id, 'escalate', today))) continue;
    const late = daysBetween(t.due, today);
    const level = t.priority === 1 ? 'Critical' : t.priority === 2 ? 'High' : 'Priority';
    await notify(above, {
      type: 'task_escalated',
      title: `${level} task is ${late} day${late === 1 ? '' : 's'} late`,
      body: `${t.title} (${t.assignee_name || 'unassigned'})`,
      data: { todoId: t.id },
    });
    sent += 1;
  }
  return sent;
}

async function run({ force = false } = {}) {
  try {
    const hour = (await db.query('SELECT EXTRACT(HOUR FROM NOW() AT TIME ZONE $1)::int AS h', [APP_TIMEZONE])).rows[0].h;
    const settings = await loadSettings();
    const today = todayInAppZone();
    const inWindow = (from, to) => force || (hour >= from && hour < to);
    return {
      vendors: inWindow(settings.from_hour, settings.to_hour) ? await vendorAlerts(today, settings) : 0,
      followUps: inWindow(FROM_HOUR, TO_HOUR) ? await followUps(today) : 0,
      escalated: inWindow(FROM_HOUR, TO_HOUR) ? await escalations(today) : 0,
    };
  } catch (err) {
    console.error('[workflowAlerts] failed:', err.message);
    return { vendors: 0, followUps: 0, escalated: 0 };
  }
}

function scheduleWorkflowAlerts() {
  setTimeout(run, 7 * 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleWorkflowAlerts, run, vendorAlerts, watchMap };
