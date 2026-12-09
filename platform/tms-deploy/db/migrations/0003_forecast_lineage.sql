-- 0003_forecast_lineage.sql — operational forecasting + MLOps registry.
-- Forecast runs become immutable, lineage-carrying records issued BEFORE actuals
-- exist; actuals are joined at report time. Idempotent: safe to re-run.
\if :{?pmax}
\else
  \set pmax 40
\endif

-- Run lifecycle + lineage ----------------------------------------------------
ALTER TABLE forecast_runs
  ADD COLUMN IF NOT EXISTS status            TEXT NOT NULL DEFAULT 'succeeded', -- running|succeeded|failed
  ADD COLUMN IF NOT EXISTS error             TEXT,
  ADD COLUMN IF NOT EXISTS horizon_steps     INT,
  ADD COLUMN IF NOT EXISTS dataset_version   TEXT,
  ADD COLUMN IF NOT EXISTS weather_issued_at TIMESTAMPTZ,   -- oldest vintage used
  ADD COLUMN IF NOT EXISTS data_cutoff_at    TIMESTAMPTZ,   -- last observed history used
  ADD COLUMN IF NOT EXISTS idempotency_key   TEXT,
  ADD COLUMN IF NOT EXISTS trigger           TEXT NOT NULL DEFAULT 'manual', -- manual|schedule|backfill
  ADD COLUMN IF NOT EXISTS finished_at       TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS uq_forecast_runs_idem ON forecast_runs (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
-- Report hot path: "latest succeeded run of type T issued before X".
CREATE INDEX IF NOT EXISTS idx_forecast_runs_type_origin
  ON forecast_runs (forecast_type, origin_ts DESC) WHERE status = 'succeeded';

-- Weather vintage lookup: newest issue <= origin for each valid_at.
CREATE INDEX IF NOT EXISTS idx_weather_provider_valid_issued
  ON weather_forecasts (provider, valid_at, issued_at DESC);

-- Actual precedence join (latest ingested observed row per ts).
CREATE INDEX IF NOT EXISTS idx_measurements_ts_ingested
  ON measurements (ts, ingested_at DESC) WHERE is_observed;

-- Dataset / model lineage ----------------------------------------------------
ALTER TABLE dataset_versions
  ADD COLUMN IF NOT EXISTS rows_rejected INT,
  ADD COLUMN IF NOT EXISTS kind          TEXT;  -- measurements|weather|training_snapshot

ALTER TABLE model_versions
  ADD COLUMN IF NOT EXISTS weather_mode  TEXT,          -- oracle|forecast:<provider>
  ADD COLUMN IF NOT EXISTS train_from    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS train_to      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS holdout_from  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS holdout_to    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS parent_version TEXT,
  ADD COLUMN IF NOT EXISTS promoted_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notes         TEXT;
-- At most one champion per forecast type.
CREATE UNIQUE INDEX IF NOT EXISTS uq_model_champion_per_type
  ON model_versions (forecast_type) WHERE stage = 'champion';

CREATE TABLE IF NOT EXISTS training_jobs (
  id            UUID PRIMARY KEY,
  forecast_type TEXT        NOT NULL,
  status        TEXT        NOT NULL DEFAULT 'queued', -- queued|running|succeeded|failed
  params        JSONB,
  result        JSONB,
  error         TEXT,
  model_version TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_training_jobs_created ON training_jobs (created_at DESC);

INSERT INTO model_versions (version, algo, forecast_type, stage)
SELECT v.version, 'ExtraTreesRegressor', v.ftype, 'champion'
FROM (VALUES ('mv-D-oracle','D'), ('mv-D1-oracle','D1'), ('mv-D2-oracle','D2')) AS v(version, ftype)
WHERE NOT EXISTS (SELECT 1 FROM model_versions m WHERE m.forecast_type = v.ftype AND m.stage = 'champion')
ON CONFLICT (version) DO NOTHING;

-- Baselines: real artifact paths, honest metric provenance (research oracle
-- benchmark, NOT operational QĐ67). Holdout metrics come from the first retrain.
UPDATE model_versions SET
  artifact_path = CASE forecast_type
    WHEN 'D'  THEN 'extra_trees_oracle_weather.joblib'
    WHEN 'D1' THEN 'extra_trees_next_day_oracle.joblib'
    WHEN 'D2' THEN 'extra_trees_next_two_day_oracle.joblib' END,
  horizon_steps = CASE forecast_type WHEN 'D' THEN 8 WHEN 'D1' THEN 48 WHEN 'D2' THEN 96 END,
  weather_mode  = 'oracle',
  metrics       = jsonb_build_object('protocol', 'research_oracle_weather',
                    'note', 'baseline nghiên cứu, thời tiết oracle; chưa phải MAPE vận hành QĐ67'),
  threshold_pass = NULL,
  notes = 'baseline import từ solarpower/models'
WHERE version IN ('mv-D-oracle', 'mv-D1-oracle', 'mv-D2-oracle')
  AND (artifact_path IS NULL OR artifact_path = '');

-- Fix 0002 views: QĐ67 daytime mask is cos_zenith > 0, one run per valid_ts
-- (latest succeeded issue before the valid time), latest actual per ts.
CREATE OR REPLACE VIEW forecast_actuals AS
SELECT DISTINCT ON (r.forecast_type, f.valid_ts)
  r.forecast_type, f.valid_ts, f.run_id, r.origin_ts, r.weather_source,
  f.horizon_step, f.p_pred_mw, a.p_thuc_phat_mw AS p_actual_mw, a.cos_zenith
FROM forecasts f
JOIN forecast_runs r ON r.id = f.run_id AND r.status = 'succeeded'
LEFT JOIN LATERAL (
  SELECT m.p_thuc_phat_mw, m.cos_zenith FROM measurements m
  WHERE m.ts = f.valid_ts AND m.is_observed ORDER BY m.ingested_at DESC LIMIT 1
) a ON TRUE
ORDER BY r.forecast_type, f.valid_ts, r.origin_ts DESC, r.created_at DESC;

CREATE OR REPLACE VIEW daily_mape AS
SELECT time_bucket('1 day', valid_ts) AS day, forecast_type,
       count(*) AS n,
       avg(abs(p_pred_mw - p_actual_mw) / :pmax * 100) AS mape
FROM forecast_actuals
WHERE p_actual_mw IS NOT NULL AND cos_zenith > 0
GROUP BY day, forecast_type;
