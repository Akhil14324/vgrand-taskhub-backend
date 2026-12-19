-- Migration: 104_task_workflow.sql
-- Department workflow (dependencies that block, contacts, follow-ups, escalation). Additive only.
--
-- todos.workflow: who to contact and what happens next for one task (utils/workflowInfo.js cleans it):
--   { contact_name, contact_phone, contact_email, vendor, partners: [{ name, role, done }], coordinator_id,
--     contact_status, last_contact, follow_up, next_action, approver_id }
-- NULL for every existing task; nothing is filled in for anyone.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS workflow JSONB;

-- The follow-up job looks for open tasks whose follow-up day has come.
CREATE INDEX IF NOT EXISTS idx_todos_workflow_follow_up
  ON todos ((workflow->>'follow_up')) WHERE workflow IS NOT NULL AND NOT is_done;

-- "What waits for this task" is asked on every task row (blocks / downstream counts).
CREATE INDEX IF NOT EXISTS idx_todo_dependencies_depends_on ON todo_dependencies(depends_on_id);

-- One alert of a kind per task per day at most (follow-up due, escalation). Older rows only stop repeats.
CREATE TABLE IF NOT EXISTS workflow_alerts (
  todo_id INTEGER NOT NULL,
  kind VARCHAR(20) NOT NULL,
  day DATE NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (todo_id, kind, day)
);
