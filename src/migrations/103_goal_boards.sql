-- Migration: 103_goal_boards.sql
-- Goal-based department boards: Company goal -> Department -> Goal (+ deadline) -> Tasks -> Sub-tasks.
-- Builds on the goals of migration 038 and the departments of migration 079; nothing parallel is created.
-- Additive only: three new columns on goals and three new tables. No task, department, review or history row is changed,
-- and completed or archived work is never touched by anything here.

-- A department goal is a business goal with a department. A goal may serve a company (strategic) goal.
ALTER TABLE goals ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL;
ALTER TABLE goals ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES goals(id) ON DELETE SET NULL;
-- Words that point at this goal ("social media, seo, leads"): what the restructure preview matches tasks with.
ALTER TABLE goals ADD COLUMN IF NOT EXISTS keywords VARCHAR(400) NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_goals_department ON goals(department_id) WHERE department_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_goals_parent ON goals(parent_id) WHERE parent_id IS NOT NULL;

-- Which goal a task serves. todo_id is the key, so a task sits under one goal at most and can never be listed twice.
-- Its sub-tasks follow it. No foreign key to todos on purpose (as task_classifications): a task brought back from the
-- recycle bin keeps its goal.
CREATE TABLE IF NOT EXISTS goal_tasks (
  todo_id INTEGER PRIMARY KEY,
  goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- manual (someone put it there), created (added from the goal), restructure (a confirmed restructure run)
  source VARCHAR(12) NOT NULL DEFAULT 'manual',
  run_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_goal_tasks_goal ON goal_tasks(goal_id);

-- Restructure runs: a person previewed where unfinished tasks would go and confirmed it. Every change a run made is
-- listed with what was there before, so the run can be undone.
CREATE TABLE IF NOT EXISTS goal_restructure_runs (
  id SERIAL PRIMARY KEY,
  run_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  linked INTEGER NOT NULL DEFAULT 0,
  placed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  undone_at TIMESTAMPTZ,
  undone_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS goal_restructure_items (
  run_id INTEGER NOT NULL REFERENCES goal_restructure_runs(id) ON DELETE CASCADE,
  todo_id INTEGER NOT NULL,
  goal_id INTEGER NOT NULL,
  -- Set when the run also gave the task its department (it had none); the classification row as it was before
  -- (NULL = there was no row), put back on undo.
  department_id INTEGER,
  prev_classification JSONB,
  PRIMARY KEY (run_id, todo_id)
);
CREATE INDEX IF NOT EXISTS idx_goal_restructure_items_todo ON goal_restructure_items(todo_id);

-- The goal a task serves: its own, else the nearest main task's (a sub-task belongs to its task's goal).
CREATE OR REPLACE FUNCTION task_goal(p_todo INTEGER) RETURNS INTEGER LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_id, 0 AS depth FROM todos t WHERE t.id = p_todo
    UNION ALL
    SELECT p.id, p.parent_id, up.depth + 1 FROM todos p JOIN up ON p.id = up.parent_id WHERE up.depth < 20
  )
  SELECT gt.goal_id FROM up JOIN goal_tasks gt ON gt.todo_id = up.id ORDER BY up.depth LIMIT 1
$$;
