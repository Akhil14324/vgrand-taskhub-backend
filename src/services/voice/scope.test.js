const test = require('node:test');
const assert = require('node:assert/strict');
const { matchPlace, sectionOf, meansOwnWork, fresh } = require('./scope');
const { asksAboutPlace } = require('../../utils/voiceLang');

const places = {
  businesses: [{ id: 1, name: 'VGrand Hospital' }, { id: 2, name: 'VGrand Infra' }, { id: 3, name: 'VGrand Marketing' }],
  departments: [{ id: 10, name: 'Construction', business_id: 1 }, { id: 11, name: 'Accounts', business_id: 1 }, { id: 12, name: 'Accounts', business_id: 2 }, { id: 13, name: 'Architecture', business_id: 2 }],
  goals: [{ id: 20, name: 'Open the OPD block' }, { id: 21, name: 'Plan' }],
  categories: [{ id: 30, name: 'Electrical' }, { id: 31, name: 'HVAC' }, { id: 32, name: 'Order' }],
  boards: [{ id: 40, name: 'Site visits' }],
};

test('a place is found by its name, whatever kind it is; nothing is hard-coded per place', () => {
  assert.deepEqual(matchPlace(places, 'What are the pending tasks in Hospital?'), { kind: 'business', ids: [1], label: 'VGrand Hospital' });
  assert.deepEqual(matchPlace(places, 'What should we do next in Construction?'), { kind: 'department', ids: [10], label: 'Construction' });
  assert.deepEqual(matchPlace(places, 'what is pending in electrical'), { kind: 'category', ids: [30], label: 'Electrical' });
  assert.deepEqual(matchPlace(places, 'What are the next plans in Architecture?'), { kind: 'department', ids: [13], label: 'Architecture' });
  assert.deepEqual(matchPlace(places, 'Marketing work'), { kind: 'business', ids: [3], label: 'VGrand Marketing' });
  assert.deepEqual(matchPlace(places, 'HVAC tasks'), { kind: 'category', ids: [31], label: 'HVAC' });
  assert.deepEqual(matchPlace(places, 'what is left for the OPD block'), { kind: 'goal', ids: [20], label: 'Open the OPD block' });
  assert.deepEqual(matchPlace(places, 'pending on site visits'), { kind: 'board', ids: [40], label: 'Site visits' });
});

test('the same name in two companies means both; the whole name said wins over part of one', () => {
  assert.deepEqual(matchPlace(places, 'pending in accounts'), { kind: 'department', ids: [11, 12], label: 'Accounts' });
  assert.deepEqual(matchPlace(places, 'pending in VGrand Infra'), { kind: 'business', ids: [2], label: 'VGrand Infra' });
  // A department and a work category with one name: the department (the wider place).
  const both = { ...places, departments: [...places.departments, { id: 14, name: 'Electrical', business_id: 2 }] };
  assert.equal(matchPlace(both, 'pending in electrical').kind, 'department');
});

test('ordinary words never become a place', () => {
  assert.equal(matchPlace(places, 'What tasks are pending?'), null);
  assert.equal(matchPlace(places, 'In what order should I do my work?'), null);
  assert.equal(matchPlace(places, 'what is the plan for today'), null);
  assert.equal(matchPlace(places, ''), null);
  assert.equal(matchPlace(places, 'VGrand'), null);
});

test('parts of the person\'s own work, and the words that mean all of it again', () => {
  assert.equal(sectionOf('show my to-dos'), 'my_todos');
  assert.equal(sectionOf('my personal tasks'), 'my_todos');
  assert.equal(sectionOf('vendor follow-ups pending'), 'vendor_followups');
  assert.equal(sectionOf('what should we do next?'), null);
  assert.equal(meansOwnWork('What is my next work?'), true);
  assert.equal(meansOwnWork('నా పనులు ఏమిటి'), true);
  assert.equal(meansOwnWork('मेरे काम बताओ'), true);
  assert.equal(meansOwnWork('What should we do next?'), false);
  assert.equal(meansOwnWork('What tasks do I have?'), true);
  assert.equal(meansOwnWork('What is pending in Hospital?'), false);
  assert.equal(fresh({ at: new Date().toISOString() }), true);
  assert.equal(fresh({ at: new Date(Date.now() - 31 * 60000).toISOString() }), false);
  assert.equal(fresh(null), false);
});

test('a question about work in a place is recognised; a change or "what comes after X" is not', () => {
  assert.equal(asksAboutPlace('What should we do next in Construction?'), true);
  assert.equal(asksAboutPlace('What are the next plans in Architecture?'), true);
  assert.equal(asksAboutPlace('Marketing work'), true);
  assert.equal(asksAboutPlace('Add a task for Hospital tomorrow'), false);
  assert.equal(asksAboutPlace('What comes after HVAC?'), false);
  assert.equal(asksAboutPlace('Mark this task as done'), false);
});

// ---- The top three inside a place, through the voice tools (a fake of the app's API) ----
const tools = require('./tools');

const PLACES = {
  businesses: [{ id: 1, name: 'VGrand Hospital' }],
  departments: [{ id: 10, name: 'Construction', business_id: 1 }, { id: 11, name: 'Marketing', business_id: 1 }],
  goals: [], categories: [{ id: 300, name: 'Electrical' }], boards: [{ id: 50, name: 'My to-dos', kind: 'my_todos' }],
};
const row = (id, title, extra = {}) => ({ id, title, status: 'todo', is_done: false, permissions: { can_edit: true, can_change_status: true }, due_date: '2026-12-18', ...extra });
// Department plan as GET /departments/plan returns it: only work that can be done now has a rank.
const PLAN = {
  10: { roots: [100, 101], items: {
    100: { id: 100, indicator: { key: 'has_steps' } },
    111: { id: 111, rank: 2, indicator: { key: 'do_now' }, why: ['Due today'], urgency: 'today' },
    112: { id: 112, rank: 1, indicator: { key: 'do_first' }, why: ['Holds up 2 tasks'], blocking: [{ id: 113 }], urgency: 'overdue' },
    113: { id: 113, indicator: { key: 'blocked' } },
    101: { id: 101, rank: 4, indicator: { key: 'ready' } },
    114: { id: 114, rank: 3, indicator: { key: 'ready' } },
    115: { id: 115, indicator: { key: 'awaiting_approval' } },
  } },
  11: { roots: [200], items: { 200: { id: 200, rank: 1, indicator: { key: 'do_first' } } } },
};
const ROWS = { 100: row(100, 'Civil works'), 101: row(101, 'Book crane'), 111: row(111, 'Order cement', { parent_id: 100 }), 112: row(112, 'Approve drawings', { parent_id: 100 }), 113: row(113, 'Pour slab'), 114: row(114, 'Hire mason'), 200: row(200, 'Post launch ad'), 1: row(1, 'My own report') };

function placeApp({ withPlan = true, myPlan = [] } = {}) {
  const calls = [];
  const call = async (method, path) => {
    calls.push(path);
    const [p, q = ''] = path.split('?');
    const qs = new URLSearchParams(q);
    if (p === '/voice/internal/places') return { status: 200, data: PLACES };
    if (p === '/voice/internal/scope-roots') {
      const dep = PLAN[qs.get('ids')];
      return { status: 200, data: { roots: qs.get('kind') === 'department' && dep ? dep.roots : [] } };
    }
    if (p === '/departments/plan') {
      if (!withPlan) return { status: 500, data: { error: 'down' } };
      const dep = Object.values(PLAN).find((d) => d.roots.join(',') === qs.get('ids'));
      return { status: 200, data: { today: '2026-12-18', items: dep ? dep.items : {}, first: null } };
    }
    if (p === '/voice/internal/task-rows') return { status: 200, data: { tasks: qs.get('ids').split(',').map(Number).map((i) => ROWS[i]).filter(Boolean) } };
    if (p === '/me/plan') return { status: 200, data: { today: '2026-12-18', items: myPlan, top: myPlan.filter((t) => t.business_id).map((t, i) => ({ id: t.id, rank: i + 1 })) } };
    if (p === '/voice/internal/task-info') return { status: 200, data: { tasks: [] } };
    return { status: 404, data: { error: 'Not found' } };
  };
  return { call, calls };
}
const ctxFor = (app, focus = {}, heard = '') => ({ actor: { id: 42, name: 'Ravi' }, focus, call: app.call, heard, listKind: null, setLanguage: async () => ({}) });

test('"what is pending in Construction?": the top three there, by the department plan, never blocked or in review', async () => {
  tools.forgetPlaces();
  const ctx = ctxFor(placeApp(), {}, 'What is pending in Construction?');
  const out = await tools.runRead(ctx, 'my_day', {});
  assert.deepEqual(ctx.show.items.map((t) => t.id), [112, 111, 114]);
  assert.equal(ctx.show.title, 'Top 3 tasks · Construction');
  assert.equal(out.place, 'Construction');
  assert.equal(out.tasks[0].part_of, undefined); // part_of comes from the row's parent title, when the server sends it
  assert.deepEqual(ctx.focus.scope.ids, [10]);
  assert.equal(ctx.show.more, 2); // Book crane and the blocked slab wait; Civil works (has steps) and the review are not open work to do
  assert.deepEqual(ctx.walk.tasks.map((t) => t.id), [112, 111, 114]);
});

test('a follow-up stays in the place; naming another place switches; "my tasks" goes back to all of my work', async () => {
  tools.forgetPlaces();
  const myPlan = [{ ...row(1, 'My own report', { business_id: 9 }), plan: { rank: 1 } }];
  const app = placeApp({ myPlan });
  const focus = {};
  await tools.runRead(ctxFor(app, focus, 'What is pending in Construction?'), 'my_day', {});
  const next = ctxFor(app, focus, 'What should we do next?');
  await tools.runRead(next, 'my_day', {});
  assert.deepEqual(next.show.items.map((t) => t.id), [112, 111, 114]);
  const other = ctxFor(app, focus, 'Marketing work');
  await tools.runRead(other, 'my_day', {});
  assert.deepEqual(other.show.items.map((t) => t.id), [200]);
  assert.equal(focus.scope.label, 'Marketing');
  const mine = ctxFor(app, focus, 'What is my next work?');
  await tools.runRead(mine, 'my_day', {});
  assert.deepEqual(mine.show.items.map((t) => t.id), [1]);
  assert.equal(focus.scope, undefined);
  assert.equal(mine.show.title, 'Top 3 tasks');
});

test('a place talked about long ago is forgotten; the AI may name the place itself (e.g. said in Telugu)', async () => {
  tools.forgetPlaces();
  const app = placeApp({ myPlan: [] });
  const old = { scope: { kind: 'department', ids: [10], label: 'Construction', at: new Date(Date.now() - 3600000).toISOString() } };
  const ctx = ctxFor(app, old, 'What tasks are pending?');
  await tools.runRead(ctx, 'my_day', {});
  assert.equal(old.scope, undefined);
  const te = ctxFor(app, {}, 'కన్స్ట్రక్షన్ లో ఏం పెండింగ్ ఉంది?');
  await tools.runRead(te, 'my_day', { area: 'Construction' });
  assert.deepEqual(te.show.items.map((t) => t.id), [112, 111, 114]);
  // A place that does not exist is asked about, and nothing is shown.
  const none = ctxFor(app, {}, 'pending in Dubai office');
  const out = await tools.runRead(none, 'my_day', { area: 'Dubai office' });
  assert.match(out.problem, /Dubai office/);
  assert.equal(none.show, undefined);
});

test('after a task in the place is finished the list is worked out again in the same place, without reading it', async () => {
  tools.forgetPlaces();
  const app = placeApp();
  const focus = {};
  await tools.runRead(ctxFor(app, focus, 'What is pending in Construction?'), 'my_day', {});
  const later = ctxFor(app, focus);
  await tools.activeWork(later, { walk: false });
  assert.equal(later.show.title, 'Top 3 tasks · Construction');
  assert.equal(later.walk, null);
});

test('without the department plan, the place\'s own open work that can start is ordered by priority and date', async () => {
  tools.forgetPlaces();
  const ctx = ctxFor(placeApp({ withPlan: false }), {}, 'pending in Construction');
  await tools.runRead(ctx, 'my_day', {});
  assert.deepEqual(ctx.show.items.map((t) => t.id).sort(), [100, 101]);
});

test('"my to-dos" is the person\'s personal work only, in My Work\'s order', async () => {
  tools.forgetPlaces();
  const myPlan = [
    { ...row(5, 'Personal: call bank'), business_id: null, plan: { rank: 2 } },
    { ...row(6, 'Company: site visit'), business_id: 1, plan: { rank: 1 } },
    { ...row(7, 'Personal: buy files'), business_id: null, plan: { rank: 1 } },
  ];
  const ctx = ctxFor(placeApp({ myPlan }), {}, 'show my to-dos');
  await tools.runRead(ctx, 'my_day', {});
  assert.deepEqual(ctx.show.items.map((t) => t.id), [7, 5]);
  assert.equal(ctx.show.title, 'Top 3 tasks · My to-dos');
});

test('"what is my next work?" after a place goes back to all of my work, even when the AI repeats the place', async () => {
  tools.forgetPlaces();
  const myPlan = [{ ...row(1, 'My own report', { business_id: 9 }), plan: { rank: 1 } }];
  const app = placeApp({ myPlan });
  const focus = {};
  await tools.runRead(ctxFor(app, focus, 'What is pending in Construction?'), 'my_day', {});
  const mine = ctxFor(app, focus, 'What is my next work?');
  await tools.runRead(mine, 'my_day', { area: 'Construction' });
  await tools.runRead(mine, 'my_day', { area: 'Construction' }); // a second look-up in the same answer
  assert.equal(focus.scope, undefined);
  assert.deepEqual(mine.show.items.map((t) => t.id), [1]);
  // Naming the place again in a later question goes back there.
  const again = ctxFor(app, focus, 'And in Construction?');
  await tools.runRead(again, 'my_day', { area: 'Construction' });
  assert.equal(focus.scope.label, 'Construction');
});
