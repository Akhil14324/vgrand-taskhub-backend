// Write tools. Each one calls the same service function the web app's route calls, as the signed-in person, so every
// permission check, validation, notification and timeline entry is the app's own. A tool returns
// { data, audit: { entityId, before, after } }; the registry writes the audit entry in the same transaction.
const { z } = require('zod');
const {
  PRIORITY_ENUM, PRIORITY_NUMBERS, STATUS_LABELS, toolError, okBody, todoView, todoSnapshot,
} = require('../format');
const { visibleTodo } = require('./read');

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const time = z.string().regex(/^\d{1,2}:\d{2}$/, 'Use HH:MM, 24 hours');
const id = (what) => z.number().int().positive().max(2147483647).describe(what);
const text = (max) => z.string().max(max);
const RECURRENCE = z.enum(['daily', 'weekdays', 'weekly', 'monthly']);
const COLORS = ['indigo', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink', 'gray'];

const RECYCLE_NOTE = 'It is in the recycle bin for 90 days. Bring it back with restore_todo (the recycle_entry_id below, or find it with list_recycle_bin).';
const NO_RESTORE_NOTE = 'A copy is kept in the system archive, but there is no restore tool for this kind of item yet.';

const priorityIn = (v) => (v === undefined ? undefined : PRIORITY_NUMBERS[v]);
/** Only the keys the agent actually sent: an absent key means "leave it", null means "clear it". */
const present = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

/** The real status after a change, in both words, and a plain note when it is not what was asked for. */
const statusOf = (todo) => {
  const status = todo.is_done ? 'done' : todo.status;
  return { status, status_label: STATUS_LABELS[status] || status, is_done: !!todo.is_done, review_state: todo.review_state };
};

async function refreshed(ctx, todoId) {
  return ctx.d.getTodoFor(todoId, ctx.actor.id, ctx.actor);
}

/** Tick or untick through the app's own rules (review, repeats, sub-tasks). Returns { out, wanted, note }. */
async function setDone(ctx, existing, wantDone) {
  if (!!existing.is_done === wantDone) {
    return { todo: existing, note: wantDone ? 'It was already Done.' : 'It was already open.', changed: false };
  }
  if (wantDone && existing.status === 'in_review') {
    throw toolError('It is waiting for review, so a reviewer finishes it in TaskHub. It cannot be ticked from here.');
  }
  const body = okBody(await ctx.d.toggleTodo(ctx.actor, existing));
  const todo = body.todo;
  let note = null;
  if (wantDone && !todo.is_done) note = `Not Done: it is now "${STATUS_LABELS[todo.status] || todo.status}" because the app sends this task for review.`;
  if (wantDone && body.rolled_to) note = `It repeats, so it was completed and rolled to ${body.rolled_to}; it is open again for the next round.`;
  return { todo, note, changed: true };
}

/** Shared by the move tools: the service decides, this reports and records. Nothing moved is an error with every reason. */
async function moveToList(ctx, todoIds, listId) {
  const out = await ctx.d.moveTodosToList(ctx.actor, todoIds, listId);
  if (out.status >= 400 && !out.body.results) throw toolError(out.body.error || 'That did not work');
  const { results, changed } = out.body;
  if (!out.body.moved) {
    const bad = results.filter((r) => r.status === 'failed');
    throw toolError(`Nothing was moved: ${bad.length} of ${results.length} to-do(s) could not be moved. ${JSON.stringify(results)}`);
  }
  const moved = results.filter((r) => r.status === 'moved').length;
  const data = { list_id: listId, moved, unchanged: results.length - moved, results };
  const audit = { entityId: changed.map((c) => c.id).join(',') || todoIds.join(','), before: changed.map((c) => ({ todo_id: c.id, ...c.from })), after: changed.map((c) => ({ todo_id: c.id, list_id: listId, section_id: null })), noop: !changed.length };
  return { data, audit };
}

const todoFields = {
  title: text(500).min(1).describe('What needs doing'),
  notes: text(5000).optional().describe('Description'),
  due_date: date.nullable().optional(), due_time: time.nullable().optional(),
  deadline_date: date.nullable().optional(), deadline_time: time.nullable().optional(),
  start_date: date.nullable().optional(),
  priority: z.enum(PRIORITY_ENUM).optional(),
  labels: z.array(z.string().max(30)).max(10).optional(),
  recurrence: RECURRENCE.nullable().optional(),
  duration_minutes: z.number().int().min(1).max(14400).nullable().optional(),
};

function bodyFrom(a) {
  return present({
    title: a.title, notes: a.notes, due_date: a.due_date, due_time: a.due_time, deadline_date: a.deadline_date,
    deadline_time: a.deadline_time, start_date: a.start_date, priority: priorityIn(a.priority), labels: a.labels,
    recurrence: a.recurrence, duration_minutes: a.duration_minutes,
  });
}

async function createdTodo(ctx, body) {
  const out = await ctx.d.createTodoCore(ctx.actor, body);
  if (out.error) throw toolError(out.error);
  return {
    data: { created: todoView(out.todo), assigned_to: out.assigned_to || undefined, assigned_names: out.assigned_names || undefined },
    audit: { entityId: out.id, before: null, after: todoSnapshot(out.todo) },
  };
}

const tools = [
  // ---- create ----
  {
    name: 'create_todo', kind: 'write', entity: 'todo', action: 'create', title: 'Create a to-do',
    description: 'Create a to-do or task. Leave business_id out for a personal to-do. In a business, assign_to gives it to a person of that business. For a personal to-do, delegate_to hands it to someone else. Without a due date it lands in the Inbox.',
    inputSchema: {
      ...todoFields,
      business_id: id('Make it a task of this business').optional(),
      assign_to: id('Business tasks: the person accountable').optional(),
      delegate_to: id('Personal to-dos: hand it to this person').optional(),
      list_id: id('Personal list to put it in').optional(), section_id: id('Section of that list').optional(),
    },
    run: (ctx, a) => createdTodo(ctx, present({ ...bodyFrom(a), business_id: a.business_id, assign_to: a.assign_to, delegate_to: a.delegate_to, list_id: a.list_id, section_id: a.section_id })),
  },
  {
    name: 'create_subtask', kind: 'write', entity: 'todo', action: 'create', title: 'Add a sub-task',
    description: 'Add a sub-task under a to-do you may add to. It belongs to the same business or personal list as its parent.',
    inputSchema: { parent_id: id('The to-do to add under'), ...todoFields, assign_to: id('Business tasks: the person accountable').optional() },
    run: (ctx, a) => createdTodo(ctx, present({ ...bodyFrom(a), parent_id: a.parent_id, assign_to: a.assign_to })),
  },
  {
    name: 'add_comment', kind: 'write', entity: 'comment', action: 'create', title: 'Comment on a to-do',
    description: 'Post a comment on a to-do the person can see. People tagged with @ are told, as in the app. parent_id replies to a comment.',
    inputSchema: { todo_id: id('The to-do number'), body: text(3000).min(1), parent_id: id('A comment to reply to').optional(), mention_ids: z.array(id('A person')).max(20).optional() },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const { comment } = okBody(await ctx.d.addComment(ctx.actor, todo, present({ body: a.body, parent_id: a.parent_id, mention_ids: a.mention_ids })));
      return { data: { created: { id: comment.id, todo_id: todo.id, body: comment.body } }, audit: { entityId: comment.id, before: null, after: { id: comment.id, todo_id: todo.id, body: comment.body, parent_id: comment.parent_id } } };
    },
  },
  {
    name: 'add_attachment_by_url', kind: 'write', entity: 'attachment', action: 'create', title: 'Attach a link to a to-do',
    description: 'Attach a file that already lives at an https:// address to a to-do. Nothing is downloaded: the link is stored as it is.',
    inputSchema: { todo_id: id('The to-do number'), url: text(2000).describe('Full https:// address'), filename: text(255).optional(), mime: text(120).optional() },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const { attachment } = okBody(await ctx.d.addAttachmentByUrl(ctx.actor, todo, present({ url: a.url, filename: a.filename, mime: a.mime })));
      return { data: { created: attachment }, audit: { entityId: attachment.id, before: null, after: attachment } };
    },
  },
  {
    name: 'add_blocker', kind: 'write', entity: 'blocker', action: 'create', title: 'Raise a blocker',
    description: 'Mark a to-do as blocked. kind: dependency (another to-do and/or person must finish first), waiting_on (a decision from someone), issue or dead_stop (describe the problem in note). The to-do becomes Blocked.',
    inputSchema: {
      todo_id: id('The to-do number'), kind: z.enum(['dependency', 'waiting_on', 'issue', 'dead_stop']), note: text(1000).optional(),
      blocked_by_user_id: id('A person it waits on').optional(), blocked_by_todo_id: id('A to-do it waits on').optional(), blocked_by_name: text(120).optional().describe('Someone not on TaskHub'),
    },
    async run(ctx, a) {
      const todo = await visibleTodo(ctx, a.todo_id);
      const out = okBody(await ctx.d.addBlocker(ctx.actor, todo, present({ kind: a.kind, note: a.note, blocked_by_user_id: a.blocked_by_user_id, blocked_by_todo_id: a.blocked_by_todo_id, blocked_by_name: a.blocked_by_name })));
      const row = (await ctx.d.db.query('SELECT id, todo_id, kind, note, blocked_by_user_id, blocked_by_todo_id, blocked_by_name FROM todo_blockers WHERE todo_id = $1 ORDER BY id DESC LIMIT 1', [todo.id])).rows[0];
      return { data: { blocker_id: row?.id, ...statusOf(out.todo) }, audit: { entityId: row?.id, before: todoSnapshot(todo), after: { blocker: row, todo: todoSnapshot(out.todo) } } };
    },
  },
  {
    name: 'create_list', kind: 'write', entity: 'list', action: 'create', title: 'Create a list', annotations: { idempotentHint: true },
    description: 'Create a personal list (a group of the person\'s own to-dos) and return its id. When the person already has a list with this name (capitals do not matter) that list is returned instead and nothing is created: the answer says existed: true.',
    inputSchema: { name: text(120).min(1), color: z.enum(COLORS).optional(), emoji: text(16).optional().describe('An icon key') },
    async run(ctx, a) {
      const { list, existed } = okBody(await ctx.d.ensureList(ctx.actor, present({ name: a.name, color: a.color, emoji: a.emoji })));
      const view = { id: list.id, name: list.name, color: list.color, emoji: list.emoji ?? null };
      return existed
        ? { data: { list: view, existed: true, message: 'You already had a list with this name, so nothing was created.' }, audit: { entityId: list.id, noop: true } }
        : { data: { list: view, existed: false }, audit: { entityId: list.id, before: null, after: list } };
    },
  },
  {
    name: 'create_section', kind: 'write', entity: 'section', action: 'create', title: 'Create a section',
    description: 'Create a section in one of the person\'s lists (list_id), their Inbox (neither), or a business they manage (business_id). position is where it goes among the others (0 = first).',
    inputSchema: { name: text(120).min(1), description: text(1000).optional(), list_id: id('A personal list').optional(), business_id: id('A business you manage').optional(), position: z.number().int().min(0).max(1000).optional() },
    async run(ctx, a) {
      const input = present({ name: a.name, description: a.description, position: a.position });
      const out = a.business_id
        ? await ctx.d.createBusinessSection(ctx.actor, a.business_id, input)
        : await ctx.d.createSection(ctx.actor, a.list_id || null, input);
      const { section } = okBody(out);
      return { data: { created: section }, audit: { entityId: section.id, before: null, after: section } };
    },
  },

  // ---- update ----
  {
    name: 'update_todo', kind: 'write', entity: 'todo', action: 'update', title: 'Edit a to-do', annotations: { idempotentHint: true },
    description: 'Change any field of a to-do the person may edit. Only the fields you send change; null clears a date, time or recurrence. Business tasks: assigned_user_id reassigns (null opens it to the business). Use set_todo_status for status and assign_todo for personal hand-overs.',
    inputSchema: {
      todo_id: id('The to-do number'), ...Object.fromEntries(Object.entries(todoFields).map(([k, v]) => [k, k === 'title' ? v.optional() : v])),
      list_id: id('Move to this personal list').nullable().optional(), section_id: id('Move to this section').nullable().optional(),
      parent_id: id('Make it a sub-task of this to-do').nullable().optional(), business_section_id: id('Business section').nullable().optional(),
      assigned_user_id: id('Business tasks: the person accountable').nullable().optional(), requires_approval: z.boolean().optional(),
      remind_date: date.nullable().optional(), remind_time: time.nullable().optional(), remind_repeat: z.enum(['daily', 'weekly', 'monthly']).nullable().optional(),
    },
    async run(ctx, a) {
      const existing = await visibleTodo(ctx, a.todo_id);
      const body = present({
        ...bodyFrom(a), list_id: a.list_id, section_id: a.section_id, parent_id: a.parent_id, business_section_id: a.business_section_id,
        assigned_user_id: a.assigned_user_id, requires_approval: a.requires_approval, remind_date: a.remind_date, remind_time: a.remind_time, remind_repeat: a.remind_repeat,
      });
      if (!Object.keys(body).length) throw toolError('Send at least one field to change.');
      const { todo } = okBody(await ctx.d.updateTodo(ctx.actor, existing, body));
      return { data: { updated: todoView(todo) }, audit: { entityId: todo.id, before: todoSnapshot(existing), after: todoSnapshot(todo) } };
    },
  },
  {
    name: 'set_todo_status', kind: 'write', entity: 'todo', action: 'update', title: 'Set a to-do\'s status', annotations: { idempotentHint: true },
    description: 'Set status to not_started, working_on_it, on_hold or done. The answer always says the REAL resulting status: a business task that needs approval goes to "In review" when you ask for done, and a repeating to-do rolls to its next date. A finished to-do is reopened first when you ask for another status.',
    inputSchema: { todo_id: id('The to-do number'), status: z.enum(['not_started', 'working_on_it', 'on_hold', 'done']), note: text(500).optional().describe('Why (shown in the timeline)') },
    async run(ctx, a) {
      const existing = await visibleTodo(ctx, a.todo_id);
      let current = existing;
      let note = null;
      if (a.status === 'done') {
        ({ todo: current, note } = await setDone(ctx, existing, true));
      } else {
        if (existing.is_done) ({ todo: current } = await setDone(ctx, existing, false));
        const wanted = { not_started: 'todo', working_on_it: 'in_progress', on_hold: 'on_hold' }[a.status];
        current = okBody(await ctx.d.setTodoStatus(ctx.actor, (await refreshed(ctx, existing.id)) || current, present({ status: wanted, note: a.note }))).todo;
      }
      return {
        data: { id: existing.id, requested: a.status, ...statusOf(current), note: note || undefined },
        audit: { entityId: existing.id, before: todoSnapshot(existing), after: todoSnapshot(current) },
      };
    },
  },
  {
    name: 'set_todo_done', kind: 'write', entity: 'todo', action: 'update', title: 'Tick or untick a to-do or sub-task', annotations: { idempotentHint: true },
    description: 'Mark a to-do or sub-task done (done=true) or open again (done=false) with the app\'s own rules. Ticking a parent ticks its sub-tasks; reopening a sub-task reopens its finished parents. The answer says the real resulting status.',
    inputSchema: { todo_id: id('The to-do or sub-task number'), done: z.boolean() },
    async run(ctx, a) {
      const existing = await visibleTodo(ctx, a.todo_id);
      const { todo, note, changed } = await setDone(ctx, existing, a.done);
      return { data: { id: existing.id, ...statusOf(todo), note: note || undefined }, audit: { entityId: existing.id, before: todoSnapshot(existing), after: todoSnapshot(todo), noop: !changed } };
    },
  },
  {
    name: 'assign_todo', kind: 'write', entity: 'todo', action: 'update', title: 'Assign a to-do', annotations: { idempotentHint: true },
    description: 'Make a person accountable for a to-do. Needs permission to assign it; in a business the person must belong to it.',
    inputSchema: { todo_id: id('The to-do number'), user_id: id('The person (find with list_users)') },
    async run(ctx, a) {
      const existing = await visibleTodo(ctx, a.todo_id);
      const { todo } = okBody(await ctx.d.assignTodoTo(ctx.actor, existing, { user_id: a.user_id }));
      return { data: { id: todo.id, assignee: todo.assignee_id ? { id: todo.assignee_id, name: todo.assignee_name } : null, ...statusOf(todo) }, audit: { entityId: todo.id, before: todoSnapshot(existing), after: todoSnapshot(todo) } };
    },
  },
  {
    name: 'reorder_todos', kind: 'write', entity: 'todo', action: 'update', title: 'Reorder to-dos', annotations: { idempotentHint: true },
    description: 'Put these to-dos in this order in the person\'s own lists (first id first). It changes only their own ordering, up to 500 ids.',
    inputSchema: { ids: z.array(id('A to-do number')).min(1).max(500) },
    async run(ctx, a) {
      const read = async () => (await ctx.d.db.query('SELECT todo_id, sort_order FROM todo_members WHERE user_id = $1 AND todo_id = ANY($2::int[]) ORDER BY todo_id', [ctx.actor.id, a.ids])).rows;
      const before = await read();
      const { reordered } = okBody(await ctx.d.reorderTodos(ctx.actor, { ids: a.ids }));
      return { data: { reordered }, audit: { entityId: a.ids.slice(0, 20).join(','), before, after: await read() } };
    },
  },
  {
    name: 'resolve_blocker', kind: 'write', entity: 'blocker', action: 'update', title: 'Clear a blocker',
    description: 'Mark a blocker cleared. When it was the last one, the to-do goes back to its earlier status.',
    inputSchema: { blocker_id: id('The blocker number (from list_blockers)'), note: text(500).optional() },
    async run(ctx, a) {
      const read = async () => (await ctx.d.db.query('SELECT id, todo_id, kind, note, resolved_at, resolution_note FROM todo_blockers WHERE id = $1', [a.blocker_id])).rows[0] || null;
      const before = await read();
      const { todo } = okBody(await ctx.d.resolveBlocker(ctx.actor, a.blocker_id, present({ note: a.note })));
      return { data: { blocker_id: a.blocker_id, ...statusOf(todo) }, audit: { entityId: a.blocker_id, before, after: await read() } };
    },
  },
  {
    name: 'move_todo_to_list', kind: 'write', entity: 'todo', action: 'update', title: 'Move a to-do to a list', annotations: { idempotentHint: true },
    description: 'Put one personal to-do into one of the person\'s own lists. It changes only which list the to-do is in (its sub-tasks go with it); title, status, dates, comments and assignee are not touched. It leaves the section it was in unless it is already in that list. Business tasks and sub-tasks cannot be moved this way.',
    inputSchema: { todo_id: id('The to-do number'), list_id: id('One of the person\'s own lists (list_lists)') },
    run: (ctx, a) => moveToList(ctx, [a.todo_id], a.list_id),
  },
  {
    name: 'move_todos_to_list', kind: 'write', entity: 'todo', action: 'update', title: 'Move several to-dos to a list', annotations: { idempotentHint: true },
    description: 'Same as move_todo_to_list for up to 60 to-dos at once, all or none: if one cannot be moved, nothing is moved and the answer says why for each one. Before moving many to-dos, say what you will move and where.',
    inputSchema: { todo_ids: z.array(id('A to-do number')).min(1).max(60), list_id: id('One of the person\'s own lists (list_lists)') },
    run: (ctx, a) => moveToList(ctx, a.todo_ids, a.list_id),
  },
  {
    name: 'update_list', kind: 'write', entity: 'list', action: 'update', title: 'Edit a list', annotations: { idempotentHint: true },
    description: 'Rename or recolour one of the person\'s own lists. Only what you send changes.',
    inputSchema: { list_id: id('The list number'), name: text(120).min(1).optional(), color: z.enum(COLORS).optional(), emoji: text(16).nullable().optional() },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, name, color, emoji FROM todo_lists WHERE id = $1 AND owner_id = $2', [a.list_id, ctx.actor.id])).rows[0];
      if (!before) throw toolError('List not found');
      const { list } = okBody(await ctx.d.updateList(ctx.actor, a.list_id, {
        name: a.name ?? before.name, color: a.color ?? before.color, emoji: a.emoji === undefined ? before.emoji : a.emoji,
      }));
      return { data: { updated: list }, audit: { entityId: list.id, before, after: list } };
    },
  },
  {
    name: 'update_section', kind: 'write', entity: 'section', action: 'update', title: 'Edit a section', annotations: { idempotentHint: true },
    description: 'Rename, describe, archive or unarchive a section of the person\'s lists, or of a business they manage.',
    inputSchema: { section_id: id('The section number'), name: text(120).min(1).optional(), description: text(1000).optional(), archived: z.boolean().optional() },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, name, description, archived, business_id, list_id FROM todo_sections WHERE id = $1', [a.section_id])).rows[0] || null;
      const { section } = okBody(await ctx.d.updateSection(ctx.actor, a.section_id, present({ name: a.name, description: a.description, archived: a.archived })));
      return { data: { updated: section }, audit: { entityId: section.id, before, after: section } };
    },
  },
  {
    name: 'rename_label', kind: 'write', entity: 'label', action: 'update', title: 'Rename a label', annotations: { idempotentHint: true },
    description: 'Rename a label on every to-do the person is on. A new name that already exists merges the two.',
    inputSchema: { from: text(30).min(1), to: text(30).min(1) },
    async run(ctx, a) {
      okBody(await ctx.d.renameLabel(ctx.actor, a.from, { name: a.to }));
      return { data: { renamed: { from: a.from, to: a.to } }, audit: { entityId: a.from, before: { name: a.from }, after: { name: a.to } } };
    },
  },

  // ---- delete / restore ----
  {
    name: 'delete_todo', kind: 'write', entity: 'todo', action: 'delete', title: 'Delete a to-do', annotations: { destructiveHint: true },
    description: 'Delete a to-do and its sub-tasks. Only the creator (or, for business tasks, whoever set it or is senior) can delete; someone else who is only on a personal to-do leaves it instead. A deleted to-do stays in the recycle bin for 90 days and can be brought back with restore_todo.',
    inputSchema: { todo_id: id('The to-do number') },
    async run(ctx, a) {
      const existing = await visibleTodo(ctx, a.todo_id);
      const body = okBody(await ctx.d.deleteTodo(ctx.actor, existing));
      if (body.left) {
        return { data: { id: existing.id, left: true, message: 'You did not create this to-do, so you left it. It still exists for the other people on it.' }, audit: { entityId: existing.id, before: todoSnapshot(existing), after: { left: true } } };
      }
      const entry = (await ctx.d.db.query("SELECT id FROM deleted_rows WHERE table_name = 'todos' AND row_id = $1 ORDER BY id DESC LIMIT 1", [String(existing.id)])).rows[0];
      return { data: { id: existing.id, deleted: true, recycle_entry_id: entry ? Number(entry.id) : null, message: RECYCLE_NOTE }, audit: { entityId: existing.id, before: todoSnapshot(existing), after: null } };
    },
  },
  {
    name: 'delete_comment', kind: 'write', entity: 'comment', action: 'delete', title: 'Delete a comment', annotations: { destructiveHint: true },
    description: 'Delete a comment: its author, the to-do\'s creator, or whoever may edit the to-do. There is no restore tool for comments.',
    inputSchema: { comment_id: id('The comment number (from list_comments)') },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, todo_id, user_id, body, kind, parent_id FROM todo_comments WHERE id = $1', [a.comment_id])).rows[0] || null;
      okBody(await ctx.d.deleteComment(ctx.actor, a.comment_id));
      return { data: { deleted: true, id: a.comment_id, message: NO_RESTORE_NOTE }, audit: { entityId: a.comment_id, before, after: null } };
    },
  },
  {
    name: 'delete_attachment', kind: 'write', entity: 'attachment', action: 'delete', title: 'Remove an attachment', annotations: { destructiveHint: true },
    description: 'Remove an attached file or link: its uploader, the to-do\'s creator, or whoever may edit the to-do. There is no restore tool for attachments.',
    inputSchema: { attachment_id: id('The attachment number (from list_attachments)') },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, todo_id, comment_id, user_id, url, filename, mime FROM todo_attachments WHERE id = $1', [a.attachment_id])).rows[0] || null;
      okBody(await ctx.d.deleteAttachment(ctx.actor, a.attachment_id));
      return { data: { deleted: true, id: a.attachment_id, message: NO_RESTORE_NOTE }, audit: { entityId: a.attachment_id, before, after: null } };
    },
  },
  {
    name: 'delete_list', kind: 'write', entity: 'list', action: 'delete', title: 'Delete a list', annotations: { destructiveHint: true },
    description: 'Delete one of the person\'s own lists. Its to-dos are not deleted: they move back to the Inbox. There is no restore tool for lists.',
    inputSchema: { list_id: id('The list number') },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, name, color, emoji FROM todo_lists WHERE id = $1 AND owner_id = $2', [a.list_id, ctx.actor.id])).rows[0] || null;
      okBody(await ctx.d.deleteList(ctx.actor, a.list_id));
      return { data: { deleted: true, id: a.list_id, message: `Its to-dos moved back to the Inbox. ${NO_RESTORE_NOTE}` }, audit: { entityId: a.list_id, before, after: null } };
    },
  },
  {
    name: 'delete_section', kind: 'write', entity: 'section', action: 'delete', title: 'Delete a section', annotations: { destructiveHint: true },
    description: 'Delete a section. Its to-dos stay where they are, without a section. There is no restore tool for sections.',
    inputSchema: { section_id: id('The section number') },
    async run(ctx, a) {
      const before = (await ctx.d.db.query('SELECT id, name, description, archived, business_id, list_id FROM todo_sections WHERE id = $1', [a.section_id])).rows[0] || null;
      okBody(await ctx.d.deleteSection(ctx.actor, a.section_id));
      return { data: { deleted: true, id: a.section_id, message: `Its to-dos stay, without a section. ${NO_RESTORE_NOTE}` }, audit: { entityId: a.section_id, before, after: null } };
    },
  },
  {
    name: 'delete_label', kind: 'write', entity: 'label', action: 'delete', title: 'Delete a label', annotations: { destructiveHint: true },
    description: 'Take a label off every to-do the person is on. The to-dos stay. There is no restore tool for labels.',
    inputSchema: { name: text(30).min(1) },
    async run(ctx, a) {
      const before = (await ctx.d.db.query(
        `SELECT $2::text AS name, COUNT(*)::int AS todos FROM todos t JOIN todo_members m ON m.todo_id = t.id AND m.user_id = $1 WHERE $2::text = ANY(t.labels)`,
        [ctx.actor.id, String(a.name).toLowerCase()]
      )).rows[0] || null;
      okBody(await ctx.d.deleteLabel(ctx.actor, a.name));
      return { data: { deleted: true, label: a.name, message: NO_RESTORE_NOTE }, audit: { entityId: a.name, before, after: null } };
    },
  },
  {
    name: 'restore_todo', kind: 'write', entity: 'todo', action: 'restore', ownTransaction: true, title: 'Restore a deleted to-do',
    description: 'Bring a deleted to-do back from the recycle bin, with its sub-tasks, comments, files and blockers. Use the entry id from list_recycle_bin or from delete_todo. Only its creator, leadership or its business\'s managers may.',
    inputSchema: { recycle_entry_id: id('The recycle bin entry (list_recycle_bin)') },
    async run(ctx, a) {
      const out = await ctx.d.restoreFromRecycle(ctx.actor, a.recycle_entry_id, {
        beforeCommit: (client, result) => ctx.audit(client, { entityId: result.todo_id, before: null, after: { todo_id: result.todo_id, title: result.todo.title, restored_todos: result.restored_todos, restored_rows: result.restored_rows } }),
      });
      const body = okBody(out);
      return { data: { restored: true, todo_id: body.todo_id, restored_todos: body.restored_todos } };
    },
  },
];

module.exports = { writeTools: tools };
