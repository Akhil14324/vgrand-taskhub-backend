const db = require('../db');
const taskCodes = require('./taskCodes');
const prog = require('./programme');
const { isLeader, managesBusiness, forgetActor } = require('../utils/org');
const { accessFor } = require('./bizAccess');
const { mayUseVendor } = require('./vendorCentre');
const { getTodoFor } = require('./todoQueries');
const { logEvent, setStatus } = require('./todoTimeline');
const { emitToUsers } = require('../utils/notify');
const { audienceIds } = require('./todoQueries');

/**
 * Department tools (Part G of the hospital brief, migration 115): task codes and ordering, links with codes, status columns
 * and a Kanban per department, custom columns, department editors and letters, and the vendors who quoted on a category.
 * A department editor (department_editors) or leadership may change everything here; people who can see the business read.
 */
const httpError = prog.httpError;
const COLORS = ['grey', 'amber', 'red', 'purple', 'slate', 'green', 'blue', 'orange', 'pink', 'teal'];
const MAPS = ['todo', 'in_progress', 'blocked', 'in_review', 'on_hold', 'done'];

const mayEdit = (actor, businessId) => isLeader(actor) || !!actor.editorOf?.has(Number(businessId)) || managesBusiness(actor, businessId) || !!actor.can?.('manage_businesses');
const assertEdit = (actor, businessId) => { if (!mayEdit(actor, businessId)) throw httpError(403, 'Only leadership and department editors can change this'); };
const assertView = (actor, businessId) => { if (!accessFor(actor, Number(businessId)).view && !actor.editorOf?.has(Number(businessId))) throw httpError(404, 'Not found'); };
// Adding or removing editors is for leadership and the business's managers; an editor cannot make more editors.
const assertManageEditors = (actor, businessId) => { if (!(isLeader(actor) || managesBusiness(actor, businessId) || !!actor.can?.('manage_businesses'))) throw httpError(403, 'Only leadership and the business managers can change who the department editors are'); };

async function businessOfDepartment(id) {
  const d = (await db.query('SELECT id, business_id, name, code_letter FROM departments WHERE id = $1 AND archived_at IS NULL', [id])).rows[0];
  if (!d) throw httpError(404, 'Department not found');
  return d;
}
async function deptTask(actor, todoId) {
  const t = await getTodoFor(todoId, actor.id, actor);
  if (!t || !t.business_id || !t.department_id) throw httpError(404, 'Task not found');
  return t;
}

// ------------------------------------------------------------------------------------------------------- codes, search
async function codes(actor, businessId) {
  assertView(actor, businessId);
  return Object.fromEntries(await taskCodes.codesFor(Number(businessId)));
}

/** Tasks by code (C12.07), a code prefix, or words in the title: for link pickers and search. */
async function searchTasks(actor, businessId, q, { limit = 30 } = {}) {
  assertView(actor, businessId);
  const map = await taskCodes.codesFor(Number(businessId));
  const text = String(q || '').trim();
  const byId = new Map();
  if (taskCodes.looksLikeCode(text)) {
    const want = text.toUpperCase();
    for (const [id, c] of map) if (c.toUpperCase() === want || c.toUpperCase().startsWith(want + '.')) byId.set(id, c);
  }
  if (text.length >= 2) {
    const rows = (await db.query(
      `SELECT t.id FROM todos t WHERE t.business_id = $1 AND t.id = ANY($2::int[]) AND t.title ILIKE $3 ORDER BY t.id LIMIT 200`, [Number(businessId), [...map.keys()], `%${text.replace(/[%_]/g, '')}%`])).rows;
    for (const r of rows) byId.set(r.id, map.get(r.id));
  }
  const ids = [...byId.keys()].slice(0, limit * 3);
  if (!ids.length) return [];
  const rows = (await db.query(
    `SELECT t.id, t.title, t.status, t.is_done, t.due_date, t.parent_id, d.name AS department_name FROM todos t
       LEFT JOIN task_classifications c ON c.todo_id = t.id LEFT JOIN departments d ON d.id = COALESCE(c.department_id, hierarchy_task_department(t.id)) WHERE t.id = ANY($1::int[])`, [ids])).rows;
  return rows.map((r) => ({ id: r.id, code: map.get(r.id), title: r.title, status: r.is_done ? 'done' : r.status, due_date: r.due_date, department: r.department_name }))
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })).slice(0, limit);
}

// ------------------------------------------------------------------------------------------------------- ordering
/**
 * Move a step (or a category) to a place: { parent_id?, index }. index is the 0-based place among its new siblings.
 * Positions are rewritten 1..N for the siblings; codes follow. Links are by id, so nothing else changes.
 * Returns the codes before and after, and a note when it now sits above a step it waits for.
 */
async function move(actor, todoId, { parent_id, index } = {}) {
  const t = await deptTask(actor, todoId);
  assertEdit(actor, t.business_id);
  taskCodes.clear(t.business_id);
  const before = await taskCodes.codesFor(t.business_id);
  const from = before.get(t.id);
  if (!from) throw httpError(400, 'This task has no place in a department yet');
  const isCategory = t.parent_id == null;
  const newParent = parent_id === undefined ? t.parent_id : (parent_id || null);
  if (isCategory && newParent != null) throw httpError(400, 'A category stays at the top of its department');
  if (!isCategory && newParent == null) throw httpError(400, 'A step needs a category to sit under');
  if (newParent != null && newParent !== t.parent_id) {
    const p = (await db.query('SELECT id, business_id FROM todos WHERE id = $1', [newParent])).rows[0];
    if (!p || p.business_id !== t.business_id) throw httpError(400, 'Pick a place in the same company');
    const loop = (await db.query(`WITH RECURSIVE below AS (SELECT id FROM todos WHERE parent_id = $1 UNION ALL SELECT c.id FROM todos c JOIN below ON c.parent_id = below.id) SELECT 1 FROM below WHERE id = $2`, [t.id, newParent])).rows[0];
    if (loop || newParent === t.id) throw httpError(400, 'It cannot go under itself');
  }
  const siblings = (await taskCodes.siblingsOf(t.business_id, newParent, t.department_id)).filter((x) => x !== t.id);
  const at = Math.max(0, Math.min(siblings.length, parseInt(index, 10) || 0));
  siblings.splice(at, 0, t.id);
  const oldParent = t.parent_id;
  if (newParent !== oldParent) await db.query('UPDATE todos SET parent_id = $2, updated_at = NOW() WHERE id = $1', [t.id, newParent]);
  taskCodes.clear(t.business_id);
  const write = async (ids) => {
    await db.query(
      `INSERT INTO department_positions (todo_id, position, updated_by) SELECT x.id, x.pos, $3 FROM unnest($1::int[], $2::int[]) AS x(id, pos)
       ON CONFLICT (todo_id) DO UPDATE SET position = EXCLUDED.position, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [ids, ids.map((_, i) => i + 1), actor.id]);
  };
  await write(siblings);
  if (newParent !== oldParent) {
    // the place it left closes up
    const left = (await db.query(`SELECT t.id FROM todos t LEFT JOIN department_positions p ON p.todo_id = t.id WHERE t.parent_id IS NOT DISTINCT FROM $1 AND t.id <> $2 ORDER BY p.position NULLS LAST, t.id`, [oldParent, t.id])).rows.map((r) => r.id);
    if (left.length) await write(left);
  }
  taskCodes.clear(t.business_id);
  const after = await taskCodes.codesFor(t.business_id);
  // gentle note: it now sits above a step it waits for (same parent, smaller number)
  const waits = (await db.query('SELECT depends_on_id AS id FROM todo_dependencies WHERE todo_id = $1', [t.id])).rows.map((r) => r.id);
  const pl = (await db.query(`SELECT p.todo_id AS id FROM programme_links l JOIN programme_activities s ON s.id = l.succ_id JOIN programme_activities p ON p.id = l.pred_id WHERE s.todo_id = $1 AND p.todo_id IS NOT NULL`, [t.id])).rows.map((r) => r.id);
  const note = [...new Set([...waits, ...pl])].filter((id) => (after.get(id) || '') > (after.get(t.id) || '') && (after.get(id) || '').startsWith((after.get(t.id) || '').split('.').slice(0, -1).join('.')))
    .slice(0, 2).map((id) => `${after.get(t.id)} waits for ${after.get(id)}, which is now below it`).join('. ') || null;
  const changed = [];
  for (const [id, c] of after) if (before.get(id) && before.get(id) !== c) changed.push({ id, from: before.get(id), to: c });
  await logEvent({ todoId: t.id, userId: actor.id, subjectId: t.assignee_id, kind: 'moved', from: from, to: after.get(t.id), note: `${from} is now ${after.get(t.id)}` });
  emitToUsers(await audienceIds(t.id), 'todo:changed', { todoId: t.id, action: 'moved' });
  return { id: t.id, from, to: after.get(t.id), changed: changed.length, changes: changed.slice(0, 200), note, undo: { parent_id: oldParent, index: (await orderBefore(oldParent, t, before)) } };
}

/** Where it was among its old siblings (for Undo), worked out from the codes before the move. */
async function orderBefore(oldParent, t, before) {
  const sibs = [...before.entries()].filter(([id]) => id !== t.id).map(([id, c]) => ({ id, c }));
  const mine = before.get(t.id) || '';
  const parentCode = mine.split('.').slice(0, -1).join('.');
  const same = sibs.filter((s) => s.c.startsWith(parentCode ? parentCode + '.' : '') && s.c.split('.').length === mine.split('.').length && (parentCode ? true : /^[A-Za-z]\d+$/.test(s.c) && s.c[0] === mine[0]));
  same.push({ id: t.id, c: mine });
  same.sort((a, b) => a.c.localeCompare(b.c, undefined, { numeric: true }));
  return Math.max(0, same.findIndex((s) => s.id === t.id));
}

// ------------------------------------------------------------------------------------------------------- links
async function linksOf(actor, todoId) {
  const t = await deptTask(actor, todoId);
  const map = await taskCodes.codesFor(t.business_id);
  const act = (await db.query('SELECT id, programme_id FROM programme_activities WHERE todo_id = $1', [t.id])).rows[0];
  const rows = [];
  const seen = new Set();
  const add = (dir, r) => { const k = dir + r.id; if (seen.has(k)) return; seen.add(k); rows.push({ dir, id: r.id, code: map.get(r.id) || null, title: r.title, status: r.is_done ? 'done' : r.status, due_date: r.due_date, department: r.department, type: r.type || 'FS', lag_days: r.lag_days || 0, source: r.source }); };
  const q = (sql, params) => db.query(sql, params).then((x) => x.rows);
  for (const r of await q(`SELECT p.id, p.title, p.is_done, p.status, p.due_date, d.name AS department, 'task' AS source FROM todo_dependencies td JOIN todos p ON p.id = td.depends_on_id LEFT JOIN departments d ON d.id = hierarchy_task_department(p.id) WHERE td.todo_id = $1`, [t.id])) add('waits_for', r);
  for (const r of await q(`SELECT s.id, s.title, s.is_done, s.status, s.due_date, d.name AS department, 'task' AS source FROM todo_dependencies td JOIN todos s ON s.id = td.todo_id LEFT JOIN departments d ON d.id = hierarchy_task_department(s.id) WHERE td.depends_on_id = $1`, [t.id])) add('unblocks', r);
  if (act) {
    for (const r of await q(`SELECT pt.id, pt.title, pt.is_done, pt.status, pt.due_date, d.name AS department, l.type, l.lag_days, 'programme' AS source FROM programme_links l JOIN programme_activities pa ON pa.id = l.pred_id JOIN todos pt ON pt.id = pa.todo_id LEFT JOIN departments d ON d.id = pa.department_id WHERE l.succ_id = $1`, [act.id])) add('waits_for', r);
    for (const r of await q(`SELECT st.id, st.title, st.is_done, st.status, st.due_date, d.name AS department, l.type, l.lag_days, 'programme' AS source FROM programme_links l JOIN programme_activities sa ON sa.id = l.succ_id JOIN todos st ON st.id = sa.todo_id LEFT JOIN departments d ON d.id = sa.department_id WHERE l.pred_id = $1`, [act.id])) add('unblocks', r);
  }
  const order = (a, b) => (a.code || '~').localeCompare(b.code || '~', undefined, { numeric: true });
  return { id: t.id, code: map.get(t.id) || null, waits_for: rows.filter((r) => r.dir === 'waits_for').sort(order), unblocks: rows.filter((r) => r.dir === 'unblocks').sort(order) };
}

/**
 * The one write path for "waits for": between two tasks that are steps of a programme it is a programme link (the network);
 * otherwise a task dependency (059). Never both, so there is nothing to keep in sync and nothing to loop.
 */
async function setLink(actor, todoId, { other_id, direction = 'waits_for', remove = false, type = 'FS', lag_days = 0 }) {
  const t = await deptTask(actor, todoId);
  assertEdit(actor, t.business_id);
  const o = await deptTask(actor, other_id);
  if (o.business_id !== t.business_id) throw httpError(400, 'Pick a task in the same company');
  const first = direction === 'unblocks' ? t : o;  // must finish first
  const then = direction === 'unblocks' ? o : t;
  const acts = (await db.query('SELECT id, todo_id, programme_id FROM programme_activities WHERE todo_id = ANY($1::int[])', [[first.id, then.id]])).rows;
  const a1 = acts.find((x) => x.todo_id === first.id); const a2 = acts.find((x) => x.todo_id === then.id);
  if (a1 && a2 && a1.programme_id === a2.programme_id) {
    if (remove) return prog.removeLink(actor, a1.programme_id, { pred_id: a1.id, succ_id: a2.id, type });
    return prog.addLink(actor, a1.programme_id, { pred_id: a1.id, succ_id: a2.id, type, lag_days });
  }
  const { setDependencies } = require('./dependencies');
  const current = (await db.query('SELECT depends_on_id FROM todo_dependencies WHERE todo_id = $1', [then.id])).rows.map((r) => r.depends_on_id);
  const next = remove ? current.filter((x) => x !== first.id) : [...new Set([...current, first.id])];
  const allowed = new Set(next);
  const r = await setDependencies(then, next, actor.id, allowed);
  if (!r.ok) throw httpError(400, r.error);
  emitToUsers(await audienceIds(then.id), 'todo:changed', { todoId: then.id, action: 'depends' });
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------- status columns
async function statusLabels(actor, departmentId) {
  const d = await businessOfDepartment(departmentId); assertView(actor, d.business_id);
  return (await db.query('SELECT id, label, color, maps_to, sort_order FROM department_status_labels WHERE department_id = $1 AND archived_at IS NULL ORDER BY sort_order, id', [departmentId])).rows;
}
async function saveLabel(actor, departmentId, id, body) {
  const d = await businessOfDepartment(departmentId); assertEdit(actor, d.business_id);
  const label = String(body.label || '').trim().slice(0, 60);
  if (!id) {
    if (!label) throw httpError(400, 'Name the column');
    if (!MAPS.includes(body.maps_to)) throw httpError(400, 'Say which status it stands for');
    const n = (await db.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM department_status_labels WHERE department_id = $1', [departmentId])).rows[0].n;
    return (await db.query('INSERT INTO department_status_labels (department_id, label, color, maps_to, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING id', [departmentId, label, COLORS.includes(body.color) ? body.color : 'grey', body.maps_to, n])).rows[0];
  }
  const set = []; const vals = [id, departmentId];
  const add = (c, v) => { vals.push(v); set.push(`${c} = $${vals.length}`); };
  if (body.label !== undefined) { if (!label) throw httpError(400, 'Name the column'); add('label', label); }
  if (body.color !== undefined) add('color', COLORS.includes(body.color) ? body.color : 'grey');
  if (body.maps_to !== undefined) { if (!MAPS.includes(body.maps_to)) throw httpError(400, 'Unknown status'); add('maps_to', body.maps_to); }
  if (body.archived === true) add('archived_at', new Date());
  if (!set.length) return { ok: true };
  const r = await db.query(`UPDATE department_status_labels SET ${set.join(', ')} WHERE id = $1 AND department_id = $2 RETURNING id`, vals);
  if (!r.rowCount) throw httpError(404, 'Column not found');
  return { ok: true };
}
async function reorderLabels(actor, departmentId, ids) {
  const d = await businessOfDepartment(departmentId); assertEdit(actor, d.business_id);
  await db.query(`UPDATE department_status_labels l SET sort_order = x.pos FROM unnest($1::int[], $2::int[]) AS x(id, pos) WHERE l.id = x.id AND l.department_id = $3`, [ids, ids.map((_, i) => i + 1), departmentId]);
  return { ok: true };
}

/** Kanban cards for a department: its tasks (categories and steps) grouped by the column their status falls in. */
async function kanban(actor, departmentId, { category } = {}) {
  const d = await businessOfDepartment(departmentId); assertView(actor, d.business_id);
  const labels = await statusLabels(actor, departmentId);
  const map = await taskCodes.codesFor(d.business_id);
  const rows = (await db.query(
    `WITH RECURSIVE tree AS (
       SELECT t.id, t.parent_id, 0 AS depth FROM todos t JOIN task_classifications c ON c.todo_id = t.id WHERE c.department_id = $1 AND t.parent_id IS NULL AND ($2::int IS NULL OR t.id = $2)
       UNION ALL SELECT ch.id, ch.parent_id, tree.depth + 1 FROM todos ch JOIN tree ON ch.parent_id = tree.id WHERE tree.depth < 8)
     SELECT t.id, t.title, t.status, t.is_done, t.due_date, t.priority, t.parent_id, tree.depth FROM tree JOIN todos t ON t.id = tree.id WHERE tree.depth >= $3 ORDER BY t.id LIMIT 3000`,
    [departmentId, category || null, category ? 1 : 0])).rows;
  const statusOf = (r) => (r.is_done ? 'done' : r.status);
  const cols = labels.map((l) => ({ ...l, cards: [] }));
  const first = new Map();
  for (const c of cols) if (!first.has(c.maps_to)) first.set(c.maps_to, c);
  // A card sits in the column it was moved to, as long as that column still stands for its status; else the first one for it.
  const chosen = new Map((await db.query('SELECT todo_id, label_id FROM department_item_status WHERE todo_id = ANY($1::int[])', [rows.map((r) => r.id)])).rows.map((r) => [r.todo_id, r.label_id]));
  const byId = new Map(cols.map((c) => [c.id, c]));
  for (const r of rows) {
    const mine = byId.get(chosen.get(r.id));
    const col = mine && mine.maps_to === statusOf(r) ? mine : first.get(statusOf(r));
    if (col) col.cards.push({ id: r.id, code: map.get(r.id) || null, title: r.title, due_date: r.due_date, priority: r.priority, depth: r.depth });
  }
  for (const c of cols) c.cards.sort((a, b) => (a.code || '~').localeCompare(b.code || '~', undefined, { numeric: true }));
  return { columns: cols, total: rows.length };
}

/** Moving a card sets the status the column stands for. Done runs the normal completion (the programme follows). */
async function moveCard(actor, todoId, labelId, { overrideReason = null } = {}) {
  const t = await deptTask(actor, todoId);
  assertEdit(actor, t.business_id);
  const label = (await db.query('SELECT l.*, d.business_id FROM department_status_labels l JOIN departments d ON d.id = l.department_id WHERE l.id = $1 AND l.archived_at IS NULL', [labelId])).rows[0];
  if (!label || label.business_id !== t.business_id) throw httpError(404, 'Column not found');
  const target = label.maps_to;
  if (target === 'done') {
    if (!t.is_done) {
      const { finishTodo } = require('./todoWrites');
      await finishTodo(t, actor, { overrideReason });
    }
  } else {
    if (t.is_done) { const { reopenTodo } = require('./todoWrites'); await reopenTodo(t, actor); }
    const fresh = await getTodoFor(todoId, actor.id, actor);
    if (target === 'blocked' && fresh.status !== 'blocked') {
      const { addBlocker } = require('./todoTimelineWrites');
      const out = await addBlocker(actor, fresh, { kind: 'waiting_on', blocked_by_name: 'Vendor', note: label.label });
      if (out.status >= 400) throw httpError(out.status, out.body.error);
    } else if (target !== 'blocked') {
      if (fresh.status === 'blocked') await db.query('UPDATE todo_blockers SET resolved_at = NOW(), resolved_by = $2 WHERE todo_id = $1 AND resolved_at IS NULL', [todoId, actor.id]);
      if (fresh.status !== target) {
        const moved = await setStatus(todoId, target);
        if (target === 'in_progress') await db.query('UPDATE todos SET started_at = COALESCE(started_at, NOW()) WHERE id = $1', [todoId]);
        if (moved.changed) await logEvent({ todoId, userId: actor.id, subjectId: fresh.assignee_id, kind: 'status', from: moved.from, to: target, note: `Moved to ${label.label}` });
      }
    }
  }
  // Remember the column itself: two columns can stand for the same status, and the card stays in the one it was moved to.
  await db.query(`INSERT INTO department_item_status (todo_id, label_id) VALUES ($1, $2) ON CONFLICT (todo_id) DO UPDATE SET label_id = EXCLUDED.label_id, updated_at = NOW()`, [todoId, labelId]);
  emitToUsers(await audienceIds(todoId), 'todo:changed', { todoId, action: 'status' });
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------- custom columns
const KINDS = ['text', 'number', 'date', 'person', 'dropdown', 'link'];
async function listColumns(actor, departmentId) {
  const d = await businessOfDepartment(departmentId); assertView(actor, d.business_id);
  return (await db.query('SELECT id, title, kind, settings, sort_order FROM department_columns WHERE department_id = $1 AND archived_at IS NULL ORDER BY sort_order, id', [departmentId])).rows;
}
async function saveColumn(actor, departmentId, id, body) {
  const d = await businessOfDepartment(departmentId); assertEdit(actor, d.business_id);
  if (!id) {
    const title = String(body.title || '').trim().slice(0, 80);
    if (!title) throw httpError(400, 'Name the column');
    if (!KINDS.includes(body.kind)) throw httpError(400, 'Pick a column type');
    const n = (await db.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM department_columns WHERE department_id = $1', [departmentId])).rows[0].n;
    return (await db.query('INSERT INTO department_columns (department_id, title, kind, settings, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING id', [departmentId, title, body.kind, JSON.stringify(body.settings || {}), n])).rows[0];
  }
  const set = []; const vals = [id, departmentId];
  const add = (c, v) => { vals.push(v); set.push(`${c} = $${vals.length}`); };
  if (body.title !== undefined) add('title', String(body.title).trim().slice(0, 80));
  if (body.settings !== undefined) add('settings', JSON.stringify(body.settings));
  if (body.archived === true) add('archived_at', new Date());
  if (!set.length) return { ok: true };
  await db.query(`UPDATE department_columns SET ${set.join(', ')} WHERE id = $1 AND department_id = $2`, vals);
  return { ok: true };
}
async function columnValues(actor, departmentId) {
  const d = await businessOfDepartment(departmentId); assertView(actor, d.business_id);
  const rows = (await db.query(`SELECT v.todo_id, v.column_id, v.value FROM department_values v JOIN department_columns c ON c.id = v.column_id WHERE c.department_id = $1 AND c.archived_at IS NULL`, [departmentId])).rows;
  const out = {};
  for (const r of rows) { (out[r.todo_id] = out[r.todo_id] || {})[r.column_id] = r.value; }
  return out;
}
async function setValue(actor, todoId, columnId, value) {
  const t = await deptTask(actor, todoId); assertEdit(actor, t.business_id);
  const col = (await db.query('SELECT c.id, c.kind FROM department_columns c WHERE c.id = $1 AND c.archived_at IS NULL AND c.department_id = $2', [columnId, t.department_id])).rows[0];
  if (!col) throw httpError(404, 'Column not found');
  if (value == null || value === '') { await db.query('DELETE FROM department_values WHERE todo_id = $1 AND column_id = $2', [todoId, columnId]); return { ok: true }; }
  let v = value;
  if (col.kind === 'number') { v = Number(value); if (!Number.isFinite(v)) throw httpError(400, 'That is not a number'); }
  if (col.kind === 'link' && !/^https?:\/\//i.test(String(value))) throw httpError(400, 'A link starts with http:// or https://');
  await db.query(`INSERT INTO department_values (todo_id, column_id, value, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (todo_id, column_id) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [todoId, columnId, JSON.stringify(v), actor.id]);
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------- editors, letters
async function editors(actor, businessId) {
  assertView(actor, businessId);
  return (await db.query(`SELECT e.user_id AS id, u.name, u.username, e.created_at FROM department_editors e JOIN users u ON u.id = e.user_id WHERE e.business_id = $1 ORDER BY u.name`, [businessId])).rows;
}
async function addEditor(actor, businessId, userId) {
  assertManageEditors(actor, businessId);
  if (!(await db.query(`SELECT 1 FROM users WHERE id = $1 AND status <> 'inactive'`, [userId])).rowCount) throw httpError(404, 'Person not found');
  await db.query('INSERT INTO department_editors (business_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [businessId, userId, actor.id]);
  forgetActor(userId);
  return { ok: true };
}
async function removeEditor(actor, businessId, userId) {
  assertManageEditors(actor, businessId);
  const n = (await db.query('SELECT COUNT(*)::int AS n FROM department_editors WHERE business_id = $1', [businessId])).rows[0].n;
  if (n <= 1) throw httpError(400, 'Keep at least one department editor');
  await db.query('DELETE FROM department_editors WHERE business_id = $1 AND user_id = $2', [businessId, userId]);
  forgetActor(userId);
  return { ok: true };
}
async function setLetter(actor, departmentId, letter) {
  const d = await businessOfDepartment(departmentId); assertEdit(actor, d.business_id);
  const L = String(letter || '').trim().toUpperCase();
  if (!/^[A-Z]{1,2}$/.test(L)) throw httpError(400, 'A department letter is one or two letters');
  const clash = (await db.query('SELECT name FROM departments WHERE business_id = $1 AND UPPER(code_letter) = $2 AND id <> $3 AND archived_at IS NULL', [d.business_id, L, departmentId])).rows[0];
  if (clash) throw httpError(409, `${clash.name} already uses ${L}`);
  await db.query('UPDATE departments SET code_letter = $2 WHERE id = $1', [departmentId, L]);
  taskCodes.clear(d.business_id);
  return { ok: true, letter: L };
}

// ------------------------------------------------------------------------------------------------------- vendors who quoted (G7)
async function vendorsQuoted(actor, todoId) {
  const t = await deptTask(actor, todoId);
  // the category (top task) and its steps
  const rows = (await db.query(
    `WITH RECURSIVE top AS (SELECT id, parent_id FROM todos WHERE id = $1 UNION ALL SELECT p.id, p.parent_id FROM todos p JOIN top ON top.parent_id = p.id),
       root AS (SELECT id FROM top WHERE parent_id IS NULL LIMIT 1),
       below AS (SELECT id FROM root UNION ALL SELECT c.id FROM todos c JOIN below ON c.parent_id = below.id)
     SELECT q.id, q.todo_id, q.vendor_id, q.vendor_name, q.title, q.amount_text, q.amount_rupees, q.status, q.quote_date, q.quote_date_text, v.name AS profile_name
       FROM task_quotes q LEFT JOIN vendors v ON v.id = q.vendor_id WHERE q.todo_id IN (SELECT id FROM below) ORDER BY q.id`, [t.id])).rows;
  const current = t.workflow?.vendor_id || null;
  return { current_vendor_id: current, current_vendor: t.workflow?.vendor || null, quotes: rows.map((q) => ({ id: q.id, todo_id: q.todo_id, vendor_id: q.vendor_id, vendor: q.profile_name || q.vendor_name, title: q.title, amount: q.amount_text, rupees: q.amount_rupees == null ? null : Number(q.amount_rupees), status: q.status, date: q.quote_date || q.quote_date_text || null })) };
}

/** A quote of this task's category or one of its steps (the same tree as "vendors who quoted"), else null. */
async function quoteInCategory(todoId, quoteId) {
  return (await db.query(
    `WITH RECURSIVE top AS (SELECT id, parent_id FROM todos WHERE id = $1 UNION ALL SELECT p.id, p.parent_id FROM todos p JOIN top ON top.parent_id = p.id),
       root AS (SELECT id FROM top WHERE parent_id IS NULL LIMIT 1),
       below AS (SELECT id FROM root UNION ALL SELECT c.id FROM todos c JOIN below ON c.parent_id = below.id)
     SELECT q.id, q.vendor_id, q.vendor_name FROM task_quotes q WHERE q.id = $2 AND q.todo_id IN (SELECT id FROM below)`, [todoId, quoteId])).rows[0] || null;
}

/** The vendor profile behind a quote: its own, one of the company with the same name, or a new one. Never changes the task. */
async function profileForQuote(actor, t, quoteId) {
  const q = await quoteInCategory(t.id, quoteId);
  if (!q) throw httpError(404, 'Quote not found'); // not on this task's category: the same answer as a missing quote
  if (q.vendor_id) return q.vendor_id;
  const found = (await db.query('SELECT id FROM vendors WHERE business_id = $1 AND LOWER(name) = LOWER($2) AND archived_at IS NULL ORDER BY id LIMIT 1', [t.business_id, q.vendor_name])).rows[0];
  const vid = found ? found.id : (await db.query(`INSERT INTO vendors (business_id, name, kind, created_by) VALUES ($1, $2, 'vendor', $3) RETURNING id`, [t.business_id, q.vendor_name, actor.id])).rows[0].id;
  await db.query('UPDATE task_quotes SET vendor_id = $2 WHERE id = $1 AND vendor_id IS NULL', [q.id, vid]);
  return vid;
}

/** "Open the vendor": makes or links the profile of a quote and returns it. Does NOT set the task's current vendor. */
async function vendorProfileOfQuote(actor, todoId, { quote_id }) {
  const t = await deptTask(actor, todoId);
  assertEdit(actor, t.business_id);
  const vid = await profileForQuote(actor, t, quote_id);
  const v = (await db.query('SELECT id, name FROM vendors WHERE id = $1 AND archived_at IS NULL', [vid])).rows[0];
  if (!v) throw httpError(404, 'Vendor not found');
  return { ok: true, vendor_id: v.id, vendor: v.name };
}

/**
 * "Set as current vendor": writes workflow.vendor_id and vendor. The quote must belong to this task's category and a given
 * vendor must be one the person may use and belong to this business (or to nobody), otherwise it is a plain not-found.
 */
async function setCurrentVendor(actor, todoId, { vendor_id, quote_id }) {
  const t = await deptTask(actor, todoId);
  assertEdit(actor, t.business_id);
  let vid = null;
  if (quote_id) vid = await profileForQuote(actor, t, quote_id);
  else if (vendor_id) vid = Number(vendor_id);
  const v = vid ? (await db.query('SELECT id, name, business_id, created_by FROM vendors WHERE id = $1 AND archived_at IS NULL', [vid])).rows[0] : null;
  if (!v || !mayUseVendor(actor, v) || (v.business_id && Number(v.business_id) !== Number(t.business_id))) throw httpError(404, 'Vendor not found');
  const wf = { ...(t.workflow || {}), vendor_id: v.id, vendor: v.name };
  await db.query('UPDATE todos SET workflow = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(wf), t.id]);
  emitToUsers(await audienceIds(t.id), 'todo:changed', { todoId: t.id, action: 'workflow' });
  return { ok: true, vendor_id: v.id, vendor: v.name };
}

module.exports = { codes, searchTasks, move, linksOf, setLink, statusLabels, saveLabel, reorderLabels, kanban, moveCard, listColumns, saveColumn, columnValues, setValue, editors, addEditor, removeEditor, setLetter, vendorsQuoted, setCurrentVendor, vendorProfileOfQuote, mayEdit };
