-- Let AI agents change TaskHub through /mcp, only when the person says so (2026-12-01).
-- NOT applied by this change set: run it before deploying the code that reads these columns.

-- What a connection may do. Every connection that exists today stays read-only ('todos:read').
-- A connection that the person allowed to change things carries 'todos:read todos:write'.
ALTER TABLE agent_grants ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'todos:read';
-- The scope the person chose on the sign-in page, carried from the one-time code to the grant.
ALTER TABLE agent_codes ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'todos:read';

-- Every create, update, delete and restore an agent makes. Written in the same transaction as the change, so a
-- change that rolls back leaves no entry and an entry never exists without its change.
CREATE TABLE IF NOT EXISTS mcp_audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- whose permissions the tool ran with
  grant_id INTEGER REFERENCES agent_grants(id) ON DELETE SET NULL,
  client_name TEXT,                                          -- the AI app, as it registered itself
  via TEXT NOT NULL DEFAULT 'mcp',
  tool TEXT NOT NULL,                                        -- e.g. update_todo
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
  entity TEXT NOT NULL,                                      -- todo, comment, attachment, blocker, list, section, label
  entity_id TEXT,                                            -- text, so a label name fits too
  before JSONB,                                              -- the row(s) as they were, null for a create
  after JSONB,                                               -- the row(s) as they are, null for a delete
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_user ON mcp_audit_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_entity ON mcp_audit_log(entity, entity_id);

-- Append-only, like deleted_rows: an agent (or a bug) cannot rewrite its own trail.
CREATE OR REPLACE FUNCTION mcp_audit_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mcp_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_mcp_audit_guard ON mcp_audit_log;
CREATE TRIGGER trg_mcp_audit_guard BEFORE UPDATE OR DELETE ON mcp_audit_log
  FOR EACH ROW EXECUTE FUNCTION mcp_audit_guard();
