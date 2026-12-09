-- 0004_schedules_shadow.sql — continuous pipeline config in the DB.
-- * forecast_schedules: what the scheduler issues/retrains/refreshes, editable from the UI.
-- * shadow runs: forecasts by a pinned (non-champion) model, kept out of official reports.
-- * lookback_steps: 0 = weather-only model (needs no recent measurements).
-- Idempotent: safe to re-run.
\if :{?pmax}
\else
  \set pmax 40
\endif

ALTER TABLE forecast_runs ADD COLUMN IF NOT EXISTS shadow BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE model_versions ADD COLUMN IF NOT EXISTS lookback_steps INT;  -- NULL = legacy 48

CREATE TABLE IF NOT EXISTS forecast_schedules (
  id             SERIAL PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('forecast', 'retrain', 'weather')),
  forecast_type  TEXT CHECK (forecast_type IN ('D', 'D1', 'D2')),
  every_minutes  INT CHECK (every_minutes >= 5),
  at_times       TEXT,                 -- plant-local "HH:MM,HH:MM"; overrides every_minutes
  model_version  TEXT REFERENCES model_versions(version) ON DELETE CASCADE, -- NULL = champion
  weather_source TEXT NOT NULL DEFAULT 'forecast:openmeteo',
  params         JSONB NOT NULL DEFAULT '{}',  -- retrain: holdout_days, n_estimators, auto_promote, lookback
  enabled        BOOLEAN NOT NULL DEFAULT true,
  last_run_at    TIMESTAMPTZ,
  last_status    TEXT,
  last_message   TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (every_minutes IS NOT NULL OR at_times IS NOT NULL),
  CHECK (kind = 'weather' OR forecast_type IS NOT NULL)
);

-- Defaults follow QĐ67 / NSMO 4889: intraday rolling, D+1/D+2 before 08:00 and 15:00,
-- weather refreshed hourly, weekly retrain gated on new data + champion comparison.
INSERT INTO forecast_schedules (kind, forecast_type, every_minutes, at_times, params)
SELECT * FROM (VALUES
  ('weather',  NULL, 60,    NULL,          '{}'::jsonb),
  ('forecast', 'D',  30,    NULL,          '{}'),
  ('forecast', 'D1', NULL,  '07:30,14:30', '{}'),
  ('forecast', 'D2', NULL,  '07:30,14:30', '{}'),
  ('retrain',  'D',  10080, NULL,          '{"auto_promote": true, "min_new_days": 7}'),
  ('retrain',  'D1', 10080, NULL,          '{"auto_promote": true, "min_new_days": 7}'),
  ('retrain',  'D2', 10080, NULL,          '{"auto_promote": true, "min_new_days": 7}')
) v(kind, forecast_type, every_minutes, at_times, params)
WHERE NOT EXISTS (SELECT 1 FROM forecast_schedules);

-- Official views ignore shadow runs.
CREATE OR REPLACE VIEW forecast_actuals AS
SELECT DISTINCT ON (r.forecast_type, f.valid_ts)
  r.forecast_type, f.valid_ts, f.run_id, r.origin_ts, r.weather_source,
  f.horizon_step, f.p_pred_mw, a.p_thuc_phat_mw AS p_actual_mw, a.cos_zenith
FROM forecasts f
JOIN forecast_runs r ON r.id = f.run_id AND r.status = 'succeeded' AND NOT r.shadow
LEFT JOIN LATERAL (
  SELECT m.p_thuc_phat_mw, m.cos_zenith FROM measurements m
  WHERE m.ts = f.valid_ts AND m.is_observed ORDER BY m.ingested_at DESC LIMIT 1
) a ON TRUE
ORDER BY r.forecast_type, f.valid_ts, r.origin_ts DESC, r.created_at DESC;

-- Model comparison: per model, latest run per valid_ts.
CREATE INDEX IF NOT EXISTS idx_forecast_runs_model_origin
  ON forecast_runs (forecast_type, model_version, origin_ts DESC) WHERE status = 'succeeded';
