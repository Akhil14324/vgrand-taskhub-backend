-- Each person's own sorting for a task table (one row per person per table view): the board-level sort and any
-- group's own sort. One new table: tasks, board columns and views are not touched, and one person's sorting never
-- changes another's.
CREATE TABLE IF NOT EXISTS user_sort_preferences (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_key VARCHAR(80) NOT NULL,
  prefs JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, table_key)
);

-- Same lock-down as the other tables (migration 087_lock_down_public_tables): the server owns it and is not affected.
ALTER TABLE user_sort_preferences ENABLE ROW LEVEL SECURITY;
