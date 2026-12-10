-- 0011 — P4 trainer worker + P5 model lifecycle (DESIGN_PLAN §3.5, §4.3–4.5).
-- Jobs are claimed by a separate trainer process (FOR UPDATE SKIP LOCKED), report progress,
-- and every model moves through experiment | candidate → shadow → champion | rejected with
-- the reason and the dates the online gate needs.

ALTER TABLE training_jobs
  ADD COLUMN IF NOT EXISTS progress   TEXT,         -- current step, shown live on Mô hình → Huấn luyện
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
-- The claim query: oldest queued job first.
CREATE INDEX IF NOT EXISTS idx_training_jobs_queued
  ON training_jobs (created_at) WHERE status = 'queued';

ALTER TABLE model_versions
  ADD COLUMN IF NOT EXISTS shadow_since  TIMESTAMPTZ,  -- start of the online evaluation period
  ADD COLUMN IF NOT EXISTS retired_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reject_reason TEXT;
-- Candidates from before the gates existed were never offline-gated: they become experiments
-- (a person puts them in shadow). Candidates the gate itself queued carry an offline-gate audit row.
UPDATE model_versions m SET stage = 'experiment' WHERE stage = 'candidate' AND NOT EXISTS (
  SELECT 1 FROM audit_log a WHERE a.entity = m.version AND a.action = 'model.stage' AND a.detail->>'actor' = 'offline-gate');
-- Shadows already running start their online period now: earlier days were never gated.
UPDATE model_versions SET shadow_since = now() WHERE stage = 'shadow' AND shadow_since IS NULL;

-- One row of automation settings (triggers, gates, training policy), edited on Mô hình → Tự động.
-- Missing keys fall back to the defaults in tms-inference/lifecycle.py.
CREATE TABLE IF NOT EXISTS pipeline_settings (
  id         BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  settings   JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO pipeline_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

-- The model history list reads audit rows by action prefix, newest first.
CREATE INDEX IF NOT EXISTS idx_audit_log_action_at ON audit_log (action, at DESC);
