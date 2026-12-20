const db = require('../db');

/**
 * Task codes (Part G1): <department letter><category number>.<step number, 2 digits>, e.g. C12.07; a step's own
 * sub-tasks get a third level, C12.07.1. They are worked out from the department letter and the positions
 * (department_positions, migration 115) every time they are read, and are never stored on a link: links stay by task id,
 * so moving C3.12 above C3.10 renumbers the codes and every "waits for" / "unblocks" follows by itself.
 */

const TTL_MS = 10 * 1000; // short: a task made a moment ago must get its code soon
const cache = new Map(); // businessId -> { at, byId: Map(id -> code), byCode: Map(CODE -> id), parent: Map, kids: Map }

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Pure: the codes for a set of department trees.
 * rows: [{ id, parent_id, department_id, letter, position }] where a top-level row (parent_id null) is a category.
 * Siblings are ordered by position (empty last), then id. A sibling without a position follows the highest one.
 */
function buildCodes(rows) {
  const byParent = new Map();
  for (const r of rows) {
    const key = r.parent_id == null ? `d${r.department_id}` : `p${r.parent_id}`;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(r);
  }
  const byId = new Map();
  const byCode = new Map();
  const kids = new Map();
  const numbered = (list) => {
    const sorted = [...list].sort((a, b) => {
      const pa = a.position == null ? Infinity : a.position;
      const pb = b.position == null ? Infinity : b.position;
      return pa === pb ? a.id - b.id : pa - pb;
    });
    let top = sorted.reduce((m, r) => Math.max(m, r.position == null ? 0 : r.position), 0);
    return sorted.map((r) => ({ r, n: r.position == null ? ++top : r.position }));
  };
  const walk = (list, prefix, depth) => {
    const items = numbered(list);
    kids.set(prefix, items.map((i) => i.r.id));
    for (const { r, n } of items) {
      let code;
      if (depth === 0) code = `${r.letter || '?'}${n}`;
      else if (depth === 1) code = `${prefix}.${pad2(n)}`;
      else code = `${prefix}.${n}`;
      byId.set(r.id, code);
      byCode.set(code.toUpperCase(), r.id);
      const sub = byParent.get(`p${r.id}`);
      if (sub) walk(sub, code, depth + 1);
    }
  };
  for (const [key, list] of byParent) {
    if (!key.startsWith('d')) continue;
    // One department's categories share its letter.
    walk(list, `__${key}`, 0);
  }
  return { byId, byCode, kids };
}

async function load(businessId) {
  const { rows } = await db.query(
    `WITH RECURSIVE tree AS (
       SELECT t.id, t.parent_id, c.department_id, 0 AS depth
         FROM todos t
         JOIN task_classifications c ON c.todo_id = t.id
         JOIN departments d ON d.id = c.department_id AND d.archived_at IS NULL
        WHERE t.business_id = $1 AND t.parent_id IS NULL
       UNION ALL
       SELECT ch.id, ch.parent_id, tree.department_id, tree.depth + 1
         FROM todos ch JOIN tree ON ch.parent_id = tree.id WHERE tree.depth < 8
     )
     SELECT tree.id, tree.parent_id, tree.department_id, d.code_letter AS letter, p.position
       FROM tree JOIN departments d ON d.id = tree.department_id
       LEFT JOIN department_positions p ON p.todo_id = tree.id`,
    [businessId]
  );
  return rows;
}

async function entryFor(businessId) {
  const hit = cache.get(businessId);
  if (hit && hit.at > Date.now() - TTL_MS) return hit;
  const built = buildCodes(await load(businessId));
  const entry = { at: Date.now(), ...built };
  cache.set(businessId, entry);
  return entry;
}

/** Map of task id -> code for a business's department tasks. */
async function codesFor(businessId) {
  return (await entryFor(businessId)).byId;
}

async function codeFor(todoId) {
  const r = await db.query('SELECT business_id FROM todos WHERE id = $1', [todoId]);
  if (!r.rows[0] || r.rows[0].business_id == null) return null;
  return (await codesFor(r.rows[0].business_id)).get(Number(todoId)) || null;
}

/** The task a code names (case-insensitive), or null. */
async function findByCode(businessId, code) {
  return (await entryFor(businessId)).byCode.get(String(code || '').trim().toUpperCase()) || null;
}

/** Ordered sibling ids under a parent (a task id) or a department's categories ('d<id>'). */
async function siblingsOf(businessId, parentId, departmentId) {
  const e = await entryFor(businessId);
  const key = parentId == null ? `__d${departmentId}` : null;
  if (key) return e.kids.get(key) || [];
  const code = e.byId.get(Number(parentId));
  return code ? e.kids.get(code) || [] : [];
}

function clear(businessId) {
  if (businessId == null) cache.clear();
  else cache.delete(Number(businessId));
}

/** Does the text look like a task code (C12.07, a2.03, P3)? */
const looksLikeCode = (text) => /^[A-Za-z]\d{1,3}(\.\d{1,3}){0,3}$/.test(String(text || '').trim());

module.exports = { buildCodes, codesFor, codeFor, findByCode, siblingsOf, clear, looksLikeCode };
