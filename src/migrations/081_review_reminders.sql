-- Review notifications and 5-hour reminders. New columns and one new table; no existing row is changed.
-- On task_reviews: when the reviewers were first told, the time slot of the latest reminder (the next one is counted
-- from it) and how many reminders have gone out.
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0;

-- One row per person per notification round (0 = "new review", 1.. = reminders). The unique key is what makes a
-- reminder impossible to send twice, and the push columns let a failed device push be tried again.
CREATE TABLE IF NOT EXISTS review_notices (
  id SERIAL PRIMARY KEY,
  review_id INTEGER NOT NULL REFERENCES task_reviews(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cycle INTEGER NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  notification_id INTEGER,
  pushed_at TIMESTAMPTZ,
  push_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (review_id, user_id, cycle)
);
CREATE INDEX IF NOT EXISTS idx_review_notices_unpushed ON review_notices (created_at) WHERE pushed_at IS NULL;
