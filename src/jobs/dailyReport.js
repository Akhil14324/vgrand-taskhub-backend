const db = require('../db');
const { notify } = require('../utils/notify');
const { monitorablePeople } = require('../services/monitor');
const { clock, nowIn, dueNotices } = require('../utils/report');
const { loadReportSettings, requiredPeople, sentOn, lockDays } = require('../services/report');

/**
 * The one job that reminds about the daily report (the Timebox), while accountability is on:
 *   remind_times        - everyone who must report and has not sent today
 *   manager_alert_time  - each manager hears who below them has not sent
 * Every notice is claimed in brief_log first, so two servers (or two runs) never send it twice.
 */
const INTERVAL_MS = 60 * 1000;

const claim = async (userId, day, kind) => (await db.query(
  'INSERT INTO brief_log (user_id, day, kind) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING RETURNING user_id', [userId, day, kind]
)).rows.length > 0;

const dataOf = (date) => ({ type: 'timebox', screen: 'Timebox', date });

async function remind(date, slots, waiting, lockTime) {
  let sent = 0;
  for (const p of waiting) {
    let fresh = false;
    for (const slot of slots) if (await claim(p.id, date, `report_${slot.replace(':', '')}`)) fresh = true;
    if (!fresh) continue;
    await notify([p.id], {
      type: 'timebox',
      title: 'Send today\'s report',
      body: `Mark what got done and send it before ${lockTime}.`,
      data: dataOf(date),
    }, { push: 'always' });
    sent += 1;
  }
  return sent;
}

async function alertManagers(date, waiting) {
  if (!waiting.length) return 0;
  const missing = new Set(waiting.map((p) => p.id));
  const viewers = (await db.query(`SELECT id FROM users WHERE status <> 'inactive'`)).rows;
  let sent = 0;
  for (const { id } of viewers) {
    const { people } = await monitorablePeople(id);
    const names = people.filter((p) => missing.has(p.id)).map((p) => p.name);
    if (!names.length || !(await claim(id, date, 'report_mgr'))) continue;
    await notify([id], {
      type: 'timebox',
      title: `${names.length} report${names.length === 1 ? '' : 's'} not sent today`,
      body: names.join(', '),
      data: dataOf(date),
    }, { push: 'always' });
    sent += 1;
  }
  return sent;
}

async function sendReportNotices(instant = clock.now()) {
  const settings = await loadReportSettings();
  const now = nowIn(instant);
  const due = dueNotices(now, settings);
  if (!due.remind.length && !due.manager) return { reminded: 0, managers: 0 };
  const sent = await sentOn(now.date);
  const waiting = (await requiredPeople(now.date, settings)).filter((p) => !sent.has(p.id));
  return {
    reminded: due.remind.length ? await remind(now.date, due.remind, waiting, settings.lock_time) : 0,
    managers: due.manager ? await alertManagers(now.date, waiting) : 0,
  };
}

async function run() {
  try {
    await lockDays();
    await sendReportNotices();
  } catch (err) {
    console.error('[dailyReport] failed:', err.message);
  }
}

function scheduleDailyReport() {
  setTimeout(run, 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleDailyReport, sendReportNotices };
