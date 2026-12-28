const db = require('../db');
const { notify } = require('../utils/notify');
const { monitorablePeople } = require('../services/monitor');
const { clock, nowIn, dueNotices, countsOn, minutesOf } = require('../utils/report');
const { plateCounts } = require('../services/ownership');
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

/** For two hours from `own_time`: one message to each person with tasks for today they have not picked up or put off. */
async function sendPlateNotices(instant = clock.now()) {
  const settings = await loadReportSettings();
  const now = nowIn(instant);
  if (!countsOn(now.date, settings) || now.minutes < minutesOf(settings.own_time) || now.minutes >= Math.min(minutesOf(settings.own_time) + 120, minutesOf(settings.lock_time))) return 0;
  const sent = await sentOn(now.date);
  const told = new Set((await db.query(`SELECT user_id FROM brief_log WHERE day = $1::date AND kind = 'plate'`, [now.date])).rows.map((r) => r.user_id));
  let n = 0;
  const due = (await requiredPeople(now.date, settings)).filter((p) => !sent.has(p.id) && !told.has(p.id));
  const plates = await plateCounts(due.map((p) => p.id), now.date);
  for (const p of due) {
    const waiting = plates.get(p.id)?.titles || [];
    if (!waiting.length || !(await claim(p.id, now.date, 'plate'))) continue;
    await notify([p.id], {
      type: 'timebox',
      title: `${waiting.length} task${waiting.length === 1 ? '' : 's'} on your plate today`,
      body: `${waiting.slice(0, 3).join(', ')}${waiting.length > 3 ? '…' : ''}. Say which you will do today.`,
      data: dataOf(now.date),
    }, { push: 'always' });
    n += 1;
  }
  return n;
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
    await sendPlateNotices();
    await sendReportNotices();
  } catch (err) {
    console.error('[dailyReport] failed:', err.message);
  }
}

function scheduleDailyReport() {
  setTimeout(run, 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleDailyReport, sendReportNotices, sendPlateNotices };
