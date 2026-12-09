-- 0006_intake.sql — public ingest API: machine clients with hashed keys, idempotent batches.
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS api_clients (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  scopes       TEXT[] NOT NULL DEFAULT '{ingest:write}',
  revoked_at   TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE ingestion_jobs
  ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES api_clients(id),
  ADD COLUMN IF NOT EXISTS batch_id  TEXT,
  ADD COLUMN IF NOT EXISTS ts_from   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ts_to     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS late_days DATE[];

CREATE UNIQUE INDEX IF NOT EXISTS uq_ingestion_batch
  ON ingestion_jobs (client_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_client_created
  ON ingestion_jobs (client_id, created_at DESC);
