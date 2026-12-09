"""FastAPI app: REST API (JSON) + trang dashboard tiếng Việt (Jinja2)."""
from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from . import config, db, forecasting, ingestion, repository, reports

app = FastAPI(title="Thác Mơ Solar Forecasting")
BASE = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=str(BASE / "templates"))
app.mount("/static", StaticFiles(directory=str(BASE / "static")), name="static")


@app.on_event("startup")
def _startup() -> None:
    db.init_db()


# ============================ REST API =======================================
@app.get("/api/v1/measurements")
def api_measurements(from_: str | None = None, to: str | None = None):
    with db.connect() as conn:
        df = repository.load_measurements(conn, from_, to)
    if df.empty:
        return {"count": 0, "rows": []}
    cols = ["ts", "p_thuc_phat_mw", "ghi", "air_temp", "cloud_opacity", "is_observed"]
    return {"count": len(df), "rows": df[cols].to_dict(orient="records")}


@app.post("/api/v1/forecasts")
def api_forecast(payload: dict):
    ftype = payload.get("type")
    origin = payload.get("origin_ts")
    wsource = payload.get("weather_source", "oracle")
    if not ftype or not origin:
        raise HTTPException(400, "Cần 'type' và 'origin_ts'")
    with db.connect() as conn:
        try:
            return forecasting.issue_forecast(conn, ftype, origin, wsource)
        except ValueError as e:
            raise HTTPException(400, str(e))


@app.get("/api/v1/forecasts")
def api_get_forecasts(type: str, from_: str | None = None, to: str | None = None):
    with db.connect() as conn:
        df = repository.load_forecasts_joined(conn, type, from_, to)
    return {"count": len(df), "rows": df.to_dict(orient="records")}


@app.get("/api/v1/reports/status")
def api_report_status(from_: str, to: str):
    with db.connect() as conn:
        return reports.status_report(conn, from_, to)


@app.get("/api/v1/reports/forecast")
def api_report_forecast(type: str, from_: str, to: str):
    with db.connect() as conn:
        return reports.forecast_target_report(conn, type, from_, to)


@app.get("/api/v1/reports/accuracy")
def api_report_accuracy(type: str, from_: str, to: str):
    with db.connect() as conn:
        return reports.accuracy_report(conn, type, from_, to)


@app.get("/api/v1/models")
def api_models():
    with db.connect() as conn:
        return {"models": repository.list_models(conn),
                "datasets": repository.list_dataset_versions(conn)}


@app.post("/api/v1/models/{version}/promote")
def api_promote(version: str):
    with db.connect() as conn:
        r = repository.promote_model(conn, version)
    if not r:
        raise HTTPException(404, "Không tìm thấy model")
    forecasting.reload_cache()
    return {"promoted": version}


@app.post("/api/v1/ingest/excel")
async def api_ingest_excel(file: UploadFile = File(...)):
    content = await file.read()
    with db.connect() as conn:
        try:
            return ingestion.ingest_excel(conn, content, file.filename or "upload.xlsx")
        except ValueError as e:
            raise HTTPException(400, str(e))


@app.post("/api/v1/ingest/api")
def api_ingest_api(payload: dict):
    provider = payload.get("provider", "unknown")
    records = payload.get("records", [])
    if not records:
        raise HTTPException(400, "Cần 'records'")
    with db.connect() as conn:
        try:
            return ingestion.ingest_api(conn, provider, records)
        except ValueError as e:
            raise HTTPException(400, str(e))


@app.get("/api/v1/ingest/jobs")
def api_jobs():
    with db.connect() as conn:
        return {"jobs": repository.list_jobs(conn)}


# ============================ Trang HTML =====================================
def _render(request: Request, name: str, **kw):
    ctx = {"types": config.FORECAST_TYPES, "pmax": config.PMAX_MW, **kw}
    return templates.TemplateResponse(request, name, ctx)


@app.get("/", response_class=HTMLResponse)
def page_overview(request: Request):
    with db.connect() as conn:
        lo, hi, count = repository.measurements_bounds(conn)
        models = repository.list_models(conn)
    return _render(request, "overview.html", lo=lo, hi=hi, count=count,
                   models=models, active="overview")


@app.get("/data", response_class=HTMLResponse)
def page_data(request: Request):
    with db.connect() as conn:
        lo, hi, _ = repository.measurements_bounds(conn)
    return _render(request, "data.html", lo=lo, hi=hi, active="data")


@app.get("/forecast", response_class=HTMLResponse)
def page_forecast(request: Request):
    with db.connect() as conn:
        lo, hi, _ = repository.measurements_bounds(conn)
    return _render(request, "forecast.html", lo=lo, hi=hi, active="forecast")


@app.get("/reports", response_class=HTMLResponse)
def page_reports(request: Request):
    with db.connect() as conn:
        lo, hi, _ = repository.measurements_bounds(conn)
    return _render(request, "reports.html", lo=lo, hi=hi, active="reports")


@app.get("/ingest", response_class=HTMLResponse)
def page_ingest(request: Request):
    with db.connect() as conn:
        jobs = repository.list_jobs(conn)
    return _render(request, "ingest.html", jobs=jobs, active="ingest")


@app.get("/models", response_class=HTMLResponse)
def page_models(request: Request):
    with db.connect() as conn:
        models = repository.list_models(conn)
        datasets = repository.list_dataset_versions(conn)
    return _render(request, "models.html", models=models, datasets=datasets,
                   active="models")
