-- When a person last changed a task. `updated_at` is also bumped by reminder and overdue stamps, so it cannot say this.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS acted_at TIMESTAMPTZ;
CREATE OR REPLACE FUNCTION todos_acted_at() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.title, NEW.notes, NEW.status, NEW.is_done, NEW.due_date, NEW.due_time, NEW.deadline_date, NEW.start_date, NEW.assignee_id, NEW.workflow)
     IS DISTINCT FROM ROW(OLD.title, OLD.notes, OLD.status, OLD.is_done, OLD.due_date, OLD.due_time, OLD.deadline_date, OLD.start_date, OLD.assignee_id, OLD.workflow) THEN
    NEW.acted_at := NOW();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_todos_acted_at ON todos;
CREATE TRIGGER trg_todos_acted_at BEFORE UPDATE ON todos FOR EACH ROW EXECUTE FUNCTION todos_acted_at();

-- What has been said about a stretch of inaction: one notice to the person, then one to the people above.
CREATE TABLE IF NOT EXISTS followup_state (
  todo_id     INTEGER PRIMARY KEY REFERENCES todos(id) ON DELETE CASCADE,
  since       DATE NOT NULL,          -- the last day anything happened
  notified_on DATE,
  escalated_on DATE
);
ALTER TABLE followup_state ENABLE ROW LEVEL SECURITY;
