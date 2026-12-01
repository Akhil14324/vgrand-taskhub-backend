// Lists, sections and labels: the logic that used to sit inside the Express handlers of routes/todos.js, moved here
// unchanged so the web routes and the MCP server share it. Functions return { status, body } (what the handler sent).
// Collaborators come in as a last `d` argument (defaults to the real ones) so tests can inject fakes.
const db = require('../db');
const { sanitizeText } = require('../middleware/sanitize');
const { emitToUsers } = require('../utils/notify');
const { isLeader, managesBusiness } = require('../utils/org');
const { announceTo } = require('./realtime');

const LIST_COLORS = ['indigo', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink', 'gray'];

function parseLabels(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    const label = String(raw || '').toLowerCase().replace(/^[#+@]+/, '').replace(/[^a-z0-9_-]/g, '').slice(0, 30);
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= 10) break;
  }
  return out;
}

const real = { db, emitToUsers, announceTo };

async function ownsList(listId, userId, d = real) {
  if (!listId) return true;
  const result = await d.db.query('SELECT 1 FROM todo_lists WHERE id = $1 AND owner_id = $2', [listId, userId]);
  return result.rows.length > 0;
}

/**
 * Where a to-do sits in *my* lists. A section implies its list. Returns { listId, sectionId }
 * or { error } when the list/section is not mine.
 */
async function resolvePlacement(userId, listId, sectionId, d = real) {
  if (sectionId) {
    const result = await d.db.query(
      'SELECT s.id, s.list_id FROM todo_sections s WHERE s.id = $1 AND s.owner_id = $2',
      [sectionId, userId]
    );
    if (!result.rows.length) return { error: 'Section not found' };
    return { listId: result.rows[0].list_id, sectionId };
  }
  if (!(await ownsList(listId, userId, d))) return { error: 'List not found' };
  return { listId: listId || null, sectionId: null };
}

/**
 * Make room for a new section: `position` is the zero-based place it should take among the owner's
 * sections of the same board (a list's, or the Inbox's). Returns the sort_order to give it.
 */
async function sectionSlot(userId, listId, position, businessId = null, d = real) {
  const rows = (businessId
    ? await d.db.query('SELECT id FROM todo_sections WHERE business_id = $1 ORDER BY sort_order, id', [businessId])
    : await d.db.query(
      'SELECT id FROM todo_sections WHERE owner_id = $1 AND business_id IS NULL AND list_id IS NOT DISTINCT FROM $2::int ORDER BY sort_order, id',
      [userId, listId]
    )).rows;
  const at = Number.isInteger(position) ? Math.max(0, Math.min(position, rows.length)) : rows.length;
  // Renumber everything after the gap so the new section fits exactly there.
  if (at < rows.length) {
    await d.db.query(
      `UPDATE todo_sections s SET sort_order = o.ord::int + 1
       FROM unnest($1::int[]) WITH ORDINALITY AS o(id, ord)
       WHERE s.id = o.id AND o.ord > $2`,
      [rows.map((r) => r.id), at]
    );
  }
  return at + 1;
}

/**
 * A section the caller may change: one of their own, or a section of a business they manage.
 * Returns the row, or null.
 */
async function changeableSection(id, actor, d = real) {
  const found = await d.db.query('SELECT * FROM todo_sections WHERE id = $1', [id]);
  const section = found.rows[0];
  if (!section) return null;
  if (section.business_id) return isLeader(actor) || managesBusiness(actor, section.business_id) ? section : null;
  return section.owner_id === actor.id ? section : null;
}

/** Everyone who should hear that a business changed shape: its members and leadership. */
async function businessAudience(businessId, d = real) {
  const result = await d.db.query(
    `SELECT user_id FROM user_businesses WHERE business_id = $1
     UNION
     SELECT id FROM users WHERE status != 'inactive' AND (org_level IS NOT NULL OR role IN ('admin', 'super_admin'))`,
    [businessId]
  );
  return result.rows.map((r) => r.user_id);
}

// POST /api/todos/lists — { name, color?, emoji? }
async function createList(actor, input, d = real) {
  const name = sanitizeText(input.name, 120);
  if (!name) return { status: 400, body: { error: 'List name is required' } };
  const color = LIST_COLORS.includes(input.color) ? input.color : 'indigo';
  const emoji = sanitizeText(input.emoji, 16) || null;
  const order = await d.db.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM todo_lists WHERE owner_id = $1', [actor.id]);
  const result = await d.db.query(
    `INSERT INTO todo_lists (owner_id, name, color, emoji, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [actor.id, name, color, emoji, order.rows[0].next]
  );
  return { status: 201, body: { list: result.rows[0] } };
}

// MCP create_list: like createList, but a list the person already has with this name (any capitals) is returned
// instead of a second one. Returns { status, body: { list, existed } }.
async function ensureList(actor, input, d = real) {
  const name = sanitizeText(input.name, 120);
  if (!name) return { status: 400, body: { error: 'List name is required' } };
  // Two calls for the same name at once must not both create it (the lock lasts to the end of the transaction).
  await d.db.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [actor.id, `list:${name.toLowerCase()}`]);
  const found = await d.db.query('SELECT * FROM todo_lists WHERE owner_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1', [actor.id, name]);
  if (found.rows.length) return { status: 200, body: { list: found.rows[0], existed: true } };
  const made = await createList(actor, { ...input, name }, d);
  return { status: made.status, body: { ...made.body, existed: false } };
}

// PUT /api/todos/lists/:id — { name, color?, emoji? }
async function updateList(actor, listId, input, d = real) {
  const name = sanitizeText(input.name, 120);
  if (!name) return { status: 400, body: { error: 'List name is required' } };
  const color = LIST_COLORS.includes(input.color) ? input.color : 'indigo';
  const emoji = sanitizeText(input.emoji, 16) || null;
  const result = await d.db.query(
    `UPDATE todo_lists SET name = $1, color = $2, emoji = $3 WHERE id = $4 AND owner_id = $5 RETURNING *`,
    [name, color, emoji, listId, actor.id]
  );
  if (!result.rows.length) return { status: 404, body: { error: 'List not found' } };
  return { status: 200, body: { list: result.rows[0] } };
}

// DELETE /api/todos/lists/:id — its to-dos move back to the Inbox
async function deleteList(actor, listId, d = real) {
  const result = await d.db.query('DELETE FROM todo_lists WHERE id = $1 AND owner_id = $2 RETURNING id', [listId, actor.id]);
  if (!result.rows.length) return { status: 404, body: { error: 'List not found' } };
  return { status: 200, body: { deleted: true } };
}

// POST /api/todos/lists/:id/sections and POST /api/todos/sections (listId null = a section of the Inbox)
async function createSection(actor, listId, input, d = real) {
  const name = sanitizeText(input.name, 120);
  if (!name) return { status: 400, body: { error: 'Section name is required' } };
  if (listId && !(await ownsList(listId, actor.id, d))) return { status: 404, body: { error: 'List not found' } };
  const position = input.position === undefined || input.position === null ? null : parseInt(input.position, 10);
  const slot = await sectionSlot(actor.id, listId, Number.isNaN(position) ? null : position, null, d);
  const result = await d.db.query(
    'INSERT INTO todo_sections (list_id, owner_id, name, description, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [listId, actor.id, name, sanitizeText(input.description, 1000) || '', slot]
  );
  return { status: 201, body: { section: result.rows[0] } };
}

// POST /api/todos/businesses/:id/sections — a section of a business (managers only)
async function createBusinessSection(actor, businessId, input, d = real) {
  if (!(isLeader(actor) || managesBusiness(actor, businessId))) {
    return { status: 403, body: { error: 'Only the people who manage this business can add sections' } };
  }
  const name = sanitizeText(input.name, 120);
  if (!name) return { status: 400, body: { error: 'Section name is required' } };
  const biz = await d.db.query('SELECT id FROM businesses WHERE id = $1', [businessId]);
  if (!biz.rows.length) return { status: 404, body: { error: 'Business not found' } };
  const position = input.position === undefined || input.position === null ? null : parseInt(input.position, 10);
  const slot = await sectionSlot(actor.id, null, Number.isNaN(position) ? null : position, businessId, d);
  const result = await d.db.query(
    'INSERT INTO todo_sections (list_id, owner_id, business_id, name, description, sort_order) VALUES (NULL, $1, $2, $3, $4, $5) RETURNING *',
    [actor.id, businessId, name, sanitizeText(input.description, 1000) || '', slot]
  );
  d.emitToUsers(await businessAudience(businessId, d), 'todo:changed', { todoId: 0, action: 'section' });
  return { status: 201, body: { section: result.rows[0] } };
}

// PUT /api/todos/sections/:id — any of { name, description, archived }
async function updateSection(actor, sectionId, input, d = real) {
  const row = await changeableSection(sectionId, actor, d);
  if (!row) return { status: 404, body: { error: 'Section not found' } };
  const name = input.name !== undefined ? sanitizeText(input.name, 120) : row.name;
  if (!name) return { status: 400, body: { error: 'Section name is required' } };
  const description = input.description !== undefined ? (sanitizeText(input.description, 1000) || '') : row.description;
  const archived = input.archived !== undefined ? !!input.archived : row.archived;
  const result = await d.db.query(
    'UPDATE todo_sections SET name = $1, description = $2, archived = $3 WHERE id = $4 RETURNING *',
    [name, description, archived, row.id]
  );
  if (row.business_id) d.emitToUsers(await businessAudience(row.business_id, d), 'todo:changed', { todoId: 0, action: 'section' });
  return { status: 200, body: { section: result.rows[0] } };
}

// DELETE /api/todos/sections/:id — its to-dos stay where they are, without a section
async function deleteSection(actor, sectionId, d = real) {
  const row = await changeableSection(sectionId, actor, d);
  if (!row) return { status: 404, body: { error: 'Section not found' } };
  await d.db.query('DELETE FROM todo_sections WHERE id = $1', [row.id]);
  if (row.business_id) d.emitToUsers(await businessAudience(row.business_id, d), 'todo:changed', { todoId: 0, action: 'section' });
  return { status: 200, body: { deleted: true } };
}

// PUT /api/todos/labels/:name — { name } rename a label on every to-do I am on (a new name that exists merges)
async function renameLabel(actor, fromName, input, d = real) {
  const from = parseLabels([fromName])[0];
  const to = parseLabels([input.name])[0];
  if (!from || !to) return { status: 400, body: { error: 'A label name is required' } };
  await d.db.query(
    `UPDATE todos t
     SET labels = (SELECT COALESCE(array_agg(DISTINCT CASE WHEN l = $2 THEN $3 ELSE l END), '{}') FROM unnest(t.labels) AS l)
     WHERE $2 = ANY(t.labels)
       AND EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = $1)`,
    [actor.id, from, to]
  );
  await d.db.query(
    "UPDATE todo_favorites SET ref = $3 WHERE owner_id = $1 AND kind = 'label' AND ref = $2",
    [actor.id, from, to]
  );
  d.announceTo([actor.id], 0, 'updated');
  return { status: 200, body: { ok: true } };
}

// DELETE /api/todos/labels/:name — take the label off every to-do I am on
async function deleteLabel(actor, labelName, d = real) {
  const name = parseLabels([labelName])[0];
  if (!name) return { status: 400, body: { error: 'A label name is required' } };
  await d.db.query(
    `UPDATE todos t SET labels = array_remove(t.labels, $2)
     WHERE $2 = ANY(t.labels)
       AND EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = $1)`,
    [actor.id, name]
  );
  await d.db.query("DELETE FROM todo_favorites WHERE owner_id = $1 AND kind = 'label' AND ref = $2", [actor.id, name]);
  d.announceTo([actor.id], 0, 'updated');
  return { status: 200, body: { deleted: true } };
}

module.exports = {
  LIST_COLORS, parseLabels, ownsList, resolvePlacement, sectionSlot, changeableSection, businessAudience,
  createList, ensureList, updateList, deleteList, createSection, createBusinessSection, updateSection, deleteSection,
  renameLabel, deleteLabel,
};
