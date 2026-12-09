"""Lớp truy cập dữ liệu (SQLite). Schema bám theo DESIGN_PLAN §3.1.

Dùng SQLite cho giai đoạn giao tính năng lõi; schema và repository tách khỏi
domain nên có thể chuyển sang PostgreSQL/TimescaleDB mà không đổi tầng nghiệp vụ.
"""
from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from typing import Iterator

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS measurements (
  ts                TEXT NOT NULL,
  resolution_min    INTEGER NOT NULL,
  p_thuc_phat_mw    REAL,
  ghi REAL, dni REAL, dhi REAL, gti REAL, cos_zenith REAL,
  air_temp REAL, cloud_opacity REAL, relative_humidity REAL,
  precipitable_water REAL, precipitation_rate REAL,
  weather_type      TEXT,
  source            TEXT NOT NULL,
  is_observed       INTEGER NOT NULL DEFAULT 1,
  dataset_version   TEXT,
  ingested_at       TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ts, resolution_min, source)
);
CREATE INDEX IF NOT EXISTS idx_measurements_ts ON measurements(ts);

CREATE TABLE IF NOT EXISTS dataset_versions (
  version     TEXT PRIMARY KEY,
  source      TEXT,
  row_from    TEXT,
  row_to      TEXT,
  row_count   INTEGER,
  checksum    TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS model_versions (
  version         TEXT PRIMARY KEY,
  artifact_path   TEXT NOT NULL,
  algo            TEXT,
  forecast_type   TEXT,
  horizon_steps   INTEGER,
  dataset_version TEXT,
  metrics         TEXT,          -- JSON
  threshold_pass  INTEGER,
  stage           TEXT NOT NULL DEFAULT 'challenger',  -- challenger|champion|archived
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS forecast_runs (
  id             TEXT PRIMARY KEY,
  forecast_type  TEXT NOT NULL,
  origin_ts      TEXT NOT NULL,
  model_version  TEXT NOT NULL,
  weather_source TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS forecasts (
  run_id       TEXT NOT NULL REFERENCES forecast_runs(id),
  valid_ts     TEXT NOT NULL,
  horizon_step INTEGER NOT NULL,
  p_pred_mw    REAL NOT NULL,
  PRIMARY KEY (run_id, valid_ts)
);
CREATE INDEX IF NOT EXISTS idx_forecasts_valid ON forecasts(valid_ts);

CREATE TABLE IF NOT EXISTS ingestion_jobs (
  id            TEXT PRIMARY KEY,
  source        TEXT,
  status        TEXT,
  rows_ok       INTEGER,
  rows_rejected INTEGER,
  report        TEXT,            -- JSON
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with connect() as conn:
        conn.executescript(SCHEMA)
