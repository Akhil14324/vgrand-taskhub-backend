const test = require('node:test');
const assert = require('node:assert');
const { mayRestore, listRecycle, restoreFromRecycle } = require('./recycle');

const person = (id, memberships = [], global = null) => ({ id, global, memberships: new Map(memberships) });

test('who may bring a to-do back: its creator, leadership, or its business\'s managers', () => {
  assert.strictEqual(mayRestore(person(5), { created_by: 5 }), true);
  assert.strictEqual(mayRestore(person(6), { created_by: 5 }), false);
  assert.strictEqual(mayRestore(person(6, [], 1), { created_by: 5 }), true);
  assert.strictEqual(mayRestore(person(6, [[3, 'head']]), { created_by: 5, business_id: 3 }), true);
  assert.strictEqual(mayRestore(person(6, [[3, 'member']]), { created_by: 5, business_id: 3 }), false);
});

test('listRecycle shows only what the person may restore', async () => {
  const rows = [
    { id: 1, deleted_at: 'a', data: { id: 10, title: 'Mine', created_by: 5 }, with_subtasks: 2, business_name: null },
    { id: 2, deleted_at: 'b', data: { id: 11, title: 'Theirs', created_by: 6 }, with_subtasks: 0, business_name: null },
  ];
  const out = await listRecycle(person(5), { db: { query: async () => ({ rows }) } });
  assert.deepStrictEqual(out, [{ id: 1, todo_id: 10, title: 'Mine', business_name: null, deleted_at: 'a', with_subtasks: 2 }]);
});

function fakeClient(script) {
  const log = [];
  return {
    log,
    client: {
      query: async (sql, params) => {
        const flat = sql.replace(/\s+/g, ' ').trim();
        log.push(flat.slice(0, 50));
        const hit = script.find(([prefix]) => flat.startsWith(prefix));
        return { rows: hit ? hit[1] : [] };
      },
      release: () => log.push('release'),
    },
  };
}

test('restore: unknown entry is 404 and nothing is begun', async () => {
  const { client, log } = fakeClient([]);
  const out = await restoreFromRecycle(person(5), 9, {}, { db: { pool: { connect: async () => client } }, announce: async () => {} });
  assert.deepStrictEqual(out, { status: 404, body: { error: 'Not in the recycle bin' } });
  assert.ok(!log.includes('BEGIN'));
  assert.strictEqual(log.at(-1), 'release');
});

test('restore: someone who may not is 403', async () => {
  const top = { id: 9, txid: 1, data: { id: 10, created_by: 6 } };
  const { client } = fakeClient([['SELECT * FROM deleted_rows WHERE id', [top]]]);
  const out = await restoreFromRecycle(person(5), 9, {}, { db: { pool: { connect: async () => client } }, announce: async () => {} });
  assert.strictEqual(out.status, 403);
});

test('restore: puts the to-do back inside one transaction, runs beforeCommit before COMMIT, announces it, releases the client', async () => {
  const top = { id: 9, txid: 1, data: { id: 10, created_by: 5, parent_id: null } };
  const batch = [{ id: 9, table_name: 'todos', data: top.data }];
  const { client, log } = fakeClient([
    ['SELECT * FROM deleted_rows WHERE id', [top]],
    ['SELECT * FROM deleted_rows WHERE txid', batch],
    ['INSERT INTO todos', [{ id: 10 }]],
  ]);
  const announced = [];
  let seen = null;
  const out = await restoreFromRecycle(person(5), 9, { beforeCommit: async (c, result) => { log.push('beforeCommit'); seen = { sameClient: c === client, result }; } },
    { db: { pool: { connect: async () => client } }, announce: async (...a) => { announced.push(a); } });
  assert.deepStrictEqual(out, { status: 200, body: { restored_todos: 1, restored_rows: 1, todo_id: 10 } });
  assert.deepStrictEqual(log.filter((l) => ['BEGIN', 'beforeCommit', 'COMMIT', 'release'].includes(l)), ['BEGIN', 'beforeCommit', 'COMMIT', 'release']);
  assert.strictEqual(seen.sameClient, true);
  assert.deepStrictEqual(announced, [[10, 'created']]);
});

test('restore: an error rolls back and is rethrown, and the client is still released', async () => {
  const top = { id: 9, txid: 1, data: { id: 10, created_by: 5 } };
  const { client, log } = fakeClient([['SELECT * FROM deleted_rows WHERE id', [top]]]);
  const q = client.query;
  client.query = async (sql, p) => { if (sql.startsWith('SELECT * FROM deleted_rows WHERE txid')) throw new Error('db down'); return q(sql, p); };
  await assert.rejects(restoreFromRecycle(person(5), 9, {}, { db: { pool: { connect: async () => client } }, announce: async () => {} }), /db down/);
  assert.strictEqual(log.at(-1), 'release');
});
