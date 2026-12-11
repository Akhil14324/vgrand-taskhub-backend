const test = require('node:test');
const assert = require('node:assert');
const db = require('./index');

function fakeClient(log, failOn) {
  return {
    query: async (text) => {
      log.push(text);
      if (failOn && text === failOn) throw new Error('boom');
      return { rows: [] };
    },
    release: () => log.push('release'),
  };
}

test('queries inside withTransaction use one client between BEGIN and COMMIT', async () => {
  const log = [];
  db.pool.connect = async () => fakeClient(log);
  db.pool.query = async (text) => { log.push(`pool:${text}`); return { rows: [] }; };
  await db.withTransaction(async () => {
    await db.query('A');
    await Promise.resolve();
    await db.query('B');
  });
  await db.query('outside');
  assert.deepStrictEqual(log, ['BEGIN', 'A', 'B', 'COMMIT', 'release', 'pool:outside']);
});

test('an error rolls the transaction back and rethrows', async () => {
  const log = [];
  db.pool.connect = async () => fakeClient(log, 'B');
  await assert.rejects(db.withTransaction(async () => { await db.query('A'); await db.query('B'); }), /boom/);
  assert.deepStrictEqual(log, ['BEGIN', 'A', 'B', 'ROLLBACK', 'release']);
});

test('a nested withTransaction joins the outer one', async () => {
  const log = [];
  let connects = 0;
  db.pool.connect = async () => { connects += 1; return fakeClient(log); };
  await db.withTransaction(async () => { await db.withTransaction(async () => { await db.query('X'); }); });
  assert.strictEqual(connects, 1);
  assert.deepStrictEqual(log, ['BEGIN', 'X', 'COMMIT', 'release']);
});
