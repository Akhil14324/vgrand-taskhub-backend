const jwt = require('jsonwebtoken');
const { spawn } = require('child_process');
const { Client } = require('pg');
const DB = process.env.NETWORK_CHECK_DATABASE_URL || '';
// These checks change data (they tick tasks, move dates, take baselines). Local databases only, never the live one.
if (!/^postgres(ql)?:\/\/[^@]*@?(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) { console.error('Set NETWORK_CHECK_DATABASE_URL to a LOCAL scratch database (localhost). Refusing to run.'); process.exit(2); }
const PORT = process.env.NET_PORT || '5055';
const SECRET = 'network-check-secret-network-check-secret';
const B = `http://localhost:${PORT}/api`;
let proc;
async function startServer() {
  const env = { ...process.env, PORT, DATABASE_URL: DB, DATABASE_SSL: 'false', JWT_SECRET: SECRET, NODE_ENV: 'development', CLIENT_URL: 'http://localhost:8099' };
  proc = spawn('node', ['src/server.js'], { cwd: require('path').join(__dirname, '../../..'), env, stdio: ['ignore', require('fs').openSync(require('os').tmpdir() + '/network-check-server.log', 'w'), 'inherit'] });
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://localhost:${PORT}/api/health`); if (r.ok || r.status < 500) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  throw new Error('server did not start');
}
const stop = () => proc && proc.kill();
const pg = async () => { const c = new Client({ connectionString: DB }); await c.connect(); return c; };
const idCache = {};
async function tokenFor(username) {
  if (!idCache[username]) { const c = await pg(); idCache[username] = (await c.query('SELECT id FROM users WHERE LOWER(username)=LOWER($1)', [username])).rows[0].id; await c.end(); }
  return jwt.sign({ id: idCache[username], role: 'user' }, SECRET, { expiresIn: '1h' });
}
async function api(user, method, path, body) {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await tokenFor(user) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
module.exports = { startServer, stop, api, pg, SECRET };
