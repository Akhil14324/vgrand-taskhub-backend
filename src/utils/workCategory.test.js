const test = require('node:test');
const assert = require('node:assert');
const { NEEDS, buildCategories } = require('./workCategory');

const today = '2026-12-18';
let next = 1;
const task = (title, more = {}) => ({ id: next++, parent_id: null, title, is_done: false, status: 'todo', priority: 4, ...more });
const tree = (name, n, more) => {
  const root = task(name);
  return [root, ...Array.from({ length: n }, (_, i) => task(`${name}: step ${i + 1}`, { parent_id: root.id, ...more }))];
};
const cat = (out, title) => out.tasks.find((t) => t.title === title).category;
const all = (c) => [...c.todo, ...c.pending, ...c.done];

test('100, 500 and 1000 tasks: every one is listed exactly once', () => {
  for (const size of [100, 500, 1000]) {
    const items = [...tree('Electrical', size - 11), ...Array.from({ length: 10 }, (_, i) => task(`Loose thing ${i}`))];
    const out = buildCategories(items, today);
    const ids = out.categories.flatMap(all);
    assert.strictEqual(ids.length, size);
    assert.strictEqual(new Set(ids).size, size);
    assert.strictEqual(out.categories.reduce((n, c) => n + c.total, 0), size);
  }
});

test('loose tasks join the existing category they name, or a new meaningful one, else wait for a person', () => {
  const out = buildCategories([...tree('Fire Safety', 2), task('Fire NOC application'), task('ICU equipment quotes'), task('Call Ravi back'), task('Electrical and plumbing walk')], today);
  assert.strictEqual(cat(out, 'Fire NOC application'), 'Fire Safety');
  assert.strictEqual(cat(out, 'ICU equipment quotes'), 'Equipment Procurement');
  assert.strictEqual(cat(out, 'Call Ravi back'), null);
  assert.strictEqual(cat(out, 'Electrical and plumbing walk'), null);
  assert.strictEqual(out.categories[0].name, NEEDS);
});

test('a manager\'s choice wins and covers the steps', () => {
  const root = task('Misc', { chosen: 'Plumbing' });
  const out = buildCategories([root, task('order pipes', { parent_id: root.id })], today);
  assert.strictEqual(cat(out, 'order pipes'), 'Plumbing');
});

test('20 tasks: three to do, the rest pending or done, and the next one moves up', () => {
  const [root, ...steps] = tree('Electrical', 19);
  steps.slice(0, 5).forEach((t) => { t.is_done = true; });
  steps[5].dep_state = 'blocked';
  steps[6].start_date = '2027-01-10';
  const first = buildCategories([root, ...steps], today).categories[0];
  assert.strictEqual(first.todo.length, 3);
  assert.strictEqual(first.todo.length + first.pending.length + first.done.length, 20);
  assert.ok(!first.todo.includes(steps[5].id) && !first.todo.includes(steps[6].id) && !first.todo.includes(root.id));
  const done = first.todo[0];
  steps.find((t) => t.id === done).is_done = true;
  const second = buildCategories([root, ...steps], today).categories[0];
  assert.strictEqual(second.todo.length, 3);
  assert.ok(!second.todo.includes(done));
});
