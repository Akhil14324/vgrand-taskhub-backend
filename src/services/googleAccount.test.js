// The company account's token handling, with Google and the database played by small stand-ins.
const test = require('node:test');
const assert = require('node:assert');
const google = require('../utils/google');
const svc = require('./googleAccount');

const env = {
  GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_ALLOWED_ACCOUNT: 'meet@company.example',
  GOOGLE_TOKEN_KEY: 'k'.repeat(40), PUBLIC_API_URL: 'https://api.company.example',
};
const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });

function world({ row, answers }) {
  const calls = [];
  const told = [];
  const state = { row: row === undefined ? { id: 1, email: 'meet@company.example', status: 'connected', refresh_token_enc: google.seal('refresh-1', env.GOOGLE_TOKEN_KEY), connected_by: 7 } : row };
  const d = {
    env,
    sleep: async () => {},
    notify: async (ids, note) => told.push([ids, note.type]),
    db: {
      query: async (sql) => {
        if (/^SELECT \* FROM google_org_account/.test(sql)) return { rows: state.row ? [state.row] : [] };
        if (/status = 'revoked'/.test(sql)) {
          if (state.row.status !== 'connected') return { rows: [] };
          state.row = { ...state.row, status: 'revoked' };
          return { rows: [{ connected_by: state.row.connected_by }] };
        }
        throw new Error(`unexpected query: ${sql}`);
      },
    },
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      const next = answers.shift();
      if (!next) throw new Error(`unexpected call to ${url}`);
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { d, calls, told, state };
}

test.beforeEach(() => svc.forget());

test('an access token is fetched once, reused, and renewed shortly before it expires', async () => {
  const w = world({ answers: [reply(200, { access_token: 'a1', expires_in: 3600 }), reply(200, { access_token: 'a2', expires_in: 60 }), reply(200, { access_token: 'a3', expires_in: 3600 })] });
  assert.strictEqual((await svc.accessToken({}, w.d)).token, 'a1');
  assert.strictEqual((await svc.accessToken({}, w.d)).token, 'a1');
  assert.strictEqual(w.calls.length, 1);
  assert.match(w.calls[0].body, /grant_type=refresh_token/);
  assert.strictEqual((await svc.accessToken({ force: true }, w.d)).token, 'a2');
  assert.strictEqual((await svc.accessToken({}, w.d)).token, 'a3', 'a token about to expire is not reused');
});

test('requests arriving together share one renewal', async () => {
  const w = world({ answers: [reply(200, { access_token: 'a1', expires_in: 3600 })] });
  const all = await Promise.all([1, 2, 3, 4].map(() => svc.accessToken({}, w.d)));
  assert.deepStrictEqual(all.map((x) => x.token), ['a1', 'a1', 'a1', 'a1']);
  assert.strictEqual(w.calls.length, 1);
});

test('revoked or expired authorisation is recorded, the connector told once, and a reconnect asked for', async () => {
  const w = world({ answers: [reply(400, { error: 'invalid_grant' })] });
  await assert.rejects(svc.accessToken({}, w.d), { code: 'google_reconnect', status: 503 });
  assert.strictEqual(w.state.row.status, 'revoked');
  await assert.rejects(svc.accessToken({}, w.d), { code: 'google_reconnect' });
  assert.deepStrictEqual(w.told, [[[7], 'google_account']]);
  assert.strictEqual(w.calls.length, 1, 'Google is not asked again');
});

test('a passing Google failure does not disconnect the account', async () => {
  const w = world({ answers: [reply(500, {}), reply(200, { access_token: 'a1', expires_in: 3600 })] });
  await assert.rejects(svc.accessToken({}, w.d), { status: 502 });
  assert.strictEqual(w.state.row.status, 'connected');
  assert.strictEqual((await svc.accessToken({}, w.d)).token, 'a1');
});

test('a changed encryption key asks for a reconnect', async () => {
  const w = world({ row: { id: 1, email: 'meet@company.example', status: 'connected', refresh_token_enc: google.seal('r', 'another-key'.repeat(4)), connected_by: 7 }, answers: [] });
  await assert.rejects(svc.accessToken({}, w.d), { code: 'google_reconnect' });
});

test('no account, or no settings, says so', async () => {
  await assert.rejects(svc.accessToken({}, world({ row: null, answers: [] }).d), { code: 'google_not_connected' });
  const w = world({ answers: [] });
  await assert.rejects(svc.accessToken({}, { ...w.d, env: {} }), { code: 'google_not_connected' });
});

test('a call renews an expired token and repeats once', async () => {
  const w = world({ answers: [reply(200, { access_token: 'old', expires_in: 3600 }), reply(401, {}), reply(200, { access_token: 'new', expires_in: 3600 }), reply(200, { id: 'e1' })] });
  const out = await svc.calendar('GET', '/calendars/primary/events/e1', null, w.d);
  assert.deepStrictEqual(out, { status: 200, data: { id: 'e1' } });
  assert.strictEqual(w.calls[3].headers.Authorization, 'Bearer new');
});

test('a busy Google is tried again, and gives a clear error if it stays busy', async () => {
  const w = world({ answers: [reply(200, { access_token: 'a', expires_in: 3600 }), reply(503, {}), new Error('network'), reply(200, { ok: 1 })] });
  assert.strictEqual((await svc.calendar('GET', '/x', null, w.d)).status, 200);
  svc.forget();
  const busy = world({ answers: [reply(200, { access_token: 'a', expires_in: 3600 }), reply(429, {}), reply(429, {}), reply(429, {})] });
  await assert.rejects(svc.calendar('GET', '/x', null, busy.d), { status: 503 });
});

test('a switched-off API and missing permission are named', async () => {
  const off = world({ answers: [reply(200, { access_token: 'a', expires_in: 3600 }), reply(403, { error: { errors: [{ reason: 'accessNotConfigured' }] } })] });
  await assert.rejects(svc.calendar('GET', '/x', null, off.d), { code: 'google_api_disabled' });
  svc.forget();
  const denied = world({ answers: [reply(200, { access_token: 'a', expires_in: 3600 }), reply(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } })] });
  await assert.rejects(svc.calendar('GET', '/x', null, denied.d), { code: 'google_permission' });
});

test('the app is never given the token, and only administrators get the settings', async () => {
  const w = world({ answers: [] });
  const everyone = await svc.status(false, w.d);
  assert.deepStrictEqual(everyone, { configured: true, connected: true, organizer_email: 'meet@company.example', can_admin: false });
  const admin = await svc.status(true, w.d);
  assert.strictEqual(admin.redirect_uri, 'https://api.company.example/api/google/oauth/callback');
  assert.ok(!JSON.stringify(admin).includes(w.state.row.refresh_token_enc) && !JSON.stringify(admin).includes('secret'));
});
