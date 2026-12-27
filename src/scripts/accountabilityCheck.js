/** Acceptance checks for daily accountability, on a scratch local database (scripts/accountability-check.sh). */
const jwt = require('jsonwebtoken');

if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(process.env.DATABASE_URL || '')) {
  console.error('Local scratch databases only.');
  process.exit(2);
}

const db = require('../db');
const { app } = require('../server');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${what}`); if (!cond) failed += 1; };
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const ids = {};
let base;

async function api(user, method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt.sign({ id: ids[user], role: 'user' }, process.env.JWT_SECRET)}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function user(username, { level = null, business = null, designation = 'member', role = 'user' } = {}) {
  const row = await one(
    `INSERT INTO users (name, username, password_hash, role, status, org_level) VALUES ($1, $1, 'x', $2, 'active', $3)
     ON CONFLICT DO NOTHING RETURNING id`, [username, role, level]);
  ids[username] = row.id;
  if (business) await db.query('INSERT INTO user_businesses (user_id, business_id, designation) VALUES ($1, $2, $3)', [row.id, business, designation]);
  return row.id;
}

async function setup() {
  const biz = async (name) => (await one(`INSERT INTO businesses (name, type) VALUES ($1, 'other') RETURNING id`, [name])).id;
  ids.shop = (await one(`SELECT id FROM businesses WHERE name = 'Check Shop'`))?.id || await biz('Check Shop');
  ids.hosp = await biz('Check Hospital');
  const demo = (await one(`SELECT id FROM businesses WHERE name = 'TaskHub Demo'`))?.id || await biz('TaskHub Demo');
  await user('boss', { level: 2, role: 'super_admin' });
  await user('owner', { role: 'super_admin' });
  await user('chairman', { level: 1, role: 'super_admin' });
  await user('head', { business: ids.shop, designation: 'head' });
  for (const u of ['sender', 'silent', 'exempt', 'resting']) await user(u, { business: ids.shop });
  await user('demo_person', { business: demo });
  await user('lead', { business: ids.hosp });
  await user('editor', { business: ids.hosp, designation: 'head' });
}

/** Instant for a clock time in Asia/Kolkata. */
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`);
const noticesFor = async (name) => (await db.query(
  `SELECT title, message, data FROM notifications WHERE user_id = $1 AND type = 'timebox' ORDER BY id`, [ids[name]])).rows;
const clearNotices = () => db.query(`DELETE FROM notifications; `).then(() => db.query('DELETE FROM brief_log'));

async function phase1() {
  const { nowIn } = require('../utils/report');
  const { sendReportNotices } = require('../jobs/dailyReport');
  console.log('== Phase 1: one daily report, with reminders');

  ok((await api('silent', 'GET', '/report-settings')).status === 403, 'settings are refused to someone who is not leadership');
  const off = await api('boss', 'GET', '/report-settings');
  ok(off.status === 200 && off.body.settings.enabled === false, 'off by default');

  // A working day that is today or later, and the Sunday after it.
  const next = (from, pred) => { const d = new Date(`${from}T00:00:00Z`); while (!pred(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const today = nowIn().date;
  const day = next(today, (w) => w === 1);
  const sunday = next(day, (w) => w === 0);

  await db.query('INSERT INTO streak_rests (user_id, day) VALUES ($1, $2)', [ids.resting, day]);
  await sendReportNotices(at(day, '20:00'));
  ok((await noticesFor('silent')).length === 0, 'nothing goes out while off');

  const put = await api('boss', 'PUT', '/report-settings', { enabled: true, exempt_user_ids: [ids.exempt] });
  ok(put.status === 200 && put.body.settings.start_date === today, 'turning it on sets the start date to today');

  await db.query(`INSERT INTO timeboxes (user_id, box_date, submitted_at) VALUES ($1, $2, NOW())`, [ids.sender, day]);
  await Promise.all([sendReportNotices(at(day, '20:00')), sendReportNotices(at(day, '20:00'))]);
  await sendReportNotices(at(day, '20:05'));
  ok((await noticesFor('silent')).length === 1, 'not sent: one reminder at 20:00, even with the job run three times');
  await sendReportNotices(at(day, '21:15'));
  await sendReportNotices(at(day, '21:20'));
  const mine = await noticesFor('silent');
  ok(mine.length === 2, 'and one more at 21:15');
  ok(mine[0].data.type === 'timebox' && mine[0].data.screen === 'Timebox' && mine[0].data.date === day, 'the notice opens that day\'s Timebox');
  ok((await noticesFor('sender')).length === 0, 'someone who has sent gets none');
  for (const n of ['exempt', 'resting', 'demo_person', 'owner', 'chairman']) ok((await noticesFor(n)).length === 0, `${n} gets no reminder`);

  await sendReportNotices(at(day, '22:05'));
  await sendReportNotices(at(day, '22:10'));
  const head = (await noticesFor('head')).filter((n) => /not sent today/.test(n.title));
  ok(head.length === 1, 'the head is told once at 22:05');
  const names = head[0] ? head[0].message.split(', ') : [];
  ok(names.includes('silent') && !names.some((n) => ['sender', 'exempt', 'resting', 'demo_person', 'owner', 'chairman'].includes(n)),
    `the head's list names only who still has to send (${names.join(', ')})`);

  await clearNotices();
  for (const t of ['20:00', '21:15', '22:05']) await sendReportNotices(at(sunday, t));
  ok((await one(`SELECT COUNT(*)::int AS n FROM notifications WHERE type = 'timebox'`)).n === 0, 'nothing on Sunday');

  // Hospital tasks: a department business with editors.
  await db.query('INSERT INTO department_editors (business_id, user_id) VALUES ($1, $2)', [ids.hosp, ids.editor]);
  const dept = (await one(`INSERT INTO departments (business_id, name) VALUES ($1, 'Civil') RETURNING id`, [ids.hosp])).id;
  const task = async (business, title, assignee, department) => {
    const id = (await one(
      `INSERT INTO todos (business_id, created_by, assignee_id, title, due_date, review_state)
       VALUES ($1, $2, $3, $4, CURRENT_DATE, 'accepted') RETURNING id`, [business, ids.editor, assignee, title])).id;
    if (department) await db.query('INSERT INTO task_classifications (todo_id, department_id) VALUES ($1, $2)', [id, department]);
    if (assignee) await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $3)', [id, assignee, ids.editor]);
    return id;
  };
  const withLead = await task(ids.hosp, 'Lead task', ids.lead, dept);
  const noLead = await task(ids.hosp, 'No lead task', null, dept);
  await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $2), ($3, $2, $2) ON CONFLICT DO NOTHING', [withLead, ids.editor, noLead]);
  const shopTask = await task(ids.shop, 'Shop task', ids.silent, null);

  const listed = async (who) => {
    const r = await api(who, 'GET', '/todos');
    return new Set((r.body.todos || r.body).map((t) => t.id));
  };
  const plan = async (who) => JSON.stringify((await api(who, 'GET', '/me/plan')).body);
  let l = await listed('lead');
  ok(l.has(withLead) && !l.has(noLead), 'on: the lead sees their department task in the to-do lists, not the one without a lead');
  ok((await plan('lead')).includes('Lead task'), 'and in My work');
  ok(!(await listed('editor')).has(withLead), 'it is not on anyone else\'s personal list');
  ok((await listed('silent')).has(shopTask), 'other businesses are unchanged');

  const { notify } = require('../utils/notify');
  await notify([ids.editor], { type: 'todo_overdue', body: 'x', data: { todoId: withLead } });
  ok((await one(`SELECT user_id FROM notifications WHERE type = 'todo_overdue'`)).user_id === ids.lead, 'its overdue notice goes to the lead');

  await api('boss', 'PUT', '/report-settings', { dept_tasks_on_lead_list: false });
  l = await listed('lead');
  ok(!l.has(withLead), 'setting off: behaves as before');
  await api('boss', 'PUT', '/report-settings', { dept_tasks_on_lead_list: true });
}

const PHASES = [phase1];

(async () => {
  const server = app.listen(0);
  base = `http://localhost:${server.address().port}/api`;
  try {
    await setup();
    for (const phase of PHASES) await phase();
  } catch (err) {
    console.error(err);
    failed += 1;
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS');
  process.exit(failed ? 1 : 0);
})();
