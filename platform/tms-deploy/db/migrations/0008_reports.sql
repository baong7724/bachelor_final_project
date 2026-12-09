-- 0008_reports.sql — frozen daily reports from official runs (a new revision when late
-- data changes a closed day) and per-model online scores for the leaderboard.
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS daily_reports (
  report_date       DATE NOT NULL,
  forecast_type     TEXT NOT NULL,
  revision          INT  NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('provisional', 'final')),
  completeness      REAL NOT NULL,
  n_forecast        INT  NOT NULL DEFAULT 0,
  n_points          INT  NOT NULL DEFAULT 0,
  n_curtailed       INT  NOT NULL DEFAULT 0,
  sum_ape           DOUBLE PRECISION,
  mape              DOUBLE PRECISION,
  threshold         DOUBLE PRECISION NOT NULL,
  pass              BOOLEAN,
  energy_pred_mwh   DOUBLE PRECISION,
  energy_actual_mwh DOUBLE PRECISION,
  model_versions    TEXT[] NOT NULL DEFAULT '{}',
  fallback_slots    INT  NOT NULL DEFAULT 0,
  detail            JSONB,
  generated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (report_date, forecast_type, revision)
);

CREATE TABLE IF NOT EXISTS model_daily_scores (
  score_date    DATE NOT NULL,
  model_version TEXT NOT NULL,
  forecast_type TEXT NOT NULL,
  purpose       TEXT NOT NULL,
  n_points      INT  NOT NULL,
  sum_ape       DOUBLE PRECISION,
  mape          DOUBLE PRECISION,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (score_date, model_version, forecast_type)
);
CREATE INDEX IF NOT EXISTS idx_model_daily_scores_type_date
  ON model_daily_scores (forecast_type, score_date DESC);

DROP VIEW IF EXISTS monthly_mape;
DROP VIEW IF EXISTS daily_mape;
DROP VIEW IF EXISTS forecast_actuals;
ALTER TABLE forecast_runs DROP COLUMN IF EXISTS shadow;
