const test = require('node:test');
const assert = require('node:assert');
const { seedOrganization, seedOwner } = require('./organization');
const { seedSuperadmin } = require('../migrations/run');

// A stand-in database: records every statement and answers as an empty database unless told otherwise.
function fakeDb(answer = () => []) {
  const sql = [];
  let id = 0;
  return {
    sql,
    async query(text, params) {
      sql.push({ text, params });
      if (/INSERT INTO (users|businesses)[\s\S]*RETURNING id/.test(text)) return { rows: [{ id: ++id }] };
      return { rows: answer(text, params) || [] };
    },
    ran: (re) => sql.filter((s) => re.test(s.text)),
    markers: () => sql.filter((s) => /INSERT INTO migrations/.test(s.text)).map((s) => s.params[0]),
  };
}

async function withEnv(values, fn) {
  const names = ['SEED_ORGANIZATION', 'SEED_DEFAULT_PASSWORD', 'OWNER_PASSWORD', 'SUPERADMIN_PASSWORD'];
  const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  const { log, warn } = console;
  const out = [];
  console.log = console.warn = (...a) => out.push(a.join(' '));
  names.forEach((n) => delete process.env[n]);
  Object.assign(process.env, values);
  try {
    await fn(out);
  } finally {
    Object.assign(console, { log, warn });
    for (const n of names) {
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
    }
  }
}

test('without passwords no account is created, no marker is written and a warning is given', () => withEnv({}, async (out) => {
  const q = fakeDb();
  await seedSuperadmin(q);
  await seedOrganization(q);
  await seedOwner(q);
  assert.equal(q.ran(/INSERT INTO users/).length, 0);
  assert.deepEqual(q.markers(), []);
  assert.match(out.join('\n'), /set SUPERADMIN_PASSWORD/);
  assert.match(out.join('\n'), /set SEED_DEFAULT_PASSWORD/);
  assert.match(out.join('\n'), /set OWNER_PASSWORD/);
}));

test('with passwords the accounts and markers are created and no password is logged', () => {
  const env = { SEED_DEFAULT_PASSWORD: 'seed-pw-for-test', OWNER_PASSWORD: 'owner-pw-for-test', SUPERADMIN_PASSWORD: 'super-pw-for-test' };
  return withEnv(env, async (out) => {
    const q = fakeDb();
    await seedSuperadmin(q);
    await seedOrganization(q);
    await seedOwner(q);
    assert.ok(q.ran(/INSERT INTO users/).length > 2);
    assert.deepEqual(q.markers(), ['seed:organization-v1', 'seed:organization-v2-accountants', 'seed:owner-account-v1']);
    for (const pw of Object.values(env)) assert.ok(!out.join('\n').includes(pw));
  });
});

test('an existing Superadmin and seeded database keep their passwords', () => withEnv({ SUPERADMIN_PASSWORD: 'new-value-for-test' }, async () => {
  const q = fakeDb((text) => {
    if (/SELECT id FROM users WHERE email/.test(text)) return [{ id: 1 }];
    if (/filename = ANY/.test(text)) return [{ filename: 'seed:organization-v1' }, { filename: 'seed:organization-v2-accountants' }];
    if (/SELECT 1 FROM migrations/.test(text)) return [{}];
    return [];
  });
  await seedSuperadmin(q);
  await seedOrganization(q);
  await seedOwner(q);
  assert.equal(q.ran(/INSERT INTO users|password_hash/).length, 0);
}));
