"""Repository: đọc/ghi measurements, dataset & model versions, forecasts, jobs."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from typing import Any

import pandas as pd

from . import config, db

MEAS_COLS = [
    "ghi", "dni", "dhi", "gti", "cos_zenith", "air_temp", "cloud_opacity",
    "relative_humidity", "precipitable_water", "precipitation_rate",
]


# ---- measurements -----------------------------------------------------------
def upsert_measurements(conn: sqlite3.Connection, df: pd.DataFrame, source: str,
                        dataset_version: str) -> int:
    rows = []
    for ts, r in df.iterrows():
        rows.append((
            pd.Timestamp(ts).isoformat(), config.RESOLUTION_MIN,
            _f(r.get("p_thuc_phat_mw")),
            _f(r.get("ghi")), _f(r.get("dni")), _f(r.get("dhi")), _f(r.get("gti")),
            _f(r.get("cos_zenith")), _f(r.get("air_temp")), _f(r.get("cloud_opacity")),
            _f(r.get("relative_humidity")), _f(r.get("precipitable_water")),
            _f(r.get("precipitation_rate")), r.get("weather_type"),
            source, int(bool(r.get("is_observed_row", True))), dataset_version,
        ))
    conn.executemany(
        """INSERT INTO measurements
           (ts,resolution_min,p_thuc_phat_mw,ghi,dni,dhi,gti,cos_zenith,air_temp,
            cloud_opacity,relative_humidity,precipitable_water,precipitation_rate,
            weather_type,source,is_observed,dataset_version)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(ts,resolution_min,source) DO UPDATE SET
             p_thuc_phat_mw=excluded.p_thuc_phat_mw, ghi=excluded.ghi,
             dni=excluded.dni, dhi=excluded.dhi, gti=excluded.gti,
             cos_zenith=excluded.cos_zenith, air_temp=excluded.air_temp,
             cloud_opacity=excluded.cloud_opacity,
             relative_humidity=excluded.relative_humidity,
             precipitable_water=excluded.precipitable_water,
             precipitation_rate=excluded.precipitation_rate,
             weather_type=excluded.weather_type, is_observed=excluded.is_observed,
             dataset_version=excluded.dataset_version""",
        rows,
    )
    return len(rows)


def load_measurements(conn: sqlite3.Connection, ts_from: str | None = None,
                      ts_to: str | None = None) -> pd.DataFrame:
    q = "SELECT * FROM measurements"
    clauses, params = [], []
    if ts_from:
        clauses.append("ts >= ?"); params.append(ts_from)
    if ts_to:
        clauses.append("ts <= ?"); params.append(ts_to)
    if clauses:
        q += " WHERE " + " AND ".join(clauses)
    q += " ORDER BY ts"
    df = pd.read_sql_query(q, conn, params=params)
    if not df.empty:
        df["timestamp"] = pd.to_datetime(df["ts"])
        df["is_observed_row"] = df["is_observed"].astype(bool)
    return df


def measurements_bounds(conn: sqlite3.Connection) -> tuple[str | None, str | None, int]:
    r = conn.execute("SELECT MIN(ts), MAX(ts), COUNT(*) FROM measurements").fetchone()
    return r[0], r[1], r[2]


# ---- dataset versions -------------------------------------------------------
def record_dataset_version(conn: sqlite3.Connection, version: str, source: str,
                           df: pd.DataFrame, note: str = "") -> None:
    checksum = hashlib.sha256(
        pd.util.hash_pandas_object(df, index=True).values.tobytes()
    ).hexdigest()[:16]
    conn.execute(
        """INSERT OR REPLACE INTO dataset_versions
           (version,source,row_from,row_to,row_count,checksum,note)
           VALUES (?,?,?,?,?,?,?)""",
        (version, source, str(df.index.min()), str(df.index.max()),
         len(df), checksum, note),
    )


def list_dataset_versions(conn: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT * FROM dataset_versions ORDER BY created_at DESC")]


# ---- model versions ---------------------------------------------------------
def register_model(conn: sqlite3.Connection, version: str, artifact_path: str,
                   algo: str, forecast_type: str, horizon_steps: int,
                   dataset_version: str | None, metrics: dict,
                   threshold_pass: bool, stage: str = "challenger") -> None:
    conn.execute(
        """INSERT OR REPLACE INTO model_versions
           (version,artifact_path,algo,forecast_type,horizon_steps,dataset_version,
            metrics,threshold_pass,stage)
           VALUES (?,?,?,?,?,?,?,?,?)""",
        (version, artifact_path, algo, forecast_type, horizon_steps,
         dataset_version, json.dumps(metrics), int(threshold_pass), stage),
    )


def list_models(conn: sqlite3.Connection) -> list[dict]:
    out = []
    for r in conn.execute("SELECT * FROM model_versions ORDER BY created_at DESC"):
        d = dict(r)
        d["metrics"] = json.loads(d["metrics"]) if d["metrics"] else {}
        out.append(d)
    return out


def get_champion(conn: sqlite3.Connection, forecast_type: str) -> dict | None:
    r = conn.execute(
        "SELECT * FROM model_versions WHERE forecast_type=? AND stage='champion' "
        "ORDER BY created_at DESC LIMIT 1", (forecast_type,)).fetchone()
    if not r:
        return None
    d = dict(r)
    d["metrics"] = json.loads(d["metrics"]) if d["metrics"] else {}
    return d


def promote_model(conn: sqlite3.Connection, version: str) -> dict | None:
    r = conn.execute("SELECT * FROM model_versions WHERE version=?", (version,)).fetchone()
    if not r:
        return None
    ftype = r["forecast_type"]
    conn.execute(
        "UPDATE model_versions SET stage='archived' WHERE forecast_type=? AND stage='champion'",
        (ftype,))
    conn.execute("UPDATE model_versions SET stage='champion' WHERE version=?", (version,))
    return dict(r)


# ---- forecast runs ----------------------------------------------------------
def save_forecast_run(conn: sqlite3.Connection, run_id: str, forecast_type: str,
                      origin_ts: str, model_version: str, weather_source: str,
                      rows: list[tuple[str, int, float]]) -> None:
    conn.execute(
        """INSERT INTO forecast_runs
           (id,forecast_type,origin_ts,model_version,weather_source)
           VALUES (?,?,?,?,?)""",
        (run_id, forecast_type, origin_ts, model_version, weather_source))
    conn.executemany(
        "INSERT INTO forecasts (run_id,valid_ts,horizon_step,p_pred_mw) VALUES (?,?,?,?)",
        [(run_id, vts, step, pred) for vts, step, pred in rows])


def load_forecasts_joined(conn: sqlite3.Connection, forecast_type: str,
                          ts_from: str | None, ts_to: str | None) -> pd.DataFrame:
    """Dự báo mới nhất theo valid_ts, join công suất thực tế (cho báo cáo độ chính xác)."""
    q = """
      SELECT f.valid_ts, f.p_pred_mw,
             (SELECT p_thuc_phat_mw FROM measurements m
              WHERE m.ts=f.valid_ts AND m.is_observed=1 LIMIT 1) AS p_actual_mw
      FROM forecasts f
      JOIN forecast_runs r ON r.id=f.run_id
      WHERE r.forecast_type=?
    """
    params: list[Any] = [forecast_type]
    if ts_from:
        q += " AND f.valid_ts >= ?"; params.append(ts_from)
    if ts_to:
        q += " AND f.valid_ts <= ?"; params.append(ts_to)
    q += " ORDER BY f.valid_ts"
    return pd.read_sql_query(q, conn, params=params)


# ---- ingestion jobs ---------------------------------------------------------
def save_job(conn: sqlite3.Connection, job_id: str, source: str, status: str,
             rows_ok: int, rows_rejected: int, report: dict) -> None:
    conn.execute(
        """INSERT OR REPLACE INTO ingestion_jobs
           (id,source,status,rows_ok,rows_rejected,report) VALUES (?,?,?,?,?,?)""",
        (job_id, source, status, rows_ok, rows_rejected, json.dumps(report)))


def list_jobs(conn: sqlite3.Connection) -> list[dict]:
    out = []
    for r in conn.execute("SELECT * FROM ingestion_jobs ORDER BY created_at DESC LIMIT 50"):
        d = dict(r)
        d["report"] = json.loads(d["report"]) if d["report"] else {}
        out.append(d)
    return out


def _f(v: Any) -> float | None:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None
