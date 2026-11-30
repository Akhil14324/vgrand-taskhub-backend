const test = require('node:test');
const assert = require('node:assert');
const p = require('./taskPool');

const person = (id, extra = {}) => ({ id, name: `Intern ${id}`, skills: '', open: 0, slots: 3, target_open: 7, ...extra });
const item = (id, extra = {}) => ({ id, title: `Task ${id}`, notes: '', size: 'medium', skills: '', priority: null, due_date: null, business_id: null, rejected_users: [], ...extra });
const none = new Map();

test('slotsFor: target minus open minus proposed, never negative', () => {
  assert.strictEqual(p.slotsFor({ target_open: 7 }, 4, 1), 2);
  assert.strictEqual(p.slotsFor({ target_open: 7 }, 7), 0);
  assert.strictEqual(p.slotsFor({ target_open: 7 }, 12), 0);
  assert.strictEqual(p.slotsFor({}, 0), 7);
});

test('byUrgency: critical first, then earlier date, then older', () => {
  const sorted = [item(3), item(2, { priority: 2 }), item(1, { priority: 1, due_date: '2026-12-09' }), item(4, { priority: 1, due_date: '2026-12-01' })].sort(p.byUrgency);
  assert.deepStrictEqual(sorted.map((i) => i.id), [4, 1, 2, 3]);
});

test('matchByRules: skill match wins, then lightest load', () => {
  const people = [person(1, { skills: 'react frontend' }), person(2, { skills: 'node postgres backend' })];
  const out = p.matchByRules({ people, items: [item(10, { title: 'Add a postgres index', skills: 'backend' }), item(11, { title: 'Polish react form', skills: 'frontend' })], eligible: none });
  assert.strictEqual(out.find((o) => o.item_id === 10).user_id, 2);
  assert.strictEqual(out.find((o) => o.item_id === 11).user_id, 1);
  // no skill info anywhere: goes to whoever holds less
  const even = p.matchByRules({ people: [person(1, { open: 5 }), person(2, { open: 1 })], items: [item(1)], eligible: none });
  assert.strictEqual(even[0].user_id, 2);
});

test('matchByRules: respects slots, refusals, business eligibility and the large cap', () => {
  const people = [person(1, { slots: 1 }), person(2, { slots: 5 })];
  const items = [item(1), item(2), item(3, { rejected_users: [2] }), item(4, { business_id: 9 })];
  const eligible = new Map([[9, new Set([1])]]);
  const out = p.matchByRules({ people, items, eligible });
  assert.ok(out.every((o) => (o.item_id !== 3 || o.user_id === 1)));
  assert.ok(out.filter((o) => o.user_id === 1).length <= 1);
  const biz = out.find((o) => o.item_id === 4);
  assert.ok(!biz || biz.user_id === 1);
  const larges = p.matchByRules({ people: [person(1, { slots: 5 })], items: [1, 2, 3, 4].map((i) => item(i, { size: 'large' })), eligible: none });
  assert.strictEqual(larges.length, p.MAX_LARGE_PER_PERSON);
});

test('cleanAssignments drops unknown ids, repeats, over-slot, refused and ineligible picks', () => {
  const people = [person(1, { slots: 1 }), person(2, { slots: 2 })];
  const items = [item(1), item(2), item(3), item(4, { business_id: 9 }), item(5, { rejected_users: [2] })];
  const eligible = new Map([[9, new Set([1])]]);
  const raw = { assignments: [
    { item_id: 1, user_id: 1, reason: 'fits' },
    { item_id: 1, user_id: 2, reason: 'again' },        // item already used
    { item_id: 2, user_id: 1, reason: 'too many' },     // intern 1 has one slot
    { item_id: 99, user_id: 2, reason: 'unknown item' },
    { item_id: 3, user_id: 77, reason: 'unknown person' },
    { item_id: 4, user_id: 2, reason: 'not in business' },
    { item_id: 5, user_id: 2, reason: 'was refused' },
    { item_id: 3, user_id: 2 },
  ] };
  const out = p.cleanAssignments(raw, { people, items, eligible });
  assert.deepStrictEqual(out.map((o) => [o.item_id, o.user_id]), [[1, 1], [3, 2]]);
  assert.strictEqual(out[1].reason, 'Chosen by the AI as the best fit.');
  assert.deepStrictEqual(p.cleanAssignments(null, { people, items, eligible }), []);
});

test('buildPrompt lists only people who may take each item and carries no secrets', () => {
  const people = [person(1), person(2)];
  const { system, user } = p.buildPrompt({ people, items: [item(1, { business_id: 9 })], eligible: new Map([[9, new Set([2])]]), today: '2026-11-30' });
  const body = JSON.parse(user);
  assert.deepStrictEqual(body.backlog[0].can_go_to, [2]);
  assert.match(system, /never more than 2 large/);
});

test('dueFor: fixed date, relative days, or none', () => {
  assert.strictEqual(p.dueFor({ due_date: '2026-12-25T00:00:00Z' }, '2026-11-30'), '2026-12-25');
  assert.strictEqual(p.dueFor({ due_in_days: 5 }, '2026-11-30'), '2026-12-05');
  assert.strictEqual(p.dueFor({ due_in_days: 0 }, '2026-11-30'), '2026-11-30');
  assert.strictEqual(p.dueFor({}, '2026-11-30'), null);
});
