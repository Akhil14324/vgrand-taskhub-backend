-- Migration: 112_task_quotes_decisions.sql
-- Quotes (what a vendor offered for a work category or task) and decisions (a question with options and the answer),
-- for the Departments screen (routes/taskQuotes.js, routes/taskDecisions.js). Additive only.
-- Selecting a quote records the vendor on the task; it never ticks a step or finishes anything.

CREATE TABLE IF NOT EXISTS task_quotes (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  vendor_name VARCHAR(160) NOT NULL DEFAULT '',
  title VARCHAR(300) NOT NULL DEFAULT '',
  amount_text VARCHAR(200),
  amount_rupees NUMERIC(16, 2),
  gst_included BOOLEAN,
  quote_date DATE,
  quote_date_text VARCHAR(60),
  valid_until DATE,
  status VARCHAR(12) NOT NULL DEFAULT 'received'
    CHECK (status IN ('awaited', 'received', 'shortlisted', 'selected', 'rejected', 'expired')),
  in_bank_report BOOLEAN NOT NULL DEFAULT FALSE,
  next_step TEXT,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  follow_up DATE,
  notes TEXT,
  source TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  selected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  selected_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_task_quotes_todo ON task_quotes (todo_id);
CREATE INDEX IF NOT EXISTS idx_task_quotes_vendor ON task_quotes (vendor_id) WHERE vendor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_task_quotes_followup ON task_quotes (follow_up) WHERE follow_up IS NOT NULL;

-- A quote's files are ordinary task files (todo_attachments), tagged with the quote they belong to.
ALTER TABLE todo_attachments ADD COLUMN IF NOT EXISTS quote_id INTEGER REFERENCES task_quotes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_todo_attachments_quote ON todo_attachments (quote_id) WHERE quote_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_decisions (
  id SERIAL PRIMARY KEY,
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  chosen TEXT,
  reason TEXT,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided', 'reopened')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_task_decisions_todo ON task_decisions (todo_id);

-- Only the server reads these (see 087_lock_down_public_tables.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE task_quotes ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE task_decisions ENABLE ROW LEVEL SECURITY';
  END IF;
END $$;
