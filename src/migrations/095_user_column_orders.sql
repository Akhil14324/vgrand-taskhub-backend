-- Each person's own left-to-right column order for a task table (one row per person per table view). One new
-- table: board columns, views and tasks are not touched, and one person's order never changes another's.
CREATE TABLE IF NOT EXISTS user_column_orders (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_key VARCHAR(80) NOT NULL,
  column_order JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, table_key)
);

-- Same lock-down as the other tables (migration 087_lock_down_public_tables): the server owns it and is not affected.
ALTER TABLE user_column_orders ENABLE ROW LEVEL SECURITY;
