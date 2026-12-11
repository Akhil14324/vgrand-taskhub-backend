-- Mandatory review: who actually decided a review round (the chosen reviewer or a manager of the task) and the files
-- sent with it. New columns only; no existing task or review is changed.
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS decided_by_name TEXT;
ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS attachment_ids JSONB NOT NULL DEFAULT '[]';
