-- Rework and review comments. New columns and one new table; no existing task or review is changed.
-- On task_reviews: whether a round was sent back as 'rework' or 'push' (to tomorrow), the due date before and after a
-- push, and the description as it was when the work was sent.
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS decision_kind VARCHAR(10);
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS previous_due_date DATE;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS new_due_date DATE;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS submitted_notes TEXT;

-- The conversation between reviewer and employee. Rows are only ever added.
CREATE TABLE IF NOT EXISTS review_comments (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  review_id INTEGER REFERENCES task_reviews(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  role VARCHAR(10) NOT NULL CHECK (role IN ('employee', 'reviewer')),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS review_comments_todo_idx ON review_comments (todo_id, id);

-- Deleted along with a task, they are archived with it (migration 054) and come back from the recycle bin.
DROP TRIGGER IF EXISTS trg_archive_deleted ON review_comments;
CREATE TRIGGER trg_archive_deleted BEFORE DELETE ON review_comments
  FOR EACH ROW EXECUTE FUNCTION archive_deleted_row();
