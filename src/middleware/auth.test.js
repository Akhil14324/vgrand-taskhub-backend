const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'test-secret-for-the-auth-middleware-0123456789';
const db = require('../db');
const { authenticate } = require('./auth');

const run = async (authorization) => {
  const out = { status: null, passed: false };
  const res = { status(code) { out.status = code; return this; }, json() { return this; } };
  await authenticate({ headers: { authorization } }, res, () => { out.passed = true; });
  return out;
};
const token = (id) => `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}`;

test('a bad token is 401, a database problem is 503 and does not sign anyone out', async (t) => {
  assert.equal((await run('Bearer nonsense')).status, 401);
  t.mock.method(db, 'query', async () => { throw new Error('connection terminated'); });
  t.mock.method(console, 'error', () => {});
  assert.equal((await run(token(901))).status, 503);
});

test('a good token for an active person passes', async (t) => {
  t.mock.method(db, 'query', async () => ({ rows: [{ id: 902, role: 'user', status: 'active' }] }));
  assert.equal((await run(token(902))).passed, true);
});
