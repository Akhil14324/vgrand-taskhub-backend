-- Daily accountability settings (one row). Read at run time, so a change needs no redeploy.
CREATE TABLE IF NOT EXISTS report_settings (
  id         INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE report_settings ENABLE ROW LEVEL SECURITY;
