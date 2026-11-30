// Read tools. Everything goes through the same visibility rules as the web app: a to-do is found with getTodoFor /
// listTodos (so a person sees what their role lets them see; only holders of view_all_todos see the whole app), and the
// people / business lists are the ones every signed-in person gets from the app's own directory.
const { z } = require('zod');
const {
  PRIORITY_ENUM, PRIORITY_NUMBERS, toolError, todoView, encodeCursor, decodeCursor, like, dayOf,
} = require('../format');

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const id = (what) => z.number().int().positive().max(2147483647).describe(what);
const limitOf = (max = 50, dflt = 25) => z.number().int().min(1).max(max).default(dflt).describe(`How many to return (at most ${max})`);
const cursor = z.string().max(200).optional().describe('The next_cursor from the previous answer, to get the next page');

/** The to-do, or a clear "not found": the same answer whether it does not exist or the person may not see it. */
async function visibleTodo(ctx, todoId) {
  const todo = await ctx.d.getTodoFor(todoId, ctx.actor.id, ctx.actor);
  if (!todo) throw toolError('To-do not found');
  return todo;
}

/** { items, next_cursor } from rows fetched with one extra: the extra row says there is more. */
function page(rows, limit, cursorOf) {
  const more = rows.length > limit;
  const items = more ? rows.slice(0, limit) : rows;
  return { items, next_cursor: more ? encodeCursor({ id: cursorOf(items[items.length - 1]) }) : null };
}

const tools = [
  {
    name: 'list_todos', kind: 'read', title: 'List to-dos',
    description: 'List TaskHub to-dos and tasks with filters. scope "mine" is the person\'s own work; "visible" is everything this person may see in the app (only people with the see-every-to-do permission see the whole app; others see their own lists plus their businesses). Newest first, 25 per page.',
    inputSchema: {
      scope: z.enum(['mine', 'visible']).default('mine'),
      status: z.enum(['todo', 'in_progress', 'blocked', 'in_review', 'on_hold', 'done']).optional().describe('todo = Not started, in_progress = Working on it, done = finished'),
      assignee_id: id('Person accountable for it').optional(),
      business_id: id('Only this business\'s tasks').optional(),
      personal_only: z.boolean().optional().describe('Only personal to-dos (no business)'),
      list_id: id('Only to-dos in this personal list').optional(),
      priority: z.enum(PRIORITY_ENUM).optional(),
      due_from: date.optional(), due_to: date.optional(),
      q: z.string().min(2).max(120).optional().describe('Words in the title, description or comments'),
      parent_id: id('Only the sub-tasks of this to-do').optional(),
      top_level_only: z.boolean().optional().describe('Leave out sub-tasks'),
      cursor, limit: limitOf(),
    },
    async run(ctx, a) {
      const after = decodeCursor(a.cursor);
      const params = [];
      const p = (v) => { params.push(v); return `$${params.length + 4}`; };
      const where = [];
      if ((a.scope || 'mine') === 'mine') {
        const me = p(ctx.actor.id);
        where.push(`(t.assignee_id = ${me} OR (t.business_id IS NULL AND tm.user_id = ${me}))`);
      }
      if (a.status === 'done') where.push('t.is_done');
      else if (a.status) where.push(`NOT t.is_done AND t.status = ${p(a.status)}`);
      if (a.assignee_id) where.push(`t.assignee_id = ${p(a.assignee_id)}`);
      if (a.business_id) where.push(`t.business_id = ${p(a.business_id)}`);
      if (a.personal_only) where.push('t.business_id IS NULL');
      if (a.list_id) where.push(`tm.list_id = ${p(a.list_id)}`);
      if (a.priority) where.push(`t.priority = ${p(PRIORITY_NUMBERS[a.priority])}`);
      if (a.due_from) where.push(`t.due_date >= ${p(a.due_from)}::date`);
      if (a.due_to) where.push(`t.due_date <= ${p(a.due_to)}::date`);
      if (a.q) {
        const q = p(like(a.q));
        where.push(`(t.title ILIKE ${q} OR t.notes ILIKE ${q} OR EXISTS (SELECT 1 FROM todo_comments c WHERE c.todo_id = t.id AND c.body ILIKE ${q}))`);
      }
      if (a.parent_id) where.push(`t.parent_id = ${p(a.parent_id)}`);
      if (a.top_level_only) where.push('t.parent_id IS NULL');
      if (after) where.push(`t.id < ${p(after.id)}`);
      const limit = a.limit || 25;
      const rows = await ctx.d.listTodos(ctx.actor.id, {
        actor: ctx.actor, seeAll: a.scope === 'visible', where: where.join(' AND ') || 'TRUE', params,
        tail: `ORDER BY t.id DESC LIMIT ${limit + 1}`,
      });
      const out = page(rows, limit, (t) => t.id);
      return { count: out.items.length, items: out.items.map(todoView), next_cursor: out.next_cursor };
    },
  },
  {
    name: 'list_comments', kind: 'read', title: 'List comments on a to-do',
    description: 'The comments (and questions) on one to-do, oldest first, with their attachment links.',
    inputSchema: { todo_id: id('The to-do number'), cursor, limit: limitOf(100, 50) },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const after = decodeCursor(a.cursor);
      const limit = a.limit || 50;
      const rows = (await ctx.d.db.query(
        `${ctx.d.COMMENT_SELECT} WHERE c.todo_id = $1 AND c.id > $3 ORDER BY c.id LIMIT ${limit + 1}`,
        [todo.id, ctx.actor.id, after ? after.id : 0]
      )).rows;
      const out = page(rows, limit, (c) => c.id);
      return { todo_id: todo.id, items: out.items.map((c) => ({ id: c.id, parent_id: c.parent_id, kind: c.kind, author: { id: c.user_id, name: c.user_name }, body: c.body, created_at: c.created_at, attachments: c.attachments, reactions: c.reactions })), next_cursor: out.next_cursor };
    },
  },
  {
    name: 'list_attachments', kind: 'read', title: 'List attachments of a to-do',
    description: 'The files and links attached to one to-do or to its comments.',
    inputSchema: { todo_id: id('The to-do number') },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const rows = (await ctx.d.db.query(
        `SELECT a.id, a.comment_id, a.url, a.filename, a.mime, a.size_bytes AS size, a.created_at, u.name AS added_by
         FROM todo_attachments a LEFT JOIN users u ON u.id = a.user_id
         WHERE a.todo_id = $1 AND a.draft = FALSE ORDER BY a.id`, [todo.id]
      )).rows;
      return { todo_id: todo.id, items: rows };
    },
  },
  {
    name: 'list_blockers', kind: 'read', title: 'List blockers of a to-do',
    description: 'What is blocking a to-do (dependencies, decisions needed, issues, dead stops). Open ones by default.',
    inputSchema: { todo_id: id('The to-do number'), include_resolved: z.boolean().default(false) },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const rows = (await ctx.d.db.query(
        `SELECT b.id, b.kind, b.note, b.raised_at, b.resolved_at, b.resolution_note, ru.name AS raised_by,
                bu.name AS blocked_by_user, b.blocked_by_name, b.blocked_by_todo_id, bt.title AS blocked_by_todo_title
         FROM todo_blockers b LEFT JOIN users ru ON ru.id = b.raised_by LEFT JOIN users bu ON bu.id = b.blocked_by_user_id
         LEFT JOIN todos bt ON bt.id = b.blocked_by_todo_id
         WHERE b.todo_id = $1 AND ($2::boolean OR b.resolved_at IS NULL) ORDER BY b.raised_at`, [todo.id, !!a.include_resolved]
      )).rows;
      return { todo_id: todo.id, items: rows };
    },
  },
  {
    name: 'list_lists', kind: 'read', title: 'List my to-do lists',
    description: 'The signed-in person\'s own personal lists (groups of personal to-dos). Lists are private to each person.',
    inputSchema: {},
    async run(ctx) {
      const rows = (await ctx.d.db.query(
        `SELECT l.id, l.name, l.color, l.emoji, l.sort_order,
                (SELECT COUNT(*)::int FROM todo_members m JOIN todos t ON t.id = m.todo_id
                 WHERE m.list_id = l.id AND m.user_id = l.owner_id AND NOT t.is_done AND t.parent_id IS NULL) AS open_todos
         FROM todo_lists l WHERE l.owner_id = $1 ORDER BY l.sort_order, l.id`, [ctx.actor.id]
      )).rows;
      return { items: rows };
    },
  },
  {
    name: 'list_sections', kind: 'read', title: 'List sections',
    description: 'Sections inside one of the person\'s lists (list_id), their Inbox (no arguments), or a business they belong to (business_id).',
    inputSchema: { list_id: id('A personal list').optional(), business_id: id('A business').optional(), include_archived: z.boolean().default(false) },
    async run(ctx, a) {
      if (a.business_id) {
        if (!(ctx.actor.memberships.has(a.business_id) || ctx.d.isLeader(ctx.actor))) throw toolError('Business not found');
        return { items: (await ctx.d.db.query(
          'SELECT id, name, description, archived, sort_order FROM todo_sections WHERE business_id = $1 AND ($2::boolean OR NOT archived) ORDER BY sort_order, id',
          [a.business_id, !!a.include_archived]
        )).rows };
      }
      return { items: (await ctx.d.db.query(
        `SELECT id, list_id, name, description, archived, sort_order FROM todo_sections
         WHERE owner_id = $1 AND business_id IS NULL AND list_id IS NOT DISTINCT FROM $2::int AND ($3::boolean OR NOT archived) ORDER BY sort_order, id`,
        [ctx.actor.id, a.list_id || null, !!a.include_archived]
      )).rows };
    },
  },
  {
    name: 'list_labels', kind: 'read', title: 'List labels',
    description: 'Labels used on the to-dos the person is on, with how many to-dos carry each.',
    inputSchema: {},
    async run(ctx) {
      return { items: (await ctx.d.db.query(
        `SELECT l AS label, COUNT(*)::int AS todos FROM todos t
         JOIN todo_members m ON m.todo_id = t.id AND m.user_id = $1, unnest(t.labels) AS l GROUP BY l ORDER BY l`, [ctx.actor.id]
      )).rows };
    },
  },
  {
    name: 'list_businesses', kind: 'read', title: 'List businesses',
    description: 'Every business with its heads, and whether the person belongs to it (the app\'s own business directory).',
    inputSchema: {},
    async run(ctx) {
      return { items: (await ctx.d.db.query(
        `SELECT b.id, b.name, b.type, b.color,
           COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name, 'username', u.username)) FILTER (WHERE u.id IS NOT NULL), '[]') AS heads,
           EXISTS (SELECT 1 FROM user_businesses me WHERE me.business_id = b.id AND me.user_id = $1) AS is_member
         FROM businesses b LEFT JOIN user_businesses ub ON ub.business_id = b.id AND ub.designation = 'head'
         LEFT JOIN users u ON u.id = ub.user_id AND u.status != 'inactive'
         GROUP BY b.id ORDER BY b.sort_order, b.name`, [ctx.actor.id]
      )).rows };
    },
  },
  {
    name: 'get_business', kind: 'read', title: 'Read one business',
    description: 'One business with its people and their roles.',
    inputSchema: { business_id: id('The business number') },
    async run(ctx, a) {
      const biz = (await ctx.d.db.query('SELECT id, name, type, color FROM businesses WHERE id = $1', [a.business_id])).rows[0];
      if (!biz) throw toolError('Business not found');
      const people = (await ctx.d.db.query(
        `SELECT u.id, u.name, u.username, ub.designation, ub.title FROM user_businesses ub JOIN users u ON u.id = ub.user_id
         WHERE ub.business_id = $1 AND u.status != 'inactive' ORDER BY u.name`, [a.business_id]
      )).rows;
      return { ...biz, people };
    },
  },
  {
    name: 'list_users', kind: 'read', title: 'Find people',
    description: 'People in TaskHub (the app\'s own directory, up to 200): name, username, title and businesses. Use it to find the id to assign work to.',
    inputSchema: { q: z.string().min(1).max(50).optional().describe('Part of a name or username') },
    async run(ctx, a) {
      return { items: await ctx.d.directory(a.q || '') };
    },
  },
  {
    name: 'get_user', kind: 'read', title: 'Read one person',
    description: 'One person from the directory, with the businesses they belong to.',
    inputSchema: { user_id: id('The person\'s number') },
    async run(ctx, a) {
      const person = (await ctx.d.directory('')).find((p) => p.id === a.user_id);
      if (!person) throw toolError('Person not found');
      return person;
    },
  },
  {
    name: 'get_team_monitor', kind: 'read', title: 'Team monitor overview',
    description: 'Numbers for everyone this person may monitor (leadership and business heads only): open, late, done, steps. Same people the Team monitor screen shows.',
    inputSchema: { days: z.enum(['7', '30', '90']).default('30').describe('Period in days') },
    async run(ctx, a) {
      const { actor, people } = await ctx.d.monitor.monitorablePeople(ctx.actor.id);
      if (!ctx.d.monitor.actorCanMonitor(actor)) throw toolError('Only leadership and business heads can monitor to-dos');
      const period = ctx.d.monitor.parsePeriod({ days: a.days });
      const stats = await ctx.d.monitor.statsForPeople(people.map((p) => p.id), period);
      return { period, team: ctx.d.monitor.teamTotals(stats), people: people.map((p) => ({ id: p.id, name: p.name, title: p.display_title, businesses: p.businesses, stats: stats.get(p.id) })) };
    },
  },
  {
    name: 'get_person_monitor', kind: 'read', title: 'Monitor one person',
    description: 'One monitored person\'s numbers and open work. Only people this person may monitor.',
    inputSchema: { person_id: id('The person\'s number'), days: z.enum(['7', '30', '90']).default('30') },
    async run(ctx, a) {
      const { actor, people } = await ctx.d.monitor.monitorablePeople(ctx.actor.id);
      if (!ctx.d.monitor.actorCanMonitor(actor)) throw toolError('Only leadership and business heads can monitor to-dos');
      const person = people.find((p) => p.id === a.person_id);
      if (!person) throw toolError('Person not found');
      const period = ctx.d.monitor.parsePeriod({ days: a.days });
      const [stats, todos] = await Promise.all([
        ctx.d.monitor.statsForPeople([person.id], period),
        ctx.d.listTodos(person.id, {
          listOnly: true, dumped: 'any',
          where: "(t.is_done = FALSE OR t.done_at > NOW() - INTERVAL '30 days' OR t.due_date >= CURRENT_DATE - 30)",
          tail: 'ORDER BY t.is_done, t.due_date ASC NULLS LAST, t.priority ASC, t.created_at DESC LIMIT 100',
        }),
      ]);
      return { person: { id: person.id, name: person.name, title: person.display_title }, period, stats: stats.get(person.id), todos: todos.map(todoView) };
    },
  },
  {
    name: 'list_recycle_bin', kind: 'read', title: 'Recycle bin',
    description: 'Deleted to-dos this person may bring back (kept 90 days). Use restore_todo with the entry id.',
    inputSchema: {},
    async run(ctx) {
      return { items: await ctx.d.listRecycle(ctx.actor) };
    },
  },
  {
    name: 'list_my_mcp_actions', kind: 'read', needsWrites: true, title: 'What agents changed',
    description: 'The audit trail of changes made through MCP in this person\'s name, newest first: which tool, what was changed, when.',
    inputSchema: { cursor, limit: limitOf(100, 25) },
    async run(ctx, a) {
      const after = decodeCursor(a.cursor);
      const limit = a.limit || 25;
      const rows = (await ctx.d.db.query(
        `SELECT id, tool, action, entity, entity_id, client_name, created_at FROM mcp_audit_log
         WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT ${limit + 1}`, [ctx.actor.id, after ? after.id : null]
      )).rows.map((r) => ({ ...r, id: Number(r.id) }));
      const out = page(rows, limit, (r) => r.id);
      return { items: out.items, next_cursor: out.next_cursor };
    },
  },
];

module.exports = { readTools: tools, visibleTodo, page, dayOf };
