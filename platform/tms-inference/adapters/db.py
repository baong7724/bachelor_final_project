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
      coalesce(holdout_to, train_to) AS data_to, weather_mode, dataset_version FROM model_versions
      WHERE forecast_type = %s AND stage = 'champion'""", [forecast_type])
    return None if df.empty else df.iloc[0].to_dict()


def model(version: str) -> dict | None:
    df = _read("""SELECT version, forecast_type, stage, artifact_path, train_to, weather_mode, dataset_version,
      lookback_steps FROM model_versions WHERE version = %s""", [version])
    return None if df.empty else df.iloc[0].to_dict()


class FileRemoved(ValueError):
    """The model's record is kept but its file was removed (retention.py): it cannot run again."""


def _require_file(version: str, path: str | None) -> None:
    from adapters import champion
    if path and not champion.resolve(path).exists():
        raise FileRemoved(f"File của {version} đã được dọn: hồ sơ vẫn giữ nhưng không chạy lại được")


def promote(version: str, actor: str = "system") -> dict:
    """Archive the current champion and promote `version` — atomically, audited."""
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT forecast_type, stage, artifact_path FROM model_versions WHERE version = %s FOR UPDATE", [version])
        row = cur.fetchone()
        if not row:
            raise ValueError(f"Không có model {version}")
        ftype, stage, path = row
        if stage == "champion":
            return {"version": version, "forecast_type": ftype, "previous": version}
        _require_file(version, path)
        cur.execute("""UPDATE model_versions SET stage = 'retired', retired_at = now()
          WHERE forecast_type = %s AND stage = 'champion' RETURNING version""", [ftype])
        prev = cur.fetchone()
        cur.execute("UPDATE model_versions SET stage = 'champion', promoted_at = now() WHERE version = %s", [version])
        detail = {"forecast_type": ftype, "previous": prev[0] if prev else None, "actor": actor, "from": stage}
        cur.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.promote', %s, %s)",
                    [version, json.dumps(detail)])
    return {"version": version, **detail}


# DESIGN_PLAN §3.5. The champion only changes via promote() (online gate, manual choice, rollback).
_STAGE_FROM = {
    "shadow": ("experiment", "candidate", "retired"),
    "candidate": ("experiment", "shadow"),
    "retired": ("experiment", "candidate", "shadow", "rejected"),
    "rejected": ("experiment", "candidate", "shadow"),
}


def set_stage(version: str, stage: str, actor: str = "system", reason: str | None = None) -> dict:
    """Lifecycle moves that are not promotions; the champion only changes via promote()."""
    allowed = _STAGE_FROM.get(stage)
    if not allowed:
        raise ValueError(f"Không chuyển được sang '{stage}'")
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT stage, forecast_type, artifact_path FROM model_versions WHERE version = %s FOR UPDATE", [version])
        row = cur.fetchone()
        if not row:
            raise ValueError(f"Không có model {version}")
        if row[0] not in allowed:
            raise ValueError(f"Model đang ở '{row[0]}', không chuyển được sang '{stage}'")
        if stage in ("shadow", "candidate"):  # both end up issuing forecasts
            _require_file(version, row[2])
        cur.execute("""UPDATE model_versions SET stage = %(s)s,
          shadow_since = CASE WHEN %(s)s = 'shadow' THEN now() ELSE shadow_since END,
          retired_at = CASE WHEN %(s)s = 'retired' THEN now() ELSE retired_at END,
          reject_reason = CASE WHEN %(s)s = 'rejected' THEN %(r)s ELSE reject_reason END
          WHERE version = %(v)s""", {"s": stage, "r": reason, "v": version})
        detail = {"from": row[0], "to": stage, "forecast_type": row[1], "actor": actor, "reason": reason}
        cur.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.stage', %s, %s)",
                    [version, json.dumps(detail)])
    return {"version": version, **detail}


def dataset_version(version: str) -> dict | None:
    df = _read("""SELECT version, kind, name, spec, path, dvc_hash, row_from, row_to, created_at
      FROM dataset_versions WHERE version = %s""", [version])
    return None if df.empty else df.iloc[0].to_dict()


def insert_snapshot(row: dict) -> None:
    import psycopg
    try:
        _exec("""INSERT INTO dataset_versions (version, kind, dvc_hash, source, name, description, spec, stats, path,
          created_by, row_from, row_to, row_count)
          VALUES (%(version)s, 'snapshot', %(hash)s, 'db:measurements', %(name)s, %(description)s, %(spec)s, %(stats)s,
          %(path)s, %(created_by)s, %(row_from)s, %(row_to)s, %(row_count)s)""",
              {**row, "spec": json.dumps(row["spec"]), "stats": json.dumps(row["stats"])})
    except psycopg.errors.UniqueViolation as e:
        raise ValueError(f"Đã có phiên bản dữ liệu tên “{row['name']}”") from e


def observed_bounds() -> tuple[pd.Timestamp | None, pd.Timestamp | None]:
    df = _read("SELECT min(ts) AS lo, max(ts) AS hi FROM measurements WHERE is_observed")
    lo, hi = df.iloc[0]["lo"], df.iloc[0]["hi"]
    return (None, None) if lo is None or pd.isna(lo) else (pd.Timestamp(lo), pd.Timestamp(hi))


def models_on_dataset(version: str) -> int:
    return int(_read("SELECT count(*) AS n FROM model_versions WHERE dataset_version = %s", [version]).iloc[0]["n"])


def delete_snapshot(version: str) -> None:
    with _connect() as conn:
        conn.execute("DELETE FROM dataset_versions WHERE version = %s AND kind = 'snapshot'", [version])
        conn.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('dataset.delete', %s, '{}')", [version])


def insert_model_version(row: dict) -> None:
    """`stage` decided by lifecycle.after_offline; the move is audited like any other."""
    stage = row.get("stage", "candidate")
    with _connect() as conn:
        conn.execute("""INSERT INTO model_versions (version, artifact_path, algo, forecast_type, horizon_steps,
          dataset_version, code_commit, metrics, threshold_pass, stage, weather_mode,
          train_from, train_to, holdout_from, holdout_to, parent_version, notes, lookback_steps, issue_gap_minutes,
          shadow_since, reject_reason)
          VALUES (%(version)s, %(artifact_path)s, %(algo)s, %(forecast_type)s, %(horizon_steps)s,
          %(dataset_version)s, %(code_commit)s, %(metrics)s, %(threshold_pass)s, %(stage)s, %(weather_mode)s,
          %(train_from)s, %(train_to)s, %(holdout_from)s, %(holdout_to)s, %(parent_version)s, %(notes)s, %(lookback_steps)s,
          %(issue_gap_minutes)s, CASE WHEN %(stage)s = 'shadow' THEN now() END, %(reject_reason)s)""",
                     {"reject_reason": None, **row, "stage": stage, "metrics": json.dumps(row["metrics"])})
        conn.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.stage', %s, %s)",
                     [row["version"], json.dumps({"from": None, "to": stage, "forecast_type": row["forecast_type"],
                                                  "actor": "offline-gate", "reason": row.get("reject_reason")})])


def count_stage(forecast_type: str, stage: str) -> int:
    return int(_read("SELECT count(*) AS n FROM model_versions WHERE forecast_type = %s AND stage = %s",
                     [forecast_type, stage]).iloc[0]["n"])


def models_in(stage: str) -> pd.DataFrame:
    return _read("""SELECT version, forecast_type, shadow_since, created_at, metrics FROM model_versions
      WHERE stage = %s ORDER BY created_at""", [stage])


def online_days() -> pd.DataFrame:
    """Per shadow model and closed day after its shadow start: its score on the official
    run's points and the official day (latest revision, actuals complete)."""
    return _read(f"""
      WITH o AS (SELECT DISTINCT ON (report_date, forecast_type) report_date, forecast_type, status, n_points, sum_ape
                 FROM daily_reports ORDER BY report_date, forecast_type, revision DESC)
      SELECT m.version, m.forecast_type, m.shadow_since, s.score_date, s.n_points, s.sum_ape,
             o.n_points AS off_n, o.sum_ape AS off_sum
      FROM model_versions m
      JOIN model_daily_scores s ON s.model_version = m.version AND s.forecast_type = m.forecast_type
      JOIN o ON o.report_date = s.score_date AND o.forecast_type = m.forecast_type AND o.status <> 'provisional'
      WHERE m.stage = 'shadow' AND s.score_date > (m.shadow_since AT TIME ZONE '{ft.SITE_TZ}')::date
      ORDER BY m.version, s.score_date""")


def official_window(forecast_type: str, days: int) -> tuple[int, float | None]:
    df = _read("""WITH o AS (SELECT DISTINCT ON (report_date) report_date, status, n_points, sum_ape FROM daily_reports
                 WHERE forecast_type = %s AND report_date > current_date - %s::int ORDER BY report_date, revision DESC)
      SELECT coalesce(sum(n_points), 0) AS n, sum(sum_ape) / nullif(sum(n_points), 0) AS mape FROM o
      WHERE status <> 'provisional'""", [forecast_type, days])
    n, m = df.iloc[0]["n"], df.iloc[0]["mape"]
    return int(n), (None if m is None or pd.isna(m) else float(m))


def active_job(forecast_type: str) -> bool:
    return not _read("SELECT 1 FROM training_jobs WHERE forecast_type = %s AND status IN ('queued', 'running') LIMIT 1",
                     [forecast_type]).empty


def last_triggered(forecast_type: str) -> pd.Timestamp | None:
    df = _read("""SELECT max(created_at) AS at FROM training_jobs WHERE forecast_type = %s
      AND params->>'trigger' IN ('mape', 'drift', 'schedule')""", [forecast_type])
    v = df.iloc[0]["at"]
    return None if v is None or pd.isna(v) else pd.Timestamp(v)


def pipeline_settings() -> dict:
    df = _read("SELECT settings FROM pipeline_settings WHERE id")
    return {} if df.empty else (df.iloc[0]["settings"] or {})


def save_pipeline_settings(settings: dict) -> None:
    with _connect() as conn:
        conn.execute("""INSERT INTO pipeline_settings (id, settings, updated_at) VALUES (true, %s, now())
          ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = now()""", [json.dumps(settings)])
        conn.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('pipeline.settings', 'pipeline', %s)",
                     [json.dumps(settings)])


def history(limit: int = 100) -> list[dict]:
    df = _read("""SELECT action, entity, detail, at FROM audit_log
      WHERE action LIKE 'model.%%' OR action LIKE 'dataset.%%' OR action = 'pipeline.settings'
      ORDER BY at DESC LIMIT %s""", [limit])
    return json.loads(df.to_json(orient="records", date_format="iso"))


def claim_job() -> dict | None:
    """The trainer's queue: the oldest queued job, claimed by exactly one worker."""
    with _connect() as conn, conn.cursor() as cur:
        cur.execute("""UPDATE training_jobs SET status = 'running', started_at = now(), progress = 'Bắt đầu'
          WHERE id = (SELECT id FROM training_jobs WHERE status = 'queued' ORDER BY created_at
                      FOR UPDATE SKIP LOCKED LIMIT 1)
          RETURNING id::text, forecast_type, params""")
        row = cur.fetchone()
    return None if row is None else {"id": row[0], "forecast_type": row[1], "params": row[2] or {}}


def set_progress(job_id: str, text: str) -> None:
    _exec("UPDATE training_jobs SET progress = %s WHERE id = %s", [text, job_id])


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
    """At trainer start: a job still 'running' was cut off by the restart (queued ones wait)."""  # ponytail: one trainer replica; per-worker leases if it scales out
    _exec("""UPDATE training_jobs SET status = 'failed', finished_at = now(),
      error = 'Bị gián đoạn do trainer khởi động lại' WHERE status = 'running'""")


def list_jobs(limit: int = 50) -> list[dict]:
    df = _read("""SELECT id::text, forecast_type, status, params, result, error, model_version, progress,
      created_at, started_at, finished_at FROM training_jobs ORDER BY created_at DESC LIMIT %s""", [limit])
    return json.loads(df.to_json(orient="records", date_format="iso"))
