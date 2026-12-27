// The web and mobile apps' own API, offered to agents. The list is read from the routers server.js mounts, and a call
// goes to this same server as the signed-in person, so every permission check and rule is the app's own.
const fs = require('fs');
const path = require('path');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/**
 * Never callable by an agent: anything about signing in, passwords, acting as someone else, the agent connections
 * themselves, and the signed callbacks other servers use.
 */
const BLOCKED = [
  /^\/api\/auth(\/|$)/i, /password/i, /^\/api\/access\/login-as(\/|$)/i, /^\/api\/agents(\/|$)/i,
  /^\/api\/claude\/callback\/?$/i, /^\/api\/erp\/webhook\/?$/i,
];
const isBlocked = (routePath) => BLOCKED.some((re) => re.test(routePath));

/** `app.use('/api/x', ...limiters, xRoutes)` lines in server.js, with the file each router variable comes from. */
function mountsOf(source) {
  const files = new Map();
  for (const m of source.matchAll(/^const (\w+) = require\('\.\/routes\/(\w+)'\);/gm)) files.set(m[1], m[2]);
  const mounts = [];
  for (const line of source.split('\n')) {
    const at = /^app\.use\('(\/api\/[\w-]+(?:\/[\w-]+)*)',\s*(.*)\);\s*$/.exec(line);
    if (!at) continue;
    const inline = /require\('\.\/routes\/(\w+)'\)$/.exec(at[2]);
    if (inline) { mounts.push({ prefix: at[1], file: inline[1], prop: null }); continue; }
    const last = /(\w+)(?:\.(\w+))?$/.exec(at[2]);
    if (last && files.has(last[1])) mounts.push({ prefix: at[1], file: files.get(last[1]), prop: last[2] || null });
  }
  return mounts;
}

let cache = null;
function catalog() {
  if (cache) return cache;
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const out = [];
  for (const { prefix, file, prop } of mountsOf(source)) {
    const loaded = require(`../routes/${file}`);
    const router = prop ? loaded[prop] : loaded;
    for (const layer of router.stack || []) {
      if (!layer.route) continue;
      const sub = String(layer.route.path);
      const full = sub === '/' ? prefix : `${prefix}${sub}`;
      for (const method of METHODS) {
        const handlers = layer.route.stack.filter((s) => s.method === method || s.method === undefined);
        if (!handlers.length || isBlocked(full)) continue;
        out.push({
          method: method.toUpperCase(), path: full, prefix, regexp: layer.regexp, area: prefix.split('/')[2],
          // The guards by name, then the code of the handler itself.
          source: () => {
            const guards = handlers.slice(0, -1).map((s) => s.handle.name).filter(Boolean);
            return `${guards.length ? `Guards: ${guards.join(', ')}\n` : ''}${handlers[handlers.length - 1].handle.toString()}`;
          },
        });
      }
    }
  }
  cache = out;
  return out;
}

/** Turns what the agent asked for into { pathname, search, route } or throws. */
function resolve(method, requested) {
  const text = String(requested || '');
  if (!text.startsWith('/') || text.startsWith('//') || /\\|\.\.|%2e|%2f|%5c|#/i.test(text)) throw new Error('Give a path such as /todos, without a host or "..".');
  const url = new URL(`http://app.invalid${text.startsWith('/api/') ? text : `/api${text}`}`);
  const { pathname } = url;
  if (isBlocked(pathname)) throw new Error('Signing in, passwords and agent connections can only be handled in TaskHub itself.');
  const route = catalog().find((r) => r.method === method
    && (pathname.toLowerCase() === r.prefix || pathname.toLowerCase().startsWith(`${r.prefix}/`))
    && r.regexp.test(pathname.slice(r.prefix.length) || '/'));
  if (!route) throw new Error(`There is no ${method} ${pathname}. Use list_actions to find the right path.`);
  return { pathname, search: url.search, route };
}

const SECRET_KEY = /password|secret|^token$|_token$|Token$|api_?key/i;

function hasSecretKey(value) {
  if (Array.isArray(value)) return value.some(hasSecretKey);
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => SECRET_KEY.test(k) || hasSecretKey(v));
  return false;
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && v ? '[hidden]' : redact(v)]));
  }
  return value;
}

module.exports = { catalog, resolve, mountsOf, isBlocked, hasSecretKey, redact };
