-- Google Meet through the company's Google account. New tables only; no existing table or row is changed.
-- (todo_meetings from migration 046 belongs to the Meet button removed in November and is left as it is.)

-- The one organisation account meetings are made with. The refresh token is encrypted by the server
-- (AES-256-GCM, key in GOOGLE_TOKEN_KEY) and is never sent to the app.
CREATE TABLE IF NOT EXISTS google_org_account (
  id                SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  email             TEXT NOT NULL,
  hosted_domain     TEXT,
  refresh_token_enc TEXT,
  scopes            TEXT NOT NULL DEFAULT '',
  status            VARCHAR(12) NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked', 'disconnected')),
  last_error        TEXT,
  connected_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  connected_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One-time values that tie Google's answer to the administrator who started connecting.
CREATE TABLE IF NOT EXISTS google_oauth_states (
  nonce      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS meetings (
  meeting_id          SERIAL PRIMARY KEY,
  -- todos.id and boards.id (a project in the app). No foreign keys: the record of a meeting stays when its task is
  -- deleted, and links up again if the task is brought back.
  task_id             INTEGER,
  project_id          INTEGER,
  organizer_email     TEXT NOT NULL,
  meeting_title       TEXT NOT NULL,
  meeting_description TEXT NOT NULL DEFAULT '',
  participant_emails  TEXT[] NOT NULL DEFAULT '{}',
  participant_ids     INTEGER[] NOT NULL DEFAULT '{}',
  meeting_url         TEXT,
  google_event_id     TEXT UNIQUE,
  scheduled_start     TIMESTAMPTZ NOT NULL,
  scheduled_end       TIMESTAMPTZ NOT NULL,
  meeting_status      VARCHAR(12) NOT NULL DEFAULT 'creating' CHECK (meeting_status IN ('creating', 'scheduled', 'cancelled', 'failed')),
  created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Sent by the app with each new meeting, so a repeated request never makes a second one.
  request_key         TEXT,
  CHECK (scheduled_end > scheduled_start),
  UNIQUE (created_by, request_key)
);
CREATE INDEX IF NOT EXISTS idx_meetings_task ON meetings (task_id);
CREATE INDEX IF NOT EXISTS idx_meetings_project ON meetings (project_id);
CREATE INDEX IF NOT EXISTS idx_meetings_start ON meetings (scheduled_start);

-- Supabase also serves public tables over its own REST API. With row security on and no policies, only the server
-- (which owns the tables) can read them.
ALTER TABLE google_org_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE google_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE meetings ENABLE ROW LEVEL SECURITY;
