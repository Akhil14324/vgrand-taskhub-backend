// What the voice assistant can look up and change. Every call goes through the app's own API as the person who is
// speaking (services/automation/internalApi.js), so every permission, rule, notification and timeline entry is the
// app's own and a change shows up in every module at once. Nothing here keeps task data of its own.
//
// Read tools answer at once. Change tools never run straight away: `prepare` checks the task, the person and the
// permission and returns a plain sentence of what would happen; the change is made by `perform` only after the
// person says yes (services/voice/agent.js).
const { todayInAppZone } = require('../../utils/recurrence');
const { asksAboutPlace, LANGS, romanize } = require('../../utils/voiceLang');
const scopes = require('./scope');

const fn = (name, description, properties = {}, required = []) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required } },
});

const TASK = {
  task_id: { type: 'integer', description: 'The task id from an earlier tool answer. Prefer this when you have it.' },
  task: { type: 'string', description: 'Otherwise: the number of the task in the last list read out ("1" = first), or words of its title (in the language the titles are written in, usually English).' },
};
const DATE = (what) => ({ type: 'string', description: `${what}, YYYY-MM-DD` });
const TIME = (what) => ({ type: 'string', description: `${what}, HH:MM 24 hours` });

// A place or part of the work a question can be about: the top 3 are then worked out there only.
const AREA = {
  area: { type: 'string', description: 'the department, company, board, goal or work category the person named ("pending in Hospital", "next in Electrical", "Marketing work"), as its name is written in the app (English). Empty when they named none: a follow-up like "what next?" stays in the place talked about before by itself.' },
  section: { type: 'string', enum: ['my_todos', 'assigned', 'vendor_followups', 'everything'], description: 'a part of their own work they named: my_todos = their personal to-do list; assigned = tasks someone gave them; vendor_followups = vendor / contractor follow-ups; everything = all their own work again ("my tasks", "overall"), leaving a place talked about before' },
};

const work = require('./workBoard');
// Enough to tell whether a sentence may be about a department before the programme is loaded.
const DEPARTMENT_NAMES = ['Construction & MEP', 'Purchase & Vendors', 'Finance & Loan', 'Hospital Setup & Handover', 'Doctors', 'Approvals & Licences'].map((name, i) => ({ id: i + 1, name }));
const { DOCUMENT_TOOLS, DOCUMENT_NAMES, runDocumentTool } = require('../knowledge/tools');
const { PROGRAMME_TOOLS, PROGRAMME_NAMES, runProgrammeTool } = require('../programmeTools');

const READ_TOOLS = [
  fn('department_work', 'Work of the hospital being built (Road to opening): use it for a department (Construction, Purchase, Finance, Setup, HR, Approvals), a floor, or a trade (electrical, fire safety, plumbing, HVAC, medical gas, lifts, equipment): pending work, what to do next, status, what is blocked and why, who is responsible, "when can we start X", and whether the opening date is affected. With nothing named it covers all departments ("what should we do next?"). Questions may be in English, Telugu or mixed.', {
    department: { type: 'string', description: 'the department named, in English' },
    floor: { type: 'string', description: 'cellar, ground, first, second, third, fourth or roof' },
    trade: { type: 'string', description: 'the kind of work named, in English: electrical, fire safety, plumbing, HVAC, medical gas, lifts, medical equipment, civil' },
    task: { type: 'string', description: 'for "when can we start X" or "why is X blocked": the task X in English' },
  }),
  fn('my_day', 'The person\'s work to do now: the top 3 tasks they can start, in the order My Work gives (real priorities, deadlines, dependencies, and work that holds up others first). Only those 3 are shown and read; the rest wait in the queue. Use it for a general "what are my tasks", "what should I do", "what work is pending", "plan my day", "whom should I call", and with `area` / `section` for the same question about one department, company, board, goal, work category or part of their work ("what is pending in Hospital?", "what should we do next in Construction?", "next plans in Architecture", "my to-dos"). Pass all: true only when the person asks for all / every task. For a specific kind of task (today\'s, overdue, high priority, this week...) use find_tasks with that `which` instead.', {
    all: { type: 'boolean', description: 'only when the person asked for all of their tasks, not just the top ones' },
    ...AREA,
  }),
  fn('find_tasks', 'Find tasks the person can see.', {
    words: { type: 'string', description: 'words in the title or notes (in the language titles are written in)' },
    which: { type: 'string', enum: ['open', 'assigned_to_me', 'high_priority', 'overdue', 'today', 'tomorrow', 'this_week', 'blocked', 'in_review', 'done_recently', 'done_yesterday', 'done', 'all', 'given_by_me'], description: 'done_yesterday = what was completed yesterday; done_recently = the last 7 days; done = EVERYTHING completed, however long ago ("completed tasks"); all = every task whatever its status, finished ones too ("all tasks"). With `area`, open = EVERY unfinished task of that department, company, goal or work category ("what is pending in Hospital / Electrical"). Pick exactly what was asked, so only those tasks are shown: open = pending / not finished work; assigned_to_me = tasks someone else assigned to the person ("my assigned tasks", "tasks given to me"); given_by_me = tasks the person assigned to others ("tasks I assigned/gave"); today = due today ("today\'s tasks"); overdue = late; high_priority = urgent or important.' },
    person: { type: 'string', description: 'name of the person the task is with (default: the speaker for most lists)' },
    all: { type: 'boolean', description: 'only when the person asked for all / every task: pending work is otherwise shown as the top 3' },
    ...AREA,
  }),
  fn('task_details', 'Everything about one task: what it asks for, steps, status, dates, who gave it, who to contact, what it waits for (waits_for_tasks: must be done BEFORE it), what comes after it (later_work_waiting_on_this: can start only AFTER it is done), blockers, last review feedback, where work stopped. Use it for "what comes after X", "what is next after X", "what does X wait for".', TASK),
  fn('notifications', 'The person\'s latest notifications.', { only_unread: { type: 'boolean' } }),
  fn('reviews', 'Review status: work the person sent for review, feedback on work sent back for changes, and work waiting for the person to review.'),
  fn('vendor_followups', 'Vendor and contractor follow-ups: who to call, what is overdue, meetings, what they hold up.'),
  fn('department_goals', 'Department goals and how far along they are.'),
  fn('find_person', 'Look up a colleague by name.', { name: { type: 'string' } }, ['name']),
  ...DOCUMENT_TOOLS,
  ...PROGRAMME_TOOLS,
  fn('set_language', 'Remember the language the person wants to talk in, or "auto" to follow whatever they speak. No confirmation needed.', {
    lang: { type: 'string', enum: [...Object.keys(LANGS), 'auto'] },
  }, ['lang']),
];

const WRITE_TOOLS = [
  fn('create_task', 'Make a new task, for the speaker or for someone else. Before calling it you need the task name and the due date; if the person did not say when it is due or how urgent it is, ask both in one short question first (they may say there is no date: then pass no_date true). Never ask who it is for: it is for the speaker unless they named someone else. A day is enough for the due date: never ask for a time of day (pass due_time only when they said one).', {
    title: { type: 'string', description: 'short title in plain English (translate what the person said; titles in TaskHub are English so everyone can read them), unless they ask to keep their own words' },
    details: { type: 'string' }, person: { type: 'string', description: 'who it is for (name); empty = the speaker' },
    company: { type: 'string', description: 'the company (business) it is work for, when it is company work; empty = a personal to-do' },
    due_date: DATE('due date'), due_time: TIME('due time'), no_date: { type: 'boolean', description: 'the person said it has no due date' },
    priority: { type: 'string', enum: ['urgent', 'high', 'normal', 'low'], description: 'the word the person used: urgent / critical, high / important, normal / medium, low' },
    reminder_date: DATE('remind on'), reminder_time: TIME('remind at'),
    even_if_similar: { type: 'boolean', description: 'only after the person confirmed it is new work although a similar open task exists' },
  }, ['title']),
  fn('edit_task', 'Change a task\'s title, description or priority.', { ...TASK, title: { type: 'string' }, details: { type: 'string', description: 'the new full description' }, add_to_details: { type: 'string', description: 'words to add at the end of the description, keeping what is there' }, priority: { type: 'string', enum: ['urgent', 'high', 'normal', 'low'], description: 'the word the person used: urgent / critical, high / important, normal / medium, low' } }),
  fn('assign_task', 'Give a task to someone.', { ...TASK, person: { type: 'string' } }, ['person']),
  fn('change_status', 'Set a task as not started, working on it, or on hold.', { ...TASK, status: { type: 'string', enum: ['not_started', 'in_progress', 'on_hold'] }, note: { type: 'string' } }, ['status']),
  fn('post_progress', 'Post a progress update on a task (what was done, optional percent).', { ...TASK, note: { type: 'string' }, percent: { type: 'integer' } }, ['note']),
  fn('complete_task', 'The person finished a task ("I completed it", "done"). Their own task with no review is marked done; a task that needs review is sent to its reviewer instead (they are told), exactly like the app does.', { ...TASK, note: { type: 'string', description: 'what they did, for the reviewer' } }),
  fn('change_deadline', 'Move a task\'s date. When the person may not change it, this sends a request to whoever gave the task.', { ...TASK, due_date: DATE('new date'), due_time: TIME('new time'), reason: { type: 'string' } }, ['due_date']),
  fn('set_reminder', 'Remind the person at a time: about a task, or a new reminder by itself. Only when they ask to be reminded (remind me, reminder, alarm, గుర్తు చేయి, याद दिलाना). "Add a task to ... tomorrow" is a new task (create_task), never a reminder.', {
    ...TASK, about: { type: 'string', description: 'what to remind about, when it is not an existing task' },
    date: DATE('day'), time: TIME('time'), repeat: { type: 'string', enum: ['daily', 'weekly', 'monthly'] },
  }, ['date', 'time']),
  fn('log_vendor_contact', 'Record a call / WhatsApp / meeting with a task\'s vendor and set the next follow-up.', {
    ...TASK, channel: { type: 'string', enum: ['call', 'whatsapp', 'email', 'meeting', 'site_visit', 'other'] },
    notes: { type: 'string' }, vendor_answer: { type: 'string' },
    contact_status: { type: 'string', enum: ['contacted', 'awaiting_response', 'follow_up_required', 'meeting_scheduled', 'confirmed', 'resolved'] },
    next_follow_up: DATE('next follow-up'), promised_date: DATE('date the vendor promised'), meeting_date: DATE('meeting day'),
  }, ['channel']),
  fn('send_for_review', 'Submit finished work for review.', { ...TASK, note: { type: 'string' }, reviewer: { type: 'string', description: 'name; empty = the usual reviewer' } }),
  fn('report_blocker', 'Say a task is stuck and why (an issue, or waiting for a person).', { ...TASK, problem: { type: 'string' }, waiting_for: { type: 'string', description: 'person it waits for, if any' } }, ['problem']),
  fn('ask_for_help', 'Ask a colleague for help on a task (they are told at once).', { ...TASK, person: { type: 'string' }, message: { type: 'string' } }, ['message']),
  fn('submit_daily_report', 'Send today\'s daily report (the day\'s Timebox) to the people above the person ("submit my daily report", "send today\'s report"). Finished tasks are added by themselves.', {
    notes: { type: 'string', description: 'what the person said they did today, in their words; never invent it' },
    reasons: {
      type: 'array',
      description: 'why each unfinished task was not finished, in the person\'s words; only after this tool asked for them; never invent one',
      items: { type: 'object', properties: { task: { type: 'string', description: 'the task name as it was asked' }, reason: { type: 'string' } }, required: ['task', 'reason'] },
    },
  }),
  fn('stop_for_today', 'Stop work on a task for today and carry it to the next working day ("I will continue this tomorrow"). Call it straight away; do not ask where they stopped.', {
    ...TASK,
    where_stopped: { type: 'string', description: 'only if the person said it, in their words; never guess' },
    next_step: { type: 'string', description: 'only if the person said it; never guess' },
    resume_on: DATE('day to go on'),
  }),
];

const WRITE_NAMES = new Set(WRITE_TOOLS.map((t) => t.function.name));
const READ_NAMES = new Set(READ_TOOLS.map((t) => t.function.name));

// ---- helpers -----------------------------------------------------------------------------------------------

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const isTime = (v) => /^\d{1,2}:\d{2}$/.test(v || '');
const s = (v, n = 500) => String(v ?? '').trim().slice(0, n);
const ymd = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const STATUS_WORDS = { todo: 'not started', in_progress: 'in progress', blocked: 'stuck', in_review: 'waiting for review', on_hold: 'on hold', done: 'finished' };

function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

class VoiceError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); this.expose = true; }
}

/** A task short enough to read out. `ref` is its place in the list just read. */
function slim(t, ref) {
  const due = ymd(t.due_date);
  const out = {
    ref, id: t.id, title: t.title,
    status: t.is_done ? 'finished' : STATUS_WORDS[t.status] || t.status,
    due: due || null, due_time: t.due_time ? String(t.due_time).slice(0, 5) : null,
    deadline: ymd(t.deadline_date),
    priority: t.priority || null,
    with: t.assignee_name || null,
    company: t.business_name || null,
  };
  if (t.dep_state === 'blocked') out.waiting_for_other_tasks = true;
  return out;
}

const PRIORITY_NAMES = { 1: 'urgent', 2: 'high', 3: 'normal', 4: 'low' };
// The AI names a priority in words (a number was once sent as 1 for "high", which is urgent here). A number is still
// read the app's way: 1 urgent, 2 high, 3 normal, 4 low.
const PRIORITY_WORDS = { urgent: 1, critical: 1, high: 2, important: 2, normal: 3, medium: 3, low: 4 };
function priorityOf(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = PRIORITY_WORDS[String(v).trim().toLowerCase()] || Number(v);
  return [1, 2, 3, 4].includes(n) ? n : undefined;
}

/** A task as the voice screen shows it (name, priority, deadline, status, who has it), with what to highlight. */
function card(t, extra = {}) {
  const today = todayInAppZone();
  const due = ymd(t.due_date) || ymd(t.deadline_date);
  const done = !!t.is_done;
  return {
    id: t.id, title: t.title,
    priority: t.priority || null, priority_name: PRIORITY_NAMES[t.priority] || null,
    due, due_time: t.due_time ? String(t.due_time).slice(0, 5) : null,
    status: done ? 'done' : t.status || 'todo',
    assignee: t.assignee_name || null,
    given_by: t.assigned_by_name || t.created_by_name || t.given_by || null,
    company: t.business_name || null,
    department: t.department || null,
    category: t.category || undefined,
    next_action: (!done && (t.workflow?.next_action || t.plan?.actions?.[0]?.text)) || undefined,
    waits_for: !done && t.info_waits?.length ? t.info_waits.slice(0, 2) : undefined,
    holds_up: !done && t.info_holds ? t.info_holds : undefined,
    overdue: !done && !!due && due < today,
    due_today: !done && due === today,
    high: !done && !!t.priority && t.priority <= 2,
    ...extra,
  };
}

/**
 * What is known about a task for its spoken explanation in the walk-through (services/voice/explain.js): what to do,
 * when, why it matters and what it waits for. Read-only facts; nothing here is written back.
 */
function walkFacts(t, extra = {}) {
  const c = card(t);
  const waits = t.depends_on ? t.depends_on.filter((d) => !d.is_done).map((d) => d.title).slice(0, 2) : (t.waits_for || []).slice(0, 3);
  const blockers = t.depends_on || !t.waits_for ? (t.blockers || []).filter((b) => !b.resolved_at)
    .map((b) => b.note || b.blocked_by_user_name || b.blocked_by_todo_title).filter(Boolean).slice(0, 2) : [];
  const out = {
    id: t.id, title: t.title,
    what: s(t.notes, 280) || undefined,
    due: c.due || undefined, due_time: c.due_time || undefined,
    overdue: c.overdue || undefined, due_today: c.due_today || undefined,
    priority: c.priority_name || undefined, status: c.status,
    given_by: c.given_by || undefined, company: c.company || undefined,
    why: (t.plan?.why || []).slice(0, 2),
    holds_up: (t.plan?.blocking?.length ? t.plan.blocking.map((b) => b.title) : t.info_after || []).slice(0, 2),
    next_step: t.plan?.actions?.[0]?.text || (typeof t.plan?.actions?.[0] === 'string' ? t.plan.actions[0] : undefined),
    contact: t.plan?.contact ? `${t.plan.contact.name}${t.plan.contact.phone ? ` ${t.plan.contact.phone}` : ''}` : undefined,
    waits_for: [...waits, ...blockers],
    blocked: t.dep_state === 'blocked' || blockers.length > 0 || (!t.depends_on && (t.waits_for || []).length > 0) || undefined,
    ...extra,
  };
  for (const k of ['why', 'holds_up', 'waits_for']) if (!out[k].length) delete out[k];
  return out;
}

/** The list the app walks through aloud, task by task, after this answer (cards in the same order). */
function walk(ctx, kind, tasks, today) {
  // The person's own to-do was not "given" by anyone: say nothing about who gave it.
  const me = ctx.actor && ctx.actor.name;
  const own = (t) => (me && t.given_by === me ? { ...t, given_by: undefined } : t);
  ctx.walk = tasks.length ? { kind, today: today || todayInAppZone(), tasks: tasks.slice(0, 12).map(own) } : null;
}

const LIST_KINDS = new Set(['plan', 'tasks']);

/** What the screen should show with this answer (the last thing looked up or changed). */
function show(ctx, kind, title, items, extra = {}) {
  // Two questions in one breath ("my pending tasks? and what after the cement work?"): a second lookup that finds
  // nothing does not wipe the cards the first one put on the screen.
  if (!items.length && !extra.in_review?.length && ctx.show && ctx.show.items?.length) return;
  // ...and when a kind of list was asked for in words ("my pending tasks"), looking up one task to answer a second
  // question in the same sentence ("and what comes after X?") keeps that list on the screen, explained card by card.
  if (kind === 'task' && ctx.listKind && ctx.show && LIST_KINDS.has(ctx.show.kind) && ctx.show.items?.length) return;
  if (ctx.focus && LIST_KINDS.has(kind)) delete ctx.focus.dept;
  ctx.show = { kind, title, items: kind === 'tasks' || kind === 'reviews' ? items : items.slice(0, 12), ...extra };
  // The top three (activeWork) is kept up to date after a change; any other list on the screen is not.
  if (LIST_KINDS.has(kind) && ctx.focus) ctx.focus.active = !!extra.active;
}

async function apiData(ctx, method, path, body) {
  const out = await ctx.call(method, path, body);
  if (out.status >= 400) throw new VoiceError((out.data && out.data.error) || `That did not work (${out.status})`, { status: out.status });
  return out.data;
}

/** Department and what-blocks-what for the cards (never fails the answer: cards just show less). */
async function withInfo(ctx, list) {
  if (!list.length) return list;
  try {
    const info = new Map();
    for (let i = 0; i < list.length; i += 40) {
      const out = await ctx.call('GET', `/voice/internal/task-info?ids=${list.slice(i, i + 40).map((t) => t.id).join(',')}`);
      ((out.status < 400 && out.data?.tasks) || []).forEach((x) => info.set(x.id, x));
    }
    return list.map((t) => {
      const x = info.get(t.id);
      return x ? { ...t, department: x.department, category: x.category, info_waits: x.waits_for, info_holds: x.holds_up, info_after: x.comes_after || [] } : t;
    });
  } catch (_) {
    return list;
  }
}

/** Remember a list read out, so "the second one" means something next turn. */
/** Task ids a tool showed the AI during this turn: the only ids a change may name directly (see resolveTask). */
function seen(ctx, ids) {
  if (!ctx.seenIds) ctx.seenIds = new Set();
  ids.filter(Boolean).forEach((id) => ctx.seenIds.add(Number(id)));
}

function remember(ctx, list) {
  seen(ctx, list.map((t) => t.id));
  ctx.focus.list = list.slice(0, 12).map((t, i) => ({ ref: i + 1, id: t.id, title: t.title }));
  if (list.length === 1) ctx.focus.last = { id: list[0].id, title: list[0].title };
}

async function loadTask(ctx, id) {
  const out = await ctx.call('GET', `/todos/${id}`);
  if (out.status === 404 || out.status === 403 || !out.data) return null;
  if (out.status >= 400) throw new VoiceError(out.data?.error || 'The task could not be opened');
  const todo = out.data.todo || out.data;
  return { ...todo, subtasks: out.data.subtasks || [] };
}

/**
 * The task a person means: an id, a place in the last list, "it" (the last task talked about), or words of its title.
 * Throws a VoiceError with `choices` when several tasks fit, or `not_found`.
 */
// Words that say what to do, not which task.
const NOT_TASK_WORDS = new Set(('the a an and or of to for in on at my me it is as be has been this that task tasks work job '
  + 'mark done finish finished complete completed send review make set add note change move put please now today tomorrow '
  + 'urgent high low normal priority yes no its with from').split(' '));
const spokenWords = (text) => String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !NOT_TASK_WORDS.has(w));

/**
 * The AI may fill in a full title from the conversation when the person said something vaguer ("the Block C task").
 * For a change, the person's own words decide: if the words they said that are in the chosen title fit other open
 * tasks just as well, they have to say which. Words in another language than the titles share nothing and are left
 * to the AI (which got the candidates from resolveTask).
 */
async function checkSpokenFit(ctx, t) {
  if (!ctx.strictIds || !t) return t;
  const title = String(t.title || '').toLowerCase();
  const said = [...new Set(spokenWords(ctx.heard))].filter((w) => title.includes(w));
  if (!said.length) return t;
  const data = await apiData(ctx, 'GET', `/voice/internal/tasks?words=${encodeURIComponent(said.join(' '))}&which=mine_first`);
  let alike = (data.tasks || []).filter((x) => !x.is_done && said.every((w) => String(x.title || '').toLowerCase().includes(w)));
  // "I finished the cement quotation" is about the person's own work: when the task meant is theirs and the only one of
  // theirs that fits, a colleague's task with the same words (which they may be able to see) is not a second choice.
  const chosen = alike.find((x) => x.id === t.id);
  if (chosen && chosen.mine && alike.filter((x) => x.mine).length === 1) alike = [chosen];
  if (alike.length > 1 && alike.some((x) => x.id === t.id)) {
    const choices = alike.slice(0, 5).map((x, i) => ({ ...slim(x, i + 1), task_id: x.id }));
    remember(ctx, choices);
    throw new VoiceError(`What the person said ("${said.join(' ')}") fits several tasks. Do not choose: read the choices and ask which one.`, { code: 'several', choices });
  }
  return t;
}

async function resolveTask(ctx, a) {
  return checkSpokenFit(ctx, await findTask(ctx, a));
}

async function findTask(ctx, a) {
  const id = parseInt(a.task_id, 10);
  // A change may name a task by id only when a tool showed that id in this same turn. An id remembered from earlier
  // turns can be the wrong task (the AI reaching back to the last one talked about), so then the person's own words,
  // a list number or "it" decide, resolved here.
  const idOk = id > 0 && (!ctx.strictIds || (ctx.seenIds && ctx.seenIds.has(id)));
  if (id > 0 && !idOk && !s(a.task, 200)) {
    throw new VoiceError('Do not ask the person. Call find_tasks now with the words they used for the task (translated to English), then call this again with the task_id it returns, or pass those words in `task`.', { code: 'look_up_first' });
  }
  if (idOk) {
    const t = await loadTask(ctx, id);
    if (t) return t;
  }
  const ref = s(a.task, 200);
  const list = ctx.focus.list || [];
  if (/^\d{1,2}$/.test(ref) && list[parseInt(ref, 10) - 1]) {
    const t = await loadTask(ctx, list[parseInt(ref, 10) - 1].id);
    if (t) return t;
  }
  if ((!ref || /^(it|that|this|same|that one|this one|that work|this work)$/i.test(ref)) && ctx.focus.last) {
    const t = await loadTask(ctx, ctx.focus.last.id);
    if (t) return t;
  }
  if (!ref) throw new VoiceError('Which task? Ask the person to say its name.', { code: 'which_task' });

  // A bare number that is no place in the last list is an id the AI put in the wrong field: look the task up by
  // the words the person said instead of searching titles for the number.
  const heardWords = /^\d+$/.test(ref) ? spokenWords(ctx.heard) : [];
  const words = (heardWords.length ? heardWords : ref.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1)).slice(0, 8);
  const data = await apiData(ctx, 'GET', `/voice/internal/tasks?words=${encodeURIComponent(words.join(' '))}&which=mine_first`);
  const scored = (data.tasks || []).map((t) => {
    const title = String(t.title || '').toLowerCase();
    const hits = words.filter((w) => title.includes(w)).length;
    return { t, score: hits + (title === ref.toLowerCase() ? 5 : 0) + (t.mine ? 0.5 : 0) + (t.is_done ? -1 : 0) };
    // A finished task ranks below open ones but is still found when it is what the words name.
  }).filter((x) => x.score + (x.t.is_done ? 1 : 0) >= 1).sort((x, y) => y.score - x.score);
  if (!scored.length) {
    // Words in another language (or script) than the titles: give the AI the person's open tasks to match by meaning.
    const open = ((await apiData(ctx, 'GET', '/voice/internal/tasks?which=open')).tasks || []).slice(0, 20);
    seen(ctx, open.map((t) => t.id));
    throw new VoiceError(`No task title has the words "${ref}". If one of the candidates clearly means the same task, call again with its task_id; otherwise ask the person which task.`, {
      code: 'not_found', choices: open.map((t) => ({ task_id: t.id, title: t.title, due: ymd(t.due_date) })),
    });
  }
  const top = scored.filter((x) => x.score >= scored[0].score - 0.25);
  if (top.length > 1) {
    const choices = top.slice(0, 5).map((x, i) => ({ ...slim(x.t, i + 1), task_id: x.t.id }));
    remember(ctx, choices);
    throw new VoiceError('Several tasks match. Read the choices and ask which one.', { code: 'several', choices });
  }
  return loadTask(ctx, scored[0].t.id);
}

/** A colleague by spoken name. Throws with choices when several fit. */
async function resolvePerson(ctx, name) {
  const q = s(name, 60).replace(/^@/, '');
  if (!q) throw new VoiceError('Who? Ask for the person\'s name.', { code: 'which_person' });
  if (/^(me|myself|i|nenu|naaku|main|mujhe|naan|nanu)$/i.test(q)) return { id: ctx.actor.id, name: ctx.actor.name, username: ctx.actor.username };
  const data = await apiData(ctx, 'GET', `/voice/internal/people?q=${encodeURIComponent(q)}`);
  const people = data.people || [];
  if (!people.length) throw new VoiceError(`Nobody called "${q}" was found.`, { code: 'no_person' });
  const exact = people.filter((p) => [p.name, p.username, String(p.name).split(' ')[0]].some((x) => String(x || '').toLowerCase() === q.toLowerCase()));
  if (exact.length === 1) return exact[0];
  if (people.length === 1) return people[0];
  throw new VoiceError('Several people have that name. Ask which one.', { code: 'several_people', choices: people.slice(0, 5).map((p) => ({ name: p.name, title: p.title || null, company: p.company || null })) });
}

const perms = (t) => t.permissions || {};

const normTitle = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Same work said twice: equal titles, or nearly all the same words. */
function sameWork(a, b) {
  const x = normTitle(a); const y = normTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const A = new Set(x.split(' ').filter((w) => w.length > 1)); const B = new Set(y.split(' ').filter((w) => w.length > 1));
  if (!A.size || !B.size) return false;
  const both = [...A].filter((w) => B.has(w)).length;
  return both / Math.max(A.size, B.size) >= 0.8;
}

// Work whose description asks for proof: the person is guided to add photos or PDFs before it goes for review.
const PROOF_WORDS = /photo|picture|pic\b|image|proof|evidence|screenshot|document|pdf|bill|receipt|invoice|scan|attach|ఫోటో|ఫొటో|బిల్|రసీదు|फोटो|फ़ोटो|तस्वीर|बिल|रसीद|சான்று|புகைப்பட|ಫೋಟೋ/i;
function proofHint(t) {
  const text = [t.title, t.notes, t.last_review?.decision_note].filter(Boolean).join(' ');
  return PROOF_WORDS.test(text);
}
/** For work that goes to a reviewer: the screen offers "Add photos or PDFs" before the yes. */
const filesFor = (t) => ({ todo_id: t.id, suggested: proofHint(t) });
const label = (t) => `"${t.title}"`;

// ---- reading ------------------------------------------------------------------------------------------------

async function myDay(ctx, opts = {}) {
  const plan = await apiData(ctx, 'GET', '/me/plan');
  const today = plan.today || todayInAppZone();
  const byId = new Map((plan.items || []).map((t) => [t.id, t]));
  const pick = (ids, n = 6) => (ids || []).map((i) => byId.get(i)).filter(Boolean).slice(0, n);
  // Work that can start now first; tasks still waiting for other work go after it, never as "do this now".
  const isBlocked = (t) => t.dep_state === 'blocked' || (t.blockers || []).some((b) => !b.resolved_at);
  const ordered = (plan.order || []).map((i) => byId.get(i)).filter((t) => t && t.plan && t.plan.rank)
    .sort((a, b) => Number(isBlocked(a)) - Number(isBlocked(b))).slice(0, 8);
  // "What should I do first?": only that one task on the screen and in the explanation.
  if (opts.onlyFirst && ordered.length) {
    // The first of the top three (the row My to-dos shows first), else the plan's own first.
    const top = (plan.top?.[0] && byId.get(plan.top[0].id)) || (plan.first && byId.get(plan.first.id)) || ordered[0];
    ordered.splice(0, ordered.length, top);
  }
  remember(ctx, ordered);
  const shown = await withInfo(ctx, ordered);
  const line = (t) => ({
    ...slim(t, ordered.findIndex((o) => o.id === t.id) + 1 || undefined),
    why: (t.plan?.why || []).slice(0, 2),
    contact: t.plan?.contact ? { name: t.plan.contact.name, role: t.plan.contact.role, phone: t.plan.contact.phone || undefined } : undefined,
    holds_up: (t.plan?.blocking || []).slice(0, 2).map((b) => `${b.title}${b.owner ? ` (${b.owner})` : ''}`),
    next: t.plan?.actions?.[0]?.text || t.plan?.actions?.[0] || undefined,
  });
  const overdue = (plan.items || []).filter((t) => t.plan?.urgency === 'overdue');
  const first = plan.first ? byId.get(plan.first.id) : null;
  const tomorrow = addDays(today, 1);
  show(ctx, 'plan', opts.onlyFirst ? 'Do this first' : 'Your tasks, in the order to do them', shown.map((t, i) => card(t, {
    ref: i + 1, why: i === 0 && first && first.id === t.id ? (t.plan?.why || []).slice(0, 2) : undefined, blocked: t.dep_state === 'blocked' || undefined,
  })), { first_id: first ? first.id : null, first_why: first ? (first.plan?.why || []).slice(0, 3) : [], open_count: (plan.items || []).length, overdue_count: overdue.length });
  walk(ctx, 'plan', ordered.map((t, i) => walkFacts(t, { first: (first && first.id === t.id) || (i === 0 && !first) || undefined })), today);
  const goesOnTomorrow = (plan.items || []).filter((t) => (t.carry || []).some((c) => ymd(c.to_day) === tomorrow)
    || (t.status === 'in_progress' && ymd(t.due_date) && ymd(t.due_date) <= today));
  return {
    today,
    open_tasks: (plan.items || []).length,
    first: first ? { ...line(first), kind: plan.first.kind, unblock_by: plan.first.action || undefined } : null,
    in_order: ordered.map(line),
    overdue: overdue.slice(0, 6).map(line),
    overdue_count: overdue.length,
    due_today: pick(plan.sections?.today).map(line),
    carried_from_yesterday: pick(plan.sections?.yesterday).map(line),
    blocked: pick(plan.sections?.blocked, 5).map((t) => ({ ...line(t), blocked_by: (t.blockers || []).map((b) => b.note || b.blocked_by_user_name || b.blocked_by_todo_title).filter(Boolean).slice(0, 2), waits_for: (t.depends_on || []).filter((d) => !d.is_done).map((d) => d.title).slice(0, 2) })),
    vendor_follow_ups: pick(plan.sections?.follow_ups, 5).map(line),
    waiting_for_review: (plan.awaiting_approval || []).slice(0, 5).map((t) => slim(t)),
    goes_on_tomorrow: goesOnTomorrow.slice(0, 5).map((t) => slim(t)),
    upcoming_this_week: pick(plan.sections?.upcoming, 5).map((t) => slim(t)),
    note: 'ref numbers follow the in_order list: "the first task" = ref 1.',
    screen: opts.onlyFirst && ordered.length ? 'Only the task to do first is on the screen and the app reads it aloud itself. Say nothing about it (reply with only the language tag), unless the person asked why: then give the main reason in one short sentence.' : ordered.length ? 'The app reads each task of in_order aloud itself. Say nothing about them: reply with only the language tag, unless the person also asked something else, which you answer in one short sentence.' : undefined,
  };
}

const TOP = 3;

/**
 * The person's own top three across TaskHub, when no place is named: `plan.top` from services/plan.js (the same three
 * rows My to-dos puts first: importance, urgency, deadlines, dependencies, work that holds up other work and
 * yesterday's carried work count; a manager's order wins), else My Work's ranked work.
 */
async function overallTop(ctx) {
  const plan = await apiData(ctx, 'GET', '/me/plan');
  const today = plan.today || todayInAppZone();
  const items = plan.items || [];
  const byId = new Map(items.map((t) => [t.id, t]));
  const top = Array.isArray(plan.top)
    ? plan.top.map((x) => byId.get(x.id)).filter(Boolean).slice(0, TOP)
    : items.filter((t) => t.plan && t.plan.rank && !t.plan.coordinating).sort((a, b) => a.plan.rank - b.plan.rank).slice(0, TOP);
  const mine = items.filter((t) => !t.plan?.coordinating);
  // Department tasks are kept off My Work, so the ones assigned to the person are added here: "my priority tasks"
  // means across every department they can see.
  const dept = await myDepartmentTasks(ctx, byId);
  return {
    today, top: work.mergeByPriority(top, dept.top, TOP), open: mine.length + dept.open, overdue: mine.filter((t) => t.plan?.urgency === 'overdue').length,
    unblock: plan.first && plan.first.kind === 'unblock' ? plan.first : null,
  };
}

/** The department (Road to opening) tasks assigned to the person: those that can start now, in the order of work. */
async function myDepartmentTasks(ctx, known) {
  const none = { top: [], open: 0 };
  try {
    const board = await roadBoard(ctx);
    const open = (board?.activities || []).filter((a) => a.todo_id && a.assignee_id === ctx.actor.id && a.status !== 'done' && !a.switched_off && !known.has(a.todo_id));
    const ready = open.filter((a) => a.can_work).sort(work.byUrgency).slice(0, TOP);
    if (!ready.length) return { top: [], open: open.length };
    const rows = (await apiData(ctx, 'GET', `/voice/internal/task-rows?ids=${ready.map((a) => a.todo_id).join(',')}`)).tasks || [];
    const byId = new Map(rows.map((t) => [t.id, t]));
    return { top: ready.map((a) => byId.get(a.todo_id)).filter(Boolean), open: open.length };
  } catch (_) {
    return none;
  }
}

const PLACES = new Set(scopes.KIND_ORDER);
const SECTION_LABELS = { my_todos: 'My to-dos', assigned: 'Assigned to you', vendor_followups: 'Vendor follow-ups' };
const ids = (list) => list.map((t) => t.id).join(',');
// Work that can be done now when the department plan cannot be asked: open, not in review, nothing holding it up.
const canStart = (t) => !t.is_done && t.status !== 'in_review' && t.status !== 'blocked' && t.status !== 'on_hold'
  && t.dep_state !== 'blocked' && !(t.blockers || []).some((b) => !b.resolved_at);
const dueKey = (t) => ymd(t.due_date) || ymd(t.deadline_date) || '9999-12-31';

/**
 * The top three inside one place (a company, department, goal, board or work category) or one part of the person's
 * work (my to-dos, assigned to me, vendor follow-ups), by the app's own priority logic: the department plan
 * (GET /departments/plan: My Work's prioritiser over every task and step there the person may see; only work that can
 * start now is ranked, so blocked, scheduled and in-review work never takes a place) and My Work's plan for the
 * person's own parts. A task is shown once, however many modules list it.
 */
async function scopedTop(ctx, scope) {
  const today = todayInAppZone();
  if (PLACES.has(scope.kind)) {
    const { roots = [] } = await apiData(ctx, 'GET', `/voice/internal/scope-roots?kind=${scope.kind}&ids=${(scope.ids || []).join(',')}`);
    if (!roots.length) return { today, top: [], open: 0, overdue: 0, unblock: null };
    let plan = null;
    try { plan = await apiData(ctx, 'GET', `/departments/plan?ids=${roots.join(',')}`); } catch (_) { plan = null; }
    if (plan && plan.items) {
      const items = Object.values(plan.items);
      const ranked = items.filter((i) => i.rank).sort((a, b) => a.rank - b.rank).slice(0, TOP);
      const open = items.filter((i) => !['completed', 'has_steps', 'awaiting_approval'].includes(i.indicator?.key));
      const rows = ranked.length ? (await apiData(ctx, 'GET', `/voice/internal/task-rows?ids=${ids(ranked)}`)).tasks || [] : [];
      const byId = new Map(rows.map((t) => [t.id, t]));
      const top = ranked.map((i) => byId.get(i.id) && {
        ...byId.get(i.id), plan: { rank: i.rank, why: i.why || [], blocking: i.blocking || [], actions: i.actions || [], contact: i.contact || null, urgency: i.urgency },
      }).filter(Boolean);
      return { today: plan.today || today, top, open: open.length, overdue: open.filter((i) => i.urgency === 'overdue').length, unblock: plan.first && plan.first.kind === 'unblock' ? plan.first : null };
    }
    // Without the department plan: the place's own tasks that can start now, by priority and then date.
    const rows = (await apiData(ctx, 'GET', `/voice/internal/task-rows?ids=${roots.join(',')}`)).tasks || [];
    const open = rows.filter((t) => !t.is_done);
    const top = open.filter(canStart).sort((a, b) => (a.priority || 5) - (b.priority || 5) || dueKey(a).localeCompare(dueKey(b))).slice(0, TOP);
    return { today, top, open: open.length, overdue: open.filter((t) => dueKey(t) < today).length, unblock: null };
  }
  if (scope.kind === 'vendor_followups') {
    const data = await apiData(ctx, 'GET', '/vendors/centre?scope=mine');
    const byId = new Map((data.items || []).map((t) => [t.id, t]));
    const list = (data.order || [...byId.keys()]).map((i) => byId.get(i)).filter((t) => t && t.followup && t.followup.category !== 'settled');
    return { today, top: list.slice(0, TOP), open: list.length, overdue: 0, unblock: null, followups: list.slice(0, TOP) };
  }
  // My to-dos (personal) or work someone else gave the person, in My Work's order.
  const plan = await apiData(ctx, 'GET', '/me/plan');
  const fits = scope.kind === 'my_todos'
    ? (t) => !t.business_id
    : (t) => t.assigned_by_id && Number(t.assigned_by_id) !== Number(ctx.actor.id);
  const mine = (plan.items || []).filter((t) => !t.plan?.coordinating && fits(t));
  const top = mine.filter((t) => t.plan && t.plan.rank).sort((a, b) => a.plan.rank - b.plan.rank).slice(0, TOP);
  return { today: plan.today || today, top, open: mine.length, overdue: mine.filter((t) => t.plan?.urgency === 'overdue').length, unblock: null };
}

// The names a question can be about, per person, for two minutes (they change rarely; tasks are never cached).
const placeCache = new Map();
async function placesOf(ctx) {
  const hit = placeCache.get(ctx.actor.id);
  if (hit && Date.now() - hit.at < 2 * 60000) return hit.places;
  const places = await apiData(ctx, 'GET', '/voice/internal/places');
  placeCache.set(ctx.actor.id, { at: Date.now(), places });
  if (placeCache.size > 500) placeCache.delete(placeCache.keys().next().value);
  return places;
}
const forgetPlaces = () => placeCache.clear();

/** A place named in these words (none when the names cannot be loaded): { kind, ids, label } or a section. */
async function placeIn(ctx, words) {
  if (!words) return null;
  let places;
  try { places = await placesOf(ctx); } catch (_) { return null; }
  const found = scopes.matchPlace(places, words) || (/[\u0900-\u097f]/.test(words) ? scopes.matchPlace(places, romanize(words)) : null);
  if (found && found.kind === 'board' && (places.boards || []).some((b) => found.ids.includes(b.id) && b.kind === 'my_todos')) {
    return { kind: 'my_todos', label: SECTION_LABELS.my_todos };
  }
  return found;
}

/**
 * Which part of TaskHub this question is about, kept in the conversation (`focus.scope`) so a follow-up ("what should
 * we do next?") stays there. A place or section named now wins; "my tasks" / "overall" goes back to all of the
 * person's work; a question that names nothing keeps the place talked about in the last half hour.
 * @returns { scope, unknown? } unknown = a place the AI named that does not exist (nothing is changed then)
 */
async function decideScope(ctx, args = {}) {
  const f = ctx.focus || (ctx.focus = {});
  const set = (scope) => {
    if (scope) f.scope = { kind: scope.kind, ids: scope.ids || undefined, label: scope.label, at: new Date().toISOString() };
    else delete f.scope;
    return { scope: f.scope || null };
  };
  if (args.section === 'everything') return set(null);
  if (args.section && SECTION_LABELS[args.section]) return set({ kind: args.section, label: SECTION_LABELS[args.section] });
  const area = s(args.area, 120);
  if (area) {
    const found = (await placeIn(ctx, area)) || (await placeIn(ctx, ctx.heard));
    // "What is my next work?" right after a place: the AI tends to repeat the place; the person asked for their own work.
    const keyOf = (p) => (p ? `${p.kind}:${p.ids}` : '');
    if (found && ctx.leftPlace === keyOf(found)) return { scope: null };
    if (found && f.scope && keyOf(found) === keyOf(f.scope) && scopes.meansOwnWork(ctx.heard) && !(await placeIn(ctx, ctx.heard))) {
      ctx.leftPlace = keyOf(found);
      return set(null);
    }
    if (found) return set(found);
    return { scope: f.scope || null, unknown: area };
  }
  // Decided once per sentence from the words themselves (the first lookup of the turn), then kept.
  if (ctx.scopeHeard) return { scope: f.scope || null };
  ctx.scopeHeard = true;
  const heard = ctx.heard || '';
  const found = await placeIn(ctx, heard);
  if (found) return set(found);
  const section = scopes.sectionOf(heard) || (ctx.listKind === 'assigned_to_me' ? 'assigned' : null);
  if (section) return set({ kind: section, label: SECTION_LABELS[section] });
  if (!heard) return { scope: f.scope || null };
  if (scopes.meansOwnWork(heard) || !scopes.fresh(f.scope)) {
    if (f.scope) ctx.leftPlace = `${f.scope.kind}:${f.scope.ids}`;
    return set(null);
  }
  f.scope.at = new Date().toISOString();
  return { scope: f.scope };
}

/**
 * The work to do now: the top three, in the person's whole work or in the place the conversation is about
 * (`focus.scope`, see decideScope). Blocked, scheduled, stopped-for-today, vendor-waiting and in-review work is never
 * in it; it stays in the queue. With fewer than 3 such tasks, only those show.
 * Shown as the live list on the voice screen (`active`), worked out again after every change made by voice and
 * through GET /voice/active when anything changes elsewhere (in the same place). `walk: false` shows it without
 * reading it aloud.
 */
async function activeWork(ctx, { walk: readAloud = true } = {}) {
  if (ctx.focus) delete ctx.focus.dept;
  const scope = ctx.focus && ctx.focus.scope ? ctx.focus.scope : null;
  const got = scope ? await scopedTop(ctx, scope) : await overallTop(ctx);
  const { today, top } = got;
  remember(ctx, top);
  const shown = await withInfo(ctx, top);
  const extra = {
    active: true, first_id: top[0] ? top[0].id : null, first_why: [],
    open_count: got.open, overdue_count: got.overdue, more: Math.max(0, got.open - top.length),
    ...(scope ? { scope: scope.label } : {}),
  };
  const title = scope ? `Top 3 tasks · ${scope.label}` : 'Top 3 tasks';
  const cards = shown.map((t, i) => card(t, { ref: i + 1 }));
  // Set directly: an empty list (the last task just finished) must clear the cards, not keep the old ones.
  ctx.show = { kind: 'plan', title, items: cards, ...extra };
  if (ctx.focus) ctx.focus.active = true;
  ctx.walk = null;
  if (readAloud) walk(ctx, 'plan', shown.map((t) => walkFacts(t)), today);
  const first = got.unblock;
  const where = scope ? ` in ${scope.label}` : '';
  return {
    count: top.length,
    place: scope ? scope.label : undefined,
    tasks: top.map((t, i) => ({ ...slim(t, i + 1), part_of: t.parent_title || undefined })),
    waiting_in_queue: extra.more,
    follow_ups: got.followups ? got.followups.map((t) => ({
      task: t.title, vendor: t.workflow?.vendor || t.workflow?.contact_name || null, phone: t.workflow?.contact_phone || null,
      urgency: t.followup?.category || null, next_action: t.followup?.next_action || null,
    })) : undefined,
    nothing_can_start: !top.length && first ? { what_to_do: first.action?.text || first.action || null } : undefined,
    screen: top.length
      ? 'These tasks are on the screen and the app reads each of them aloud itself. Say nothing about them: reply with only the language tag. If the person also asked something else in the same sentence, answer only that, in one short sentence.'
      : first ? `No task can be started now${where}. Say in one short sentence what to do to unblock the work (nothing_can_start).`
      : got.open ? `Nothing${where} can be started now (the rest waits for other work or a review). Say so in a few words.`
      : `Nothing is left to do${where}. Say so in a few words.`,
  };
}

// ---- department, floor and trade work (the Road to opening) ------------------------------------------------------

const FRESH_MINUTES = 30;
const plainDate = (d) => d || undefined;

/** The Road to opening as this person may see it, or null when there is none for them. */
async function roadBoard(ctx) {
  if (ctx.road !== undefined) return ctx.road;
  ctx.road = null;
  try {
    const { id } = await apiData(ctx, 'GET', '/programmes/current');
    if (id) ctx.road = await apiData(ctx, 'GET', `/programmes/${id}/board`);
  } catch (_) { ctx.road = null; }
  return ctx.road;
}

const departmentsOf = (board) => [...new Map(board.activities.filter((a) => a.department_id).map((a) => [a.department_id, { id: a.department_id, name: a.department }])).values()];

/**
 * What these words ask about department work: the parsed question, the last one again for a follow-up that names
 * nothing ("what next?"), or null when the question belongs to the rest of the assistant.
 */
async function departmentQuestion(ctx, words) {
  if (!words) return null;
  const last = ctx.focus?.dept && scopes.fresh(ctx.focus.dept) ? ctx.focus.dept : null;
  // Cheap check first, so an ordinary sentence does not load the whole programme.
  if (!work.parseQuestion(words, { departments: DEPARTMENT_NAMES }) && !(last && asksAboutPlace(words) && !scopes.meansOwnWork(words))) return null;
  const board = await roadBoard(ctx);
  if (!board) return null;
  let places = {};
  try { places = await placesOf(ctx); } catch (_) { /* no other names to check */ }
  const others = (places.businesses || []).filter((b) => b.id !== board.business_id).map((b) => b.name);
  const q = work.parseQuestion(words, { departments: departmentsOf(board), others });
  const names = q && (q.departmentIds.length || q.floor || q.trade || q.task);
  if (names) return q;
  // "Hospital" or "all departments" said out loud: everything again, not the department talked about before.
  if (q && /hospital|హాస్పిటల్|all departments|every department|road to opening/i.test(words)) return q;
  if (last && asksAboutPlace(words) && !scopes.meansOwnWork(words)) return { departmentIds: last.departmentIds, floor: last.floor, trade: last.trade, task: null };
  // "What should we do next?" with nothing named: everything, unless another place is the subject just now.
  return q && !(ctx.focus?.scope && scopes.fresh(ctx.focus.scope)) ? q : null;
}

/**
 * Department, floor or trade work from the Road to opening: the three to do now (never blocked work), what is blocked
 * and what must be finished first, who is responsible, and whether it touches the opening date. Shown as cards and
 * worked out again whenever a task changes, so the next eligible task comes in by itself.
 */
async function departmentWork(ctx, q) {
  const board = await roadBoard(ctx);
  if (!board) return { problem: 'No Road to opening plan is set up that this person can see.' };
  const departments = departmentsOf(board);
  const floorName = q.floor ? (board.floors.find((f) => f.code === q.floor)?.name || q.floor) : null;
  const names = departments.filter((d) => q.departmentIds?.includes(d.id)).map((d) => d.name);
  const label = [...names, q.trade ? work.tradeLabel(q.trade) : null, floorName].filter(Boolean).join(' · ') || 'All departments';
  const sum = work.summarize(board.activities, q);
  const nameOf = (id) => sum.byId.get(id)?.name;
  const { summary } = board;
  const openingEffect = (a) => (!a.feeds_opening || a.total_float == null ? undefined
    : a.total_float < 0 ? `late for the opening by ${-a.total_float} working days`
    : a.total_float <= 10 ? `only ${a.total_float} working days spare before it delays the opening` : undefined);
  const line = (a) => ({
    task: a.name, code: a.code || undefined, floor: a.floor || undefined, department: a.department,
    responsible: a.responsible?.name || 'nobody is assigned', status: a.status === 'done' ? 'finished' : a.status === 'in_progress' ? 'in progress' : a.can_work ? 'ready to start' : 'blocked',
    complete_first: a.waiting_on?.length ? a.waiting_on.map(nameOf).filter(Boolean).slice(0, 3) : undefined,
    expected_start: a.status === 'in_progress' ? undefined : plainDate(a.early_start), expected_finish: plainDate(a.early_finish),
    effect_on_opening: openingEffect(a),
  });
  const card = (a, i) => ({
    id: a.todo_id || null, ref: i == null ? undefined : i + 1, title: a.code ? `${a.code} ${a.name}` : a.name,
    status: a.status === 'done' ? 'done' : a.status === 'in_progress' ? 'in_progress' : a.can_work ? 'todo' : 'blocked',
    priority: a.priority || null, priority_name: PRIORITY_NAMES[a.priority] || null, high: !!a.priority && a.priority <= 2,
    department: a.department, category: board.floors.find((f) => f.code === a.floor)?.name, assignee: a.responsible?.name || null,
    due: a.early_finish || null, overdue: a.state === 'risk', starts: a.can_work ? null : a.early_start || null,
    waits_for: a.waiting_on?.length ? a.waiting_on.map(nameOf).filter(Boolean).slice(0, 3) : undefined,
    holds_up: a.holds_up || undefined, departmentId: a.department_id,
  });
  const late = work.inScope(board.activities, q).filter((a) => a.status !== 'done' && a.feeds_opening && a.total_float != null && a.total_float < 0);
  const deadline = {
    opening_date: summary.target_date, forecast_opening: summary.forecast_date, spare_working_days: summary.buffer_working_days,
    tasks_here_already_late_for_it: late.length, at_risk: !!late.length || (summary.forecast_date || '') > summary.target_date,
  };

  let top = sum.top;
  let blocked = sum.blocked;
  let asked;
  if (q.task) {
    const step = work.findStep(work.inScope(board.activities, { departmentIds: q.departmentIds }), q.task);
    if (step) {
      const chain = work.chainBefore(step, sum.byId.size === board.activities.length ? sum.byId : new Map(board.activities.map((a) => [a.id, a])));
      top = chain.filter((a) => a.can_work).sort(work.byUrgency).slice(0, 3);
      blocked = [step];
      asked = {
        ...line(step), steps_still_to_finish_before_it: chain.length,
        complete_first: chain.slice(0, 6).map((a) => ({ task: a.name, responsible: a.responsible?.name || 'nobody is assigned', can_start_now: !!a.can_work, expected_finish: a.early_finish })),
        start_now_with: top.map((a) => a.name),
      };
    } else if (!q.departmentIds?.length && !q.floor && !q.trade) {
      return { problem: 'The task asked about could not be told apart from the others.', say: 'Ask in one short sentence which task they mean.' };
    }
  }

  const ids = [...new Set([...top, ...blocked].map((a) => a.department_id))];
  const only = q.departmentIds?.length === 1 ? q.departmentIds[0] : ids.length === 1 && !q.floor ? ids[0] : null;
  const items = top.map(card);
  const blockedCards = blocked.map((a) => card(a));
  delete ctx.focus.scope;
  ctx.focus.dept = { departmentIds: q.departmentIds || [], floor: q.floor || null, trade: q.trade || null, task: q.task || null, at: new Date().toISOString() };
  ctx.focus.active = true;
  remember(ctx, [...items, ...blockedCards].filter((c) => c.id));
  ctx.walk = null;
  ctx.show = {
    kind: 'department', title: asked ? asked.task : `Top 3 · ${label}`, items, blocked: blockedCards, active: true,
    open_in: { businessId: board.business_id, departmentId: only, label: only ? departments.find((d) => d.id === only)?.name : 'Road to Opening' },
    deadline, progress: { ...sum.counts },
  };
  return {
    about: label, question_task: asked, progress: sum.counts,
    top_tasks_to_do_now: asked ? undefined : sum.top.map(line),
    blocked_tasks: asked ? undefined : sum.blocked.map(line),
    deadline,
    say: asked
      ? 'Answer in two or three short, simple sentences in the person\'s language: whether it can start now, what must be completed first, who is responsible, the expected start date (an estimate), and whether it affects the opening date. Do not read the cards out.'
      : 'Answer in at most four short, simple sentences in the person\'s language: name the top tasks to do now in order with who is responsible; then what is blocked and what to complete first; then whether the opening date is affected. For a status question give done, in progress and blocked counts first. Never tell them to start a blocked task. Dates are estimates.',
  };
}

/** The live list on the voice screen, worked out again after a change: the department question, or the top three. */
async function refreshActive(ctx) {
  if (ctx.focus?.dept) return departmentWork(ctx, ctx.focus.dept);
  return activeWork(ctx, { walk: false });
}

// Lists of work still to do, where work already sent for review is shown apart.
const REVIEW_APART = new Set(['open', 'assigned_to_me', 'today', 'overdue', 'high_priority', 'this_week', 'tomorrow']);

async function findTasks(ctx, a) {
  let person = null;
  if (a.person) person = await resolvePerson(ctx, a.person);
  const q = new URLSearchParams();
  if (a.words) q.set('words', s(a.words, 120));
  q.set('which', a.which || 'open');
  const place = a.place && PLACES.has(a.place.kind) ? a.place : null;
  if (place) { q.set('kind', place.kind); q.set('ids', (place.ids || []).join(',')); }
  if (person) q.set('person', String(person.id));
  const data = await apiData(ctx, 'GET', `/voice/internal/tasks?${q}`);
  // Priority order, and work that still waits for other work after the work that can be done now.
  const which = a.which || 'open';
  // Work already sent for review is not work to do: for a "what is pending" list it is shown apart, after the rest.
  const all = data.tasks || [];
  const apart = REVIEW_APART.has(which) ? all.filter((t) => t.status === 'in_review') : [];
  const list = all.filter((t) => !apart.includes(t)).sort((x, y) => Number(!!x.waits_for?.length) - Number(!!y.waits_for?.length));
  remember(ctx, list);
  const shown = await withInfo(ctx, list);
  // A place's tasks are shown under their work categories (the order inside each stays).
  if (place) shown.sort((x, y) => String(x.category || '~').localeCompare(String(y.category || '~')));
  const titles = { done_yesterday: 'Completed yesterday', open: 'Pending tasks', assigned_to_me: 'Assigned to you', high_priority: 'High-priority tasks', overdue: 'Overdue tasks', today: 'Due today', tomorrow: 'Due tomorrow', this_week: 'Due this week', blocked: 'Stuck tasks', in_review: 'Waiting for review', done_recently: 'Finished lately', done: 'Completed tasks', all: 'All tasks', given_by_me: 'Tasks you assigned' };
  show(ctx, 'tasks', `${titles[which] || 'Tasks'}${person && person.id !== ctx.actor.id ? ` · ${person.name}` : ''}${place ? ` · ${place.label}` : ''}`, shown.map((t, i) => card(t, { ref: i + 1 })),
    // `list` / `list_person` let the app write the heading in the screen's language (the title is the English one).
    { list: place || which === 'done' || which === 'all' ? undefined : which, grouped: !!place || undefined, total: shown.length, list_person: person && person.id !== ctx.actor.id ? person.name : undefined, ...(apart.length ? { in_review: apart.map((t) => card(t)) } : {}) });
  walk(ctx, 'tasks', shown.map((t) => walkFacts(t)));
  // Spoken over by the walk-through: the AI gives only an overview (see the prompt), never the list itself.
  const reviewNote = apart.length ? ` The screen shows ${apart.length === 1 ? `"${apart[0].title}"` : `${apart.length} tasks`} apart, already sent for review.` : '';
  return {
    count: list.length,
    // The AI hears the first few; the screen has them all.
    tasks: shown.slice(0, 15).map((t, i) => ({
      category: t.category || undefined,
      ...slim(t, i + 1), given_by: t.given_by || undefined, waits_for: t.waits_for?.length ? t.waits_for : undefined,
      later_work_waiting_on_this: t.info_after?.length ? t.info_after : undefined,
    })),
    waiting_for_review: apart.length ? apart.map((t) => ({ title: t.title, given_by: t.given_by || undefined })) : undefined,
    person: person ? person.name : undefined,
    screen: list.length
      ? `The app reads each of these tasks aloud itself, top card first ("${list[0].title}"). Say nothing about them: reply with only the language tag.${reviewNote} If the person also asked something else in the same sentence, answer only that, in one short sentence, from tool results only.`
      : apart.length ? `Nothing is left to do.${reviewNote} Say that in one short sentence.` : undefined,
  };
}

async function taskDetails(ctx, a) {
  const t = await resolveTask(ctx, a);
  ctx.focus.last = { id: t.id, title: t.title };
  seen(ctx, [t.id]);
  const steps = (t.subtasks || []).map((c) => ({ title: c.title, done: !!c.is_done }));
  const w = t.workflow || {};
  const review = t.last_review || null;
  const carry = (t.carry || [])[0] || null;
  // What comes after it: unfinished tasks that can start only once this one is done.
  const [info] = await withInfo(ctx, [t]);
  const after = info.info_after || [];
  show(ctx, 'task', 'Task', [card(info, { notes: s(t.notes, 600) || null, steps, feedback: review && review.decision_note ? review.decision_note : null })]);
  return {
    ...slim(t),
    what_it_asks: s(t.notes, 1500) || null,
    steps,
    given_by: t.assigned_by_name || t.created_by_name || null,
    accountable: t.assignee_name || null,
    blockers: (t.blockers || []).filter((b) => !b.resolved_at).map((b) => ({ kind: b.kind, note: b.note, waiting_for: b.blocked_by_user_name || b.blocked_by_name || b.blocked_by_todo_title || null })),
    waits_for_tasks: (t.depends_on || []).map((d) => ({ title: d.title, done: !!d.is_done, owner: d.assignee_name || null })),
    later_work_waiting_on_this: after,
    vendor: w.vendor || w.contact_name ? { name: w.vendor || w.contact_name, contact: w.contact_name || null, phone: w.contact_phone || null, status: w.contact_status || null, next_follow_up: w.follow_up || null, next_action: w.next_action || null } : null,
    review: review ? { status: review.status, reviewer: review.reviewer_name || null, feedback: review.decision_note || null } : null,
    stopped_last_time: carry ? { day: ymd(carry.day), where: carry.note || null, next_step: carry.next_step || null } : null,
    you_may: Object.entries(perms(t)).filter(([, v]) => v === true).map(([k]) => k.replace(/^can_/, '')),
  };
}

async function notifications(ctx, a) {
  const data = await apiData(ctx, 'GET', '/notifications?limit=15');
  const list = (data.notifications || []).filter((n) => !a.only_unread || !n.is_read).slice(0, 8);
  return {
    unread: data.unread_count || 0,
    latest: list.map((n) => ({ title: n.title, text: s(n.message || n.body, 200), when: n.created_at, read: !!n.is_read, task_id: n.data?.todoId || undefined })),
  };
}

async function reviews(ctx) {
  const data = await apiData(ctx, 'GET', '/reviews');
  const r = (x) => ({ task_id: x.todo_id, task: x.task_title || x.title, reviewer: x.reviewer_name, sent_by: x.submitter_name, feedback: x.decision_note || null, sent: ymd(x.submitted_at) });
  const sentBack = [...(data.changes_requested || []), ...(data.rejected || [])].filter((x) => x.submitted_by === ctx.actor.id);
  const list = [...sentBack, ...(data.submitted || []), ...(data.pending || [])];
  remember(ctx, list.map((x) => ({ id: x.todo_id, title: x.task_title || x.title })));
  const rc = (x, state) => ({ id: x.todo_id, title: x.task_title || x.title, status: state, assignee: x.submitter_name || null, given_by: x.reviewer_name || null, feedback: x.decision_note || null, rework: state === 'sent_back' });
  show(ctx, 'reviews', 'Reviews', [
    ...sentBack.map((x) => rc(x, 'sent_back')),
    ...(data.submitted || []).map((x) => rc(x, 'in_review')),
    ...(data.pending || []).map((x) => rc(x, 'to_review')),
  ]);
  return {
    sent_back_for_changes: sentBack.map(r),
    waiting_for_reviewer: (data.submitted || []).map(r),
    approved_recently: (data.approved || []).filter((x) => x.submitted_by === ctx.actor.id).slice(0, 3).map(r),
    for_you_to_review: (data.pending || []).map(r),
  };
}

async function vendorFollowups(ctx) {
  // Shown as the top three follow-ups (kept current like any top three); what to say comes from the same records.
  await topThreeFor(ctx, { section: 'vendor_followups' });
  const data = await apiData(ctx, 'GET', '/vendors/centre?scope=mine');
  const items = data.items || [];
  const byId = new Map(items.map((t) => [t.id, t]));
  const ordered = (data.order || items.map((t) => t.id)).map((i) => byId.get(i)).filter(Boolean).filter((t) => t.followup && t.followup.category !== 'settled');
  remember(ctx, ordered);
  return {
    count: ordered.length,
    next: data.next || null,
    follow_ups: ordered.map((t, i) => ({
      ref: i + 1, id: t.id, task: t.title, vendor: t.workflow?.vendor || t.workflow?.contact_name || null, phone: t.workflow?.contact_phone || null,
      urgency: t.followup.category, why: t.followup.why || null, next_action: t.followup.next_action || null,
    })),
  };
}

async function departmentGoals(ctx) {
  const data = await apiData(ctx, 'GET', '/goal-boards');
  const goals = (data.goals || []).filter((g) => g.status === 'active' || g.status === 'achieved');
  const dept = new Map();
  for (const b of data.businesses || []) for (const d of b.departments || []) dept.set(d.id, `${d.name}, ${b.name}`);
  return {
    goals: goals.map((g) => ({
      title: g.title, department: g.department_id ? dept.get(g.department_id) || null : 'Company', progress_percent: g.progress ?? null,
      done: g.completed ?? null, total: g.total ?? null, pace: g.pace || null, ends: ymd(g.ends_on),
    })),
  };
}

async function findPerson(ctx, a) {
  try {
    const p = await resolvePerson(ctx, a.name);
    return { name: p.name, title: p.title || null, company: p.company || null };
  } catch (err) {
    if (err.choices) return { several: err.choices };
    throw err;
  }
}

/** The top three in the place this question is about (or the person's whole work), looked up once per sentence. */
async function topThreeFor(ctx, args = {}) {
  const decided = await decideScope(ctx, args);
  // A place that does not exist: asked about, and the AI may not fall back to the old place in the same answer.
  if (decided.unknown || (ctx.unknownPlace && !args.area && !args.section)) {
    if (ctx.unknownPlace) return ctx.unknownPlace;
    let names = [];
    try {
      const p = await placesOf(ctx);
      names = [...new Set([...(p.departments || []), ...(p.businesses || []), ...(p.goals || [])].map((x) => x.name).filter(Boolean))].slice(0, 15);
    } catch (_) { /* no names to offer */ }
    // What the start of this turn put up for the place talked about before is not the answer: nothing is shown or read.
    if (ctx.show && ctx.show.kind === 'plan') { ctx.show = null; ctx.walk = null; }
    ctx.unknownPlace = { problem: `No department, company, board, goal or work category called "${decided.unknown}" was found.`, some_places: names, say: 'Say so in one short sentence and ask which one they mean. Nothing was shown; do not look anything else up.' };
    return ctx.unknownPlace;
  }
  const key = ctx.focus.scope ? `${ctx.focus.scope.kind}:${(ctx.focus.scope.ids || []).join(',')}` : 'all';
  if (ctx.topThree && ctx.topThree.key === key) return ctx.topThree.out;
  const out = await activeWork(ctx);
  ctx.topThree = { key, out };
  return out;
}

async function runRead(ctx, name, args) {
  if (DOCUMENT_NAMES.has(name)) return runDocumentTool(ctx.actor, name, args, ctx.sources);
  if (PROGRAMME_NAMES.has(name)) return runProgrammeTool(ctx.actor, name, args);
  const listTool = name === 'my_day' || name === 'find_tasks';
  // Department, floor and trade work is answered from the Road to opening, whichever list tool the AI chose.
  if (name === 'department_work') {
    const board = await roadBoard(ctx);
    const departments = board ? departmentsOf(board) : [];
    const heard = await departmentQuestion(ctx, ctx.heard);
    const said = {
      departmentIds: args?.department ? work.departmentsIn(departments, s(args.department, 80)).map((d) => d.id) : [],
      floor: args?.floor ? work.floorIn(`${s(args.floor, 30)} floor`) : null,
      trade: args?.trade ? work.tradeIn(s(args.trade, 40))?.key || null : null,
      task: args?.task ? s(args.task, 160) : null,
    };
    const pick = (k) => (heard && (Array.isArray(heard[k]) ? heard[k].length : heard[k]) ? heard[k] : said[k]);
    return departmentWork(ctx, { departmentIds: pick('departmentIds'), floor: pick('floor'), trade: pick('trade'), task: pick('task') });
  }
  if (listTool && !args?.person && !args?.words && !args?.section && !ctx.wantsAll && !args?.all) {
    const q = await departmentQuestion(ctx, ctx.heard);
    if (q) return departmentWork(ctx, q);
  }
  const named = listTool && !!(args?.area || args?.section) && !args?.person && !args?.words;
  // A named kind of list ("today's tasks", "pending tasks"...): only those tasks, whichever list tool the AI chose.
  // "What first?" in a place ("what should we do first in Electrical?", or right after asking about one) is that
  // place's top three, the first one marked.
  if (ctx.listKind === 'first' && listTool) {
    const { scope } = await decideScope(ctx, args || {});
    return scope ? topThreeFor(ctx, args) : myDay(ctx, { onlyFirst: true });
  }
  // "What work do I have", "my pending tasks", "what is pending in Hospital": the top three to do now (in that place),
  // unless all of them were asked for.
  const all = ctx.wantsAll || args?.all === true;
  // "What is pending in Hospital / Electrical?": every unfinished task there, by work category.
  if (ctx.listKind === 'open' && listTool && !args?.words && !args?.person) {
    const { scope } = await decideScope(ctx, args || {});
    if (scope && PLACES.has(scope.kind)) return findTasks(ctx, { which: 'open', place: scope });
  }
  if (name === 'find_tasks' && args?.area && !args?.words) {
    const { scope } = await decideScope(ctx, args);
    if (scope && PLACES.has(scope.kind) && ctx.listKind !== 'first') return findTasks(ctx, { ...args, which: ctx.listKind || args.which || 'open', place: scope });
  }
  const general = name === 'my_day' && (!ctx.listKind || ctx.listKind === 'open');
  const pending = listTool && ctx.listKind === 'open' && !args?.words && !args?.person;
  const pendingAsked = name === 'find_tasks' && !ctx.listKind && (args?.which || 'open') === 'open' && !args?.words && !args?.person;
  const assigned = listTool && ctx.listKind === 'assigned_to_me' && !args?.words && !args?.person;
  if (!all && (general || pending || pendingAsked || assigned || named)) return topThreeFor(ctx, args || {});
  if (all && (general || (name === 'my_day' && ctx.listKind === 'open'))) return name === 'my_day' && !ctx.listKind ? myDay(ctx) : findTasks(ctx, { ...(args || {}), which: 'open' });
  if (ctx.listKind && ctx.listKind !== 'first' && (name === 'my_day' || (name === 'find_tasks' && !args?.words && !args?.person))) {
    return findTasks(ctx, { ...(args || {}), which: ctx.listKind });
  }
  switch (name) {
    case 'my_day': return myDay(ctx);
    case 'find_tasks': return findTasks(ctx, args);
    case 'task_details': return taskDetails(ctx, args);
    case 'notifications': return notifications(ctx, args);
    case 'reviews': return reviews(ctx);
    case 'vendor_followups': return vendorFollowups(ctx);
    case 'department_goals': return departmentGoals(ctx);
    case 'find_person': return findPerson(ctx, args);
    case 'set_language': return ctx.setLanguage(args.lang);
    default: return { error: 'Unknown tool' };
  }
}

// ---- changes: prepare (check, describe) and perform (only after a yes) -----------------------------------------

const refuse = (message) => { throw new VoiceError(message, { code: 'not_allowed' }); };
const openOnly = (t) => { if (t.is_done) throw new VoiceError(`${label(t)} is already finished.`, { code: 'already_done' }); };

/**
 * Checks a change and returns { summary, todo_id, args } where args are resolved (ids, not names) and complete
 * enough for perform(). Throws a VoiceError the AI can read out (or ask about) when it cannot be done.
 */
async function prepare(ctx, name, a) {
  switch (name) {
    case 'create_task': {
      const title = s(a.title, 300);
      if (!title) throw new VoiceError('What is the task? Ask for it.', { code: 'missing' });
      if (!isDate(a.due_date) && !a.no_date) {
        throw new VoiceError('The due date is missing. Ask when it is due (and how urgent, if not said). If they say there is no date, call again with no_date true.', { code: 'missing' });
      }
      const person = a.person ? await resolvePerson(ctx, a.person) : null;
      const forOther = person && person.id !== ctx.actor.id;
      if (!a.even_if_similar) {
        // The same task asked for twice (said again, or already made earlier) is not made again without a clear yes.
        const words = normTitle(title).split(' ').filter((w) => w.length > 2).slice(0, 6);
        if (words.length) {
          const found = (await apiData(ctx, 'GET', `/voice/internal/tasks?which=similar_open&words=${encodeURIComponent(words.join(' '))}`)).tasks || [];
          const target = forOther ? person.id : ctx.actor.id;
          const same = found.filter((t) => sameWork(t.title, title) && (t.assignee_id === target || (!t.assignee_id && t.created_by === ctx.actor.id)));
          if (same.length) {
            show(ctx, 'tasks', 'Already in TaskHub', same.slice(0, 3).map((t) => card(t)), { list: 'same' });
            remember(ctx, same.slice(0, 3));
            throw new VoiceError(`An open task like this already exists: ${same.slice(0, 3).map((t) => `"${t.title}"${t.assignee_name ? ` with ${t.assignee_name}` : ''}${ymd(t.due_date) ? `, due ${ymd(t.due_date)}` : ''}`).join('; ')}. Ask whether this is the same work (then nothing new is made) or new work; only if new, call create_task again with even_if_similar true.`, { code: 'duplicate' });
          }
        }
      }
      let company = null;
      if (a.company) {
        const found = (await apiData(ctx, 'GET', '/voice/internal/companies')).companies || [];
        const want = s(a.company, 80).toLowerCase();
        const hits = found.filter((b) => b.name.toLowerCase().includes(want) || want.includes(b.name.toLowerCase()));
        if (!hits.length) throw new VoiceError(`The person is not part of a company called "${a.company}". Their companies: ${found.map((b) => b.name).join(', ') || 'none'}.`, { code: 'no_company' });
        if (hits.length > 1) throw new VoiceError('Several companies match. Ask which one.', { code: 'several', choices: hits.map((b) => ({ name: b.name })) });
        company = hits[0];
      }
      const out = {
        title, notes: s(a.details, 2000) || undefined, person_id: forOther ? person.id : undefined,
        business_id: company ? company.id : undefined, company: company ? company.name : undefined,
        due_date: isDate(a.due_date) ? a.due_date : undefined, due_time: isDate(a.due_date) && isTime(a.due_time) ? a.due_time : undefined,
        priority: priorityOf(a.priority),
        remind_date: isDate(a.reminder_date) && isTime(a.reminder_time) ? a.reminder_date : undefined,
        remind_time: isDate(a.reminder_date) && isTime(a.reminder_time) ? a.reminder_time : undefined,
      };
      return {
        args: out,
        summary: `Create a new ${company ? `${company.name} ` : ''}task "${title}"${forOther ? ` for ${person.name}` : ' for you'}${out.due_date ? `, due ${out.due_date}${out.due_time ? ` at ${out.due_time}` : ''}` : ', with no date'}${out.priority ? `, ${PRIORITY_NAMES[out.priority]} priority` : ''}${out.remind_date ? `, reminder ${out.remind_date} ${out.remind_time}` : ''}`,
      };
    }
    case 'edit_task': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (!perms(t).can_edit) refuse(`The person cannot change ${label(t)}; only whoever gave it can.`);
      const add = s(a.add_to_details, 2000);
      const out = {
        title: s(a.title, 300) || undefined,
        notes: add ? `${s(t.notes, 6000)}${t.notes ? '\n' : ''}${add}` : a.details !== undefined && a.details !== null ? s(a.details, 4000) : undefined,
        priority: priorityOf(a.priority),
      };
      if (!out.title && out.notes === undefined && !out.priority) throw new VoiceError('What should change? Ask.', { code: 'missing' });
      if (out.priority && out.priority === t.priority) throw new VoiceError(`${label(t)} is already ${PRIORITY_NAMES[t.priority]} priority.`, { code: 'noop' });
      const what = [
        out.title && `rename it to "${out.title}"`,
        add ? `add to its description: "${add}"` : out.notes !== undefined && `set its description to "${s(out.notes, 160)}"`,
        out.priority && `change priority${t.priority ? ` from ${PRIORITY_NAMES[t.priority]}` : ''} to ${PRIORITY_NAMES[out.priority]}`,
      ].filter(Boolean).join(', ');
      return { todo_id: t.id, args: { id: t.id, ...out }, summary: `In ${label(t)}: ${what}` };
    }
    case 'assign_task': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (!perms(t).can_assign) refuse(`The person cannot give ${label(t)} to someone else.`);
      const p = await resolvePerson(ctx, a.person);
      if (t.assignee_id === p.id) throw new VoiceError(`${label(t)} is already with ${p.name}.`, { code: 'noop' });
      return { todo_id: t.id, args: { id: t.id, user_id: p.id }, summary: `Give ${label(t)} to ${p.name}` };
    }
    case 'change_status': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (!perms(t).can_change_status && !(a.status === 'on_hold' && perms(t).can_hold)) refuse(`The person cannot change the status of ${label(t)}.`);
      const status = { not_started: 'todo', in_progress: 'in_progress', on_hold: 'on_hold' }[a.status];
      if (!status) throw new VoiceError('Which status: not started, working on it, or on hold?', { code: 'missing' });
      if (t.status === status) throw new VoiceError(`${label(t)} is already ${STATUS_WORDS[status]}.`, { code: 'noop' });
      return { todo_id: t.id, args: { id: t.id, status, note: s(a.note, 500) || undefined }, summary: `Set ${label(t)} to ${STATUS_WORDS[status]}` };
    }
    case 'post_progress': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      const note = s(a.note, 1000);
      if (!note) throw new VoiceError('What was done? Ask.', { code: 'missing' });
      const pct = Number.isFinite(Number(a.percent)) && a.percent !== null && a.percent !== undefined ? Math.max(0, Math.min(100, Math.round(Number(a.percent)))) : undefined;
      return { todo_id: t.id, args: { id: t.id, note, progress: pct }, summary: `Post on ${label(t)}: "${note}"${pct !== undefined ? ` (${pct}% done)` : ''}` };
    }
    case 'complete_task': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (t.status === 'in_review') throw new VoiceError(`${label(t)} is already waiting for review; the reviewer finishes it.`, { code: 'in_review' });
      if (!perms(t).can_change_status && !perms(t).can_edit) refuse(`The person cannot finish ${label(t)}.`);
      // Work that needs a review is finished by sending it to the reviewer, exactly as the app's own button does.
      if (t.needs_review) {
        const reviewer = t.reviewer_name || t.assigned_by_name || null;
        return {
          todo_id: t.id, files: filesFor(t),
          args: { id: t.id, review: true, note: s(a.note, 1000) || undefined },
          summary: `Send ${label(t)} as finished to ${reviewer ? `${reviewer} for review` : 'its reviewer'} (it is completed when they approve it)`,
        };
      }
      return { todo_id: t.id, args: { id: t.id }, summary: `Mark ${label(t)} as finished` };
    }
    case 'change_deadline': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (!isDate(a.due_date)) throw new VoiceError('Which day? Ask.', { code: 'missing' });
      const time = isTime(a.due_time) ? a.due_time : undefined;
      if (perms(t).can_edit) {
        return { todo_id: t.id, args: { id: t.id, mode: 'move', due_date: a.due_date, due_time: time }, summary: `Move ${label(t)} from ${ymd(t.due_date) || 'no date'} to ${a.due_date}${time ? ` at ${time}` : ''}` };
      }
      const giver = t.assigned_by_name || t.created_by_name || 'the person who gave it';
      return {
        todo_id: t.id,
        args: { id: t.id, mode: 'request', due_date: a.due_date, due_time: time, reason: s(a.reason, 500), to_id: t.assigned_by_id || t.created_by || null },
        summary: `Ask ${giver} to move ${label(t)} to ${a.due_date}${a.reason ? ` because ${s(a.reason, 200)}` : ''} (only they can change its date)`,
      };
    }
    case 'set_reminder': {
      if (!isDate(a.date) || !isTime(a.time)) throw new VoiceError('When should the reminder ring? Ask for the day and time.', { code: 'missing' });
      const repeat = ['daily', 'weekly', 'monthly'].includes(a.repeat) ? a.repeat : null;
      if (a.task_id || (a.task && !a.about)) {
        const t = await resolveTask(ctx, a);
        openOnly(t);
        if (!perms(t).can_edit) {
          // Not theirs to edit: a reminder of their own that points at it.
          return { todo_id: t.id, args: { mode: 'new', title: `Reminder: ${t.title}`, date: a.date, time: a.time, repeat }, summary: `Remind you about ${label(t)} on ${a.date} at ${a.time}${repeat ? `, ${repeat}` : ''}` };
        }
        return { todo_id: t.id, args: { mode: 'task', id: t.id, date: a.date, time: a.time, repeat }, summary: `Remind you about ${label(t)} on ${a.date} at ${a.time}${repeat ? `, ${repeat}` : ''}` };
      }
      const about = s(a.about, 300);
      if (!about) throw new VoiceError('What should the reminder be about? Ask.', { code: 'missing' });
      return { args: { mode: 'new', title: about, date: a.date, time: a.time, repeat }, summary: `Remind you "${about}" on ${a.date} at ${a.time}${repeat ? `, ${repeat}` : ''}` };
    }
    case 'log_vendor_contact': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      const channel = ['call', 'whatsapp', 'email', 'meeting', 'site_visit', 'other'].includes(a.channel) ? a.channel : 'call';
      const body = {
        channel, notes: s(a.notes, 2000) || undefined, response: s(a.vendor_answer, 1000) || undefined,
        status_after: a.contact_status || undefined, follow_up: isDate(a.next_follow_up) ? a.next_follow_up : undefined,
        committed_date: isDate(a.promised_date) ? a.promised_date : undefined, meeting_date: isDate(a.meeting_date) ? a.meeting_date : undefined,
      };
      if (!body.notes && !body.response && !body.status_after) throw new VoiceError('What did the vendor say? Ask.', { code: 'missing' });
      const vendor = t.workflow?.vendor || t.workflow?.contact_name || 'the vendor';
      return {
        todo_id: t.id, args: { id: t.id, ...body },
        summary: `Record a ${channel.replace('_', ' ')} with ${vendor} on ${label(t)}${body.response ? `: they said "${body.response}"` : ''}${body.follow_up ? `; next follow-up ${body.follow_up}` : ''}${body.committed_date ? `; they promised ${body.committed_date}` : ''}`,
      };
    }
    case 'send_for_review': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      if (t.status === 'in_review') throw new VoiceError(`${label(t)} is already with a reviewer.`, { code: 'noop' });
      const reviewer = a.reviewer ? await resolvePerson(ctx, a.reviewer) : null;
      return { todo_id: t.id, files: filesFor(t), args: { todo_id: t.id, reviewer_id: reviewer ? reviewer.id : undefined, note: s(a.note, 1000) || undefined }, summary: `Send ${label(t)} for review${reviewer ? ` to ${reviewer.name}` : ' to its usual reviewer'}` };
    }
    case 'report_blocker': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      const problem = s(a.problem, 1000);
      if (!problem) throw new VoiceError('What is the problem? Ask.', { code: 'missing' });
      let who = null;
      if (a.waiting_for) {
        try { who = await resolvePerson(ctx, a.waiting_for); } catch (err) { if (err.code === 'several_people') throw err; }
      }
      const body = who
        ? { kind: 'waiting_on', note: problem, blocked_by_user_id: who.id }
        : a.waiting_for ? { kind: 'waiting_on', note: problem, blocked_by_name: s(a.waiting_for, 120) } : { kind: 'issue', note: problem };
      return { todo_id: t.id, args: { id: t.id, ...body }, summary: `Mark ${label(t)} as stuck: "${problem}"${who ? `, waiting for ${who.name}` : a.waiting_for ? `, waiting for ${s(a.waiting_for, 120)}` : ''}` };
    }
    case 'ask_for_help': {
      const t = await resolveTask(ctx, a);
      const message = s(a.message, 1000);
      if (!message) throw new VoiceError('What help is needed? Ask.', { code: 'missing' });
      let p = null;
      if (a.person) p = await resolvePerson(ctx, a.person);
      else if (t.assigned_by_id && t.assigned_by_id !== ctx.actor.id) p = { id: t.assigned_by_id, name: t.assigned_by_name };
      return { todo_id: t.id, args: { id: t.id, user_id: p ? p.id : undefined, message }, summary: `Ask ${p ? p.name : 'the people on the task'} for help on ${label(t)}: "${message}"` };
    }
    case 'submit_daily_report': {
      const box = await apiData(ctx, 'GET', '/timebox/day/today');
      if (box.status === 'sent') throw new VoiceError('Today\'s report is already sent.', { code: 'noop' });
      const done = (await apiData(ctx, 'GET', '/voice/internal/tasks?which=done_today')).tasks || [];
      const notes = s(a.notes, 1500);
      const planned = (box.box?.priorities || []).length + (box.box?.blocks || []).length;
      // Every unfinished task needs its reason before the report can go (daily accountability).
      const pending = box.needs_reason || [];
      const heard = Array.isArray(a.reasons) ? a.reasons : [];
      const same = (x, y) => String(x || '').trim().toLowerCase() === String(y || '').trim().toLowerCase();
      const reasons = pending.map((item) => ({
        key: item.key,
        reason: s(heard.find((h) => same(h?.task, item.text))?.reason || item.reason, 500),
      }));
      const without = pending.filter((_, i) => reasons[i].reason.length < 3);
      if (without.length) {
        throw new VoiceError(`Ask why these were not finished, then call this again with each one in \`reasons\` (task named exactly): ${without.map((i) => i.text).join(' | ')}`, { code: 'missing' });
      }
      if (!notes && !done.length && !planned && !pending.length) throw new VoiceError('There is nothing to report yet. Ask what they worked on today, then call this again with it in `notes`.', { code: 'missing' });
      return {
        args: { notes, reasons },
        summary: `Send today's daily report: ${done.length} task${done.length === 1 ? '' : 's'} finished${done.length ? ` (${done.slice(0, 5).map((x) => x.title).join(', ')}${done.length > 5 ? ' and more' : ''})` : ''}${pending.length ? `; not finished: ${pending.map((p, i) => `${p.text} (${s(reasons[i].reason, 80)})`).join(', ')}` : ''}${notes ? `; you said: ${s(notes, 200)}` : ''}. It cannot be changed after sending`,
      };
    }
    case 'stop_for_today': {
      const t = await resolveTask(ctx, a);
      openOnly(t);
      return {
        todo_id: t.id,
        args: { id: t.id, note: s(a.where_stopped, 1000) || undefined, next_step: s(a.next_step, 500) || undefined, resume_on: isDate(a.resume_on) ? a.resume_on : undefined },
        summary: `Stop ${label(t)} for today and carry it to ${isDate(a.resume_on) ? a.resume_on : 'the next working day'}${a.where_stopped ? `; stopped at: ${s(a.where_stopped, 200)}` : ''}${a.next_step ? `; next: ${s(a.next_step, 200)}` : ''}`,
      };
    }
    default:
      throw new VoiceError('Unknown action');
  }
}

/** Makes a confirmed change through the app's API. Returns { message, todo_id }; throws when the app refused. */
async function perform(ctx, name, a) {
  switch (name) {
    case 'create_task': {
      const body = { title: a.title, notes: a.notes, due_date: a.due_date, due_time: a.due_time, priority: a.priority };
      // Company work is assigned inside the company (a member's task there may go to its managers as a proposal);
      // a personal to-do is handed over.
      if (a.business_id) Object.assign(body, { business_id: a.business_id, assign_to: a.person_id || ctx.actor.id }); // "for me" is mine, not unassigned
      else body.delegate_to = a.person_id;
      const out = await apiData(ctx, 'POST', '/todos', body);
      const id = out.todo?.id || out.id;
      if (id && a.remind_date) await apiData(ctx, 'PUT', `/todos/${id}`, { remind_date: a.remind_date, remind_time: a.remind_time });
      const t = out.todo || {};
      const proposal = t.review_state && t.review_state !== 'accepted';
      return { todo_id: id, message: `Created "${a.title}"${out.assigned_names ? ` for ${[].concat(out.assigned_names).join(', ')}` : ''}${proposal ? '; it is a proposal that a manager of the company must accept first' : ''}` };
    }
    case 'edit_task':
      await apiData(ctx, 'PUT', `/todos/${a.id}`, { title: a.title, notes: a.notes, priority: a.priority });
      return { todo_id: a.id, message: 'Changed' };
    case 'assign_task':
      await apiData(ctx, 'POST', `/todos/${a.id}/assign`, { user_id: a.user_id });
      return { todo_id: a.id, message: 'Given' };
    case 'change_status': {
      await apiData(ctx, 'POST', `/todos/${a.id}/status`, { status: a.status, note: a.note });
      return { todo_id: a.id, message: `Now ${STATUS_WORDS[a.status]}` };
    }
    case 'post_progress':
      await apiData(ctx, 'POST', `/todos/${a.id}/updates`, { note: a.note, progress: a.progress });
      return { todo_id: a.id, message: 'Update posted' };
    case 'complete_task': {
      const before = await loadTask(ctx, a.id);
      if (!before) throw new VoiceError('The task is no longer there.');
      if (before.is_done) return { todo_id: a.id, message: 'It was already finished' };
      if (a.review || before.needs_review) {
        const out = await apiData(ctx, 'POST', '/reviews', { todo_id: a.id, note: a.note, attachment_ids: a.attachment_ids });
        const who = out?.review?.reviewer_name || out?.reviewer_name || null;
        return { todo_id: a.id, message: `Sent to ${who || 'the reviewer'} for review${a.attachment_ids?.length ? ` with ${a.attachment_ids.length} file(s)` : ''}; ${who || 'they'} will be notified, and it is finished when they approve it` };
      }
      const out = await apiData(ctx, 'POST', `/todos/${a.id}/toggle`);
      const t = out.todo || out;
      if (t && t.is_done) return { todo_id: a.id, message: out.rolled_to ? `Finished; it repeats and is next due ${out.rolled_to}` : 'Finished' };
      if (t && t.status === 'in_review') return { todo_id: a.id, message: 'Sent for review: it will be finished when the reviewer approves' };
      return { todo_id: a.id, message: `Its status is now ${STATUS_WORDS[t?.status] || t?.status || 'unchanged'}` };
    }
    case 'change_deadline': {
      if (a.mode === 'move') {
        await apiData(ctx, 'PUT', `/todos/${a.id}`, { due_date: a.due_date, due_time: a.due_time });
        return { todo_id: a.id, message: `Moved to ${a.due_date}` };
      }
      const body = `Please move the date of this task to ${a.due_date}${a.due_time ? ` ${a.due_time}` : ''}.${a.reason ? ` Reason: ${a.reason}` : ''} (asked by voice)`;
      await apiData(ctx, 'POST', `/todos/${a.id}/comments`, { body, mention_ids: a.to_id && a.to_id !== ctx.actor.id ? [a.to_id] : undefined });
      return { todo_id: a.id, message: 'Request sent' };
    }
    case 'set_reminder': {
      if (a.mode === 'task') {
        await apiData(ctx, 'PUT', `/todos/${a.id}`, { remind_date: a.date, remind_time: a.time, remind_repeat: a.repeat });
        return { todo_id: a.id, message: `Reminder set for ${a.date} ${a.time}` };
      }
      const out = await apiData(ctx, 'POST', '/todos', { title: a.title });
      const id = out.todo?.id || out.id;
      if (!id) throw new VoiceError('The reminder could not be saved');
      await apiData(ctx, 'PUT', `/todos/${id}`, { remind_date: a.date, remind_time: a.time, remind_repeat: a.repeat });
      return { todo_id: id, message: `Reminder set for ${a.date} ${a.time}` };
    }
    case 'log_vendor_contact': {
      const { id, ...body } = a;
      await apiData(ctx, 'POST', `/todos/${id}/communications`, body);
      return { todo_id: id, message: 'Recorded' };
    }
    case 'send_for_review':
      await apiData(ctx, 'POST', '/reviews', { todo_id: a.todo_id, reviewer_id: a.reviewer_id, note: a.note, attachment_ids: a.attachment_ids });
      return { todo_id: a.todo_id, message: `Sent for review${a.attachment_ids?.length ? ` with ${a.attachment_ids.length} file(s)` : ''}` };
    case 'report_blocker': {
      const { id, ...body } = a;
      await apiData(ctx, 'POST', `/todos/${id}/blockers`, body);
      return { todo_id: id, message: 'Marked as stuck' };
    }
    case 'ask_for_help': {
      const body = `${a.message} (asked by voice)`;
      await apiData(ctx, 'POST', `/todos/${a.id}/comments`, { body, mention_ids: a.user_id ? [a.user_id] : undefined });
      return { todo_id: a.id, message: 'Asked' };
    }
    case 'submit_daily_report': {
      const now = await apiData(ctx, 'GET', '/timebox/day/today');
      if (now.status === 'sent') return { message: 'Today\'s report was already sent' };
      const done = (await apiData(ctx, 'GET', '/voice/internal/tasks?which=done_today')).tasks || [];
      const box = now.box || {};
      // What was already planned stays; an empty day gets its top three from the work finished, else from the words.
      let priorities = box.priorities || [];
      if (!priorities.length && !(box.blocks || []).length) {
        priorities = done.length ? done.slice(0, 3).map((x) => ({ text: x.title, todo_id: x.id, done: true })) : [{ text: s(a.notes, 300), done: true }];
      }
      const reflection = [box.reflection, a.notes, done.length ? `Finished today: ${done.map((x) => x.title).join(', ')}` : ''].filter(Boolean).join('\n');
      await apiData(ctx, 'PUT', '/timebox/day/today', { priorities, brain_dump: box.brain_dump || [], blocks: box.blocks || [], reflection });
      await apiData(ctx, 'POST', '/timebox/day/today/send', { reasons: a.reasons || [] });
      return { message: 'Daily report sent' };
    }
    case 'stop_for_today': {
      const { id, ...body } = a;
      const out = await apiData(ctx, 'POST', `/todos/${id}/carry`, body);
      return { todo_id: id, message: `Stopped for today; goes on ${out?.carry?.to_day ? ymd(out.carry.to_day) : body.resume_on || 'the next working day'}` };
    }
    default:
      throw new VoiceError('Unknown action');
  }
}

/** After a confirmed change: the task as TaskHub now has it, for the screen. */
async function showChanged(ctx, id, kind = 'changed') {
  const t = id ? await loadTask(ctx, id).catch(() => null) : null;
  if (t) show(ctx, kind, kind === 'created' ? 'New task' : 'Updated', [card(t)]);
  return t;
}

module.exports = {
  activeWork, refreshActive, departmentWork, departmentQuestion, showChanged, card, sameWork, proofHint, walkFacts, decideScope, placeIn, forgetPlaces,
  READ_TOOLS, WRITE_TOOLS, READ_NAMES, WRITE_NAMES, VoiceError,
  runRead, prepare, perform, resolveTask, resolvePerson, slim,
};
