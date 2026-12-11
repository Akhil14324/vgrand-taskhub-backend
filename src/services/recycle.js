// The recycle bin: deleted to-dos (kept as JSON in deleted_rows, migration 054) and bringing one back. Moved out of
// routes/work.js unchanged so the web route and the MCP server share it.
const db = require('../db');
const { isLeader, managesBusiness } = require('../utils/org');
const { announce } = require('./realtime');

const real = { db, announce };

/** May this person bring back a deleted to-do (its JSON as archived)? Its creator, leadership, or its business's managers. */
function mayRestore(actor, data) {
  if (Number(data.created_by) === actor.id || isLeader(actor)) return true;
  return !!data.business_id && managesBusiness(actor, Number(data.business_id));
}

/** What the recycle bin shows this person: top-level deleted to-dos from the last 90 days they may bring back. */
async function listRecycle(actor, d = real) {
  const rows = (await d.db.query(
    `SELECT d.id, d.txid, d.deleted_at, d.data,
            (SELECT COUNT(*)::int FROM deleted_rows s WHERE s.txid = d.txid AND s.table_name = 'todos' AND s.id <> d.id) AS with_subtasks,
            b.name AS business_name
     FROM deleted_rows d
     LEFT JOIN businesses b ON b.id = (d.data->>'business_id')::int
     WHERE d.table_name = 'todos' AND d.restored_at IS NULL AND d.deleted_at > NOW() - INTERVAL '90 days'
       -- top of what went: its parent was not deleted in the same transaction
       AND NOT EXISTS (SELECT 1 FROM deleted_rows p WHERE p.txid = d.txid AND p.table_name = 'todos' AND p.row_id = d.data->>'parent_id')
       -- not back already (restored another way, or the id is in use)
       AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.id = (d.data->>'id')::int)
     ORDER BY d.deleted_at DESC LIMIT 200`
  )).rows;
  return rows.filter((r) => mayRestore(actor, r.data)).map((r) => ({
    id: r.id,
    todo_id: Number(r.data.id),
    title: r.data.title,
    business_name: r.business_name,
    deleted_at: r.deleted_at,
    with_subtasks: r.with_subtasks,
  }));
}

// Tables restored with a to-do, in the order their references need (a to-do before what points at it).
const WITH_TODO = ['todos', 'todo_members', 'todo_comments', 'todo_attachments', 'todo_blockers', 'item_values', 'todo_step_reviews', 'todo_meetings', 'time_logs', 'task_reviews', 'review_comments'];

/**
 * POST /api/work/recycle/:id/restore — bring one back with everything deleted with it.
 * `beforeCommit(client, result)` (optional) runs inside the same transaction just before it commits; the MCP server
 * writes its audit entry there.
 */
async function restoreFromRecycle(actor, id, { beforeCommit = null } = {}, d = real) {
  const client = await d.db.pool.connect();
  try {
    const top = (await client.query(`SELECT * FROM deleted_rows WHERE id = $1 AND table_name = 'todos' AND restored_at IS NULL`, [id])).rows[0];
    if (!top) return { status: 404, body: { error: 'Not in the recycle bin' } };
    if (!mayRestore(actor, top.data)) return { status: 403, body: { error: 'Only the person who made it, its business\'s managers or leadership can bring it back' } };

    const batch = (await client.query(
      `SELECT * FROM deleted_rows WHERE txid = $1 AND restored_at IS NULL AND table_name = ANY($2::text[]) ORDER BY id`,
      [top.txid, WITH_TODO]
    )).rows;
    // Only the deleted to-do's own tree, not other to-dos that happened to go in the same transaction.
    const tree = new Set([Number(top.data.id)]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of batch) {
        if (r.table_name === 'todos' && !tree.has(Number(r.data.id)) && tree.has(Number(r.data.parent_id))) { tree.add(Number(r.data.id)); grew = true; }
      }
    }
    const belongs = (r) => (r.table_name === 'todos' ? tree.has(Number(r.data.id)) : tree.has(Number(r.data.todo_id)));

    await client.query('BEGIN');
    const restored = [];
    // To-dos: parents before children (a child waits for its parent to be back).
    let pending = batch.filter((r) => r.table_name === 'todos' && belongs(r));
    const back = new Set();
    for (let pass = 0; pending.length && pass < 12; pass += 1) {
      const next = [];
      for (const r of pending) {
        const parent = r.data.parent_id ? Number(r.data.parent_id) : null;
        if (parent && !back.has(parent) && tree.has(parent)) { next.push(r); continue; }
        const ins = await client.query('INSERT INTO todos SELECT * FROM jsonb_populate_record(NULL::todos, $1) ON CONFLICT DO NOTHING RETURNING id', [r.data]);
        if (ins.rows.length) { back.add(Number(r.data.id)); restored.push(r.id); }
      }
      pending = next;
    }
    for (const t of WITH_TODO.slice(1)) {
      for (const r of batch.filter((x) => x.table_name === t && belongs(x))) {
        if (!back.has(Number(r.data.todo_id))) continue;
        await client.query('SAVEPOINT one');
        try {
          const clash = t === 'item_values' ? 'ON CONFLICT (todo_id, column_id) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at' : 'ON CONFLICT DO NOTHING';
          const ins = await client.query(`INSERT INTO ${t} SELECT * FROM jsonb_populate_record(NULL::${t}, $1) ${clash} RETURNING 1`, [r.data]);
          if (ins.rows.length) restored.push(r.id);
          await client.query('RELEASE SAVEPOINT one');
        } catch {
          // A row that points at something no longer there (a removed person, a gone column) stays in the bin.
          await client.query('ROLLBACK TO SAVEPOINT one');
        }
      }
    }
    if (restored.length) await client.query('UPDATE deleted_rows SET restored_at = NOW() WHERE id = ANY($1::bigint[])', [restored]);
    if (beforeCommit) await beforeCommit(client, { restored_todos: back.size, restored_rows: restored.length, todo_id: Number(top.data.id), todo: top.data });
    await client.query('COMMIT');
    for (const id of back) await d.announce(id, 'created');
    return { status: 200, body: { restored_todos: back.size, restored_rows: restored.length, todo_id: Number(top.data.id) } };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { mayRestore, listRecycle, restoreFromRecycle };
