// Checks for the fixes after the code review (migration 117): delay cost, editor scope, vendor checks, repaired data, the
// tick gate, department tasks off personal lists, check sign-off, glossary. Local scratch database only.
const { startServer, stop, api, pg } = require('./lib');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  await startServer();
  const db = await pg();
  const prog = require('../../services/programme');
  const biz = (await db.query("select id from businesses where name ilike '%health%care%'")).rows[0].id;
  const P = (await api('kaushal', 'GET', `/programmes/current?businessId=${biz}`)).body.id;
  const programme = (await db.query('select opening_date::text d, cost_per_day, rain_days from programmes where id = $1', [P])).rows[0];
  console.log('programme', P, 'target', programme.d, 'cost/day', programme.cost_per_day, 'rain', programme.rain_days);

  // 1. Delay cost: a step with float does not move the opening; four more days on every slab does, by the days past the target.
  const h505 = (await db.query(`select id from programme_activities where programme_id=$1 and key='H505'`, [P])).rows[0];
  let r = await api('kaushal', 'GET', `/programmes/${P}/delay-cost?activity=${h505.id}&days=20`);
  console.log('H505 +20 ->', JSON.stringify({ slip: r.body.opening_slip_days, rupees: r.body.rupees, new: r.body.new_early_opening, target: r.body.target_opening }));
  ok(r.status === 200 && r.body.opening_slip_days === 0 && r.body.rupees === 0, 'H505 + 20 days: slip 0 and Rs 0');
  ok(r.body.new_early_opening === '2027-10-09' || r.body.new_early_opening <= r.body.target_opening, 'H505 + 20 days: the opening stays on or before the target (' + r.body.new_early_opening + ')');
  const slabs = (await db.query(`select id from programme_activities where programme_id=$1 and key ~ '^C\\.L[2-6]\\.RBR$'`, [P])).rows;
  const w = await prog.whatIf(P, slabs.map((s) => ({ id: s.id, days: 4 })));
  console.log('slabs +4 ->', JSON.stringify(w));
  ok(w.early_opening === '2027-10-12' && w.slip_past_target === 2, 'four extra days per slab: opening 2027-10-12, 2 working days past the target');
  ok(Math.round(w.slip_past_target * Number(programme.cost_per_day)) === 328768, 'and the cost is Rs 3,28,768 (' + Math.round(w.slip_past_target * Number(programme.cost_per_day)) + ')');

  // 2. Editors: department tasks only, and they cannot make more editors.
  const dept = (await db.query(`select t.id from todos t where t.business_id=$1 and hierarchy_task_department(t.id) is not null order by t.id limit 1`, [biz])).rows[0].id;
  const plain = (await db.query(`select t.id from todos t where t.business_id=$1 and hierarchy_task_department(t.id) is null and t.parent_id is null order by t.id limit 1`, [biz])).rows[0];
  r = await api('vamsi_krishna', 'GET', `/todos/${dept}`); ok(r.status === 200, 'an editor who is not a member sees a department task (' + r.status + ')');
  if (plain) { r = await api('vamsi_krishna', 'GET', `/todos/${plain.id}`); ok(r.status === 404, 'but not a task outside the departments (' + r.status + ')'); }
  const idOf = async (u) => (await db.query('select id from users where username=$1', [u])).rows[0].id;
  const siteId = await idOf('siteeng'); const outId = await idOf('outsider');
  r = await api('kaushal', 'POST', '/department-tools/editors', { business_id: biz, user_id: siteId }); ok(r.status === 200, 'leadership adds an editor');
  r = await api('siteeng', 'POST', '/department-tools/editors', { business_id: biz, user_id: outId }); ok(r.status === 403, 'an editor (not a manager) cannot add another editor (' + r.status + ')');
  r = await api('siteeng', 'GET', `/programmes/${P}/road`); ok(r.status === 200, 'the new editor sees the road at once (the cache is cleared)');
  await api('kaushal', 'DELETE', `/department-tools/editors?business_id=${biz}&user_id=${siteId}`);
  r = await api('vamsi_krishna', 'GET', `/programmes/${P}/road`); ok(r.status === 200, 'an editor still reads and works the road to opening');

  // 3. Vendor: a quote from another category is a plain not-found; opening a vendor does not set it.
  const quote = (await db.query(`select q.id, q.todo_id from task_quotes q order by q.id limit 1`)).rows[0];
  if (quote) {
    const top = (await db.query(`with recursive up as (select id, parent_id from todos where id=$1 union all select p.id, p.parent_id from todos p join up on up.parent_id=p.id) select id from up where parent_id is null`, [quote.todo_id])).rows[0].id;
    const other = (await db.query(`select t.id from todos t where t.business_id=$1 and t.id <> $2 and t.parent_id is not null and hierarchy_task_department(t.id) is not null and t.id not in (with recursive d as (select id from todos where id=$2 union all select c.id from todos c join d on c.parent_id=d.id) select id from d) order by t.id limit 1`, [biz, top])).rows[0];
    r = await api('kaushal', 'POST', `/department-tools/tasks/${other.id}/current-vendor`, { quote_id: quote.id }); ok(r.status === 404, 'a quote of another category cannot be used (' + r.status + ')');
    r = await api('kaushal', 'POST', `/department-tools/tasks/${other.id}/vendor-profile`, { quote_id: quote.id }); ok(r.status === 404, 'nor opened from another category (' + r.status + ')');
    r = await api('kaushal', 'POST', `/department-tools/tasks/${quote.todo_id}/vendor-profile`, { quote_id: quote.id });
    const wf = (await db.query('select workflow from todos where id=$1', [quote.todo_id])).rows[0].workflow || {};
    ok(r.status === 200 && r.body.vendor_id && !wf.vendor_id, 'opening a vendor profile makes it but does not set the current vendor');
    r = await api('kaushal', 'POST', `/department-tools/tasks/${quote.todo_id}/current-vendor`, { quote_id: quote.id }); ok(r.status === 200, '"Set as current vendor" does');
  }

  // 4. Repaired data (migration 117).
  const ll = (await api('kaushal', 'GET', `/programmes/${P}/long-lead`)).body;
  ok(ll.length === 11 && ll.every((l) => l.category_todo_id), 'all 11 long-lead orders are linked to their category (' + ll.filter((l) => l.category_todo_id).length + ')');
  ok(ll.reduce((n, l) => n + l.quotes.length, 0) > 0, 'with their quotes (' + ll.reduce((n, l) => n + l.quotes.length, 0) + ')');
  const lost = (await db.query(`select count(*)::int n from programme_date_proposals p join todos t on t.id=p.todo_id where p.programme_id=$1 and p.status='dismissed' and p.decided_by is null and t.due_date is null and not t.is_done`, [P])).rows[0].n;
  ok(lost === 0, 'no proposal for a task with no due date is dismissed by itself (' + lost + ')');
  const waits = (await db.query(`select count(*)::int n from todos t join programme_activities a on a.todo_id=t.id where a.programme_id=$1 and starts_with(t.notes, a.name || E'\\nWaits for: ')`, [P])).rows[0].n;
  ok(waits === 0, 'no frozen "Waits for" line is left in the notes');
  const recs = (await db.query(`select count(*)::int n from todos where business_id=$1 and notes like '%--- Records (moved from tasks, 20 Dec 2026) ---%'`, [biz])).rows[0].n;
  ok(recs >= 1, 'record items are in their category notes (' + recs + ' categories)');
  const bin = (await db.query(`select count(*)::int n from deleted_rows where table_name='todos'`)).rows[0].n; ok(bin >= 8, 'and the 8 tasks are in the recycle bin (' + bin + ')');
  ok((await db.query(`select count(*)::int n from glossary_terms`)).rows[0].n === 119, 'the glossary has 119 terms');

  // 5. The gate on a tick: a step with open predecessors asks for a reason, from the task tick and from the Kanban.
  const blocked = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body.blocked.filter((x) => x.kind === 'work' && x.status === 'open');
  const pick = (await db.query(`select a.id, a.todo_id from programme_activities a where a.id = any($1) and a.todo_id is not null order by a.id limit 2`, [blocked.map((b) => b.id)])).rows;
  if (pick.length === 2) {
    r = await api('kaushal', 'POST', `/todos/${pick[0].todo_id}/toggle`); ok(r.status === 409 && r.body.code === 'gate_open' && (r.body.blocking || []).length > 0, 'ticking a blocked step: 409 gate_open with the list (' + r.status + ')');
    r = await api('kaushal', 'POST', `/todos/${pick[0].todo_id}/toggle`, { override_reason: 'Done on site already' }); ok(r.status === 200, 'with a reason it goes through (' + r.status + ')');
    ok((await db.query(`select 1 from programme_events where programme_id=$1 and kind='gate_override' and ref=$2`, [P, pick[0].id])).rowCount > 0, 'and the reason is logged');
    const doneLabel = (await db.query(`select l.id from department_status_labels l join departments d on d.id=l.department_id where d.business_id=$1 and l.maps_to='done' limit 1`, [biz])).rows[0].id;
    r = await api('kaushal', 'POST', `/department-tools/tasks/${pick[1].todo_id}/card`, { label_id: doneLabel }); ok(r.status === 409 && r.body.code === 'gate_open', 'the Kanban move to Done asks too (' + r.status + ')');
    r = await api('kaushal', 'POST', `/department-tools/tasks/${pick[1].todo_id}/card`, { label_id: doneLabel, override_reason: 'Checked by phone' }); ok(r.status === 200, 'and goes through with a reason (' + r.status + ')');
  }

  // 6. Department tasks never reach Inbox, Today, Upcoming or Assigned, whoever is set as lead.
  const lead = (await db.query(`select id from users where username='kaushal'`)).rows[0].id;
  await db.query('update todos set assignee_id=$1 where id=$2', [lead, dept]);
  r = await api('kaushal', 'GET', '/todos');
  const list = (r.body.todos || r.body || []);
  const ids = list.map((t) => t.id);
  const deptIds = (await db.query(`select id from todos where business_id=$1 and hierarchy_task_department(id) is not null`, [biz])).rows.map((x) => x.id);
  ok(Array.isArray(list) && !ids.some((id) => deptIds.includes(id)), 'GET /todos holds no department task, even with a lead set (' + ids.length + ' tasks)');

  // 7. Signing off a check is for leadership and editors.
  const chk = (await db.query(`select id from programme_checks where programme_id=$1 and status='open' order by id limit 1`, [P])).rows[0];
  r = await api('ashok', 'PATCH', `/programmes/${P}/checks/${chk.id}`, { status: 'na', na_reason: 'test' }); ok(r.status === 403, 'a member cannot sign off a check (' + r.status + ')');
  r = await api('vamsi_krishna', 'PATCH', `/programmes/${P}/checks/${chk.id}`, { status: 'na', na_reason: 'test' }); ok(r.status === 200, 'an editor can (' + r.status + ')');

  // 9. Add a step the plan missed: the step and its task together, linked, and the plan worked out again.
  const cat = (await db.query(`select t.id, c.department_id from todos t join task_classifications c on c.todo_id=t.id where t.business_id=$1 and t.parent_id is null and c.department_id is not null order by t.id limit 1`, [biz])).rows[0];
  const pre = (await db.query(`select id, key from programme_activities where programme_id=$1 and key='C.L1.RBR'`, [P])).rows[0];
  const post = (await db.query(`select id from programme_activities where programme_id=$1 and key='C.L1.POUR'`, [P])).rows[0];
  const before = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body;
  r = await api('ashok', 'POST', `/programmes/${P}/activities`, { name: 'x', department_id: cat.department_id, category_todo_id: cat.id }); ok(r.status === 403, 'a member cannot add a step (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities`, { name: '', department_id: cat.department_id, category_todo_id: cat.id }); ok(r.status === 400, 'a step needs a name (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities`, { name: 'Extra shuttering inspection', department_id: cat.department_id, category_todo_id: cat.id, duration_days: 6, waits_for: [pre.id], unblocks: [post.id] });
  console.log('added ->', JSON.stringify(r.body));
  ok(r.status === 200 && r.body.todo_id && r.body.key.startsWith('NEW.') && r.body.code, 'step and task made together, with a code (' + r.body.code + ')');
  const added = r.body;
  const link = (await db.query('select count(*)::int n from programme_links where programme_id=$1 and ((pred_id=$2 and succ_id=$3) or (pred_id=$3 and succ_id=$4))', [P, pre.id, added.id, post.id])).rows[0].n;
  ok(link === 2, 'it waits for the one before and holds up the one after');
  const act = (await db.query('select early_start, early_finish from programme_activities where id=$1', [added.id])).rows[0];
  ok(!!act.early_finish, 'its dates are worked out at once');
  const due = (await db.query('select due_date::text d from todos where id=$1', [added.todo_id])).rows[0].d; ok(due === added.early_finish, 'its due date is its work date (' + due + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities`, { name: 'Loop', department_id: cat.department_id, category_todo_id: cat.id, waits_for: [post.id], unblocks: [pre.id] }); ok(r.status === 409, 'a step that would make a loop is refused (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/activities`, { name: 'Alone', department_id: cat.department_id, category_todo_id: cat.id, duration_days: 3 });
  ok(r.status === 200 && r.body.moves_the_opening === false && /cannot move the opening/.test(r.body.note), 'a step with nothing after it says it cannot move the opening');
  const after = (await api('kaushal', 'GET', `/programmes/${P}/road`)).body;
  console.log('opening before', before.early_opening, 'after', after.early_opening);

  // 10. Fix a wrong step: rename, change kind and floor, move to another category, then take it out (the chain stays whole).
  r = await api('ashok', 'PATCH', `/programmes/${P}/activities/${added.id}`, { name: 'Hacked' }); ok(r.status === 403, 'a member cannot rename a step (' + r.status + ')');
  r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${added.id}`, { name: 'Shuttering inspection (second)', kind: 'gate', floor_code: 'F1' });
  ok(r.status === 200, 'rename, kind and floor change (' + r.status + ')');
  const row = (await db.query('select a.name, a.kind, f.code floor, t.title from programme_activities a left join programme_floors f on f.id=a.floor_id join todos t on t.id=a.todo_id where a.id=$1', [added.id])).rows[0];
  ok(row.name === 'Shuttering inspection (second)' && row.title === row.name && row.kind === 'gate' && row.floor === 'F1', 'the step and its task now agree: ' + JSON.stringify(row));
  r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${added.id}`, { kind: 'milestone' }); ok(r.status === 400, 'a step cannot become a milestone (' + r.status + ')');
  const other = (await db.query(`select t.id from todos t join task_classifications c on c.todo_id=t.id where t.business_id=$1 and t.parent_id is null and c.department_id=$2 and t.id <> $3 order by t.id limit 1`, [biz, cat.department_id, cat.id])).rows[0];
  if (other) {
    r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${added.id}`, { department_id: cat.department_id, category_todo_id: other.id });
    ok(r.status === 200 && (await db.query('select parent_id from todos where id=$1', [added.todo_id])).rows[0].parent_id === other.id, 'moved to another category of the department, its task with it');
  }
  r = await api('kaushal', 'PATCH', `/programmes/${P}/activities/${added.id}`, { department_id: cat.department_id, category_todo_id: 99999999 }); ok(r.status === 400, 'a category that is not the department\'s is refused (' + r.status + ')');
  r = await api('ashok', 'DELETE', `/programmes/${P}/activities/${added.id}`); ok(r.status === 403, 'a member cannot remove a step (' + r.status + ')');
  const msId = (await db.query(`select id from programme_activities where programme_id=$1 and kind='milestone' limit 1`, [P])).rows[0].id;
  r = await api('kaushal', 'DELETE', `/programmes/${P}/activities/${msId}`); ok(r.status === 400, 'a milestone cannot be removed (' + r.status + ')');
  const doneAct = (await db.query(`select id from programme_activities where programme_id=$1 and status='done' and kind <> 'milestone' limit 1`, [P])).rows[0];
  if (doneAct) { r = await api('kaushal', 'DELETE', `/programmes/${P}/activities/${doneAct.id}`); ok(r.status === 409, 'a finished step cannot be removed (' + r.status + ')'); }
  r = await api('kaushal', 'DELETE', `/programmes/${P}/activities/${added.id}`);
  console.log('removed ->', JSON.stringify(r.body));
  ok(r.status === 200 && r.body.reconnected >= 1, 'the step is removed and what was before it is linked to what was after it (' + r.body.reconnected + ' link)');
  const gone = (await db.query('select (select count(*)::int from programme_activities where id=$1) a, (select count(*)::int from todos where id=$2) t, (select count(*)::int from deleted_rows where table_name=\'todos\' and (data->>\'id\')::int=$2) b', [added.id, added.todo_id])).rows[0];
  ok(gone.a === 0 && gone.t === 0 && gone.b >= 1, 'its task is in the recycle bin');
  const direct = (await db.query('select count(*)::int n from programme_links where pred_id=$1 and succ_id=$2', [pre.id, post.id])).rows[0].n; ok(direct === 1, 'the chain stays whole: before -> after');

  // 11. Add what the plan missed: a long-lead order, a check, a conflict (and a drawing point).
  const gateAct = (await db.query(`select id, late_start::text ls from programme_activities where programme_id=$1 and key='C.L1.POUR'`, [P])).rows[0];
  const llBefore = (await api('kaushal', 'GET', `/programmes/${P}/long-lead`)).body.length;
  r = await api('ashok', 'POST', `/programmes/${P}/long-lead`, { item: 'x', need_on: '2027-06-01', lead_weeks: 10 }); ok(r.status === 403, 'a member cannot add an order (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/long-lead`, { item: '', need_on: '2027-06-01' }); ok(r.status === 400, 'an order needs a name (' + r.status + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/long-lead`, { item: 'Linear accelerator shielding door', need_on: '2027-06-01', lead_weeks: 10, category_todo_id: cat.id });
  ok(r.status === 200 && r.body.order_by === '2027-03-23' && /^L\d+$/.test(r.body.code), 'a long-lead order: order-by is the need date less 10 weeks (' + JSON.stringify(r.body) + ')');
  const llAfter = (await api('kaushal', 'GET', `/programmes/${P}/long-lead`)).body; ok(llAfter.length === llBefore + 1 && llAfter.some((l) => l.category_todo_id === cat.id && l.item.startsWith('Linear')), 'it shows in Orders with its category');
  r = await api('kaushal', 'POST', `/programmes/${P}/checks`, { title: 'Pressure test of the oxygen riser', gate_activity_id: gateAct.id, floor_code: 'F1' });
  ok(r.status === 200 && /^CHK\.\d+$/.test(r.body.key) && r.body.due_on === gateAct.ls, 'a check tied to a step takes its latest start as the due date (' + JSON.stringify(r.body) + ')');
  r = await api('kaushal', 'POST', `/programmes/${P}/checks`, { title: 'No date, no step' }); ok(r.status === 400, 'a check needs a date or a step (' + r.status + ')');
  r = await api('ashok', 'POST', `/programmes/${P}/checks`, { title: 'x', due_on: '2027-01-01' }); ok(r.status === 403, 'a member cannot add a check (' + r.status + ')');
  const fl = (await api('kaushal', 'GET', `/programmes/${P}/checks?floor=F1`)).body; ok(fl.some((c) => c.title === 'Pressure test of the oxygen riser'), 'it shows on its floor');
  r = await api('kaushal', 'POST', `/programmes/${P}/conflicts`, { title: 'Duct runs through the beam on the 2nd floor', detail: 'Shown on the HVAC and structure drawings' });
  ok(r.status === 200 && /^K\d+$/.test(r.body.code), 'a conflict is raised (' + JSON.stringify(r.body) + ')');
  ok((await api('kaushal', 'GET', `/programmes/${P}/conflicts`)).body.some((c) => c.title.startsWith('Duct runs') && c.status === 'open'), 'and shows as open');
  r = await api('kaushal', 'POST', `/programmes/${P}/issues`, { title: 'Where does the liquid oxygen tank go?', raised_with: 'Architect' }); ok(r.status === 200 || r.status === 201, 'a drawing point is added (' + r.status + ')');

  // 12. "Why" questions: the assistant's why_step tool returns the facts the technical answer is built on.
  const { runProgrammeTool } = require('../../services/programmeTools');
  const actor = (await db.query(`select id, name, username, role, org_level from users where username='kaushal'`)).rows[0];
  let why = await runProgrammeTool({ ...actor, global: 0 }, 'why_step', { target: 'dialysis water plant' });
  console.log('why_step ->', JSON.stringify(why).slice(0, 700));
  ok(why.step && /dialysis/i.test(why.step.name), 'why_step finds the dialysis water plant');
  ok(why.waits_for_nothing_but_the_project_start === true && why.waits_for.length === 0, 'it waits for nothing but the project start (so it can start first)');
  ok(why.what_waits_for_it.length >= 2 && why.departments_that_wait_for_it.length >= 1, 'steps in other departments wait for it (' + why.what_waits_for_it.length + ')');
  ok(why.feeds_the_opening === true && why.downstream_open_steps > 10, 'and it feeds the opening through ' + why.downstream_open_steps + ' later steps');
  why = await runProgrammeTool({ ...actor, global: 0 }, 'why_step', { target: 'zzzz nothing' }); ok(!!why.note, 'an unknown step says so');

  // 8. The glossary.
  r = await api('ashok', 'GET', '/glossary'); ok(r.status === 200 && r.body.terms.length === 119 && r.body.can_edit === false, 'everyone reads the 119 terms (' + (r.body.terms || []).length + ')');
  r = await api('ashok', 'POST', '/glossary', { abbr: 'XYZ', full_form: 'Test' }); ok(r.status === 403, 'a member cannot add a term (' + r.status + ')');
  r = await api('vamsi_krishna', 'POST', '/glossary', { abbr: 'XYZ', full_form: 'Test term', meaning: 'Only a test.', aliases: ['xyzz'] }); ok(r.status === 201, 'an editor can (' + r.status + ')');
  const created = r.body;
  r = await api('vamsi_krishna', 'POST', '/glossary', { abbr: 'XYZ', full_form: 'Again' }); ok(r.status === 409, 'a duplicate is refused (' + r.status + ')');
  r = await api('vamsi_krishna', 'PATCH', `/glossary/${created.id}`, { meaning: 'Changed.' }); ok(r.status === 200 && r.body.meaning === 'Changed.', 'and changed');
  r = await api('vamsi_krishna', 'DELETE', `/glossary/${created.id}`); ok(r.status === 200, 'and removed');
  await db.end(); stop();
  process.exit(process.exitCode || 0); // the service modules keep their own database pool open
})().catch((e) => { console.error(e); stop(); process.exit(1); });
