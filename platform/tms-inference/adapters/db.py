"""Postgres adapter: point-in-time frames, weather vintages, model registry."""
from __future__ import annotations

import json
import os

import pandas as pd

import features as ft

DSN = os.getenv("TMS_PG_DSN", "postgresql://tms:tms@postgres:5432/tms")

_MEAS_VALUES = [
    "p_thuc_phat_mw", "ghi", "dni", "dhi", "gti", "cos_zenith", "air_temp",
    "cloud_opacity", "relative_humidity", "precipitable_water", "precipitation_rate",
]
# Per column, the newest non-null value across sources: an operator's manual
# "P only" correction must not blank out the weather the SCADA/seed row carried.
_MEAS_SELECT = "ts, " + ", ".join(
    f"(array_agg({c} ORDER BY ingested_at DESC) FILTER (WHERE {c} IS NOT NULL))[1] AS {c}"
    for c in _MEAS_VALUES) + ", bool_or(curtailed) AS curtailed"
_WEATHER_COLS = [
    "ghi", "dni", "dhi", "gti", "cos_zenith", "air_temp", "cloud_opacity",
    "relative_humidity", "precipitable_water", "precipitation_rate",
]
STEP = pd.Timedelta(minutes=ft.RESOLUTION_MIN)


def _connect():
    import psycopg
    return psycopg.connect(DSN)


def _read(q: str, params=()) -> pd.DataFrame:
    with _connect() as conn, conn.cursor() as cur:
        cur.execute(q, params)
        cols = [d.name for d in cur.description]
        return pd.DataFrame(cur.fetchall(), columns=cols)


def _exec(q: str, params=()) -> None:
    with _connect() as conn:
        conn.execute(q, params)


# ── Measurements & weather ───────────────────────────────────────────────────
def load_measurements(ts_from=None, ts_to=None, ingested_before=None) -> pd.DataFrame:
    """Observed rows only; when several sources share a ts, newest non-null value wins.
    ingested_before: the data as it stood then (rows corrected later keep only their new value)."""
    q = f"SELECT {_MEAS_SELECT} FROM measurements WHERE is_observed"
    params = []
    if ingested_before is not None:
        q += " AND ingested_at <= %s"
        params.append(ingested_before)
    if ts_from is not None:
        q += " AND ts >= %s"
        params.append(ts_from)
    if ts_to is not None:
        q += " AND ts <= %s"
        params.append(ts_to)
    df = _read(q + " GROUP BY ts ORDER BY ts", params)
    if not df.empty:
        df["timestamp"] = pd.to_datetime(df["ts"], utc=True)
        df = df.drop(columns=["ts"])
        num = [c for c in df.columns if c != "timestamp"]
        df[num] = df[num].astype("float64")
    return df


def latest_observed_ts() -> pd.Timestamp | None:
    df = _read("SELECT max(ts) AS ts FROM measurements WHERE is_observed AND p_thuc_phat_mw IS NOT NULL")
    v = df["ts"].iloc[0] if not df.empty else None
    return pd.Timestamp(v).tz_convert("UTC") if v is not None else None


def load_weather_forecasts(provider: str, issued_before, valid_from, valid_to) -> pd.DataFrame:
    """Newest eligible issue (issued_at <= cutoff) for each valid timestamp."""
    cols = ", ".join(_WEATHER_COLS)
    df = _read(f"""
      SELECT DISTINCT ON (valid_at) valid_at, issued_at, {cols}
      FROM weather_forecasts
      WHERE provider = %s AND issued_at <= %s AND valid_at > %s AND valid_at <= %s
      ORDER BY valid_at, issued_at DESC""", [provider, issued_before, valid_from, valid_to])
    if not df.empty:
        df["timestamp"] = pd.to_datetime(df["valid_at"], utc=True)
        df[_WEATHER_COLS] = df[_WEATHER_COLS].astype("float64")
    return df


def load_weather_all(provider: str, valid_from, valid_to) -> pd.DataFrame:
    """Every vintage in a window — training rebuilds per-lead selections from it."""
    cols = ", ".join(_WEATHER_COLS)
    df = _read(f"""SELECT valid_at, issued_at, {cols} FROM weather_forecasts
      WHERE provider = %s AND valid_at >= %s AND valid_at <= %s""", [provider, valid_from, valid_to])
    if not df.empty:
        df["valid_at"] = pd.to_datetime(df["valid_at"], utc=True)
        df["issued_at"] = pd.to_datetime(df["issued_at"], utc=True)
        df[_WEATHER_COLS] = df[_WEATHER_COLS].astype("float64")
    return df


def upsert_weather(df: pd.DataFrame) -> int:
    if df.empty:
        return 0
    cols = ["issued_at", "valid_at", "provider", *_WEATHER_COLS]
    rows = [tuple(None if pd.isna(v) else v for v in r)
            for r in df[cols].astype(object).itertuples(index=False)]
    sets = ", ".join(f"{c}=EXCLUDED.{c}" for c in _WEATHER_COLS)
    names = ", ".join(cols)
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("CREATE TEMP TABLE wf_in (LIKE weather_forecasts) ON COMMIT DROP")
        with cur.copy(f"COPY wf_in ({names}) FROM STDIN") as cp:
            for r in rows:
                cp.write_row(r)
        cur.execute(f"""INSERT INTO weather_forecasts ({names})
          SELECT DISTINCT ON (issued_at, valid_at, provider) {names} FROM wf_in
          ON CONFLICT (issued_at, valid_at, provider) DO UPDATE SET {sets}""")
    return len(rows)


def copy_demo_weather(shift_days: int) -> int:
    """Demo provider: archived Open-Meteo vintages moved forward by the feeder's day
    shift, released only once their shifted issue time has passed."""
    if shift_days <= 0:
        raise ValueError("TMS_DEMO_SHIFT_DAYS chưa được đặt cho nguồn thời tiết demo")
    cols = ", ".join(_WEATHER_COLS)
    with _connect() as conn, conn.cursor() as cur:
        cur.execute(f"""INSERT INTO weather_forecasts (issued_at, valid_at, provider, {cols})
          SELECT issued_at + make_interval(days => %(d)s), valid_at + make_interval(days => %(d)s), 'demo', {cols}
          FROM weather_forecasts
          WHERE provider = 'openmeteo' AND issued_at <= now() - make_interval(days => %(d)s)
            AND issued_at > coalesce((SELECT max(issued_at) FROM weather_forecasts WHERE provider = 'demo')
                                     - make_interval(days => %(d)s), '-infinity')
          ON CONFLICT DO NOTHING""", {"d": shift_days})
        return cur.rowcount


def weather_coverage() -> list[dict]:
    df = _read("""SELECT provider, count(*) AS n, min(valid_at) AS valid_from,
      max(valid_at) AS valid_to, max(issued_at) AS latest_issue
      FROM weather_forecasts GROUP BY provider""")
    return json.loads(df.to_json(orient="records", date_format="iso"))


def _origin_utc(origin) -> pd.Timestamp:
    return ft.to_utc(pd.Timestamp(origin))


def _require_origin(history: pd.DataFrame, origin_utc: pd.Timestamp) -> None:
    if history.empty or origin_utc not in set(history["timestamp"]):
        raise ValueError("Origin chưa có công suất thực đo (dữ liệu lịch sử chưa tới mốc này)")


def _vintage(provider: str, origin_utc: pd.Timestamp, horizon: int, issued_before=None) -> tuple[pd.DataFrame, dict]:
    """Newest weather issued at/before the cutoff (default: origin) for every future
    step — or a clear error."""
    valid_to = origin_utc + STEP * horizon
    cutoff = origin_utc if issued_before is None else issued_before
    weather = load_weather_forecasts(provider, cutoff, origin_utc, valid_to)
    expected = pd.date_range(origin_utc + STEP, valid_to, freq=STEP, tz="UTC")
    have = pd.DatetimeIndex(weather["timestamp"]) if not weather.empty else pd.DatetimeIndex([], tz="UTC")
    missing = expected.difference(have)
    if len(missing):
        raise ValueError(
            f"Thời tiết dự báo '{provider}' phát hành trước origin thiếu {len(missing)}/{len(expected)} mốc "
            f"(từ {missing[0].tz_convert(ft.SITE_TZ):%d/%m/%Y %H:%M}) — hãy cập nhật thời tiết")
    issued = pd.to_datetime(weather["issued_at"], utc=True)
    future = weather.drop(columns=["valid_at", "issued_at"]).assign(p_thuc_phat_mw=float("nan"))
    return future, {"weather_issued_at": issued.min().isoformat(),
                    "weather_issued_latest": issued.max().isoformat()}


def load_point_in_time_frame(origin, horizon: int, provider: str, issued_before=None) -> tuple[pd.DataFrame, dict]:
    """48 observed history steps up to origin + the newest weather vintage issued
    at/before the cutoff (default origin; the scheduler passes the issue time).
    Never reads measurements after origin."""
    origin_utc = _origin_utc(origin)
    history_from = origin_utc - STEP * (ft.LOOKBACK - 1)
    history = load_measurements(history_from, origin_utc)
    _require_origin(history, origin_utc)
    future, lineage = _vintage(provider, origin_utc, horizon, issued_before)
    frame = ft.prepare_from_records(pd.concat([history, future], ignore_index=True),
                                    start=ft.to_local_naive(history_from))
    return frame, {**lineage, "data_cutoff_at": origin_utc.isoformat()}


def load_weather_frame(origin, horizon: int, provider: str, issued_before=None) -> tuple[pd.DataFrame, dict]:
    """Weather-only model: just the vintage issued at/before the cutoff — no measurements,
    so it can forecast even when the plant feed is late or offline. Anchored D1/D2 runs
    pass the issue time, which lies hours before their 23:30 origin."""
    origin_utc = _origin_utc(origin)
    future, lineage = _vintage(provider, origin_utc, horizon, issued_before)
    frame = ft.prepare_from_records(future, start=ft.to_local_naive(origin_utc))
    return frame, {**lineage, "data_cutoff_at": None}


def load_oracle_frame(origin, horizon: int) -> tuple[pd.DataFrame, dict]:
    """BENCHMARK ONLY: future weather taken from observed measurements."""
    origin_utc = _origin_utc(origin)
    history_from = origin_utc - STEP * (ft.LOOKBACK - 1)
    rows = load_measurements(history_from, origin_utc + STEP * horizon)
    _require_origin(rows, origin_utc)
    rows.loc[rows["timestamp"] > origin_utc, "p_thuc_phat_mw"] = float("nan")  # never leak target
    frame = ft.prepare_from_records(rows, start=ft.to_local_naive(history_from))
    return frame, {"weather_issued_at": None, "data_cutoff_at": origin_utc.isoformat()}


# ── Registry ─────────────────────────────────────────────────────────────────
def champion(forecast_type: str) -> dict | None:
    df = _read("""SELECT version, artifact_path, coalesce(lookback_steps, 48) AS lookback_steps,
      coalesce(holdout_to, train_to) AS data_to FROM model_versions
      WHERE forecast_type = %s AND stage = 'champion'""", [forecast_type])
    return None if df.empty else df.iloc[0].to_dict()


def model(version: str) -> dict | None:
    df = _read("SELECT version, forecast_type, stage, artifact_path FROM model_versions WHERE version = %s", [version])
    return None if df.empty else df.iloc[0].to_dict()


def promote(version: str, actor: str = "system") -> dict:
    """Archive the current champion and promote `version` — atomically, audited."""
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT forecast_type, stage FROM model_versions WHERE version = %s FOR UPDATE", [version])
        row = cur.fetchone()
        if not row:
            raise ValueError(f"Không có model {version}")
        ftype, stage = row
        if stage == "champion":
            return {"version": version, "forecast_type": ftype, "previous": version}
        cur.execute("""UPDATE model_versions SET stage = 'retired'
          WHERE forecast_type = %s AND stage = 'champion' RETURNING version""", [ftype])
        prev = cur.fetchone()
        cur.execute("UPDATE model_versions SET stage = 'champion', promoted_at = now() WHERE version = %s", [version])
        detail = {"forecast_type": ftype, "previous": prev[0] if prev else None, "actor": actor}
        cur.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.promote', %s, %s)",
                    [version, json.dumps(detail)])
    return {"version": version, **detail}


_STAGE_FROM = {
    "shadow": ("experiment", "candidate", "retired"),
    "candidate": ("experiment", "shadow"),
    "retired": ("experiment", "candidate", "shadow", "rejected"),
}


def set_stage(version: str, stage: str, actor: str = "system") -> dict:
    """Lifecycle moves that are not promotions; the champion only changes via promote()."""
    allowed = _STAGE_FROM.get(stage)
    if not allowed:
        raise ValueError(f"Không chuyển được sang '{stage}'")
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT stage, forecast_type FROM model_versions WHERE version = %s FOR UPDATE", [version])
        row = cur.fetchone()
        if not row:
            raise ValueError(f"Không có model {version}")
        if row[0] not in allowed:
            raise ValueError(f"Model đang ở '{row[0]}', không chuyển được sang '{stage}'")
        cur.execute("UPDATE model_versions SET stage = %s WHERE version = %s", [stage, version])
        detail = {"from": row[0], "to": stage, "forecast_type": row[1], "actor": actor}
        cur.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.stage', %s, %s)",
                    [version, json.dumps(detail)])
    return {"version": version, **detail}


def dataset_version(version: str) -> dict | None:
    df = _read("SELECT version, kind, row_to, created_at FROM dataset_versions WHERE version = %s", [version])
    return None if df.empty else df.iloc[0].to_dict()


def insert_dataset_version(row: dict) -> None:
    _exec("""INSERT INTO dataset_versions (version, dvc_hash, source, row_from, row_to, row_count, feature_config, kind)
      VALUES (%(version)s, %(hash)s, %(source)s, %(row_from)s, %(row_to)s, %(row_count)s, %(feature_config)s, 'training_snapshot')
      ON CONFLICT (version) DO NOTHING""", {**row, "feature_config": json.dumps(row["feature_config"])})


def insert_model_version(row: dict) -> None:
    _exec("""INSERT INTO model_versions (version, artifact_path, algo, forecast_type, horizon_steps,
      dataset_version, code_commit, metrics, threshold_pass, stage, weather_mode,
      train_from, train_to, holdout_from, holdout_to, parent_version, notes, lookback_steps, issue_gap_minutes)
      VALUES (%(version)s, %(artifact_path)s, %(algo)s, %(forecast_type)s, %(horizon_steps)s,
      %(dataset_version)s, %(code_commit)s, %(metrics)s, %(threshold_pass)s, 'candidate', %(weather_mode)s,
      %(train_from)s, %(train_to)s, %(holdout_from)s, %(holdout_to)s, %(parent_version)s, %(notes)s, %(lookback_steps)s,
      %(issue_gap_minutes)s)""",
          {**row, "metrics": json.dumps(row["metrics"])})


def create_job(job_id: str, forecast_type: str, params: dict) -> None:
    _exec("INSERT INTO training_jobs (id, forecast_type, params) VALUES (%s, %s, %s)",
          [job_id, forecast_type, json.dumps(params)])


def update_job(job_id: str, status: str, result=None, error=None, model_version=None) -> None:
    done = status in ("succeeded", "failed")
    _exec("""UPDATE training_jobs SET status = %s, result = COALESCE(%s, result), error = %s,
      model_version = COALESCE(%s, model_version),
      finished_at = CASE WHEN %s THEN now() ELSE finished_at END WHERE id = %s""",
          [status, json.dumps(result) if result is not None else None, error, model_version, done, job_id])


def fail_interrupted_jobs() -> None:
    """Jobs run in-process: after a restart, anything still queued/running is dead."""
    _exec("""UPDATE training_jobs SET status = 'failed', finished_at = now(),
      error = 'Bị gián đoạn do dịch vụ inference khởi động lại' WHERE status IN ('queued', 'running')""")


def list_jobs(limit: int = 50) -> list[dict]:
    df = _read("""SELECT id::text, forecast_type, status, params, result, error, model_version,
      created_at, finished_at FROM training_jobs ORDER BY created_at DESC LIMIT %s""", [limit])
    return json.loads(df.to_json(orient="records", date_format="iso"))
