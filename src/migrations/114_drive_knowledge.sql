-- Drive knowledge (migration 114): a searchable index of the text of the company's Google Drive files.
-- Only extracted text, chunks, embeddings and metadata are stored, never the files. Additive and safe to run twice.
-- pgvector is optional: when the extension cannot be created the tables are still made without the embedding column
-- and search falls back to keywords only (the app logs a warning at start-up).

DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS vector;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pgvector is not available (%): Drive knowledge will search by keywords only', SQLERRM;
  END;
END $$;

CREATE TABLE IF NOT EXISTS knowledge_sources (
  id SERIAL PRIMARY KEY,
  folder_id TEXT NOT NULL UNIQUE,
  name TEXT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE SET NULL,
  page_token TEXT,
  last_synced_at TIMESTAMPTZ,
  last_full_sync_at TIMESTAMPTZ,
  last_error TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS knowledge_files (
  file_id TEXT PRIMARY KEY,
  source_id INTEGER REFERENCES knowledge_sources(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime_type TEXT,
  path TEXT,
  web_link TEXT,
  modified_time TIMESTAMPTZ,
  md5_or_version TEXT,
  size_bytes BIGINT,
  business_id INTEGER,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'indexed', 'skipped', 'failed', 'deleted')),
  error TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  kind VARCHAR(20),
  vendor TEXT,
  doc_date DATE,
  summary TEXT,
  extracted_chars INTEGER,
  chunk_count INTEGER,
  tokens_in INTEGER,
  tokens_out INTEGER,
  cost_usd NUMERIC(12, 6),
  indexed_version TEXT,
  indexed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_knowledge_files_status ON knowledge_files (status);
CREATE INDEX IF NOT EXISTS idx_knowledge_files_source ON knowledge_files (source_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_files_business ON knowledge_files (business_id);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id BIGSERIAL PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES knowledge_files(file_id) ON DELETE CASCADE,
  chunk_no INTEGER NOT NULL,
  text TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
  UNIQUE (file_id, chunk_no)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_tsv ON knowledge_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_file ON knowledge_chunks (file_id);

-- The embedding column and its HNSW index exist only where pgvector does.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'ALTER TABLE knowledge_chunks ADD COLUMN IF NOT EXISTS embedding vector(1536)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding ON knowledge_chunks USING hnsw (embedding vector_cosine_ops)';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS knowledge_runs (
  id SERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  files_seen INTEGER NOT NULL DEFAULT 0,
  files_indexed INTEGER NOT NULL DEFAULT 0,
  files_failed INTEGER NOT NULL DEFAULT 0,
  tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  notes TEXT
);

-- Every OpenAI call made for indexing and for answers about documents: the real spend.
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  purpose VARCHAR(30) NOT NULL,
  model VARCHAR(80),
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  file_id TEXT,
  run_id INTEGER,
  user_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_at ON ai_usage (at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE knowledge_sources ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE knowledge_files ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE knowledge_runs ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY';
  END IF;
END $$;
