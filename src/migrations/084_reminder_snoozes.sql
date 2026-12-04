-- "Snooze 10 min" on a reminder notification. One new table; no existing row or column is changed, so a snooze can never
-- move or cancel the reminder the person set on the to-do itself. A background job sends the reminder again when fire_at
-- arrives; sent_at is what makes that happen once.
CREATE TABLE IF NOT EXISTS reminder_snoozes (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fire_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reminder_snoozes_due ON reminder_snoozes (fire_at) WHERE sent_at IS NULL;
