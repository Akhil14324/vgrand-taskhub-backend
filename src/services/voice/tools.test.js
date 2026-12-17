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
