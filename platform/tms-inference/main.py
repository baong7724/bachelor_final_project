"""Point-in-time solar inference + MLOps endpoints.

Operational forecasts use observed history up to the issue time plus an
issue-time weather vintage (`forecast:<provider>`). `oracle` (observed future
weather) is an explicit benchmark mode only — never a silent fallback.
"""
from __future__ import annotations

import os
import threading

import pandas as pd
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

import datasets
import features as ft
import training
from adapters import champion

app = FastAPI(title="tms-inference")

WEATHER_PROVIDER = os.getenv("TMS_WEATHER_PROVIDER", "openmeteo")
WEATHER_SOURCE = f"forecast:{WEATHER_PROVIDER}"
DEMO_SHIFT_DAYS = int(os.getenv("TMS_DEMO_SHIFT_DAYS", "0"))


class PredictReq(BaseModel):
    type: str
    origin_ts: str  # plant-local naive, tz-aware ISO, or "latest" (observed)
    weather_source: str = WEATHER_SOURCE
    model_version: str | None = None  # default: current champion
    issued_before: str | None = None  # newest weather vintage allowed (the issue time); default: origin


def _csv_frame() -> pd.DataFrame:
    """Offline benchmark without DB (tests, demo laptop)."""
    df, _ = ft.te.load_and_prepare()
    return df


def _frame(req: PredictReq, origin: pd.Timestamp, horizon: int, lookback: int) -> tuple[pd.DataFrame, dict]:
    if req.weather_source.startswith("forecast:"):
        from adapters import db
        provider = req.weather_source.split(":", 1)[1]
        issued = ft.to_utc(pd.Timestamp(req.issued_before)) if req.issued_before else None
        if lookback == 0:
            return db.load_weather_frame(origin, horizon, provider, issued)
        return db.load_point_in_time_frame(origin, horizon, provider, issued)
    if req.weather_source != "oracle":
        raise ValueError(f"weather_source không hợp lệ: {req.weather_source}")
    try:
        from adapters import db
        return db.load_oracle_frame(origin, horizon)
    except ValueError:
        raise
    except Exception:  # no DB reachable → research CSV (still oracle, still labelled)
        return _csv_frame(), {"weather_issued_at": None, "data_cutoff_at": None}


def _origin(raw: str) -> pd.Timestamp:
    if raw == "latest":
        from adapters import db
        ts = db.latest_observed_ts()
        if ts is None:
            raise ValueError("Chưa có dữ liệu thực đo")
        return ft.to_local_naive(ts)
    return ft.to_local_naive(pd.Timestamp(raw))


def _run_predict(req: PredictReq) -> dict:
    from forecast_core import band, predict, rows_for
    horizon = champion.HORIZON.get(req.type)
    if not horizon:
        raise ValueError(f"Loại dự báo không hợp lệ: {req.type}")
    if req.model_version:
        version, art = req.model_version, champion.load_version(req.model_version)
    else:
        version, art = champion.load_champion(req.type)
    lookback, cols = ft.config_of(art)
    if lookback and req.type in champion.ANCHORED:
        raise ValueError(f"{version} cần lịch sử đo; {req.type} neo theo ngày mục tiêu chỉ dùng mô hình chỉ thời tiết")
    origin = _origin(req.origin_ts)
    if origin.minute % ft.RESOLUTION_MIN or origin.second:
        raise ValueError("Origin phải trùng lưới 30 phút")
    frame, lineage = _frame(req, origin, horizon, lookback)
    pred = predict(art["model"], frame, origin, horizon, lookback, cols)
    lo, hi = band(art["model"], frame, origin, horizon, lookback, cols)
    return {
        "forecast_type": req.type,
        "origin_ts": origin.tz_localize(ft.SITE_TZ).isoformat(),
        "weather_source": req.weather_source,
        "model_version": version,
        "horizon_steps": horizon,
        "lookback_steps": lookback,
        **lineage,
        "rows": rows_for(origin, pred, lo, hi),
    }


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/predict")
def predict_endpoint(req: PredictReq):
    try:
        return _run_predict(req)
    except ValueError as e:
        raise HTTPException(400, str(e))


class WeatherReq(BaseModel):
    mode: str = "live"  # live (configured provider) | previous_runs | demo
    date_from: str | None = None
    date_to: str | None = None


@app.post("/weather/fetch")
def weather_fetch(req: WeatherReq):
    import weather
    from adapters import db
    if req.mode == "demo" or (req.mode == "live" and WEATHER_PROVIDER == "demo"):
        try:
            return {"provider": "demo", "mode": "demo", "rows": db.copy_demo_weather(DEMO_SHIFT_DAYS)}
        except ValueError as e:
            raise HTTPException(400, str(e))
    try:
        if req.mode == "live":
            df = weather.fetch_live()
        elif req.mode == "previous_runs":
            if not (req.date_from and req.date_to):
                raise ValueError("Cần date_from và date_to")
            df = weather.fetch_previous_runs(req.date_from, req.date_to)
        else:
            raise ValueError(f"mode không hợp lệ: {req.mode}")
    except ValueError as e:
        raise HTTPException(400, str(e))
    except OSError as e:
        raise HTTPException(502, f"Không gọi được Open-Meteo: {e}")
    n = db.upsert_weather(df)
    return {"provider": weather.PROVIDER, "mode": req.mode, "rows": n,
            "valid_from": df["valid_at"].min().isoformat() if n else None,
            "valid_to": df["valid_at"].max().isoformat() if n else None}


@app.get("/weather/coverage")
def weather_coverage():
    from adapters import db
    return {"rows": db.weather_coverage()}


class TrainReq(BaseModel):
    type: str
    weather_source: str = WEATHER_SOURCE
    holdout_days: int = 60
    n_estimators: int | None = None
    min_samples_leaf: int | None = None
    max_features: float | None = None
    weight_half_life_days: float | None = None  # sliding-weighted: sample weight halves every N days of age
    result: str = "candidate"  # experiment: never serves until a person puts it in shadow
    lookback: int | None = None  # 48 = history + weather, 0 = weather-only; default: champion's
    issue_gap_minutes: int | None = None  # vintage age at the target's origin; default: product's 14:30 issue
    min_new_days: int = 0  # >0: skip (409) unless this much data arrived after the champion's
    dataset_version: str | None = None  # a frozen data version (POST /datasets); default: a new system version of everything
    trigger: str = "manual"


@app.post("/training/jobs", status_code=202)
def training_start(req: TrainReq):
    try:
        job_id = training.start(req.type, req.model_dump(exclude={"type"}))
    except training.NoNewData as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"job_id": job_id, "status": "queued"}


class DatasetReq(BaseModel):
    name: str
    description: str = ""
    from_: str = Field(alias="from")
    to: str
    exclude: list[dict] = []  # [{from, to}] local days, inclusive


@app.post("/datasets", status_code=201)
def dataset_create(req: DatasetReq):
    try:
        return datasets.create(req.name, req.description, req.from_, req.to, req.exclude)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/datasets/{version}", status_code=204)
def dataset_delete(version: str):
    try:
        datasets.delete(version)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.post("/models/upload", status_code=202)
async def model_upload(request: Request, type: str, filename: str = "model.joblib", weather_source: str = "", holdout_days: int = 60):
    try:
        job_id = training.start_upload(type, await request.body(), filename,
                                       {"weather_source": weather_source, "holdout_days": holdout_days})
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"job_id": job_id, "status": "queued"}


@app.get("/pipeline/settings")
def pipeline_settings():
    import lifecycle
    return {"settings": lifecycle.settings(), "defaults": lifecycle.DEFAULTS}


@app.put("/pipeline/settings")
def pipeline_settings_save(body: dict):
    import lifecycle
    try:
        return {"settings": lifecycle.save(body)}
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/pipeline/online")
def pipeline_online():
    """Where every shadow model stands against the online gate (same rule the trainer applies)."""
    import lifecycle
    from adapters import db
    s = lifecycle.settings()
    rows = lifecycle.online_status(db.online_days(), s, pd.Timestamp.now(tz="UTC"),
                                   {t: training.threshold(t) for t in champion.HORIZON})
    triggers = {}
    for t in champion.HORIZON:
        n, mape = db.official_window(t, s["triggers"]["mape"]["window_days"])
        triggers[t] = {"official_n": n, "official_mape": mape, "threshold": training.threshold(t),
                       "drift_psi": lifecycle.drift(t, s) if s["triggers"]["drift"]["enabled"] else None}
    return {"rows": rows, "triggers": triggers}


@app.get("/models/history")
def model_history():
    from adapters import db
    return {"rows": db.history()}


@app.get("/training/jobs")
def training_jobs():
    from adapters import db
    return {"rows": db.list_jobs()}


@app.get("/models/storage")
def model_storage():
    import retention
    return retention.storage()


class CleanupReq(BaseModel):
    versions: list[str]


@app.post("/models/storage/cleanup")
def model_cleanup(req: CleanupReq):
    import retention
    try:
        return retention.cleanup(req.versions, actor="ui")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/models/{version}/promote")
def promote(version: str):
    from adapters import db
    try:
        out = db.promote(version, actor="ui")
    except db.FileRemoved as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(404, str(e))
    champion.reload_cache()
    return out


class StageReq(BaseModel):
    stage: str
    reason: str | None = None


@app.post("/models/{version}/stage")
def set_stage(version: str, req: StageReq):
    from adapters import db
    try:
        return db.set_stage(version, req.stage, actor="ui", reason=req.reason)
    except db.FileRemoved as e:
        raise HTTPException(409, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))


def _start_bus() -> None:
    url = os.getenv("TMS_NATS_URL")
    if not url:
        return
    import json, asyncio
    import nats
    async def run():
        nc = await nats.connect(url)
        async def on_request(msg):
            req = PredictReq(**json.loads(msg.data))
            try:
                out = _run_predict(req)
                out["run_id"] = json.loads(msg.data).get("run_id", "")
                await msg.respond(json.dumps(out).encode())
            except Exception as e:
                await msg.respond(json.dumps({"error": str(e)}).encode())
        async def on_promote(msg):
            champion.reload_cache()
        await nc.subscribe("forecast.requested", cb=on_request)
        await nc.subscribe("model.promoted", cb=on_promote)
    def loop():
        asyncio.new_event_loop().run_until_complete(_forever(run))
    threading.Thread(target=loop, daemon=True).start()

async def _forever(run):
    import asyncio
    await run()
    while True:
        await asyncio.sleep(3600)

@app.on_event("startup")
def _startup():
    _start_bus()  # training jobs run in the trainer process (worker.py), not here
