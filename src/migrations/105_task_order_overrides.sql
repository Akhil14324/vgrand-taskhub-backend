-- Migration: 105_task_order_overrides.sql
-- Smart prioritisation (utils/prioritize.js). The order of a person's work is worked out on every request and never
-- stored; the only thing kept is a manager's change of a task's place, with the reason. One per task; removing it
-- (DELETE /api/todos/:id/order) gives the task back its worked-out place. Additive only.
CREATE TABLE IF NOT EXISTS task_order_overrides (
  todo_id INTEGER PRIMARY KEY REFERENCES todos(id) ON DELETE CASCADE,
  move VARCHAR(8) NOT NULL CHECK (move IN ('first', 'up', 'down', 'last')),
  reason TEXT NOT NULL,
  set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
