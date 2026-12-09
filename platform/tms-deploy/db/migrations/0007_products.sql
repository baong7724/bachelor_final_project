-- 0007_products.sql — every timetable slot issues one official run (champion or its
-- fallback) plus one shadow run per challenger; manual/backtest runs are analysis only.
-- Idempotent: safe to re-run.

ALTER TABLE forecast_runs
  ADD COLUMN IF NOT EXISTS purpose         TEXT NOT NULL DEFAULT 'official',
  ADD COLUMN IF NOT EXISTS slot_ts         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fallback_reason TEXT;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'forecast_runs' AND column_name = 'shadow') THEN
    UPDATE forecast_runs SET purpose = CASE
      WHEN shadow THEN 'shadow'
      WHEN trigger IN ('manual', 'backfill') THEN 'analysis'
      ELSE 'official' END;
  END IF;
END $$;

DO $$ BEGIN
  ALTER TABLE forecast_runs ADD CONSTRAINT forecast_runs_purpose_check
    CHECK (purpose IN ('official', 'shadow', 'analysis'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_official_per_slot
  ON forecast_runs (forecast_type, slot_ts) WHERE purpose = 'official' AND status = 'succeeded';
CREATE INDEX IF NOT EXISTS idx_forecast_runs_type_slot
  ON forecast_runs (forecast_type, slot_ts DESC) WHERE status = 'succeeded';

ALTER TABLE model_versions ADD COLUMN IF NOT EXISTS issue_gap_minutes INT NOT NULL DEFAULT 0;
UPDATE model_versions SET stage = 'candidate' WHERE stage = 'challenger';
UPDATE model_versions SET stage = 'retired' WHERE stage = 'archived';
ALTER TABLE model_versions ALTER COLUMN stage SET DEFAULT 'candidate';
DO $$ BEGIN
  ALTER TABLE model_versions ADD CONSTRAINT model_versions_stage_check
    CHECK (stage IN ('experiment', 'candidate', 'shadow', 'champion', 'retired', 'rejected'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'forecast_schedules' AND column_name = 'model_version') THEN
    UPDATE model_versions m SET stage = 'shadow'
      FROM forecast_schedules s
      WHERE s.model_version = m.version AND s.enabled AND m.stage NOT IN ('champion', 'rejected');
    DELETE FROM forecast_schedules WHERE model_version IS NOT NULL;
    ALTER TABLE forecast_schedules DROP COLUMN model_version;
  END IF;
END $$;
ALTER TABLE forecast_schedules DROP COLUMN IF EXISTS weather_source;

UPDATE forecast_schedules SET every_minutes = NULL, at_times = (
    SELECT string_agg(to_char(t, 'HH24:MI'), ',' ORDER BY t)
    FROM generate_series('2000-01-01 05:35'::timestamp, '2000-01-01 18:35', interval '30 min') t)
  WHERE kind = 'forecast' AND forecast_type = 'D' AND at_times IS NULL;
