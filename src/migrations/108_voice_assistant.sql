-- Voice assistant (2026-12-17): people run their day by talking, in their own language. No task data is kept here:
-- every change goes through the app's own endpoints, so it lands in todos and shows everywhere at once.

-- One row per person: the language they speak with the assistant (NULL = work it out from what they say) and when
-- they agreed to the microphone being used.
CREATE TABLE IF NOT EXISTS voice_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lang TEXT,
  speech_rate NUMERIC(3,2) NOT NULL DEFAULT 1.0,
  consent_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A conversation: the last few things said, the tasks just talked about ("the first one", "that work"), a change
-- waiting for a yes, and the answers to recent turns (so a turn sent twice is answered once).
CREATE TABLE IF NOT EXISTS voice_sessions (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lang TEXT,
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  focus JSONB NOT NULL DEFAULT '{}'::jsonb,
  pending JSONB,
  turns JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS voice_sessions_user_idx ON voice_sessions (user_id, updated_at DESC);

-- Every change asked for by voice: proposed, then confirmed and done, failed, cancelled or refused.
CREATE TABLE IF NOT EXISTS voice_audit_log (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id UUID,
  action_id UUID NOT NULL UNIQUE,
  tool TEXT NOT NULL,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
  args JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary TEXT,
  heard TEXT,
  lang TEXT,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'running', 'done', 'failed', 'cancelled', 'refused', 'expired')),
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS voice_audit_user_idx ON voice_audit_log (user_id, created_at DESC);

-- Only the server reads these (see 087_lock_down_public_tables.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE voice_profiles ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE voice_sessions ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE voice_audit_log ENABLE ROW LEVEL SECURITY';
  END IF;
END $$;
