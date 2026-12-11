const test = require('node:test');
const assert = require('node:assert');
const { DEFAULT_DEPARTMENTS, similarity, suggestByRules, checkAnswer, placement, pendingSuggestion } = require('./classify');

const departments = (base, members = {}) => DEFAULT_DEPARTMENTS.map((name, i) => ({ id: base + i, name, member_ids: members[name] || [] }));
const INFRA = { id: 1, name: 'VGrand Infra', departments: departments(100, { Logistics: [7], 'Finance & Accounts': [8], Operations: [8] }) };
const HEALTH = { id: 2, name: 'VGrand Healthcare', departments: departments(200) };
const ALL = [INFRA, HEALTH];
const id = (business, name) => business.departments.find((d) => d.name === name).id;
const task = (title, over = {}) => ({ title, notes: '', labels: [], business_id: 1, ...over });
const name = (s) => ALL.flatMap((b) => b.departments).find((d) => d.id === s.department_id)?.name || 'Unclassified';

test('clear work is placed', () => {
  assert.strictEqual(name(suggestByRules(task('Pay the GST invoice'), ALL)), 'Finance & Accounts');
  assert.strictEqual(name(suggestByRules(task('Interview two candidates for supervisor'), ALL)), 'Human Resources (HR)');
  assert.strictEqual(name(suggestByRules(task('Order cement from the vendor'), ALL)), 'Purchase & Procurement');
  assert.strictEqual(name(suggestByRules(task('Fix the login bug on the website'), ALL)), 'IT & Software Development');
});

test('unclear or mixed work stays Unclassified', () => {
  for (const title of ['Call Ravi', 'Follow up', 'Meeting at 5', 'Pay the vendor', 'Plan the work']) {
    assert.strictEqual(suggestByRules(task(title), ALL).department_id, null, title);
  }
});

test('words are matched whole', () => {
  // "ads" inside "roads" and "app" inside "approval" are not evidence.
  assert.strictEqual(suggestByRules(task('Roads approval'), ALL).department_id, null);
});

test('a business task never leaves its business', () => {
  const s = suggestByRules(task('Pay the GST invoice for VGrand Healthcare'), ALL);
  assert.strictEqual(s.business_id, 1);
  assert.strictEqual(s.department_id, id(INFRA, 'Finance & Accounts'));
});

test('a personal task needs the business to be clear', () => {
  const none = suggestByRules(task('Pay the GST invoice', { business_id: null }), ALL);
  assert.deepStrictEqual([none.business_id, none.department_id], [null, null]);
  const named = suggestByRules(task('Pay the GST invoice for Healthcare', { business_id: null }), ALL);
  assert.deepStrictEqual([named.business_id, name(named)], [2, 'Finance & Accounts']);
  // "VGrand" is in both names, so it points at neither.
  assert.strictEqual(suggestByRules(task('VGrand GST invoice', { business_id: null }), ALL).business_id, null);
});

test('the assignee counts only when they belong to one department', () => {
  assert.strictEqual(name(suggestByRules(task('Truck documents', { assignee_id: 7 }), ALL)), 'Logistics');
  assert.strictEqual(suggestByRules(task('Weekly sheet', { assignee_id: 8 }), ALL).department_id, null);
});

test('confirmed tasks teach later ones', () => {
  const examples = [{ title: 'Weekly contractor reconciliation sheet', business_id: 1, department_id: id(INFRA, 'Quality Control') }];
  const s = suggestByRules(task('Contractor reconciliation sheet for Block C'), ALL, examples);
  assert.strictEqual(name(s), 'Quality Control');
  assert.strictEqual(s.source, 'memory');
  assert.match(s.reason, /which was confirmed in Quality Control/);
  // A correction beats the keywords that pointed elsewhere.
  const corrected = suggestByRules(task('Reconcile vendor invoice payment block C'), ALL, [{ title: 'Reconcile vendor invoice payment', business_id: 1, department_id: id(INFRA, 'Quality Control') }]);
  assert.strictEqual(name(corrected), 'Quality Control');
  assert.strictEqual(similarity('Buy milk', 'Pay salaries'), 0);
});

test("only a real department of the right business is accepted from the AI", () => {
  const good = { business_id: 1, department_id: id(INFRA, 'Production'), confidence: 'high', reason: 'slab casting' };
  assert.strictEqual(name(checkAnswer(task('x'), ALL, good)), 'Production');
  for (const bad of [
    null,
    { ...good, department_id: 9999 },
    { ...good, department_id: id(HEALTH, 'Production') },
    { ...good, confidence: 'low' },
    { ...good, reason: '' },
  ]) assert.strictEqual(checkAnswer(task('x'), ALL, bad).department_id, null, JSON.stringify(bad));
  // A business task keeps its business whatever the AI says.
  assert.strictEqual(checkAnswer(task('x'), ALL, { ...good, business_id: 2 }).business_id, 1);
});

test('what a stored row means', () => {
  const map = new Map([[100, { id: 100, business_id: 1 }], [200, { id: 200, business_id: 2 }], [101, { id: 101, business_id: 1, archived_at: 'x' }]]);
  assert.deepStrictEqual(placement({ business_id: 1 }, { department_id: 100, confirmed_at: 'x' }, map), { business_id: 1, department_id: 100, confirmed: true });
  // Another business's department, a removed one, or a label on a business task do not count.
  assert.strictEqual(placement({ business_id: 1 }, { business_id: 2, department_id: 200 }, map).department_id, null);
  assert.strictEqual(placement({ business_id: 1 }, { department_id: 101 }, map).department_id, null);
  assert.strictEqual(placement({ business_id: 1 }, { business_id: 2 }, map).business_id, 1);
  assert.deepStrictEqual(placement({ business_id: null }, { business_id: 2, department_id: 200 }, map), { business_id: 2, department_id: 200, confirmed: false });
  assert.strictEqual(pendingSuggestion({ business_id: 1 }, { suggested_department_id: 100 }, map).department_id, 100);
  assert.strictEqual(pendingSuggestion({ business_id: 1 }, { suggested_department_id: 100, confirmed_at: 'x' }, map), null);
  assert.strictEqual(pendingSuggestion({ business_id: 1 }, { suggested_department_id: 200 }, map), null);
});
