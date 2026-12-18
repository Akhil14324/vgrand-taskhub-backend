-- Photos and PDFs a reviewer attaches when asking for rework (or pushing to tomorrow). They are ordinary
-- todo_attachments rows of the task, stored where every other task file is (utils/uploads.js), marked with the round
-- of review they explain. While the reviewer is still writing they are drafts (draft = TRUE, seen by nobody); the
-- decision makes them visible and lists them on the round in decision_attachment_ids, so every rework cycle keeps
-- its own feedback and files. (100 and 101 are used on another branch.)
ALTER TABLE todo_attachments ADD COLUMN IF NOT EXISTS review_id INTEGER REFERENCES task_reviews(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_todo_attachments_review ON todo_attachments (review_id) WHERE review_id IS NOT NULL;

ALTER TABLE task_reviews ADD COLUMN IF NOT EXISTS decision_attachment_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
