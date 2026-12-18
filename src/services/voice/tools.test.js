const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('./tools');

// A fake of the app's API: tasks by id, a search, people. Records every write so a test can see nothing was changed.
function fakeApp({ tasks = [], people = [] } = {}) {
  const writes = [];
  const call = async (method, path, body) => {
    const [p, query = ''] = path.split('?');
    const qs = new URLSearchParams(query);
    if (method !== 'GET') { writes.push({ method, path, body }); return { status: 200, data: { ok: true, todo: { id: 99, is_done: true } } }; }
    let m = p.match(/^\/todos\/(\d+)$/);
    if (m) {
      const t = tasks.find((x) => x.id === Number(m[1]));
      return t ? { status: 200, data: { todo: t, subtasks: [] } } : { status: 404, data: { error: 'Not found' } };
    }
    if (p === '/voice/internal/tasks') {
      const words = (qs.get('words') || '').split(' ').filter(Boolean);
      return { status: 200, data: { tasks: tasks.filter((t) => words.some((w) => t.title.toLowerCase().includes(w))) } };
    }
    if (p === '/voice/internal/people') {
      const q = (qs.get('q') || '').toLowerCase();
      return { status: 200, data: { people: people.filter((x) => x.name.toLowerCase().includes(q)) } };
    }
    m = null;
    return { status: 404, data: { error: 'Not found' } };
  };
  return { call, writes };
}

const ctxOf = (app) => ({ actor: { id: 1, name: 'Ravi' }, focus: {}, call: app.call, setLanguage: async () => ({}) });
const task = (id, title, extra = {}) => ({ id, title, status: 'todo', is_done: false, permissions: { can_edit: true, can_assign: true, can_change_status: true }, ...extra });

test('prepare never changes anything; it only describes the change', async () => {
  const app = fakeApp({ tasks: [task(5, 'Collect cement quotation')] });
  const out = await tools.prepare(ctxOf(app), 'complete_task', { task: 'cement' });
  assert.equal(out.todo_id, 5);
  assert.match(out.summary, /Collect cement quotation/);
  assert.equal(app.writes.length, 0);
});

test('several matching tasks: asks which one and offers the choices', async () => {
  const app = fakeApp({ tasks: [task(1, 'Block C inspection report'), task(2, 'Block C slab concrete')] });
  const ctx = ctxOf(app);
  await assert.rejects(tools.prepare(ctx, 'complete_task', { task: 'block c' }), (err) => err.code === 'several' && err.choices.length === 2);
  // The choices are remembered, so "the second one" works next.
  const out = await tools.prepare(ctx, 'complete_task', { task: '2' });
  assert.equal(out.todo_id, 2);
});

test('a change the person may not make is refused before it is offered', async () => {
  const app = fakeApp({ tasks: [task(3, 'Approve team schedule', { permissions: { can_edit: false, can_change_status: false, can_assign: false } })] });
  await assert.rejects(tools.prepare(ctxOf(app), 'change_status', { task_id: 3, status: 'in_progress' }), (err) => err.code === 'not_allowed');
  await assert.rejects(tools.prepare(ctxOf(app), 'edit_task', { task_id: 3, title: 'x' }), (err) => err.code === 'not_allowed');
  assert.equal(app.writes.length, 0);
});

test('a date the person may not change becomes a request to whoever gave the task', async () => {
  const t = task(4, 'Site inspection report', { permissions: { can_edit: false }, assigned_by_id: 7, assigned_by_name: 'Nagarjuna' });
  const app = fakeApp({ tasks: [t] });
  const out = await tools.prepare(ctxOf(app), 'change_deadline', { task_id: 4, due_date: '2026-12-18', reason: 'rain' });
  assert.equal(out.args.mode, 'request');
  assert.match(out.summary, /Ask Nagarjuna/);
  await tools.perform(ctxOf(app), 'change_deadline', out.args);
  assert.equal(app.writes[0].path, '/todos/4/comments');
  assert.deepEqual(app.writes[0].body.mention_ids, [7]);
});

test('finished work that needs review goes to the reviewer', async () => {
  const app = fakeApp({ tasks: [task(6, 'Labour attendance', { needs_review: true })] });
  const out = await tools.prepare(ctxOf(app), 'complete_task', { task_id: 6 });
  assert.match(out.summary, /reviewer/);
  await tools.perform(ctxOf(app), 'complete_task', out.args);
  assert.equal(app.writes[0].path, '/reviews');
});

test('already finished work is not offered again', async () => {
  const app = fakeApp({ tasks: [task(8, 'Old task', { is_done: true })] });
  await assert.rejects(tools.prepare(ctxOf(app), 'complete_task', { task_id: 8 }), (err) => err.code === 'already_done');
});

test('a person name that fits several colleagues is asked about', async () => {
  const app = fakeApp({ tasks: [task(9, 'Order steel')], people: [{ id: 2, name: 'Ramesh Kumar' }, { id: 3, name: 'Ramesh Babu' }] });
  await assert.rejects(tools.prepare(ctxOf(app), 'assign_task', { task_id: 9, person: 'Ramesh' }), (err) => err.code === 'several_people');
});

test('"it" means the task talked about last', async () => {
  const app = fakeApp({ tasks: [task(10, 'Stock register')] });
  const ctx = ctxOf(app);
  ctx.focus.last = { id: 10, title: 'Stock register' };
  const out = await tools.prepare(ctx, 'post_progress', { task: 'it', note: 'Half done', percent: 50 });
  assert.equal(out.todo_id, 10);
  assert.equal(out.args.progress, 50);
});

test('a new task needs a due date (or a clear "no date") before it is read back', async () => {
  const app = fakeApp();
  await assert.rejects(tools.prepare(ctxOf(app), 'create_task', { title: 'Order steel' }), (e) => e.code === 'missing');
  const out = await tools.prepare(ctxOf(app), 'create_task', { title: 'Order steel', no_date: true });
  assert.match(out.summary, /no date/);
  assert.equal(app.writes.length, 0);
});

test('the same task asked for twice is not made again without a yes that it is new work', async () => {
  const app = fakeApp({ tasks: [task(8, 'Order steel rods', { assignee_id: 1 })] });
  const ctx = ctxOf(app);
  await assert.rejects(tools.prepare(ctx, 'create_task', { title: 'order steel rods', due_date: '2026-12-20' }), (e) => e.code === 'duplicate');
  assert.equal(ctx.show.items[0].id, 8);
  const out = await tools.prepare(ctx, 'create_task', { title: 'order steel rods', due_date: '2026-12-20', even_if_similar: true });
  assert.match(out.summary, /Order steel rods|order steel rods/);
  // Someone else's task with the same name is not a duplicate of mine.
  const other = fakeApp({ tasks: [task(9, 'Order steel rods', { assignee_id: 4 })] });
  await tools.prepare(ctxOf(other), 'create_task', { title: 'Order steel rods', due_date: '2026-12-20' });
});

test('work going to a reviewer offers photos, and asks for them when the task wants proof', async () => {
  const app = fakeApp({ tasks: [task(5, 'Site cleaning', { needs_review: true, notes: 'Send a photo of the cleaned floor', assigned_by_name: 'Nagarjuna' })] });
  const out = await tools.prepare(ctxOf(app), 'complete_task', { task_id: 5 });
  assert.deepEqual(out.files, { todo_id: 5, suggested: true });
  assert.match(out.summary, /Nagarjuna/);
  assert.ok(!tools.proofHint({ title: 'Call the plumber' }));
  assert.ok(tools.proofHint({ title: 'బిల్ పంపండి' }));
});

test('priority and description changes read back plainly', async () => {
  const app = fakeApp({ tasks: [task(5, 'Site cleaning', { priority: 3, notes: 'Floor 2' })] });
  const out = await tools.prepare(ctxOf(app), 'edit_task', { task_id: 5, priority: 1, add_to_details: 'Also the stairs' });
  assert.equal(out.args.notes, 'Floor 2\nAlso the stairs');
  assert.match(out.summary, /from normal to urgent/);
  await assert.rejects(tools.prepare(ctxOf(app), 'edit_task', { task_id: 5, priority: 3 }), (e) => e.code === 'noop');
});

test('sameWork matches the same words, not just one shared word', () => {
  assert.ok(tools.sameWork('Order steel rods', 'order  steel rods!'));
  assert.ok(!tools.sameWork('Order steel rods', 'Order cement'));
});

test('a change asks which task when the person\'s own words fit several, even if the AI named one', async () => {
  const app = fakeApp({ tasks: [task(34, 'Prepare Block C site inspection report'), task(36, 'Pour concrete for Block C slab'), task(12, 'Call electrician')] });
  const ctx = { ...ctxOf(app), heard: 'Mark the Block C task as done', strictIds: true };
  await assert.rejects(tools.prepare(ctx, 'complete_task', { task: 'Prepare Block C site inspection report' }), (err) => err.code === 'several' && err.choices.length === 2);
  // Words that pick one task out go through.
  const one = await tools.prepare({ ...ctxOf(app), heard: 'the inspection report is finished', strictIds: true }, 'complete_task', { task: 'Prepare Block C site inspection report' });
  assert.equal(one.todo_id, 34);
  // Words in another language than the titles are left to the AI.
  const te = await tools.prepare({ ...ctxOf(app), heard: 'ఎలక్ట్రీషియన్ పని అయిపోయింది', strictIds: true }, 'complete_task', { task: 'electrician' });
  assert.equal(te.todo_id, 12);
  assert.equal(app.writes.length, 0);
});

test('a change may not reach back to a task id no tool showed in this turn', async () => {
  const app = fakeApp({ tasks: [task(37, 'Update material stock register')] });
  const ctx = { ...ctxOf(app), heard: 'that is done', strictIds: true };
  await assert.rejects(tools.prepare(ctx, 'complete_task', { task_id: 37 }), (err) => err.code === 'look_up_first');
});

test('walk-through facts say what a task really waits for, and nothing when it waits for nothing', () => {
  const waiting = tools.walkFacts({ id: 36, title: 'Pour concrete for Block C slab', priority: 2, waits_for: ['Collect cement quotation from Sri Balaji Traders'] });
  assert.deepEqual(waiting.waits_for, ['Collect cement quotation from Sri Balaji Traders']);
  assert.equal(waiting.blocked, true);
  const free = tools.walkFacts({ id: 34, title: 'Prepare Block C site inspection report', priority: 2, waits_for: [] });
  assert.equal(free.waits_for, undefined);
  assert.equal(free.blocked, undefined);
  const fromPlan = tools.walkFacts({ id: 36, title: 'Pour concrete', depends_on: [{ title: 'Cement quotation', is_done: false }, { title: 'Done one', is_done: true }], dep_state: 'blocked' });
  assert.deepEqual(fromPlan.waits_for, ['Cement quotation']);
});

test('a colleague\'s task with the same words does not make the person\'s own task ambiguous', async () => {
  const app = fakeApp({ tasks: [task(50, 'Collect cement quotation', { mine: true }), task(33, 'Collect cement quotation from Sri Balaji Traders', { mine: false })] });
  const ctx = { ...ctxOf(app), heard: 'I have completed the cement quotation task', strictIds: true };
  const out = await tools.prepare(ctx, 'complete_task', { task: 'Collect cement quotation' });
  assert.equal(out.todo_id, 50);
  // Two of the person's own tasks with those words: still asks which one.
  const two = fakeApp({ tasks: [task(50, 'Collect cement quotation', { mine: true }), task(60, 'Send cement quotation to Ashok', { mine: true })] });
  await assert.rejects(tools.prepare({ ...ctxOf(two), heard: 'the cement quotation is done', strictIds: true }, 'complete_task', { task: 'Collect cement quotation' }), (err) => err.code === 'several');
  assert.equal(app.writes.length + two.writes.length, 0);
});

test('an id the AI put in the task name is looked up by the words the person said', async () => {
  const app = fakeApp({ tasks: [task(50, 'Collect cement quotation', { mine: true }), task(53, 'Contact electrical vendor', { mine: true })] });
  const out = await tools.prepare({ ...ctxOf(app), heard: 'I have completed the cement quotation task.', strictIds: true }, 'complete_task', { task: '50' });
  assert.equal(out.todo_id, 50);
  assert.equal(app.writes.length, 0);
});

test('a priority named in words is the app\'s own number, and is read back by name', async () => {
  const app = fakeApp({ tasks: [task(5, 'Site cleaning', { priority: 3 })] });
  const high = await tools.prepare(ctxOf(app), 'edit_task', { task_id: 5, priority: 'high' });
  assert.equal(high.args.priority, 2);
  assert.match(high.summary, /from normal to high/);
  assert.equal((await tools.prepare(ctxOf(app), 'edit_task', { task_id: 5, priority: 'Urgent' })).args.priority, 1);
  await assert.rejects(tools.prepare(ctxOf(app), 'edit_task', { task_id: 5, priority: 'whenever' }), (e) => e.code === 'missing');
  assert.equal(app.writes.length, 0);
});

test('a pending list shows work already sent for review apart, and the overview names the top card', async () => {
  const app = fakeApp({ tasks: [
    task(57, 'Contact plumbing vendor', { mine: true, priority: 2 }),
    task(53, 'Contact electrical vendor', { mine: true, priority: 2, status: 'in_review' }),
    task(51, 'Submit labour attendance', { mine: true, priority: 3 }),
  ] });
  const base = app.call;
  const ctx = { ...ctxOf(app), call: async (m, p, b) => (p.startsWith('/voice/internal/tasks') ? { status: 200, data: { tasks: (await base('GET', '/voice/internal/tasks?words=contact submit')).data.tasks } } : p.startsWith('/voice/internal/task-info') ? { status: 200, data: { tasks: [] } } : base(m, p, b)) };
  const out = await tools.runRead(ctx, 'find_tasks', { which: 'open', all: true });
  assert.deepEqual(out.tasks.map((t) => t.title), ['Contact plumbing vendor', 'Submit labour attendance']);
  assert.deepEqual(out.waiting_for_review.map((t) => t.title), ['Contact electrical vendor']);
  assert.match(out.screen, /top card first \("Contact plumbing vendor"\)/);
  assert.deepEqual(ctx.show.items.map((t) => t.id), [57, 51]);
  assert.deepEqual(ctx.show.in_review.map((t) => t.id), [53]);
  assert.deepEqual(ctx.walk.tasks.map((t) => t.id), [57, 51]);
});

test('a second lookup in the same answer that finds nothing keeps the cards already shown', async () => {
  const app = fakeApp({ tasks: [task(57, 'Contact plumbing vendor', { mine: true })] });
  const base = app.call;
  const ctx = { ...ctxOf(app), call: async (m, p, b) => (p.startsWith('/voice/internal/task-info') ? { status: 200, data: { tasks: [] } } : base(m, p, b)) };
  await tools.runRead(ctx, 'find_tasks', { which: 'open', words: 'plumbing' });
  assert.deepEqual(ctx.show.items.map((t) => t.id), [57]);
  await tools.runRead(ctx, 'find_tasks', { which: 'open', words: 'cement' });
  assert.deepEqual(ctx.show.items.map((t) => t.id), [57]);
});

test('two questions in one: "what comes after" is read from the records, and the pending list stays on screen', async () => {
  const app = fakeApp({ tasks: [
    task(50, 'Collect cement quotation', { mine: true, priority: 1, depends_on: [] }),
    task(52, 'Finalize plumbing materials', { mine: true, priority: 2, waits_for: ['Collect cement quotation'] }),
  ] });
  const base = app.call;
  const info = { 50: { id: 50, waits_for: [], holds_up: 1, comes_after: ['Finalize plumbing materials'] }, 52: { id: 52, waits_for: ['Collect cement quotation'], holds_up: 0, comes_after: [] } };
  const ctx = {
    ...ctxOf(app),
    listKind: 'open', // the person named a list ("my pending tasks")
    call: async (m, p, b) => {
      if (p.startsWith('/voice/internal/tasks')) return { status: 200, data: { tasks: (await base('GET', '/voice/internal/tasks?words=cement plumbing')).data.tasks } };
      if (p.startsWith('/voice/internal/task-info')) {
        const ids = new URLSearchParams(p.split('?')[1]).get('ids').split(',').map(Number);
        return { status: 200, data: { tasks: ids.map((id) => info[id]).filter(Boolean) } };
      }
      return base(m, p, b);
    },
  };
  const list = await tools.runRead(ctx, 'find_tasks', { which: 'open', all: true });
  assert.deepEqual(list.tasks.find((t) => t.id === 50).later_work_waiting_on_this, ['Finalize plumbing materials']);
  assert.match(list.screen, /also asked something else/);
  // The walk-through says what each task holds up, from the records.
  assert.deepEqual(ctx.walk.tasks.find((t) => t.id === 50).holds_up, ['Finalize plumbing materials']);
  const details = await tools.runRead(ctx, 'task_details', { task_id: 50 });
  assert.deepEqual(details.later_work_waiting_on_this, ['Finalize plumbing materials']);
  assert.deepEqual(details.waits_for_tasks, []);
  // The second lookup does not replace the list the first part of the question asked for.
  assert.equal(ctx.show.kind, 'tasks');
  assert.equal(ctx.show.items.length, 2);
  // Without a named list, asking about one task shows that task alone.
  const ctx2 = { ...ctx, listKind: null, show: null };
  await tools.runRead(ctx2, 'find_tasks', { which: 'open', all: true });
  await tools.runRead(ctx2, 'task_details', { task_id: 50 });
  assert.equal(ctx2.show.kind, 'task');
});

// My Work's plan as GET /me/plan returns it: only work that can start now has a rank (prioritize.js).
function planApp(items, extra = {}) {
  const calls = [];
  const call = async (method, path) => {
    calls.push(path);
    if (path === '/me/plan') return { status: 200, data: { today: '2026-12-18', items: items.map((t) => ({ ...t })), order: items.map((t) => t.id), ...extra } };
    if (path.startsWith('/voice/internal/task-info')) return { status: 200, data: { tasks: [] } };
    return { status: 404, data: { error: 'Not found' } };
  };
  return { call, calls };
}
const ranked = (id, title, rank, extra = {}) => task(id, title, { plan: { rank, urgency: 'today' }, due_date: '2026-12-18', ...extra });

test('"what work do I have": only the top three tasks that can start now, in My Work\'s order', async () => {
  const items = [
    ranked(4, 'Book crane', 4), ranked(2, 'Order sand', 2), ranked(1, 'Collect cement quotation', 1, { plan: { rank: 1, urgency: 'overdue' } }),
    ranked(3, 'Submit attendance', 3), task(9, 'Pour slab', { plan: { rank: null, readiness: 'blocked' }, dep_state: 'blocked' }),
    task(8, 'Vendor follow-up', { plan: { rank: 5, coordinating: true } }),
  ];
  const app = planApp(items);
  const ctx = { ...ctxOf(app), listKind: null };
  const out = await tools.runRead(ctx, 'my_day', {});
  assert.deepEqual(out.tasks.map((t) => t.title), ['Collect cement quotation', 'Order sand', 'Submit attendance']);
  assert.deepEqual(ctx.show.items.map((t) => t.id), [1, 2, 3]);
  assert.equal(ctx.show.active, true);
  assert.equal(ctx.focus.active, true);
  assert.equal(ctx.show.more, 2); // Book crane and the blocked slab stay in the queue; a follow-up is not the person's work
  assert.deepEqual(ctx.walk.tasks.map((t) => t.id), [1, 2, 3]);
  assert.deepEqual(ctx.focus.list.map((t) => t.ref), [1, 2, 3]);
  // "Pending tasks" is the same top three.
  const ctx2 = { ...ctxOf(app), listKind: 'open' };
  await tools.runRead(ctx2, 'find_tasks', { which: 'open' });
  assert.deepEqual(ctx2.show.items.map((t) => t.id), [1, 2, 3]);
});

test('the top three is the plan\'s own `top` (the rows My to-dos puts first), not the plain rank', async () => {
  const items = [ranked(1, 'Order sand', 1), ranked(2, 'Stopped for today', 2), ranked(3, 'Carried from yesterday', 3), ranked(4, 'Book crane', 4)];
  const ctx = ctxOf(planApp(items, { top: [{ id: 3, rank: 1 }, { id: 1, rank: 2 }, { id: 4, rank: 3 }] }));
  await tools.activeWork(ctx, { walk: false });
  assert.deepEqual(ctx.show.items.map((t) => t.id), [3, 1, 4]);
  // "What should I do first?" is the first of those three.
  const first = ctxOf(planApp(items, { top: [{ id: 3, rank: 1 }], first: { kind: 'task', id: 1 } }));
  await tools.runRead({ ...first, listKind: 'first' }, 'my_day', {});
  assert.deepEqual(first.focus.list.map((t) => t.id), [3]);
});

test('after a task is finished the next one comes in, shown without being read; fewer than three shows fewer', async () => {
  const items = [ranked(2, 'Order sand', 1), ranked(3, 'Submit attendance', 2), ranked(4, 'Book crane', 3), ranked(5, 'Paint gate', 4)];
  const ctx = ctxOf(planApp(items));
  await tools.activeWork(ctx, { walk: false });
  assert.deepEqual(ctx.show.items.map((t) => t.title), ['Order sand', 'Submit attendance', 'Book crane']);
  assert.equal(ctx.walk, null);
  const few = ctxOf(planApp([ranked(7, 'Paint gate', 1)]));
  await tools.activeWork(few);
  assert.deepEqual(few.show.items.map((t) => t.id), [7]);
  // The last one finished: the cards clear (an empty list is shown, not the old cards).
  const none = { ...ctxOf(planApp([])), show: { kind: 'plan', items: [{ id: 7 }] } };
  await tools.activeWork(none, { walk: false });
  assert.deepEqual(none.show.items, []);
});

test('all tasks when the person asks for all of them; another kind of list is not the live top three', async () => {
  const items = [1, 2, 3, 4, 5].map((n) => ranked(n, `Task ${n}`, n));
  const app = planApp(items);
  const ctx = { ...ctxOf(app), listKind: null, wantsAll: true };
  await tools.runRead(ctx, 'my_day', {});
  assert.equal(ctx.show.items.length, 5);
  assert.equal(ctx.focus.active, false);
});
