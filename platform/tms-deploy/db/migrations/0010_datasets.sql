-- 0010 — Dataset versions the user curates (kind = 'snapshot').
-- Before: every ingest batch (one per 30 min from the feeder) and every training run wrote
-- a row, so "pick a data version" meant scrolling thousands of hashes. Ingest batches stay
-- (kind 'measurements', lineage of what arrived, listed under Nhập liệu); a training data
-- version is now an explicit, named, frozen selection: a date range minus excluded days,
-- exported to /registry/datasets/<version>.csv.gz with its sha256. Every model links to one.
ALTER TABLE dataset_versions
  ADD COLUMN IF NOT EXISTS name        TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS spec        JSONB,  -- {from, to, exclude: [{from, to}]}, local dates, inclusive
  ADD COLUMN IF NOT EXISTS stats       JSONB,  -- days, daytime slots, coverage, curtailed, energy
  ADD COLUMN IF NOT EXISTS path        TEXT,
  ADD COLUMN IF NOT EXISTS created_by  TEXT;   -- 'system' for scheduled retrains, else the user

-- Names identify snapshots in the UI; unique among snapshots, case-insensitive.
CREATE UNIQUE INDEX IF NOT EXISTS uq_dataset_snapshot_name
  ON dataset_versions (lower(name)) WHERE kind = 'snapshot';
-- The list endpoint filters by kind and sorts newest first (thousands of batch rows).
CREATE INDEX IF NOT EXISTS idx_dataset_versions_kind_created
  ON dataset_versions (kind, created_at DESC);
-- "How many models were trained on this version" and the delete guard.
CREATE INDEX IF NOT EXISTS idx_model_versions_dataset
  ON model_versions (dataset_version);
