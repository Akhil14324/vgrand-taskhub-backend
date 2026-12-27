const test = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-of-at-least-thirty-two-characters';
const { catalog, resolve, hasSecretKey, redact } = require('./appApi');
const { checkUrl, isPublic } = require('./safeFetch');
const { appTools } = require('./tools/app');
const { fakeServer, makeDeps } = require('./testkit');
const { registerTools } = require('./registry');
const { createWriteLimiter } = require('./writeLimit');

test('the action list is read from the routers server.js mounts, without the sign-in and password ones', () => {
  const lines = catalog().map((r) => `${r.method} ${r.path}`);
  assert.ok(lines.length > 400, `only ${lines.length}`);
  for (const l of ['GET /api/todos', 'POST /api/todos', 'GET /api/monitor/people', 'DELETE /api/boards/:id']) {
    assert.ok(lines.some((x) => x === l || x.startsWith(l.split(':')[0])), l);
  }
  assert.ok(!lines.some((l) => /password|\/api\/auth|login-as|\/api\/agents/i.test(l)));
});

test('a path cannot slip past the block list or leave the API', () => {
  for (const p of ['/auth/login', '/users/me/PASSWORD', '/users/me/password/', '/access/login-as/1', '/todos/../auth/me', '/todos/%2e%2e/auth', '//evil.example/x', 'http://evil.example']) {
    for (const m of ['GET', 'POST', 'PUT']) assert.throws(() => resolve(m, p), undefined, `${m} ${p}`);
  }
  assert.equal(resolve('GET', '/todos?limit=2').pathname, '/api/todos');
  assert.equal(resolve('GET', '/api/todos').pathname, '/api/todos');
});

test('secrets are refused going in and hidden coming out', () => {
  assert.ok(hasSecretKey({ a: [{ new_password: 'x' }] }));
  assert.ok(!hasSecretKey({ title: 'x' }));
  assert.deepEqual(redact({ user: { password_hash: 'h', name: 'n' } }), { user: { password_hash: '[hidden]', name: 'n' } });
});

test('file addresses must be https and public', () => {
  for (const u of ['http://example.com/a', 'https://127.0.0.1/a', 'https://10.0.0.8/a', 'https://[::1]/a', 'https://[::ffff:127.0.0.1]/a', 'https://169.254.169.254/', 'file:///etc/passwd']) assert.throws(() => checkUrl(u), undefined, u);
  assert.ok(checkUrl('https://example.com/a.mp4'));
  assert.ok(!isPublic('192.168.1.1', 4));
});

function setup({ scope = 'todos:read todos:write', writeTools = null, reply = { status: 201, data: { id: 5, token: 'abc' } } } = {}) {
  const made = makeDeps();
  const calls = [];
  made.d.requestApi = async (...args) => { calls.push(args); return reply; };
  const server = fakeServer();
  registerTools(server, { tools: appTools, user: { id: 5, scope }, config: { writes: true, writeTools }, deps: made.d, limiter: createWriteLimiter() });
  return { server, calls, log: made.log };
}

test('app_change runs as the person, is audited after it, and hides tokens in the answer', async () => {
  const { server, calls, log } = setup();
  const out = await server.tools.app_change.handler({ method: 'POST', path: '/todos', body: { title: 'x' } });
  assert.ok(!out.isError, out.content[0].text);
  assert.deepEqual(calls[0].slice(0, 3), [5, 'POST', '/api/todos']);
  assert.ok(out.content[0].text.includes('[hidden]'));
  assert.ok(log.some((l) => Array.isArray(l) && /INSERT INTO mcp_audit_log/.test(l[1])));
});

test('a refusal from the app is passed on and nothing is audited', async () => {
  const { server, log } = setup({ reply: { status: 403, data: { error: 'Admin access required' } } });
  const out = await server.tools.app_change.handler({ method: 'POST', path: '/todos', body: {} });
  assert.ok(out.isError);
  assert.match(out.content[0].text, /Admin access required/);
  assert.ok(!log.some((l) => Array.isArray(l) && /INSERT INTO mcp_audit_log/.test(l[1])));
});

test('app_change is not offered to a read-only connection or under the lists-only allowlist', () => {
  assert.ok(!setup({ scope: 'todos:read' }).server.tools.app_change);
  assert.ok(!setup({ writeTools: ['create_list'] }).server.tools.app_change);
  assert.ok(setup({ scope: 'todos:read' }).server.tools.app_read);
});
