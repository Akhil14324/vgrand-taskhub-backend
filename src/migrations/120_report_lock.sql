-- The daily lock: which days have been closed, and whether a person's row was written after the fact.
CREATE TABLE IF NOT EXISTS report_locks (
  day       DATE PRIMARY KEY,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE daily_report_days ADD COLUMN IF NOT EXISTS filled_late BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE report_locks ENABLE ROW LEVEL SECURITY;
