const { startServer, stop, api, pg } = require('./lib');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SECRET2 = require('./lib').SECRET;
(async () => {
  await startServer();
  const db = await pg();
  const biz = (await db.query("select id from businesses where name ilike '%health%care%'")).rows[0].id;
  const codes = async () => (await api('vamsi_krishna', 'GET', `/department-tools/codes?business_id=${biz}`)).body;
  let c = await codes();
  const idOf = (code) => Number(Object.entries(c).find(([, v]) => v === code)[0]);
  // --- G2 ordering: C3.12 above C3.10
  const t12 = idOf('C3.12'), t10 = idOf('C3.10'), t11 = idOf('C3.11');
  const titles = (await db.query('select id,title from todos where id = any($1)', [[t12, t10, t11]])).rows;
  console.log('before: C3.10', titles.find((t) => t.id === t10).title.slice(0, 40), '| C3.12', titles.find((t) => t.id === t12).title.slice(0, 40));
  // a link pointing at C3.12 and one at C3.10, by id
  await db.query(`insert into todo_dependencies (todo_id, depends_on_id, created_by) values ($1,$2,1) on conflict do nothing`, [t11, t12]);
  let r = await api('vamsi_krishna', 'POST', `/department-tools/tasks/${t12}/move`, { index: 9 });  // 0-based: place of C3.10
  console.log('move ->', r.status, JSON.stringify({ from: r.body.from, to: r.body.to, changed: r.body.changes && r.body.changes.length, note: r.body.note }));
  ok(r.status === 200, 'Vamsi (not a HealthCare member) reorders steps');
  c = await codes();
  ok(c[t12] === 'C3.10' && c[t10] === 'C3.11', `codes renumbered: moved task is ${c[t12]}, the one it jumped over is ${c[t10]}`);
  const dep = (await db.query('select depends_on_id from todo_dependencies where todo_id=$1', [t11])).rows.map((x) => x.depends_on_id);
  ok(dep.includes(t12), 'the link still points to the same task (by id), now ' + c[t12]);
  r = await api('vamsi_krishna', 'GET', `/department-tools/search?business_id=${biz}&q=C3.11`);
  ok(r.body.some((x) => x.id === t10 && x.code === 'C3.11'), 'search "C3.11" finds the task now called C3.11');
  const undo = r.body && (await api('vamsi_krishna', 'POST', `/department-tools/tasks/${t12}/move`, { index: 11 }));
  c = await codes(); ok(c[t12] === 'C3.12', 'undo puts it back to C3.12');
  // --- insert a step at C3.05
  const cat = (await db.query('select parent_id from todos where id=$1', [t12])).rows[0].parent_id;
  r = await api('kaushal', 'POST', '/todos', { title: 'Check: new step inserted at C3.05', parent_id: cat, business_id: biz });
  console.log('create step', r.status, r.body && r.body.id);
  const newId = r.body.id || r.body.todo?.id;
  r = await api('vamsi_krishna', 'POST', `/department-tools/tasks/${newId}/move`, { index: 4 });
  c = await codes(); ok(c[newId] === 'C3.05', 'inserted step is C3.05 (' + c[newId] + ')');
  // --- G4: department task off personal lists, even with a lead
  const lead = (await db.query(`select id from users where username='ashok'`)).rows[0].id;
  r = await api('kaushal', 'POST', `/todos/${newId}/assign`, { user_id: lead });
  console.log('assign lead', r.status);
  const mw = (await api('ashok', 'GET', '/me/work')).body;
  const inWork = JSON.stringify(mw).includes('inserted at C3.05');
  ok(!inWork, 'a department task with a lead is not in My work');
  const plan = (await api('ashok', 'GET', '/me/plan')).body;
  ok(!JSON.stringify(plan).includes('inserted at C3.05') && !(plan.top || []).length, 'nor in My plan / Top three (top: ' + JSON.stringify((plan.top || []).length) + ')');
  const boards = (await api('ashok', 'GET', '/boards')).body;
  const mine = (boards.boards || boards).find((b) => b.kind === 'my_todos');
  const mb = (await api('ashok', 'GET', `/boards/${mine.id}`)).body;
  ok(!JSON.stringify(mb.items || mb).includes('inserted at C3.05'), 'nor on the personal My to-dos board');
  // --- G5 status columns
  const dept = (await db.query(`select department_id d from task_classifications c join todos t on t.id=c.todo_id where t.id=$1`, [cat])).rows[0].d;
  r = await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/status-labels`);
  ok(r.body.length === 6, 'six standard status columns seeded: ' + r.body.map((x) => x.label).join(', '));
  r = await api('vamsi_krishna', 'POST', `/department-tools/departments/${dept}/status-labels`, { label: 'Waiting on drawings', color: 'red', maps_to: 'blocked' }); const lid = r.body.id;
  ok(!!lid, 'added a column');
  r = await api('vamsi_krishna', 'PATCH', `/department-tools/departments/${dept}/status-labels/${lid}`, { label: 'Waiting on design', color: 'purple' }); ok(r.status === 200, 'renamed and recoloured it');
  const all = (await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/status-labels`)).body.map((x) => x.id);
  r = await api('vamsi_krishna', 'PUT', `/department-tools/departments/${dept}/status-labels/order`, { ids: [lid, ...all.filter((x) => x !== lid)] });
  const first = (await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/status-labels`)).body[0];
  ok(first.id === lid, 'reordered it to the front');
  const working = (await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/status-labels`)).body.find((x) => x.maps_to === 'in_progress');
  r = await api('vamsi_krishna', 'POST', `/department-tools/tasks/${newId}/card`, { label_id: working.id });
  const st = (await db.query('select status from todos where id=$1', [newId])).rows[0].status;
  ok(r.status === 200 && st === 'in_progress', 'moving the card to "' + working.label + '" set the status (' + st + ')');
  r = await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/kanban`);
  ok(r.body.columns.some((col) => col.cards.some((x) => x.id === newId)), 'the Kanban shows the card (' + r.body.total + ' cards)');
  // move to a done column runs completion sync
  const doneCol = (await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/status-labels`)).body.find((x) => x.maps_to === 'done');
  // pick an activity-backed task
  const act = (await db.query(`select a.id aid, a.todo_id, a.programme_id from programme_activities a join todos t on t.id=a.todo_id where a.status='open' and a.kind='work' and t.parent_id=$1 order by a.id limit 1`, [cat])).rows[0];
  if (act) {
    r = await api('vamsi_krishna', 'POST', `/department-tools/tasks/${act.todo_id}/card`, { label_id: doneCol.id }); await new Promise((x) => setTimeout(x, 800));
    const s = (await db.query('select status from programme_activities where id=$1', [act.aid])).rows[0].status;
    ok(r.status === 200 && s === 'done', 'moving a card to Done completes its programme activity (' + s + ')');
  }
  // custom column
  r = await api('vamsi_krishna', 'POST', `/department-tools/departments/${dept}/columns`, { title: 'Drawing no.', kind: 'text' }); const cid = r.body.id;
  r = await api('vamsi_krishna', 'PUT', `/department-tools/tasks/${newId}/columns/${cid}`, { value: 'A-102' });
  const vals = (await api('vamsi_krishna', 'GET', `/department-tools/departments/${dept}/column-values`)).body;
  ok(vals[newId] && vals[newId][cid] === 'A-102', 'custom column value saved');
  // --- G6/G7 vendor and follow-up by a non-member editor
  const cat2 = (await db.query(`select o.id from todos o where o.title='Lifts' and o.parent_id is null and o.business_id=$1`, [biz])).rows[0].id;
  r = await api('vamsi_krishna', 'PUT', `/todos/${cat2}/workflow`, { next_action: 'Call KONE about the bed lift', follow_up: '2027-01-05' });
  ok(r.status === 200, 'Vamsi edits the workflow (vendor and follow-up) of a hospital task (' + r.status + ')');
  r = await api('vamsi_krishna', 'POST', `/todos/${cat2}/communications`, { channel: 'call', notes: 'Asked for a bed lift quote', status_after: 'contacted' });
  ok(r.status === 200 || r.status === 201, 'and logs a communication (' + r.status + ')');
  r = await api('outsider', 'PUT', `/todos/${cat2}/workflow`, { next_action: 'x' }); ok(r.status === 404 || r.status === 403, 'an outsider cannot (' + r.status + ')');
  r = await api('vamsi_krishna', 'GET', `/department-tools/tasks/${cat2}/vendors-quoted`);
  console.log('vendors who quoted on Lifts:', r.body.quotes.map((q) => q.vendor).join(', '), '| current:', r.body.current_vendor);
  ok(r.body.quotes.length >= 1, 'the Vendor tab lists the vendors who quoted');
  const q1 = r.body.quotes[0];
  r = await api('vamsi_krishna', 'POST', `/department-tools/tasks/${cat2}/current-vendor`, { quote_id: q1.id });
  const wf = (await db.query('select workflow from todos where id=$1', [cat2])).rows[0].workflow;
  ok(r.status === 200 && wf.vendor_id && wf.vendor, '"Set as current vendor" wrote workflow.vendor_id (' + wf.vendor + ')');
  // --- G3 links with codes
  const a = idOf('C12.30'), b = idOf('C12.31');
  r = await api('vamsi_krishna', 'GET', `/department-tools/tasks/${b}/links`);
  console.log('C12.31 waits for', r.body.waits_for.map((x) => x.code).join(','), '| unblocks', r.body.unblocks.map((x) => x.code).join(','));
  ok(r.body.waits_for.some((x) => x.code === 'C12.30'), 'waits-for lists C12.30');
  await db.end(); stop();
})().catch((e) => { console.error(e); stop(); process.exit(1); });
