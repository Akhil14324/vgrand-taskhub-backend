-- One row per person per day, and every item of that day's report with the reason it was not finished.
CREATE TABLE IF NOT EXISTS daily_report_days (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  status       VARCHAR(10) NOT NULL CHECK (status IN ('sent', 'missed')),
  submitted_at TIMESTAMPTZ,
  locked_at    TIMESTAMPTZ,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS daily_report_items (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  todo_id      INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  text         TEXT NOT NULL,
  done         BOOLEAN NOT NULL DEFAULT FALSE,
  reason       TEXT,
  next_step    TEXT,
  carried_days INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_daily_report_items_day ON daily_report_items (user_id, day);
ALTER TABLE daily_report_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_report_items ENABLE ROW LEVEL SECURITY;
