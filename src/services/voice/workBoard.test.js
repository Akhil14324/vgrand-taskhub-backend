const test = require('node:test');
const assert = require('node:assert');
const w = require('./workBoard');

const departments = [{ id: 1, name: 'Construction & MEP' }, { id: 2, name: 'Purchase & Vendors' }, { id: 3, name: 'Doctors' }];
const ask = (text) => w.parseQuestion(text, { departments, others: ['VGrand Family Restaurant'] });
const act = (id, extra) => ({ id, todo_id: id, name: `Step ${id}`, department_id: 1, status: 'open', kind: 'work', waiting_on: [], can_work: true, feeds_opening: true, total_float: 20, duration_days: 2, ...extra });

test('departments, floors and trades are understood without exact names, in English and Telugu', () => {
  assert.deepStrictEqual(ask('What are the pending tasks in Construction?').departmentIds, [1]);
  assert.strictEqual(ask('What should we do next in Electrical?').trade, 'electrical');
  assert.strictEqual(ask('What is pending on the third floor?').floor, 'F3');
  assert.strictEqual(ask('What is the status of the fire safety work?').trade, 'fire');
  assert.strictEqual(ask('మూడో అంతస్తులో పెండింగ్ పనులు ఏమిటి?').floor, 'F3');
  assert.strictEqual(ask('electrical lo next em cheyali?').trade, 'electrical');
  assert.deepStrictEqual(ask('కన్‌స్ట్రక్షన్ పనులు ఏమున్నాయి?').departmentIds, [1]);
  assert.ok(ask('When can we start the dialysis water plant installation?').task);
  assert.deepStrictEqual(ask('What should we do next?'), { departmentIds: [], floor: null, trade: null, task: null });
});

test('personal to-dos, changes, follow-ups and other companies are left to the rest of the assistant', () => {
  for (const text of ['What are my tasks today?', 'Add a task for electrical', 'vendor follow-ups pending', 'What is pending in VGrand Family Restaurant kitchen?', 'good morning']) assert.strictEqual(ask(text), null, text);
});

test('blocked work is never one of the three, and finishing a prerequisite brings it in', () => {
  const acts = [act(1), act(2, { total_float: 0, waiting_on: [1], can_work: false }), act(3), act(4), act(5, { total_float: 1 })];
  const before = w.summarize(acts, {});
  assert.deepStrictEqual(before.top.map((a) => a.id), [5, 1, 3]);
  assert.deepStrictEqual(before.blocked.map((a) => a.id), [2]);
  const after = w.summarize([{ ...acts[0], status: 'done', can_work: false }, { ...acts[1], waiting_on: [], can_work: true }, ...acts.slice(2)], {});
  assert.deepStrictEqual(after.top.map((a) => a.id), [2, 5, 3]);
  assert.strictEqual(after.counts.done, 1);
});

test('a "when can we start" question finds the step and everything before it', () => {
  const acts = [act(1, { name: 'Approved plumbing drawing' }), act(2, { name: 'Dialysis water plant: vendor', waiting_on: [1] }), act(3, { name: 'Dialysis water plant installation', waiting_on: [2], can_work: false }), act(4, { name: 'Lift installation' })];
  const step = w.findStep(acts, 'When can we start the dialysis water plant installation?');
  assert.strictEqual(step.id, 3);
  assert.deepStrictEqual(w.chainBefore(step, new Map(acts.map((a) => [a.id, a]))).map((a) => a.id), [1, 2]);
  assert.strictEqual(w.findStep(acts, 'డయాలసిస్ వాటర్ ప్లాంట్ ఇన్స్టాలేషన్ ఎప్పుడు?').id, 3);
  assert.strictEqual(w.findStep(acts, 'when can we start the swimming pool?'), null);
});

test('my own top three takes assigned department tasks by priority, without re-ordering either list', () => {
  const t = (id, priority, due) => ({ id, priority, due_date: due });
  const mine = [t(1, 2, '2027-01-05'), t(2, 3, '2027-01-01')];
  const dept = [t(3, 1, '2027-02-01'), t(1, 2, '2027-01-05'), t(4, 4, null)];
  assert.deepStrictEqual(w.mergeByPriority(mine, dept).map((x) => x.id), [3, 1, 2]);
  assert.deepStrictEqual(w.mergeByPriority([], dept).map((x) => x.id), [3, 1, 4]);
});
