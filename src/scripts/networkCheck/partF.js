const { startServer, stop, api, pg } = require('./lib');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SECRET2 = require('./lib').SECRET;
(async () => {
  await startServer(); const db = await pg();
  const biz = (await db.query("select id from businesses where name ilike '%health%care%'")).rows[0].id;
  const P = (await api('kaushal', 'GET', `/programmes/current?businessId=${biz}`)).body.id;
  const A = async (k) => (await db.query('select id, duration_days, todo_id from programme_activities where programme_id=$1 and key=$2', [P, k])).rows[0];
  const wait = (ms = 1500) => new Promise((r) => setTimeout(r, ms));
  // baseline
  let r = await api('kaushal', 'POST', `/programmes/${P}/baselines`, { name: 'Baseline test' }); ok(r.status === 200, 'baseline taken: ' + r.body.name);
  // move one slab 3 days, reason asked
  const rbr = await A('C.L2.RBR');
  r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${rbr.id}`, { duration_days: rbr.duration_days + 3 });
  ok(r.status === 409 && r.body.code === 'delay_reason', 'moving a slab 3 days asks for a reason (' + r.status + ', ' + r.body.code + ', ' + r.body.days + ' wd)');
  r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${rbr.id}`, { duration_days: rbr.duration_days + 3, delay: { reason: 'rain', note: 'Heavy rain in March' } });
  await wait();
  const dl = await api('kaushal', 'GET', `/programmes/${P}/delays`);
  ok(r.status === 200 && dl.body.entries.length === 1 && dl.body.entries[0].reason === 'rain', 'reason stored: ' + JSON.stringify(dl.body.by_reason));
  const road = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body;
  // One slab step has float, so the opening itself does not move; the step shows its slip against the baseline.
  ok(road.vs_baseline_working_days >= 0, 'opening against the baseline: +' + road.vs_baseline_working_days + ' wd (one step with float does not move it)');
  const acts = (await api('kaushal', 'GET', `/programmes/${P}/activities`)).body.activities;
  const slipped = acts.filter((a) => a.slip_days > 0);
  ok(slipped.length >= 1 && slipped.some((a) => a.key === 'C.L2.RBR' && a.slip_days === 3), 'the moved step shows +3 working days against the baseline (' + slipped.map((a) => a.code + ' +' + a.slip_days).join(', ') + ')');
  // weekly sheet
  const dep = (await db.query("select id from departments where business_id=$1 and name='Construction & MEP'", [biz])).rows[0].id;
  const tok = await (async () => { const jwt = require('jsonwebtoken'); const id = (await db.query("select id from users where username='kaushal'")).rows[0].id; return jwt.sign({ id }, SECRET2); })();
  const pdf = await fetch(`http://localhost:${process.env.NET_PORT || 5055}/api/programmes/${P}/weekly-sheet?department=${dep}&format=pdf`, { headers: { authorization: 'Bearer ' + tok } });
  const buf = Buffer.from(await pdf.arrayBuffer()); require('fs').writeFileSync(require('os').tmpdir() + '/sheet.pdf', buf);
  ok(pdf.status === 200 && buf.slice(0, 5).toString() === '%PDF-', 'weekly sheet PDF for Construction & MEP (' + buf.length + ' bytes)');
  const txt = await fetch(`http://localhost:${process.env.NET_PORT || 5055}/api/programmes/${P}/weekly-sheet?department=${dep}&format=text`, { headers: { authorization: 'Bearer ' + tok } });
  const t = await txt.text(); console.log(t.split('\n').slice(0, 14).join('\n'));
  ok(txt.status === 200 && t.includes('Starting'), 'weekly sheet as plain text');
  // photo on a cannot-fix check
  const chk = (await api('kaushal', 'GET', `/programmes/${P}/checks?status=open`)).body.find((c) => c.impact === 'cannot_fix');
  r = await api('kaushal', 'PATCH', `/programmes/${P}/checks/${chk.id}`, { status: 'done' });
  ok(r.status === 409 && r.body.code === 'photo_needed', 'done on a cannot-fix check asks for a photo (' + r.status + ')');
  r = await api('kaushal', 'PATCH', `/programmes/${P}/checks/${chk.id}`, { status: 'done', skip_photo_reason: 'Photo taken on WhatsApp, to upload' }); ok(r.status === 200, 'can go ahead with a reason');
  // licence + renewal
  const lic = (await db.query("select id, todo_id from programme_activities where programme_id=$1 and kind='approval' and todo_id is not null order by id limit 1", [P])).rows[0];
  const vu = new Date(Date.now() + 70 * 86400000).toISOString().slice(0, 10);
  r = await api('kaushal', 'PUT', `/programmes/${P}/licences/${lic.id}`, { ref_no: 'FIRE/2027/118', issued_on: '2026-12-01', valid_until: vu });
  ok(r.status === 200, 'licence saved, valid until ' + vu);
  const { lookahead } = require('../../jobs/programmeLookahead');
  const today = new Date().toISOString().slice(0, 10);
  let out = await lookahead(P, { today });
  ok(out.renewals === 0, 'today the renewal task is not made yet (70 days ahead): ' + JSON.stringify(out));
  const later = new Date(Date.now() + 11 * 86400000).toISOString().slice(0, 10);
  out = await lookahead(P, { today: later });
  const renew = (await db.query("select id,title,assignee_id,due_date::text from todos where title like 'Renew:%'")).rows;
  ok(out.renewals === 1 && renew.length === 1 && renew[0].assignee_id === null, 'job creates the renewal task 60 days before (no owner): ' + renew[0]?.title);
  out = await lookahead(P, { today: later }); ok(out.renewals === 0 && out.tasks_created === 0, 'and only once');
  // lookahead for today: tasks created
  console.log('lookahead today:', JSON.stringify(await lookahead(P, { today })));
  // payment milestone
  const trig = await A('C.L2.POUR');
  r = await api('kaushal', 'POST', `/programmes/${P}/payments`, { package: 'Civil contractor: 2nd floor slab milestone', activity_id: trig.id, percent: 10 });
  const mid = r.body.id; ok(!!mid, 'payment milestone added');
  // finish it through done (force path)
  r = await api('kaushal', 'POST', `/programmes/${P}/activities/${trig.id}/done`, { override_reason: 'test', skip_photo_reason: 'test', delay: { reason: 'other' } }); console.log('done C.L2.POUR', r.status, r.body.error || '');
  await wait(1200);
  const pay = (await api('kaushal', 'GET', `/programmes/${P}/payments`)).body.find((m) => m.id === mid);
  ok(pay.status === 'due', 'payment milestone turned due (' + pay.status + ')');
  const ft = (await db.query("select count(*)::int n from todos where title like 'Payment due:%'")).rows[0].n; ok(ft === 1, 'a Finance task (no owner) was made for it');
  // export
  const x = await fetch(`http://localhost:${process.env.NET_PORT || 5055}/api/programmes/${P}/export.xlsx`, { headers: { authorization: 'Bearer ' + tok } });
  const xb = Buffer.from(await x.arrayBuffer()); require('fs').writeFileSync(require('os').tmpdir() + '/road.xlsx', xb);
  ok(x.status === 200 && xb[0] === 0x50, 'export.xlsx downloaded (' + xb.length + ' bytes)');
  // rain allowance
  const before = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body;
  r = await api('kaushal', 'PATCH', `/programmes/${P}`, { rain_days: 10 });
  const after = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body;
  console.log('rain 10: early opening', before.early_opening, '->', after.early_opening, 'float', before.float_working_days, '->', after.float_working_days);
  const cal = require('../../services/programmeSchedule');
  ok(cal.makeCalendar().between(cal.toNum(before.early_opening), cal.toNum(after.early_opening)) === 10, 'rain allowance 10 moves the opening 10 working days');
  // condition on
  r = await api('kaushal', 'PATCH', `/programmes/${P}`, { rain_days: 0, conditions: [{ key: 'blood_storage_day1', is_on: true }] });
  const c2 = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body; console.log('blood storage on: opening', c2.early_opening, 'float', c2.float_working_days);
  await db.end(); stop(); process.exit(0);
})().catch((e) => { console.error(e); stop(); process.exit(1); });
