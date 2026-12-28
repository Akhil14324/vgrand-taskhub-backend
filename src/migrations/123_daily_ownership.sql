-- "On your plate today": what a person said about each task that day, 'own' or 'not_today' (with why).
CREATE TABLE IF NOT EXISTS daily_ownership (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     DATE NOT NULL,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  stance  VARCHAR(10) NOT NULL CHECK (stance IN ('own', 'not_today')),
  note    TEXT,
  at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, day, todo_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_ownership_day ON daily_ownership (day);
ALTER TABLE daily_ownership ENABLE ROW LEVEL SECURITY;
