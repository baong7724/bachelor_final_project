-- 0009_report_quality.sql — forecast coverage and error shape of each frozen day.
-- n_expected: daytime slots (cos_zenith > 0) that have an actual; coverage of the
--   official forecast = (n_points + n_curtailed) / n_expected.
-- status 'incomplete': actuals are complete but the official forecast missed > 5% of slots
--   (recorded, never final; QĐ67 grading of the covered points is unchanged).
-- sum_err: Σ(pred − actual) MW on graded points → bias = sum_err / n_points.
-- Reports written before this migration have n_expected NULL; reporting re-closes them once.
-- Idempotent: safe to re-run.

ALTER TABLE daily_reports
  ADD COLUMN IF NOT EXISTS n_expected INT,
  ADD COLUMN IF NOT EXISTS sum_err    DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS max_ape    DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS max_ape_ts TIMESTAMPTZ;

ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_status_check;
ALTER TABLE daily_reports ADD CONSTRAINT daily_reports_status_check
  CHECK (status IN ('provisional', 'final', 'incomplete'));
