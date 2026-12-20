const test = require('node:test');
const assert = require('node:assert/strict');
const { blockingPreds } = require('./programme');

const A = (id, status, extra = {}) => ({ id, status, kind: 'work', todo_id: null, early_finish: '2027-01-0' + id, ...extra });
const graph = (acts, links) => ({ activities: acts, links: links.map(([p, s, type = 'FS']) => ({ pred_id: p, succ_id: s, type, lag_days: 0 })) });
const run = (acts, links, target) => { const g = graph(acts, links); const by = new Map(acts.map((a) => [a.id, a])); return blockingPreds(by.get(target), g, by).map((b) => b.pred.id); };

test('an open finish-to-start predecessor blocks; a done one does not', () => {
  assert.deepEqual(run([A(1, 'open'), A(2, 'done'), A(3, 'open')], [[1, 3], [2, 3]], 3), [1]);
});

test('a start-to-start predecessor blocks only until it has started', () => {
  assert.deepEqual(run([A(1, 'open'), A(2, 'open')], [[1, 2, 'SS']], 2), [1]);
  assert.deepEqual(run([A(1, 'in_progress'), A(2, 'open')], [[1, 2, 'SS']], 2), []);
});

test('a milestone that is only a marker is transparent: what waits for it waits for what is open before it', () => {
  const acts = [A(1, 'open'), A(2, 'open', { kind: 'milestone' }), A(3, 'open')];
  assert.deepEqual(run(acts, [[1, 2], [2, 3]], 3), [1]);
  // the start marker (nothing before it) never blocks
  assert.deepEqual(run([A(2, 'open', { kind: 'milestone' }), A(3, 'open')], [[2, 3]], 3), []);
});

test('a milestone that is a task of its own blocks until it is ticked', () => {
  assert.deepEqual(run([A(2, 'open', { kind: 'milestone', todo_id: 99 }), A(3, 'open')], [[2, 3]], 3), [2]);
});

test('the predecessor that finishes last (the one that sets the date) comes first', () => {
  const acts = [A(1, 'open', { early_finish: '2027-01-10' }), A(2, 'open', { early_finish: '2027-02-20' }), A(3, 'open')];
  assert.deepEqual(run(acts, [[1, 3], [2, 3]], 3), [2, 1]);
});
