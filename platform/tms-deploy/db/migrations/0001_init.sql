-- 0001_init.sql — solar forecasting platform schema (DESIGN_PLAN §3.1).
-- Raw SQL owns hypertables + continuous aggregates; ORMs own only plain tables.
-- Idempotent: safe to re-run on boot.

CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 3.1.1 Measurements (hypertable, 15/30-min) ---------------------------------
CREATE TABLE IF NOT EXISTS measurements (
  ts                 TIMESTAMPTZ      NOT NULL,
  resolution_min     SMALLINT         NOT NULL,
  p_thuc_phat_mw     DOUBLE PRECISION,
  ghi DOUBLE PRECISION, dni DOUBLE PRECISION, dhi DOUBLE PRECISION, gti DOUBLE PRECISION,
  cos_zenith DOUBLE PRECISION, air_temp DOUBLE PRECISION, cloud_opacity DOUBLE PRECISION,
  relative_humidity DOUBLE PRECISION, precipitable_water DOUBLE PRECISION,
  precipitation_rate DOUBLE PRECISION,
  weather_type       TEXT,
  source             TEXT             NOT NULL,   -- 'scada' | 'excel' | 'api'
  is_observed        BOOLEAN          NOT NULL DEFAULT TRUE,
  dataset_version    TEXT,
  ingested_at        TIMESTAMPTZ      NOT NULL DEFAULT now(),
  PRIMARY KEY (ts, resolution_min, source)
);
SELECT create_hypertable('measurements', 'ts', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_measurements_ts ON measurements (ts DESC);

-- 3.1.2 Issue-time weather forecasts (closes the oracle-weather gap) ----------
CREATE TABLE IF NOT EXISTS weather_forecasts (
  issued_at TIMESTAMPTZ NOT NULL,
  valid_at  TIMESTAMPTZ NOT NULL,
  provider  TEXT        NOT NULL,
  ghi DOUBLE PRECISION, dni DOUBLE PRECISION, dhi DOUBLE PRECISION, gti DOUBLE PRECISION,
  cos_zenith DOUBLE PRECISION, air_temp DOUBLE PRECISION, cloud_opacity DOUBLE PRECISION,
  relative_humidity DOUBLE PRECISION, precipitable_water DOUBLE PRECISION,
  precipitation_rate DOUBLE PRECISION,
  PRIMARY KEY (issued_at, valid_at, provider)
);
SELECT create_hypertable('weather_forecasts', 'valid_at', if_not_exists => TRUE);

-- 3.1.3 Forecast runs & rows -------------------------------------------------
CREATE TABLE IF NOT EXISTS forecast_runs (
  id             UUID PRIMARY KEY,
  forecast_type  TEXT        NOT NULL,   -- 'D' | 'D1' | 'D2' | 'W1'
  origin_ts      TIMESTAMPTZ NOT NULL,
  model_version  TEXT        NOT NULL,
  weather_source TEXT        NOT NULL,   -- 'oracle' | 'forecast:<provider>'
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by     UUID
);
CREATE TABLE IF NOT EXISTS forecasts (
  run_id       UUID        NOT NULL REFERENCES forecast_runs(id) ON DELETE CASCADE,
  valid_ts     TIMESTAMPTZ NOT NULL,
  horizon_step INT         NOT NULL,
  p_pred_mw    DOUBLE PRECISION NOT NULL,
  p10_mw DOUBLE PRECISION, p50_mw DOUBLE PRECISION, p90_mw DOUBLE PRECISION,
  PRIMARY KEY (run_id, valid_ts)
);
SELECT create_hypertable('forecasts', 'valid_ts', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_forecasts_type_valid ON forecasts (valid_ts DESC);

-- 3.1.4 Versioning & registry mirror -----------------------------------------
CREATE TABLE IF NOT EXISTS dataset_versions (
  version        TEXT PRIMARY KEY,
  dvc_hash       TEXT,
  source         TEXT,
  row_from       TIMESTAMPTZ,
  row_to         TIMESTAMPTZ,
  row_count      INTEGER,
  feature_config JSONB,
  created_at     TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS model_versions (
  version         TEXT PRIMARY KEY,
  mlflow_run_id   TEXT,
  artifact_path   TEXT,
  algo            TEXT,
  forecast_type   TEXT,
  horizon_steps   INTEGER,
  dataset_version TEXT REFERENCES dataset_versions(version),
  code_commit     TEXT,
  metrics         JSONB,
  threshold_pass  BOOLEAN,
  stage           TEXT NOT NULL DEFAULT 'challenger', -- challenger|champion|archived
  created_at      TIMESTAMPTZ DEFAULT now()
);

-- 3.1.5 Ops -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ingestion_jobs (
  id            UUID PRIMARY KEY,
  source        TEXT,
  status        TEXT,
  rows_ok       INT,
  rows_rejected INT,
  report        JSONB,
  created_at    TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email   TEXT UNIQUE NOT NULL,
  pw_hash TEXT NOT NULL,
  role    TEXT NOT NULL DEFAULT 'operator'  -- operator|analyst|admin
);
CREATE TABLE IF NOT EXISTS audit_log (
  id     BIGSERIAL PRIMARY KEY,
  actor  UUID,
  action TEXT,
  entity TEXT,
  detail JSONB,
  at     TIMESTAMPTZ DEFAULT now()
);
