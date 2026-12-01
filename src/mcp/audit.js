// The trail of everything an agent changes. One row per change, written through the same query function (and so the
// same transaction) as the change itself. Table: mcp_audit_log (migration 078).
const ACTIONS = ['create', 'update', 'delete', 'restore'];

/**
 * @param query   (text, params) => Promise: db.query inside withTransaction, or a client's query
 * @param entry   { user, tool, action, entity, entityId, before, after }; `user` is the signed-in agent user
 *                ({ id, grant_id, client_name })
 */
async function writeAudit(query, entry) {
  if (!ACTIONS.includes(entry.action)) throw new Error(`Unknown audit action ${entry.action}`);
  const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
  await query(
    `INSERT INTO mcp_audit_log (user_id, grant_id, client_name, via, tool, action, entity, entity_id, before, after)
     VALUES ($1, $2, $3, 'mcp', $4, $5, $6, $7, $8::jsonb, $9::jsonb)`,
    [entry.user.id, entry.user.grant_id || null, entry.user.client_name || null, entry.tool, entry.action, entry.entity,
      entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId), json(entry.before), json(entry.after)]
  );
}

module.exports = { writeAudit, ACTIONS };
