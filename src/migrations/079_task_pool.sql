-- Task pool and scheduled tasks.
--
-- Task pool: leaders keep a backlog of work nobody owns yet (`pool_tasks`). People listed in `pool_people`
-- (interns, juniors) are kept topped up to `target_open` open tasks: when they fall below it, a job picks the
-- best-fitting backlog items for them (GPT when OPENAI_API_KEY is set, plain rules otherwise) and either
-- proposes them to a leader ('review' mode) or assigns them straight away ('auto' mode). Nothing is invented
-- by the AI: it only chooses among items a person wrote.
--
-- Scheduled tasks: a task for a named person that does not exist until `release_at`; at that moment a job
-- creates it normally, so it then appears on their board and they are notified.

CREATE TABLE IF NOT EXISTS pool_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mode VARCHAR(10) NOT NULL DEFAULT 'review' CHECK (mode IN ('review', 'auto')),
  last_run_at TIMESTAMPTZ,
  last_run_summary JSONB
);
INSERT INTO pool_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS pool_people (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  target_open SMALLINT NOT NULL DEFAULT 7 CHECK (target_open BETWEEN 1 AND 30),
  skills TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pool_tasks (
  id SERIAL PRIMARY KEY,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title VARCHAR(500) NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  board_id INTEGER REFERENCES boards(id) ON DELETE SET NULL,
  priority SMALLINT CHECK (priority BETWEEN 1 AND 4),
  size VARCHAR(10) NOT NULL DEFAULT 'medium' CHECK (size IN ('small', 'medium', 'large')),
  skills TEXT NOT NULL DEFAULT '',
  due_date DATE,
  due_in_days SMALLINT CHECK (due_in_days BETWEEN 0 AND 365),
  status VARCHAR(10) NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'proposed', 'claimed', 'assigned', 'cancelled')),
  proposed_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  proposed_reason TEXT,
  rejected_users INTEGER[] NOT NULL DEFAULT '{}',
  assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_reason TEXT,
  assigned_method VARCHAR(10),
  assigned_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  fail_count SMALLINT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pool_tasks_status ON pool_tasks(status, id);
CREATE INDEX IF NOT EXISTS idx_pool_tasks_todo ON pool_tasks(todo_id) WHERE todo_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id SERIAL PRIMARY KEY,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assignee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(500) NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  board_id INTEGER REFERENCES boards(id) ON DELETE SET NULL,
  priority SMALLINT CHECK (priority BETWEEN 1 AND 4),
  due_date DATE,
  due_in_days SMALLINT CHECK (due_in_days BETWEEN 0 AND 365),
  release_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'releasing', 'released', 'cancelled', 'failed')),
  claimed_at TIMESTAMPTZ,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  released_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due ON scheduled_tasks(release_at) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_assignee ON scheduled_tasks(assignee_id, status);
