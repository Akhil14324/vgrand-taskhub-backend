-- Each person's own filter for each group of a board (one row per person, board and group). One new table: tasks,
-- board columns, groups and views are not touched, and one person's filter never changes what another sees.
CREATE TABLE IF NOT EXISTS user_group_filters (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_key VARCHAR(80) NOT NULL,
  group_key VARCHAR(160) NOT NULL,
  filter JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, table_key, group_key)
);
