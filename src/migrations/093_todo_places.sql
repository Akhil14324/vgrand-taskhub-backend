-- "Remind me at a place": each person can put one spot on a to-do and is reminded once when they reach it.
-- One new table; no existing row or column is changed. Saving the place again clears fired_at.
-- set_here: the spot was saved while standing on it, so it must not fire until the person has left and come back.
CREATE TABLE IF NOT EXISTS todo_places (
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  radius_m INTEGER NOT NULL DEFAULT 150,
  label VARCHAR(60),
  set_here BOOLEAN NOT NULL DEFAULT FALSE,
  fired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (todo_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_todo_places_waiting ON todo_places (user_id) WHERE fired_at IS NULL;
-- Same lock-down as the other tables: the server owns it and is not affected.
ALTER TABLE todo_places ENABLE ROW LEVEL SECURITY;
