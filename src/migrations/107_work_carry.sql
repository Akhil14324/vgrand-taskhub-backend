-- Automatic work carry-forward and daily follow-up (2026-12-17).
-- When a department task (or step) is not finished at the end of the day and should go on tomorrow, one row records
-- where it stopped. The next morning the person responsible is reminded of it, in the afternoon they are nudged if it
-- was not touched, and after a few days in a row the people above them hear of it. Nobody has to make a new task.
CREATE TABLE IF NOT EXISTS work_carry (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  day DATE NOT NULL,                 -- the day the work stopped
  to_day DATE NOT NULL,              -- the day it goes on (the reminder day)
  person_id INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- who is reminded
  reason TEXT NOT NULL,              -- stopped | in_progress | due | overdue
  note TEXT,                         -- where it stopped (from "Stop for today")
  next_step TEXT,                    -- what comes next
  streak INTEGER NOT NULL DEFAULT 1, -- days in a row it has been carried
  stopped_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reminded_at TIMESTAMPTZ,
  followed_at TIMESTAMPTZ,
  escalated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (todo_id, day)
);
CREATE INDEX IF NOT EXISTS work_carry_todo_idx ON work_carry (todo_id, day DESC);
CREATE INDEX IF NOT EXISTS work_carry_due_idx ON work_carry (to_day) WHERE reminded_at IS NULL;

CREATE TABLE IF NOT EXISTS carry_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO carry_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
