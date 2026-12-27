// Everything else TaskHub can do: find an action in the app's own API, see what it expects, read it or run it.
// The named tools cover everyday work; these four reach the rest, with the person's own permissions.
const { z } = require('zod');
const { toolError } = require('../format');
const { catalog, resolve, hasSecretKey, redact } = require('../appApi');

const MAX_ANSWER = 60000;
const clip = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? 'null';
  return text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER)}\n… cut at ${MAX_ANSWER} characters. Ask for less (filters, limit, a single item).` : text;
};
const query = z.record(z.union([z.string(), z.number(), z.boolean()])).optional().describe('Query string values');
const pathArg = z.string().max(500).describe('A path from list_actions with the ids filled in, e.g. /todos/42/comments');

function target(method, a) {
  let out;
  try { out = resolve(method, a.path); } catch (err) { throw toolError(err.message); }
  const params = new URLSearchParams(out.search);
  for (const [k, v] of Object.entries(a.query || {})) params.set(k, String(v));
  const qs = params.toString();
  return { ...out, url: `${out.pathname}${qs ? `?${qs}` : ''}` };
}

function answer(out) {
  if (out.status >= 400) throw toolError((out.data && (out.data.error || out.data.message)) || `TaskHub refused it (${out.status}).`);
  return { status: out.status, data: redact(out.data) };
}

const listActions = {
  name: 'list_actions',
  title: 'List TaskHub actions',
  description: 'Every action the TaskHub apps can take (boards, chat, reports, timebox, meetings, goals, automations, people, businesses and more), as METHOD /path lines. Search by a word, or pick one area. Call without arguments to see the areas.',
  kind: 'read',
  inputSchema: { search: z.string().max(80).optional(), area: z.string().max(40).optional() },
  async run(ctx, a) {
    const all = catalog();
    if (!a.search && !a.area) {
      const areas = {};
      for (const r of all) areas[r.area] = (areas[r.area] || 0) + 1;
      return { areas, total: all.length, next: 'Call list_actions with area or search.' };
    }
    const words = String(a.search || '').toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((r) => (!a.area || r.area === a.area.toLowerCase())
      && words.every((w) => `${r.method} ${r.path}`.toLowerCase().includes(w)));
    return found.slice(0, 300).map((r) => `${r.method} ${r.path}`).join('\n') || 'Nothing matched.';
  },
};

const describeAction = {
  name: 'describe_action',
  title: 'What a TaskHub action expects',
  description: 'The server code of one action, to see which body and query fields it reads and who may call it. Use before app_change.',
  kind: 'read',
  inputSchema: { method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), path: pathArg },
  async run(ctx, a) {
    const { route } = target(a.method, a);
    return `${route.method} ${route.path}\n\n${route.source().slice(0, 12000)}`;
  },
};

const appRead = {
  name: 'app_read',
  title: 'Read anything in TaskHub',
  description: 'Runs a GET action from list_actions as you and returns its answer.',
  kind: 'read',
  inputSchema: { path: pathArg, query },
  async run(ctx, a) {
    const { url } = target('GET', a);
    return clip(answer(await ctx.d.requestApi(ctx.actor.id, 'GET', url)).data);
  },
};

const ACTION_FOR = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' };

const appChange = {
  name: 'app_change',
  title: 'Change anything in TaskHub',
  description: 'Runs a POST, PUT, PATCH or DELETE action from list_actions as you. Check the fields with describe_action first. To upload a file, give its https address in files. Deletes and changes to many items need the user\'s agreement first.',
  kind: 'write',
  entity: 'app',
  action: 'delete', // it can delete; the audit entry records what each call really did
  ownTransaction: true,
  annotations: { destructiveHint: true, openWorldHint: true },
  inputSchema: {
    method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
    path: pathArg,
    query,
    body: z.record(z.any()).optional().describe('JSON body'),
    files: z.array(z.object({ field: z.string().max(60), url: z.string().max(2000), filename: z.string().max(120).optional() })).max(5).optional()
      .describe('Files to upload as multipart, fetched from https addresses; body fields go along as form fields'),
  },
  async run(ctx, a) {
    const { url, pathname, route } = target(a.method, a);
    if (hasSecretKey(a.body)) throw toolError('Passwords, tokens and keys cannot be set from here. Do that in TaskHub.');
    let form;
    if (a.files?.length) {
      form = new FormData();
      for (const [k, v] of Object.entries(a.body || {})) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
      for (const f of a.files) {
        let got;
        try { got = await ctx.d.safeFetch(f.url); } catch (err) { throw toolError(`Could not fetch ${f.field}: ${err.message}`); }
        form.append(f.field, new Blob([got.buffer], { type: got.contentType }), f.filename || got.filename);
      }
    }
    const out = answer(await ctx.d.requestApi(ctx.actor.id, a.method, url, form ? { form } : { body: a.body }));
    // The app has already saved the change by now, so the trail is written after it.
    await ctx.audit(null, {
      action: ACTION_FOR[a.method], entity: route.area, entityId: pathname,
      before: null,
      after: { request: { method: a.method, path: url, body: a.body || null, files: a.files?.map((f) => f.field) }, status: out.status },
    });
    const long = JSON.stringify(out.data ?? null).length > MAX_ANSWER;
    return { data: { status: out.status, answer: long ? clip(out.data) : out.data } };
  },
};

module.exports = { appTools: [listActions, describeAction, appRead, appChange] };
