const { startServer, stop, api, pg } = require('./lib');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SECRET2 = require('./lib').SECRET;
(async () => {
  await startServer();
  const db = await pg();
  const biz = (await db.query("select id from businesses where name ilike '%health%care%'")).rows[0].id;
  const cur = await api('kaushal', 'GET', `/programmes/current?businessId=${biz}`); const P = cur.body.id; ok(P, 'current programme id ' + P);
  let r = await api('kaushal', 'GET', `/programmes/${P}/road`);
  ok(r.status === 200, 'road 200'); const road = r.body;
  console.log('road:', road.days_to_opening, 'days; early', road.early_opening, 'float', road.float_working_days, road.status, 'vs baseline', road.vs_baseline_working_days, 'critical', road.counts.critical);
  ok(road.early_opening === '2027-09-23' && road.float_working_days === 14, 'opening 2027-09-23, float 14');
  ok(road.counts.critical === 65, 'critical road 65 (got ' + road.counts.critical + ')');
  // outsider sees nothing
  r = await api('outsider', 'GET', `/programmes/${P}/road`); ok(r.status === 404, 'outsider gets 404 (' + r.status + ')');
  r = await api('ashok', 'GET', `/programmes/${P}/road`); ok(r.status === 200, 'business member sees it');
  // the 4 critical pre-pour tasks
  const t4 = (await db.query(`select t.id, t.title, a.id aid, a.key from todos t join programme_activities a on a.todo_id=t.id where a.key in ('GF.CELLAR','GF.EMBED','GF.LIFT','GF.SHAFT') and a.programme_id=$1 order by t.id`, [P])).rows;
  console.log('priority 1 tasks:', t4.map((x) => x.key).join(', '));
  ok(t4.length === 4, '4 critical pre-pour tasks');
  const target = (await db.query(`select a.id, a.key, a.name, a.todo_id from programme_activities a where a.programme_id=$1 and a.name ilike 'Ground floor slab (cellar roof): pour checklist signed%'`, [P])).rows[0];
  console.log('target:', target && target.key, target && target.name);
  let det = await api('kaushal', 'GET', `/programmes/${P}/activities/${target.id}`);
  console.log('before: ready?', det.body.ready, 'blockers', det.body.blockers.map((b) => b.key + ':' + b.status).join(','));
  for (const x of t4) {
    r = await api('kaushal', 'POST', `/todos/${x.id}/toggle`);
    console.log('tick', x.key, r.status);
  }
  await new Promise((r) => setTimeout(r, 1500));
  det = await api('kaushal', 'GET', `/programmes/${P}/activities/${target.id}`);
  console.log('after: ready?', det.body.ready, 'blockers', det.body.blockers.map((b) => b.key + ':' + b.status).join(','));
  console.log('only open predecessor now:', det.body.blockers.map((b) => b.key).join(','));
  for (const k of ['C.L1.RBR', 'C.L1.SHT']) { const a = (await db.query('select id from programme_activities where programme_id=$1 and key=$2', [P, k])).rows[0]; const x = await api('kaushal', 'POST', `/programmes/${P}/activities/${a.id}/done`, { skip_photo_reason: 'site photo later', delay: { reason: 'other' } }); console.log('done', k, x.status, x.body.error || ''); }
  await new Promise((r) => setTimeout(r, 1200));
  det = await api('kaushal', 'GET', `/programmes/${P}/activities/${target.id}`);
  ok(det.body.ready, 'pour checklist is ready to start (after the 4 ticks and the two in-progress steel/shuttering steps)'); ok(!!det.body.todo_id, 'and its task exists (todo ' + det.body.todo_id + ')');
  const acts4 = (await db.query(`select status from programme_activities where id = any($1)`, [t4.map((x) => x.aid)])).rows;
  ok(acts4.every((a) => a.status === 'done'), 'the 4 activities are done by the ticks');
  console.log('unblocks of the target (direct):', det.body.unblocks.direct.slice(0, 3).map((u) => u.code + ' ' + u.name.slice(0, 50)).join(' | '), 'downstream', det.body.unblocks.downstream_count, 'critical', det.body.unblocks.downstream_critical);
  // gate: start something with open predecessors
  const rb = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body.blocked.filter((x) => x.kind === 'work');
  const blocked = rb[0];
  r = await api('kaushal', 'POST', `/programmes/${P}/activities/${blocked.id}/start`, {});
  ok(r.status === 409 && r.body.code === 'gate_open' && r.body.blocking.length > 0, 'start with open predecessors -> 409 with the list (' + r.status + ', ' + (r.body.blocking || []).length + ' open)');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities/${blocked.id}/start`, { override_reason: 'Site team ready, material already there' });
  ok(r.status === 200, 'with a reason -> started');
  const ev = (await db.query(`select kind from programme_events where programme_id=$1 and ref=$2`, [P, blocked.id])).rows.map((e) => e.kind);
  ok(ev.includes('gate_override') && ev.includes('activity_started'), 'gate_override and activity_started logged');
  await api('kaushal', 'PATCH', `/programmes/${P}`, { gate_mode: 'block' });
  const blocked2 = rb[1];
  r = await api('ashok', 'POST', `/programmes/${P}/activities/${blocked2.id}/start`, { override_reason: 'x' }); ok(r.status === 403, 'block mode refuses a non-admin even with a reason (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities/${blocked2.id}/start`, { override_reason: 'Admin goes ahead' }); ok(r.status === 200, 'block mode lets an administrator go ahead');
  await api('kaushal', 'PATCH', `/programmes/${P}`, { gate_mode: 'warn' });
  // sensitivity
  for (const k of ['C.L2.RBR', 'C.L3.RBR', 'C.L4.RBR', 'C.L5.RBR', 'C.L6.RBR']) {
    const a = (await db.query(`select id, duration_days from programme_activities where programme_id=$1 and key=$2`, [P, k])).rows[0];
    r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${a.id}`, { duration_days: a.duration_days + 6, delay: { reason: 'design_change', note: 'sensitivity check' } }); if (r.status !== 200) console.log('patch', k, r.status, r.body);
  }
  await new Promise((r) => setTimeout(r, 2500));
  r = await api('kaushal', 'GET', `/programmes/${P}/road`);
  console.log('after +6 days on 5 slabs: early opening', r.body.early_opening, 'float', r.body.float_working_days, 'status', r.body.status, 'vs baseline', r.body.vs_baseline_working_days, 'proposals', r.body.date_proposals);
  ok(r.body.early_opening === '2027-10-21', 'opening moves to 2027-10-21');
  ok(r.body.date_proposals > 83, 'date proposals created (' + r.body.date_proposals + ')');
  const pr = await api('kaushal', 'GET', `/programmes/${P}/proposals`); const two = pr.body.slice(0, 2);
  r = await api('kaushal', 'POST', `/programmes/${P}/proposals/apply`, { ids: two.map((x) => x.id) });
  console.log('apply 2 proposals ->', JSON.stringify(r.body));
  const after = (await db.query('select id, due_date::text d from todos where id = any($1)', [two.map((x) => x.todo_id)])).rows;
  ok(r.body.applied === 2 && two.every((p) => after.find((a) => a.id === p.todo_id)?.d === p.to_date), 'the two due dates changed through the normal write path');
  const tl = (await db.query(`select kind from todo_events where todo_id = any($1) order by id desc limit 4`, [two.map((x) => x.todo_id)])).rows.map((e) => e.kind);
  console.log('timeline kinds:', tl.join(','));
  // delay cost worked example
  const slab = (await db.query(`select id from programme_activities where programme_id=$1 and key='C.L2.POUR'`, [P])).rows[0];
  r = await api('kaushal', 'GET', `/programmes/${P}/delay-cost?activity=${slab.id}&days=40`); console.log('delay cost 40d on L2 pour:', JSON.stringify({ float: r.body.float_days, slip: r.body.opening_slip_days, rs: r.body.rupees }));
  await db.end(); stop();
})().catch((e) => { console.error(e); stop(); process.exit(1); });
