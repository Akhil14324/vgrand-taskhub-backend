const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const drive = require('./googleDrive');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const keyJson = JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: pem, token_uri: 'https://oauth2.example/token' });

const json = (body, status = 200, headers = {}) => ({ ok: status < 400, status, statusText: String(status), headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, arrayBuffer: async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, opts = {}) => { calls.push({ url: String(url), opts }); return handler(String(url), opts, calls.length); };
  f.calls = calls;
  return f;
}

test('parseKey reads the JSON or base64 of it, and never echoes a bad key', () => {
  assert.equal(drive.parseKey(keyJson).clientEmail, 'svc@proj.iam.gserviceaccount.com');
  assert.equal(drive.parseKey(Buffer.from(keyJson).toString('base64')).clientEmail, 'svc@proj.iam.gserviceaccount.com');
  assert.throws(() => drive.parseKey('{"private_key":"SECRET-VALUE"}'), (e) => e.code === 'bad_key' && !e.message.includes('SECRET-VALUE'));
  assert.throws(() => drive.parseKey(''), (e) => e.code === 'no_key');
});

test('signJwt makes an RS256 token with the read-only scope that the public key verifies', () => {
  const key = drive.parseKey(keyJson);
  const jwt = drive.signJwt(key, { now: 1_700_000_000_000 });
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/drive.readonly');
  assert.equal(claims.iss, 'svc@proj.iam.gserviceaccount.com');
  assert.equal(claims.aud, 'https://oauth2.example/token');
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(crypto.createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, 'base64url')));
});

test('the access token is cached until 2 minutes before it expires, then fetched again', async () => {
  let clock = 1_000_000;
  let tokens = 0;
  const f = fakeFetch((url) => (url.includes('/token') ? json({ access_token: `t${++tokens}`, expires_in: 3600 }) : json({})));
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f, now: () => clock });
  assert.equal(await client.accessToken(), 't1');
  clock += 3400 * 1000; // 3400 s: still inside 3600 - 120
  assert.equal(await client.accessToken(), 't1');
  assert.equal(f.calls.length, 1);
  clock += 100 * 1000; // 3500 s: past 3480
  assert.equal(await client.accessToken(), 't2');
  const form = new URLSearchParams(f.calls[0].opts.body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.ok(form.get('assertion').split('.').length === 3);
});

test('two calls at once share one token request', async () => {
  const f = fakeFetch((url) => json(url.includes('/token') ? { access_token: 'x', expires_in: 3600 } : {}));
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f });
  const [a, b] = await Promise.all([client.accessToken(), client.accessToken()]);
  assert.equal(a, b);
  assert.equal(f.calls.length, 1);
});

test('429 and 5xx are retried with a wait, a 401 gets a fresh token once, other errors are not retried', async () => {
  const waits = [];
  let n = 0;
  const f = fakeFetch((url) => {
    if (url.includes('/token')) return json({ access_token: 'x', expires_in: 3600 });
    n += 1;
    if (n === 1) return json({}, 429, { 'retry-after': '2' });
    if (n === 2) return json({}, 503);
    return json({ id: 'f1', name: 'a.pdf' });
  });
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f, sleep: async (ms) => waits.push(ms) });
  assert.equal((await client.getFile('f1')).name, 'a.pdf');
  assert.deepEqual(waits, [2000, 800]);

  let tokens = 0;
  let calls = 0;
  const g = fakeFetch((url) => {
    if (url.includes('/token')) return json({ access_token: `t${++tokens}`, expires_in: 3600 });
    calls += 1;
    return calls === 1 ? json({}, 401) : json({ id: 'ok' });
  });
  const c2 = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: g, sleep: async () => {} });
  assert.equal((await c2.getFile('f')).id, 'ok');
  assert.equal(tokens, 2);

  const h = fakeFetch((url) => (url.includes('/token') ? json({ access_token: 'x', expires_in: 3600 }) : json({ error: { message: 'no' } }, 404)));
  const c3 = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: h, sleep: async () => {} });
  await assert.rejects(() => c3.getFile('missing'), (e) => e.code === 'not_found');
  assert.equal(h.calls.filter((c) => !c.url.includes('/token')).length, 1);
});

test('listFolder walks subfolders and every page, and gives each file its folder path; shortcuts are left out', async () => {
  const tree = {
    root: [{ id: 'sub', name: 'BOQ', mimeType: drive.FOLDER }, { id: 'a', name: 'a.pdf', mimeType: 'application/pdf' }, { id: 's', name: 'link', mimeType: drive.SHORTCUT }],
    sub: [{ id: 'b', name: 'b.xlsx', mimeType: drive.XLSX }],
  };
  const f = fakeFetch((url) => {
    if (url.includes('/token')) return json({ access_token: 'x', expires_in: 3600 });
    const u = new URL(url);
    const parent = /'([^']+)' in parents/.exec(u.searchParams.get('q'))[1];
    const items = tree[parent];
    if (parent === 'root' && !u.searchParams.get('pageToken')) return json({ files: items.slice(0, 1), nextPageToken: 'p2' });
    if (parent === 'root') return json({ files: items.slice(1) });
    return json({ files: items });
  });
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f });
  const out = await client.listFolder('root', { rootName: 'Hospital Related' });
  assert.deepEqual(out.files.map((x) => [x.id, x.path]), [['a', 'Hospital Related'], ['b', 'Hospital Related / BOQ']]);
  const listCalls = f.calls.filter((c) => c.url.includes('/files?'));
  assert.ok(listCalls.every((c) => c.url.includes('supportsAllDrives=true')));
  assert.ok(f.calls.every((c) => c.opts.method !== 'POST' || c.url.includes('/token')), 'only the token call is a POST');
});

test('listChanges follows every page and returns the new start token', async () => {
  const f = fakeFetch((url) => {
    if (url.includes('/token')) return json({ access_token: 'x', expires_in: 3600 });
    const u = new URL(url);
    if (u.pathname.endsWith('/changes') && u.searchParams.get('pageToken') === 't0') return json({ changes: [{ fileId: '1' }], nextPageToken: 't1' });
    if (u.searchParams.get('pageToken') === 't1') return json({ changes: [{ fileId: '2', removed: true }], newStartPageToken: 't9' });
    return json({});
  });
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f });
  const out = await client.listChanges('t0');
  assert.deepEqual(out.changes.map((c) => c.fileId), ['1', '2']);
  assert.equal(out.newStartPageToken, 't9');
});

test('download refuses a file bigger than the limit before reading it, and export asks for the format', async () => {
  const f = fakeFetch((url) => {
    if (url.includes('/token')) return json({ access_token: 'x', expires_in: 3600 });
    return json('hello', 200, { 'content-length': '5000000' });
  });
  const client = drive.createDriveClient({ key: drive.parseKey(keyJson), fetchImpl: f });
  await assert.rejects(() => client.download('big', { maxBytes: 1000 }), (e) => e.code === 'too_big');
  await client.exportFile('doc', 'text/plain', { maxBytes: 10_000_000 });
  assert.ok(f.calls.at(-1).url.includes('/export?') && f.calls.at(-1).url.includes('mimeType=text%2Fplain'));
});
