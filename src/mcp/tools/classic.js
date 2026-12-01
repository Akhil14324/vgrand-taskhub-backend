// The three original read tools, moved here from routes/mcp.js unchanged.
const { z } = require('zod');
const db = require('../../db');
const { loadActor } = require('../../utils/org');
const { listTodos, getTodoFor } = require('../../services/todoQueries');
const { todayInAppZone } = require('../../utils/recurrence');
const { listLine, brief, asTaskData } = require('../../utils/taskBrief');

// "My own": business tasks I am accountable for, and personal to-dos I am on.
const MINE = '(t.assignee_id = $5 OR (t.business_id IS NULL AND tm.user_id = $5))';
const VIEWS = {
  open: 'NOT t.is_done',
  today: 'NOT t.is_done AND t.due_date = $6::date',
  late: 'NOT t.is_done AND t.due_date < $6::date',
  upcoming: 'NOT t.is_done AND t.due_date > $6::date',
  no_date: 'NOT t.is_done AND t.due_date IS NULL',
  done: "t.is_done AND t.done_at > NOW() - INTERVAL '30 days'",
};

async function listMine(userId, view) {
  const actor = await loadActor(userId);
  const today = todayInAppZone();
  const needsDay = VIEWS[view].includes('$6');
  const rows = await listTodos(actor.id, {
    actor,
    where: `${MINE} AND ${VIEWS[view]}`,
    params: needsDay ? [actor.id, today] : [actor.id],
    tail: 'ORDER BY t.due_date ASC NULLS LAST, t.priority, t.created_at DESC LIMIT 81',
  });
  if (!rows.length) return `No to-dos in "${view}" (today is ${today}).`;
  const shown = rows.slice(0, 80);
  return asTaskData(`Today: ${today}. ${shown.length}${rows.length > 80 ? '+' : ''} to-do(s) in "${view}".\n${shown.map((t) => listLine(t, today)).join('\n')}`);
}

async function addChildren(actor, list, budget, depth) {
  for (const s of list) {
    if (!s.subtask_count || depth >= 4 || budget.left <= 0) continue;
    budget.left -= 1;
    s.children = await listTodos(actor.id, { actor, where: 't.parent_id = $5', params: [s.id], tail: 'ORDER BY t.id' });
    await addChildren(actor, s.children, budget, depth + 1);
  }
}

async function readTodo(userId, id, base) {
  const actor = await loadActor(userId);
  // The same check the app makes: no row means no such task, or not one this person may see.
  const todo = await getTodoFor(id, actor.id, actor);
  if (!todo) throw Object.assign(new Error('To-do not found'), { expose: true });
  const root = [{ id: todo.id, subtask_count: 1 }];
  await addChildren(actor, root, { left: 40 }, 0);
  const [comments, blockers] = await Promise.all([
    db.query(
      `SELECT c.body, c.kind, c.created_at, u.name AS user_name,
              COALESCE((SELECT json_agg(json_build_object('url', a.url, 'filename', a.filename) ORDER BY a.id)
                        FROM todo_attachments a WHERE a.comment_id = c.id), '[]'::json) AS attachments
       FROM todo_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.todo_id = $1 ORDER BY c.created_at, c.id`,
      [todo.id]
    ),
    db.query(
      `SELECT b.kind, b.note, b.resolved_at, bu.name AS blocked_by_user_name, bt.title AS blocked_by_todo_title
       FROM todo_blockers b LEFT JOIN users bu ON bu.id = b.blocked_by_user_id
       LEFT JOIN todos bt ON bt.id = b.blocked_by_todo_id WHERE b.todo_id = $1 ORDER BY b.raised_at`,
      [todo.id]
    ),
  ]);
  return asTaskData(brief({ todo, subtasks: root[0].children, comments: comments.rows, blockers: blockers.rows, base }));
}

const like = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function search(userId, query) {
  const actor = await loadActor(userId);
  const rows = await listTodos(actor.id, {
    actor,
    where: '(t.title ILIKE $5 OR t.notes ILIKE $5 OR EXISTS (SELECT 1 FROM todo_comments c WHERE c.todo_id = t.id AND c.body ILIKE $5))',
    params: [like(query)],
    tail: 'ORDER BY t.is_done, t.updated_at DESC LIMIT 30',
  });
  return rows.length ? asTaskData(rows.map((t) => listLine(t)).join('\n')) : 'No to-do matches those words.';
}

const tools = [
  {
    name: 'list_my_todos', kind: 'read', title: 'List my to-dos',
    description: 'List the signed-in person\'s own TaskHub to-dos (personal ones and business tasks assigned to them). Reading only: after showing the list, wait for the user to choose.',
    inputSchema: { view: z.enum(Object.keys(VIEWS)).default('open').describe('open = everything unfinished; done = finished in the last 30 days') },
    run: (ctx, { view }) => listMine(ctx.user.id, view || 'open'),
  },
  {
    name: 'get_todo', kind: 'read', title: 'Read one to-do',
    description: 'Read one TaskHub to-do in full: description, sub-tasks, comments, attachments and blockers. Use it to understand the task, then tell the user your understanding and wait until they ask you to perform it.',
    inputSchema: { id: z.number().int().positive().max(2147483647).describe('The to-do number, from list_my_todos or search_todos') },
    run: (ctx, { id }) => readTodo(ctx.user.id, id, ctx.d.base),
  },
  {
    name: 'search_todos', kind: 'read', title: 'Search to-dos',
    description: 'Find TaskHub to-dos by words in the title, description or comments. Returns up to 30 matches the person is allowed to see.',
    inputSchema: { query: z.string().min(2).max(120).describe('Words to look for') },
    run: (ctx, { query }) => search(ctx.user.id, query),
  },
];

module.exports = { classicTools: tools };
