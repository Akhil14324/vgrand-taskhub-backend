// Test helpers for the MCP tools: a fake MCP server, fake collaborators and a fake database that records what ran.
// Not loaded by the app.
const { z } = require('zod');
const { registerTools } = require('./registry');
const { createWriteLimiter } = require('./writeLimit');

function fakeServer() {
  const tools = {};
  return { tools, registerTool(name, config, handler) { tools[name] = { config, handler }; } };
}

const todo = (extra = {}) => ({
  id: 40, title: 'Pay rent', notes: '', status: 'todo', is_done: false, review_state: 'accepted', due_date: '2026-12-01', due_time: null,
  deadline_date: null, start_date: null, priority: 3, labels: [], parent_id: null, business_id: null, business_name: null,
  assignee_id: 5, assignee_name: 'Asha', created_by: 5, created_by_name: 'Asha', list_id: null, section_id: null,
  permissions: { can_edit: true, can_delete: true, can_assign: true, can_change_status: true, can_comment: true, can_add_subtask: true },
  ...extra,
});

/**
 * Fake collaborators. `denied` makes every service answer 403 like the web app would for someone without rights.
 * `log` receives, in order: 'BEGIN', 'COMMIT', 'ROLLBACK', ['sql', text, params], ['call', name, ...args].
 */
function makeDeps({ denied = false, visible = todo(), rows = {} } = {}) {
  const log = [];
  const answer = (body, status = 200) => (denied ? { status: 403, body: { error: 'You cannot do that' } } : { status, body });
  const call = (name, fn) => async (...args) => { log.push(['call', name, ...args]); return fn(...args); };
  const db = {
    query: async (text, params) => {
      log.push(['sql', text.replace(/\s+/g, ' ').trim(), params]);
      const flat = text.replace(/\s+/g, ' ').trim();
      const key = Object.keys(rows).find((k) => flat.startsWith(k) || flat.includes(k));
      return { rows: key ? rows[key] : [] };
    },
    withTransaction: async (fn) => {
      log.push('BEGIN');
      try { const out = await fn(); log.push('COMMIT'); return out; } catch (err) { log.push('ROLLBACK'); throw err; }
    },
    pool: {},
  };
  const created = todo({ id: 41, title: 'New' });
  const d = {
    base: 'https://api.example.com', db, isLeader: () => false, COMMENT_SELECT: 'SELECT c.id FROM todo_comments c',
    loadActor: async (id) => ({ id, name: 'Asha', memberships: new Map([[3, 'member']]) }),
    getTodoFor: call('getTodoFor', async () => visible),
    listTodos: call('listTodos', async () => []),
    directory: async () => [{ id: 9, name: 'Ravi', username: 'ravi', businesses: [] }],
    monitor: {
      monitorablePeople: async () => ({ actor: { id: 5 }, people: [{ id: 9, name: 'Ravi', display_title: 'Head', businesses: ['A'] }] }),
      actorCanMonitor: () => !denied, parsePeriod: (q) => ({ days: Number(q.days) }), statsForPeople: async () => new Map([[9, { open: 2 }]]), teamTotals: () => ({ open: 2 }),
    },
    createTodoCore: call('createTodoCore', async () => (denied ? { status: 403, error: 'You cannot add to this to-do' } : { status: 201, todo: created, id: 41 })),
    updateTodo: call('updateTodo', async () => answer({ todo: todo({ title: 'Changed' }) })),
    deleteTodo: call('deleteTodo', async () => answer({ deleted: true })),
    toggleTodo: call('toggleTodo', async () => answer({ todo: todo({ is_done: true, status: 'done' }), rolled_to: null })),
    reorderTodos: call('reorderTodos', async () => answer({ reordered: 2 })),
    addComment: call('addComment', async () => answer({ comment: { id: 7, body: 'hi', parent_id: null } }, 201)),
    deleteComment: call('deleteComment', async () => answer({ deleted: true })),
    addAttachmentByUrl: call('addAttachmentByUrl', async () => answer({ attachment: { id: 8, url: 'https://x.com/a.pdf', filename: 'a.pdf' } }, 201)),
    deleteAttachment: call('deleteAttachment', async () => answer({ deleted: true })),
    setTodoStatus: call('setTodoStatus', async () => answer({ todo: todo({ status: 'in_progress' }) })),
    assignTodoTo: call('assignTodoTo', async () => answer({ todo: todo({ assignee_id: 9, assignee_name: 'Ravi' }) })),
    addBlocker: call('addBlocker', async () => answer({ todo: todo({ status: 'blocked' }) }, 201)),
    resolveBlocker: call('resolveBlocker', async () => answer({ todo: todo() })),
    ensureList: call('ensureList', async () => answer({ list: { id: 2, name: 'Home', color: 'indigo', emoji: null }, existed: false }, 201)),
    moveTodosToList: call('moveTodosToList', async (actor, ids, listId) => (denied
      ? { status: 403, body: { moved: false, list_id: listId, results: ids.map((id) => ({ todo_id: id, status: 'failed', error: 'You cannot do that' })) } }
      : { status: 200, body: { moved: true, list_id: listId, results: ids.map((id) => ({ todo_id: id, status: 'moved', from_list_id: null, to_list_id: listId })), changed: ids.map((id) => ({ id, from: { list_id: null, section_id: null } })) } })),
    createList: call('createList', async () => answer({ list: { id: 2, name: 'Home' } }, 201)),
    updateList: call('updateList', async () => answer({ list: { id: 2, name: 'Home 2' } })),
    deleteList: call('deleteList', async () => answer({ deleted: true })),
    createSection: call('createSection', async () => answer({ section: { id: 3, name: 'Soon' } }, 201)),
    createBusinessSection: call('createBusinessSection', async () => answer({ section: { id: 3, name: 'Soon' } }, 201)),
    updateSection: call('updateSection', async () => answer({ section: { id: 3, name: 'Later' } })),
    deleteSection: call('deleteSection', async () => answer({ deleted: true })),
    renameLabel: call('renameLabel', async () => answer({ ok: true })),
    deleteLabel: call('deleteLabel', async () => answer({ deleted: true })),
    listRecycle: async () => [{ id: 12, todo_id: 40, title: 'Pay rent' }],
    restoreFromRecycle: call('restoreFromRecycle', async (actor, id, { beforeCommit }) => {
      if (denied) return { status: 403, body: { error: 'Only the person who made it, its business\'s managers or leadership can bring it back' } };
      await beforeCommit({ query: async (text, params) => { log.push(['client-sql', text.replace(/\s+/g, ' ').trim(), params]); return { rows: [] }; } },
        { restored_todos: 1, restored_rows: 3, todo_id: 40, todo: { title: 'Pay rent' } });
      log.push('CLIENT-COMMIT');
      return { status: 200, body: { restored_todos: 1, restored_rows: 3, todo_id: 40 } };
    }),
  };
  return { d, log };
}

const writer = { id: 5, name: 'Asha', scope: 'todos:read todos:write', grant_id: 3, client_name: 'Claude' };
const reader = { ...writer, scope: 'todos:read' };

/** Register `tools` on a fake server and give back a caller: call(name, args) -> { text, isError, json }. */
function setup({ tools, user = writer, config = { writes: true }, deps, limiter = createWriteLimiter() }) {
  const server = fakeServer();
  const names = registerTools(server, { tools, user, config, deps, limiter });
  const call = async (name, args = {}) => {
    const res = await server.tools[name].handler(args);
    const text = res.content[0].text;
    const m = text.match(/<taskhub-data>\n([\s\S]*)\n<\/taskhub-data>/);
    let json = null;
    try { json = m ? JSON.parse(m[1]) : null; } catch { /* not JSON */ }
    return { text, isError: !!res.isError, json };
  };
  return { server, names, call };
}

const schemaOf = (tool) => z.object(tool.inputSchema || {});

module.exports = { fakeServer, makeDeps, setup, todo, writer, reader, schemaOf };
