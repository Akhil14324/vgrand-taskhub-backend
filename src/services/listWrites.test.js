const test = require('node:test');
const assert = require('node:assert');
const w = require('./listWrites');

/** db fake: `answers` maps the start of a SQL text to the rows it returns. Every call is recorded. */
function fake(answers = {}) {
  const calls = [];
  const d = {
    db: {
      query: async (sql, params) => {
        calls.push(['query', sql.replace(/\s+/g, ' ').trim(), params]);
        const key = Object.keys(answers).find((k) => sql.replace(/\s+/g, ' ').trim().startsWith(k));
        return { rows: key ? answers[key] : [] };
      },
    },
    emitToUsers: (...a) => calls.push(['emit', ...a]),
    announceTo: (...a) => calls.push(['announceTo', ...a]),
  };
  return { calls, d };
}
const me = { id: 5, name: 'Asha', global: null, memberships: new Map() };

test('parseLabels lowercases, strips #+@ and bad characters, de-duplicates, keeps 10', () => {
  assert.deepStrictEqual(w.parseLabels(['#Work', '+work', 'A b!', '', null]), ['work', 'ab']);
  assert.strictEqual(w.parseLabels(Array.from({ length: 15 }, (_, i) => `l${i}`)).length, 10);
  assert.deepStrictEqual(w.parseLabels('x'), []);
});

test('createList: name required; unknown colour falls back to indigo; sort_order is max + 1', async () => {
  assert.deepStrictEqual(await w.createList(me, { name: ' ' }, fake().d), { status: 400, body: { error: 'List name is required' } });
  const { calls, d } = fake({ 'SELECT COALESCE(MAX': [{ next: 4 }], 'INSERT INTO todo_lists': [{ id: 1 }] });
  const out = await w.createList(me, { name: 'Home', color: 'neon', emoji: 'home-outline' }, d);
  assert.deepStrictEqual(out, { status: 201, body: { list: { id: 1 } } });
  assert.deepStrictEqual(calls[1][2], [5, 'Home', 'indigo', 'home-outline', 4]);
});

test('updateList: only the owner; 404 when nothing updated', async () => {
  assert.strictEqual((await w.updateList(me, 3, { name: '' }, fake().d)).status, 400);
  assert.deepStrictEqual(await w.updateList(me, 3, { name: 'X' }, fake().d), { status: 404, body: { error: 'List not found' } });
  const { calls, d } = fake({ 'UPDATE todo_lists': [{ id: 3, name: 'X' }] });
  assert.deepStrictEqual(await w.updateList(me, 3, { name: 'X', color: 'red' }, d), { status: 200, body: { list: { id: 3, name: 'X' } } });
  assert.deepStrictEqual(calls[0][2], ['X', 'red', null, 3, 5]);
});

test('deleteList: owner only', async () => {
  assert.deepStrictEqual(await w.deleteList(me, 3, fake().d), { status: 404, body: { error: 'List not found' } });
  const { calls, d } = fake({ 'DELETE FROM todo_lists': [{ id: 3 }] });
  assert.deepStrictEqual(await w.deleteList(me, 3, d), { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(calls[0][2], [3, 5]);
});

test('createSection: needs a name, and a list the person owns; appends at the end by default', async () => {
  assert.strictEqual((await w.createSection(me, null, { name: '' }, fake().d)).status, 400);
  assert.deepStrictEqual(await w.createSection(me, 8, { name: 'Soon' }, fake().d), { status: 404, body: { error: 'List not found' } });
  const { calls, d } = fake({ 'SELECT 1 FROM todo_lists': [{}], 'SELECT id FROM todo_sections': [{ id: 1 }, { id: 2 }], 'INSERT INTO todo_sections': [{ id: 9 }] });
  const out = await w.createSection(me, 8, { name: 'Soon', description: 'd' }, d);
  assert.deepStrictEqual(out, { status: 201, body: { section: { id: 9 } } });
  assert.deepStrictEqual(calls.at(-1)[2], [8, 5, 'Soon', 'd', 3]);
});

test('createSection: a position in the middle renumbers the sections after the gap', async () => {
  const { calls, d } = fake({ 'SELECT id FROM todo_sections': [{ id: 1 }, { id: 2 }, { id: 3 }], 'INSERT INTO todo_sections': [{ id: 9 }] });
  await w.createSection(me, null, { name: 'Mid', position: 1 }, d);
  const renumber = calls.find((c) => c[1].startsWith('UPDATE todo_sections s SET sort_order'));
  assert.deepStrictEqual(renumber[2], [[1, 2, 3], 1]);
  assert.deepStrictEqual(calls.at(-1)[2], [null, 5, 'Mid', '', 2]);
});

test('createBusinessSection: managers or leadership only, business must exist, audience is told', async () => {
  const member = { id: 5, global: null, memberships: new Map([[3, 'member']]) };
  assert.strictEqual((await w.createBusinessSection(member, 3, { name: 'x' }, fake().d)).status, 403);
  const head = { id: 5, global: null, memberships: new Map([[3, 'head']]) };
  assert.strictEqual((await w.createBusinessSection(head, 3, { name: '' }, fake().d)).status, 400);
  assert.deepStrictEqual(await w.createBusinessSection(head, 3, { name: 'x' }, fake().d), { status: 404, body: { error: 'Business not found' } });
  const { calls, d } = fake({ 'SELECT id FROM businesses': [{ id: 3 }], 'INSERT INTO todo_sections': [{ id: 9 }], 'SELECT user_id FROM user_businesses': [{ user_id: 1 }, { user_id: 2 }] });
  const out = await w.createBusinessSection(head, 3, { name: 'x' }, d);
  assert.strictEqual(out.status, 201);
  assert.deepStrictEqual(calls.at(-1), ['emit', [1, 2], 'todo:changed', { todoId: 0, action: 'section' }]);
});

test('updateSection: 404 for someone else\'s; keeps unchanged fields; archive flag; business sections tell the audience', async () => {
  const mine = { id: 9, owner_id: 5, business_id: null, name: 'Old', description: 'od', archived: false };
  assert.strictEqual((await w.updateSection(me, 9, {}, fake().d)).status, 404);
  assert.strictEqual((await w.updateSection(me, 9, {}, fake({ 'SELECT * FROM todo_sections': [{ ...mine, owner_id: 77 }] }).d)).status, 404);
  assert.strictEqual((await w.updateSection(me, 9, { name: '' }, fake({ 'SELECT * FROM todo_sections': [mine] }).d)).status, 400);
  const { calls, d } = fake({ 'SELECT * FROM todo_sections': [mine], 'UPDATE todo_sections': [{ id: 9 }] });
  const out = await w.updateSection(me, 9, { archived: 1 }, d);
  assert.deepStrictEqual(out, { status: 200, body: { section: { id: 9 } } });
  assert.deepStrictEqual(calls[1][2], ['Old', 'od', true, 9]);
  assert.ok(!calls.some((c) => c[0] === 'emit'));
  const biz = { ...mine, business_id: 3, owner_id: 99 };
  const head = { id: 5, global: null, memberships: new Map([[3, 'head']]) };
  const b = fake({ 'SELECT * FROM todo_sections': [biz], 'UPDATE todo_sections': [{ id: 9 }], 'SELECT user_id': [{ user_id: 4 }] });
  await w.updateSection(head, 9, { name: 'New' }, b.d);
  assert.deepStrictEqual(b.calls.at(-1), ['emit', [4], 'todo:changed', { todoId: 0, action: 'section' }]);
});

test('deleteSection: 404 unless changeable; deletes the row', async () => {
  assert.strictEqual((await w.deleteSection(me, 9, fake().d)).status, 404);
  const { calls, d } = fake({ 'SELECT * FROM todo_sections': [{ id: 9, owner_id: 5, business_id: null }] });
  assert.deepStrictEqual(await w.deleteSection(me, 9, d), { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(calls[1].slice(1), ['DELETE FROM todo_sections WHERE id = $1', [9]]);
});

test('renameLabel: both names required, renames on my to-dos and favourites, then announces to me', async () => {
  assert.strictEqual((await w.renameLabel(me, 'a', { name: '!!' }, fake().d)).status, 400);
  const { calls, d } = fake();
  assert.deepStrictEqual(await w.renameLabel(me, '#Work', { name: 'Job' }, d), { status: 200, body: { ok: true } });
  assert.deepStrictEqual(calls[0][2], [5, 'work', 'job']);
  assert.deepStrictEqual(calls[1][2], [5, 'work', 'job']);
  assert.deepStrictEqual(calls[2], ['announceTo', [5], 0, 'updated']);
});

test('deleteLabel: removes the label from my to-dos and favourites', async () => {
  assert.strictEqual((await w.deleteLabel(me, '??', fake().d)).status, 400);
  const { calls, d } = fake();
  assert.deepStrictEqual(await w.deleteLabel(me, 'Work', d), { status: 200, body: { deleted: true } });
  assert.deepStrictEqual(calls[0][2], [5, 'work']);
  assert.deepStrictEqual(calls[2], ['announceTo', [5], 0, 'updated']);
});

test('ensureList: a list with the same name (any capitals) is returned, not duplicated; a new name is created', async () => {
  const found = fake({ 'SELECT * FROM todo_lists': [{ id: 7, name: 'Home' }] });
  const same = await w.ensureList(me, { name: ' home ' }, found.d);
  assert.deepStrictEqual(same, { status: 200, body: { list: { id: 7, name: 'Home' }, existed: true } });
  assert.ok(found.calls.some((c) => /pg_advisory_xact_lock/.test(c[1])), 'same-name calls queue up');
  assert.ok(!found.calls.some((c) => /INSERT INTO todo_lists/.test(c[1])));
  assert.deepStrictEqual(found.calls.find((c) => /SELECT \* FROM todo_lists/.test(c[1]))[2], [5, 'home']);

  const fresh = fake({ 'SELECT COALESCE(MAX': [{ next: 2 }], 'INSERT INTO todo_lists': [{ id: 8, name: 'Work' }] });
  assert.deepStrictEqual(await w.ensureList(me, { name: 'Work', color: 'red' }, fresh.d), { status: 201, body: { list: { id: 8, name: 'Work' }, existed: false } });
  assert.strictEqual((await w.ensureList(me, { name: '  ' }, fake().d)).status, 400);
});
