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

async function phase2() {
  const { nowIn } = require('../utils/report');
  const tools = require('../services/voice/tools');
  console.log('== Phase 2: a reason for each unfinished task');
  // "Today", with every weekday counted and the lock out of the way, so the checks can run on any day.
  await api('boss', 'PUT', '/report-settings', { enabled: true, working_days: [1, 2, 3, 4, 5, 6, 7], lock_time: '23:59', start_date: nowIn().date, exempt_user_ids: [] });
  const today = nowIn().date;
  const make = async (who, n, done = false) => {
    const id = (await one(
      `INSERT INTO todos (created_by, assignee_id, title, due_date, is_done, done_at, status)
       VALUES ($1, $1, $2, $3, $4, CASE WHEN $4 THEN NOW() END, CASE WHEN $4 THEN 'done' ELSE 'todo' END) RETURNING id`,
      [ids[who], `${who} job ${n}`, today, done])).id;
    await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $2)', [id, ids[who]]);
    return id;
  };
  await user('worker', { business: ids.shop });
  const jobs = [];
  for (const n of [1, 2, 3, 4, 5]) jobs.push(await make('worker', n, n > 3));
  await api('worker', 'PUT', `/timebox/day/${today}`, { priorities: [{ text: 'worker job 1', todo_id: jobs[0] }] });
  await api('worker', 'PUT', `/timebox/day/${today}`, { priorities: [] });

  const day = await api('worker', 'GET', `/timebox/day/${today}`);
  ok(day.body.needs_reason?.length === 3 && day.body.done_count === 2, 'the server lists 3 unfinished and 2 done, though the box was emptied');
  const refused = await api('worker', 'POST', `/timebox/day/${today}/send`, {});
  ok(refused.status === 400 && refused.body.missing.map((m) => m.text).join() === 'worker job 1,worker job 2,worker job 3', 'sending is refused and names the other 3');
  const reasons = day.body.needs_reason.map((i) => ({ key: i.key, reason: `Waiting on the supplier (${i.text})` }));
  ok((await api('worker', 'POST', `/timebox/day/${today}/send`, { reasons: reasons.slice(1) })).status === 400, 'two reasons of three are not enough');
  ok((await api('worker', 'POST', `/timebox/day/${today}/send`, { reasons })).status === 200, 'with 3 reasons it sends');
  const seen = await api('head', 'GET', `/timebox/day/${today}?user_id=${ids.worker}`);
  ok(seen.body.items?.filter((i) => i.done).length === 2 && seen.body.items.filter((i) => !i.done && i.reason).length === 3, 'the manager sees 2 done and 3 reasons');
  const timeline = await api('worker', 'GET', `/todos/${jobs[0]}/timeline`);
  ok(JSON.stringify(timeline.body).includes('Waiting on the supplier (worker job 1)') && JSON.stringify(timeline.body).includes('not_done'), 'the reason is in the task timeline');

  await user('talker', { business: ids.shop });
  await make('talker', 1);
  const ctx = {
    actor: { id: ids.talker },
    call: async (method, path, body) => { const r = await api('talker', method, path, body); return { status: r.status, data: r.body }; },
  };
  let asked = null;
  try { await tools.prepare(ctx, 'submit_daily_report', {}); } catch (e) { asked = e; }
  ok(asked?.code === 'missing' && asked.message.includes('talker job 1'), 'voice asks why before sending');
  const ready = await tools.prepare(ctx, 'submit_daily_report', { reasons: [{ task: 'talker job 1', reason: 'Power cut' }] });
  await tools.perform(ctx, 'submit_daily_report', ready.args);
  ok((await one('SELECT reason FROM daily_report_items WHERE user_id = $1', [ids.talker]))?.reason === 'Power cut', 'then sends, with the reason');

  await api('boss', 'PUT', '/report-settings', { enabled: false });
  await user('plain', { business: ids.shop });
  await make('plain', 1);
  ok((await api('plain', 'GET', `/timebox/day/${today}`)).body.needs_reason === undefined, 'off: no reasons are asked for');
}

async function phase3() {
  const { nowIn, clock } = require('../utils/report');
  const { lockDays } = require('../services/report');
  console.log('== Phase 3: lock at 10 PM, no reopening');
  const today = nowIn().date;
  const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const yesterday = shift(today, -1);
  await db.query('DELETE FROM report_locks; ');
  await db.query('DELETE FROM daily_report_days');
  await api('boss', 'PUT', '/report-settings', { enabled: true, lock_time: '22:00', working_days: [1, 2, 3, 4, 5, 6, 7], start_date: yesterday });
  await db.query("UPDATE users SET created_at = NOW() - INTERVAL '10 days'");
  for (const u of ['early', 'late', 'absent', 'off']) await user(u, { business: ids.shop });
  await db.query("UPDATE users SET created_at = NOW() - INTERVAL '10 days'");
  await db.query('INSERT INTO streak_rests (user_id, day) VALUES ($1, $2)', [ids.off, today]);

  clock.now = () => at(today, '21:59');
  for (const u of ['early', 'late']) await api(u, 'PUT', `/timebox/day/${today}`, { priorities: [{ text: 'Visit the site', done: true }] });
  ok((await api('early', 'POST', `/timebox/day/${today}/send`, {})).status === 200, '21:59 sends');
  clock.now = () => at(today, '22:00');
  const refused = await api('late', 'POST', `/timebox/day/${today}/send`, {});
  ok(refused.status === 409 && /locked/.test(refused.body.error), '22:00 is refused by the API');
  ok((await api('late', 'PUT', `/timebox/day/${today}`, { priorities: [] })).status === 409, 'and so is saving the box');
  ok((await api('late', 'PUT', `/timebox/day/${today}/report`, { report: { impact: 'x' } })).status === 409, 'and saving the day report');
  ok((await api('late', 'POST', `/timebox/day/${today}/report/generate`, {})).status === 409, 'and generating it');
  ok((await api('late', 'POST', `/timebox/day/${yesterday}/send`, {})).status === 409, "yesterday's unsent report is refused");
  ok((await api('late', 'POST', `/timebox/day/${today}/move`, { to: yesterday })).status === 409, 'a move is refused');
  ok((await api('late', 'PUT', `/timebox/day/${shift(today, 1)}`, { priorities: [{ text: 'Plan' }] })).status === 200, 'planning tomorrow still works');

  await Promise.all([lockDays(), lockDays()]);
  await lockDays();
  const rows = async (name, day) => (await db.query('SELECT status, filled_late, locked_at FROM daily_report_days WHERE user_id = $1 AND day = $2', [ids[name], day])).rows;
  const absent = await rows('absent', today);
  ok(absent.length === 1 && absent[0].status === 'missed' && !absent[0].filled_late, 'someone who did not send has exactly one missed row');
  const sent = await rows('early', today);
  ok(sent.length === 1 && sent[0].status === 'sent' && sent[0].locked_at, 'the sender has one sent row, marked locked');
  ok((await rows('off', today)).length === 0, 'a resting person has none');
  ok((await rows('absent', yesterday))[0]?.filled_late === true, 'the day the server did not close is filled and flagged late');
  const team = await api('head', 'GET', `/timebox/team?date=${today}`);
  ok(team.body.people.find((p) => p.id === ids.absent)?.status === 'missed', 'the team list shows Missed');

  clock.now = () => at(shift(today, 1), '21:00');
  ok((await api('late', 'PUT', `/timebox/day/${shift(today, 1)}`, { priorities: [{ text: 'Plan' }] })).status === 200, 'lock at 22:00: 21:00 is still open');
  await api('boss', 'PUT', '/report-settings', { lock_time: '21:00' });
  ok((await api('late', 'PUT', `/timebox/day/${shift(today, 1)}`, { priorities: [] })).status === 409, 'changing lock_time to 21:00 works at once');

  await api('boss', 'PUT', '/report-settings', { enabled: false, lock_time: '22:00' });
  clock.now = () => new Date();
  ok((await api('late', 'PUT', `/timebox/day/${yesterday}`, { priorities: [{ text: 'Old' }] })).status === 200, "off: yesterday's box can still be changed, as before");
}

async function phase4() {
  const { clock } = require('../utils/report');
  const { lockDays } = require('../services/report');
  const carry = require('../jobs/carryForward');
  console.log('== Phase 4: unfinished work carries to the next working day');
  // A fixed future week: Mon 2027-02-01 ... Sat 06, Sun 07, Mon 08.
  const [mon, tue, wed, sat, nextMon] = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-06', '2027-02-08'];
  await api('boss', 'PUT', '/report-settings', { enabled: true, lock_time: '22:00', working_days: [1, 2, 3, 4, 5, 6], start_date: mon, exempt_user_ids: [] });
  await user('carrier', { business: ids.shop });
  await db.query("UPDATE users SET created_at = NOW() - INTERVAL '10 days'");
  const make = async (title, due) => {
    const id = (await one(`INSERT INTO todos (created_by, assignee_id, title, due_date) VALUES ($1, $1, $2, $3) RETURNING id`, [ids.carrier, title, due])).id;
    await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $2)', [id, ids.carrier]);
    return id;
  };
  const a = await make('Carry A', mon);
  const b = await make('Carry B', mon);
  const box = async (day) => (await api('carrier', 'GET', `/timebox/day/${day}`)).body;
  const texts = (d) => [...d.box.priorities, ...d.box.brain_dump].map((x) => x.text).sort().join();

  clock.now = () => at(mon, '18:00');
  await api('carrier', 'PUT', `/timebox/day/${mon}`, { priorities: [{ text: 'Typed thing' }] });
  clock.now = () => at(mon, '22:00');
  await lockDays();
  clock.now = () => at(tue, '09:00');
  let d = await box(tue);
  ok(texts(d) === 'Carry A,Carry B,Typed thing', 'Monday\'s unfinished tasks and the typed line are in Tuesday\'s box');
  ok(d.carried[`t${a}`] === 1 && d.carried['x:typed thing'] === 1, 'shown as carried 1 day');
  ok((await box(tue)).box.priorities.length === d.box.priorities.length, 'reading again adds nothing');
  await api('carrier', 'PUT', `/timebox/day/${tue}`, { priorities: d.box.priorities.filter((p) => p.todo_id !== b), brain_dump: [] });
  ok(!texts(await box(tue)).includes('Carry B'), 'something removed from the box is not put back');
  ok((await one('SELECT due_date::text AS d FROM todos WHERE id = $1', [a])).d === mon, 'due dates are unchanged');

  clock.now = () => at(tue, '22:00');
  await lockDays();
  await db.query("UPDATE todos SET is_done = TRUE, status = 'done', done_at = $2 WHERE id = $1", [b, at(tue, '23:00')]);
  clock.now = () => at(wed, '09:00');
  await api('carrier', 'PUT', `/timebox/day/${wed}`, { priorities: [{ text: 'My own plan' }] });
  d = await box(wed);
  ok(d.box.priorities[0].text === 'My own plan', 'an existing plan is left as it was');
  ok(d.carried[`t${a}`] === 2, 'still unfinished on Wednesday: carried 2 days');
  ok(!texts(d).includes('Carry B'), 'a finished task disappears');

  for (const day of [wed, '2027-02-04', '2027-02-05', sat]) { clock.now = () => at(day, '22:00'); await lockDays(); }
  clock.now = () => at(nextMon, '09:00');
  ok(texts(await box(nextMon)).includes('Carry A'), 'Saturday carries to Monday');

  // The carry job: one morning message per person, run twice.
  await db.query('DELETE FROM notifications');
  await db.query('DELETE FROM work_carry');
  const today = require('../utils/recurrence').todayInAppZone();
  clock.now = () => new Date();
  await api('boss', 'PUT', '/report-settings', { working_days: [1, 2, 3, 4, 5, 6, 7], start_date: today });
  await db.query('UPDATE todos SET due_date = $2 WHERE id = $1', [a, today]);
  await make('Carry C', today);
  const settings = await carry.loadSettings();
  await carry.closeDay(today, settings);
  await carry.closeDay(today, settings);
  ok((await one('SELECT COUNT(*)::int AS n FROM work_carry WHERE person_id = $1', [ids.carrier])).n === 2, 'the job carries personal tasks too, without duplicates');
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await carry.remind(tomorrow, settings);
  await carry.remind(tomorrow, settings);
  const msgs = (await db.query(`SELECT data FROM notifications WHERE user_id = $1 AND type = 'work_carried'`, [ids.carrier])).rows;
  ok(msgs.length === 1 && msgs[0].data.screen === 'Timebox', 'one morning message, opening the Timebox');
  await api('boss', 'PUT', '/report-settings', { enabled: false });
}

async function phase5() {
  const { clock } = require('../utils/report');
  const { followUpQuiet } = require('../jobs/followUp');
  console.log('== Phase 5: follow up after 2 days of no action');
  const [mon, tue, wed, thu, fri, sun] = ['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-07'];
  await api('boss', 'PUT', '/report-settings', { enabled: true, working_days: [1, 2, 3, 4, 5, 6], start_date: mon });
  await db.query('UPDATE todos SET is_done = TRUE, status = \'done\'');
  await db.query('DELETE FROM work_carry');
  await user('quiet', { business: ids.shop });
  await user('busy', { business: ids.shop });
  const make = async (who, title) => {
    const id = (await one(`INSERT INTO todos (business_id, created_by, assignee_id, title, due_date, review_state, created_at)
      VALUES ($1, $2, $2, $3, $4, 'accepted', $5) RETURNING id`, [ids.shop, ids[who], title, mon, at(mon, '09:00')])).id;
    await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $2)', [id, ids[who]]);
    return id;
  };
  const one1 = await make('quiet', 'Quiet task');
  for (let i = 0; i < 27; i += 1) await make('busy', `Busy ${i}`);
  const notices = async (who, type = 'todo_stale') => (await db.query('SELECT title, message FROM notifications WHERE user_id = $1 AND type = $2', [ids[who], type])).rows;
  const tick = async (day) => { await followUpQuiet(at(day, '15:00')); await followUpQuiet(at(day, '15:30')); };
  await db.query('DELETE FROM notifications');

  await tick(tue);
  ok((await notices('quiet')).length === 0, 'after 1 working day: nothing yet');
  await tick(sun);
  ok((await notices('quiet')).length === 0, 'nothing goes out on Sunday');
  await tick(wed);
  ok((await notices('quiet')).length === 1, 'untouched for 2 working days: one notice');
  ok((await notices('busy')).length === 1 && /27 tasks/.test((await notices('busy'))[0].title), '27 open tasks: one message, not 27');
  await tick(thu);
  ok((await notices('quiet')).length === 1, 'the same silence is not repeated');
  ok((await notices('head', 'task_escalated')).length === 0, 'the manager is not told yet');
  await tick(fri);
  const told = await notices('head', 'task_escalated');
  ok(told.length === 1 && told[0].message.includes('Quiet task'), 'at 4 days the manager is told once');
  await tick('2027-03-06');
  ok((await notices('head', 'task_escalated')).length === 1, 'and only once');

  const team = await api('head', 'GET', '/monitor/overview');
  const busyRow = team.body.people.find((p) => p.id === ids.busy);
  ok(Array.isArray(busyRow?.no_action), 'the team monitor returns a No action list per person');

  const logged = await api('quiet', 'POST', `/todos/${one1}/communications`, { channel: 'call', notes: 'Spoke to them' });
  ok(logged.status === 201, 'a call can be logged on a task with no vendor');
  ok((await one('SELECT COUNT(*)::int AS n FROM vendors')).n === 0, 'no vendor record is created');
  await db.query('UPDATE vendor_communications SET created_at = $2 WHERE todo_id = $1', [one1, at('2027-03-08', '12:00')]);
  await db.query(`UPDATE todo_events SET created_at = $2 WHERE todo_id = $1`, [one1, at('2027-03-08', '12:00')]);
  await db.query('ALTER TABLE todos DISABLE TRIGGER trg_todos_acted_at');
  await db.query('UPDATE todos SET acted_at = NULL WHERE id = $1', [one1]);
  await db.query('ALTER TABLE todos ENABLE TRIGGER trg_todos_acted_at');
  await db.query('DELETE FROM notifications');
  await tick('2027-03-09');
  ok((await notices('quiet')).length === 0, 'logging a call resets the count');
  await tick('2027-03-10');
  ok((await notices('quiet')).length === 1, 'and 2 quiet days later there is one new notice');
  const stamp = async () => (await one('SELECT acted_at FROM todos WHERE id = $1', [one1])).acted_at;
  await db.query('UPDATE todos SET last_overdue_notification_at = NOW() WHERE id = $1', [one1]);
  ok((await stamp()) === null, 'a system stamp on the task does not count as action');
  await db.query("UPDATE todos SET notes = 'changed' WHERE id = $1", [one1]);
  ok((await stamp()) !== null, 'a real change does');
  clock.now = () => new Date();
  await api('boss', 'PUT', '/report-settings', { enabled: false });
}

async function phase6() {
  console.log('== Phase 6: my record and take over');
  const mine = await api('worker', 'GET', '/report-days');
  ok(mine.status === 200 && mine.body.days.length > 0, 'I can read my own record');
  ok((await api('head', 'GET', `/report-days?user_id=${ids.worker}`)).status === 200, 'my head can read it');
  ok((await api('silent', 'GET', `/report-days?user_id=${ids.worker}`)).status === 404, 'a peer cannot');
  ok((await api('worker', 'GET', `/report-days?user_id=${ids.head}`)).status === 404, 'nor can someone junior');
  const rows = (await db.query(`SELECT status FROM daily_report_days WHERE user_id = $1 AND day > $2::date - 30 AND day <= $2::date`,
    [ids.worker, require('../utils/report').nowIn().date])).rows;
  const c = mine.body.counts['30'];
  ok(c.sent === rows.filter((r) => r.status === 'sent').length && c.missed === rows.filter((r) => r.status === 'missed').length, `the counts match the rows (${c.sent} sent, ${c.missed} missed)`);

  await user('giver', { business: ids.shop, designation: 'head' });
  await user('owner2', { business: ids.shop });
  const id = (await one(`INSERT INTO todos (business_id, created_by, assignee_id, title, review_state, status) VALUES ($1, $2, $3, 'Fix the pump', 'accepted', 'in_progress') RETURNING id`,
    [ids.shop, ids.giver, ids.owner2])).id;
  await db.query('INSERT INTO todo_members (todo_id, user_id, added_by) VALUES ($1, $2, $3)', [id, ids.owner2, ids.giver]);
  await db.query(`INSERT INTO todos (business_id, created_by, parent_id, title, review_state) VALUES ($1, $2, $3, 'Buy a seal', 'accepted')`, [ids.shop, ids.giver, id]);
  await api('owner2', 'POST', `/todos/${id}/communications`, { channel: 'call', notes: 'Asked for a seal' });
  const info = await api('giver', 'GET', `/todos/${id}/handover`);
  ok(info.status === 200 && info.body.contacts.length === 1 && info.body.subtasks.length === 1, 'the handover shows the contacts and open sub-tasks');
  const take = (who, body) => api(who, 'POST', `/todos/${id}/assign`, { user_id: ids[who], takeover: true, ...body });
  ok((await take('giver', {})).status === 400, 'take over without a note is refused');
  ok((await take('demo_person', { note: 'mine now' })).status === 404, 'someone outside the business cannot');
  const done = await take('giver', { note: 'Covering while they are on site' });
  ok(done.status === 200 && done.body.todo.assignee_id === ids.giver, 'with a note it is mine');
  ok((await one('SELECT assignee_id FROM todos WHERE id = $1', [id])).assignee_id === ids.giver, 'and no longer theirs');
  ok(!!(await one(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'todo_transferred'`, [ids.owner2])), 'they are told');
  ok((await one('SELECT COUNT(*)::int AS n FROM vendor_communications WHERE todo_id = $1', [id])).n === 1
    && !!(await one(`SELECT 1 FROM todo_comments WHERE todo_id = $1 AND body LIKE 'Took this over:%'`, [id])), 'history is intact and the note is on the task');
  // A personal to-do of someone else: no can_assign at all.
  const personal = (await one(`INSERT INTO todos (created_by, assignee_id, title) VALUES ($1, $1, 'Own thing') RETURNING id`, [ids.owner2])).id;
  ok((await api('silent', 'POST', `/todos/${personal}/assign`, { user_id: ids.silent, takeover: true, note: 'give it' })).status === 404, 'without permission the server refuses');
}

async function phase7() {
  const { clock, nowIn } = require('../utils/report');
  const { sendPlateNotices } = require('../jobs/dailyReport');
  console.log('== Phase 7: on your plate today, and team insights');
  clock.now = () => new Date();
  const today = nowIn().date;
  await db.query('DELETE FROM report_locks');
  await db.query('DELETE FROM notifications');
  await api('boss', 'PUT', '/report-settings', { enabled: true, lock_time: '23:59', own_time: '11:00', working_days: [1, 2, 3, 4, 5, 6, 7], start_date: today });
  await user('plater', { business: ids.shop });
  const make = async (title) => (await one(`INSERT INTO todos (business_id, created_by, assignee_id, title, due_date, review_state) VALUES ($1, $2, $3, $4, $5, 'accepted') RETURNING id`,
    [ids.shop, ids.head, ids.plater, title, today])).id;
  const x = await make('Order the valves');
  const y = await make('Call the supplier');
  let d = (await api('plater', 'GET', `/timebox/day/${today}`)).body;
  ok(d.plate?.length === 2 && d.plate.every((p) => !p.stance), 'the two tasks are on the plate, not picked up');
  await sendPlateNotices(at(today, '12:00'));
  await sendPlateNotices(at(today, '12:05'));
  ok((await one(`SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'timebox'`, [ids.plater])).n === 1, 'one reminder to pick them up');
  const own = (body) => api('plater', 'POST', `/timebox/day/${today}/own`, body);
  ok((await own({ todo_id: y, stance: 'not_today' })).status === 400, '"Not today" without a reason is refused');
  ok((await own({ todo_id: x, stance: 'own' })).status === 200 && (await own({ todo_id: y, stance: 'not_today', note: 'Supplier is closed' })).status === 200, 'own one, put one off');
  d = (await api('plater', 'GET', `/timebox/day/${today}`)).body;
  ok(d.needs_reason.find((i) => i.todo_id === y)?.reason === 'Supplier is closed', 'the morning reason is filled in at the end of the day');
  const over = (await api('head', 'GET', '/monitor/overview')).body.insights;
  ok(over.per_person[ids.plater].plate === 2 && over.per_person[ids.plater].picked === 2, 'the manager sees what was picked up');
  ok(Array.isArray(over.needs_you) && over.flow.length === 6, 'insights carry what needs the manager and six weeks of flow');
  await api('boss', 'PUT', '/report-settings', { enabled: false, lock_time: '22:00', own_time: '11:00' });
  ok((await api('head', 'GET', '/monitor/overview')).body.insights.accountability === false, 'off: insights still load, without report data');
}

const PHASES = [phase1, phase2, phase3, phase4, phase5, phase6, phase7];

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
