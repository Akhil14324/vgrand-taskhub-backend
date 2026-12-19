-- Each person's top three (2026-12-18).
-- The three are worked out on every request (services/plan.js `top`, shown first on My to-dos and read by the voice
-- assistant); this only remembers each person's last three, so that when a place frees (a task is finished, sent for
-- review or unblocked) the person is told once which task moved in. Nothing about the tasks themselves is stored here.
CREATE TABLE IF NOT EXISTS focus_slots (
  category_key TEXT PRIMARY KEY,      -- 'person:<user id>'
  business_id INTEGER,                -- unused (kept from the first, per-department version)
  department_id INTEGER REFERENCES departments(id) ON DELETE CASCADE,
  slots INTEGER[] NOT NULL DEFAULT '{}',  -- the three, in order
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS focus_slots_department ON focus_slots (department_id);

-- One "Number N in your top 3" message per task per day, even when a task drops out and comes back.
CREATE TABLE IF NOT EXISTS focus_notices (
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  PRIMARY KEY (todo_id, day)
);
