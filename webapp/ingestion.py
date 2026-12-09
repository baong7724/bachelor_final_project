"""Nhập dữ liệu: import Excel/CSV có kiểm tra hợp lệ, và luồng API (stub)."""
from __future__ import annotations

import io
import uuid
from datetime import datetime

import pandas as pd

from . import config, features, repository

REQUIRED_COLS = {"year", "month", "day", "hour", "minute", "p_thuc_phat_mw"}


def _validate(df: pd.DataFrame) -> tuple[pd.DataFrame, list[dict]]:
    """Kiểm tra cột bắt buộc + khoảng vật lý. Trả về (df_hợp_lệ, danh_sách_lỗi)."""
    rejected: list[dict] = []
    missing = REQUIRED_COLS - set(df.columns)
    if missing:
        raise ValueError(f"Thiếu cột bắt buộc: {sorted(missing)}")

    def bad(mask, reason):
        for idx in df.index[mask]:
            rejected.append({"row": int(idx), "reason": reason})

    p = pd.to_numeric(df["p_thuc_phat_mw"], errors="coerce")
    bad(p.isna(), "p_thuc_phat_mw không phải số")
    bad((p < 0) | (p > config.PMAX_MW), f"p_thuc_phat_mw ngoài [0, {config.PMAX_MW}]")
    for c in ["ghi", "dni", "dhi", "gti"]:
        if c in df.columns:
            v = pd.to_numeric(df[c], errors="coerce")
            bad(v < 0, f"{c} âm")
    if "relative_humidity" in df.columns:
        v = pd.to_numeric(df["relative_humidity"], errors="coerce")
        bad((v < 0) | (v > 100), "relative_humidity ngoài [0,100]")

    bad_rows = {r["row"] for r in rejected}
    valid = df.drop(index=bad_rows)
    return valid, rejected


def ingest_excel(conn, content: bytes, filename: str) -> dict:
    """Nhập từ file Excel/CSV; upsert measurements + tạo dataset_version mới."""
    if filename.lower().endswith(".csv"):
        df = pd.read_csv(io.BytesIO(content))
    else:
        df = pd.read_excel(io.BytesIO(content))

    valid, rejected = _validate(df)
    valid = valid.copy()
    valid["timestamp"] = pd.to_datetime(valid[["year", "month", "day", "hour", "minute"]])
    prepared = features.prepare_from_records(valid)

    version = "ds_" + datetime.now().strftime("%Y%m%d_%H%M%S")
    rows_ok = repository.upsert_measurements(conn, prepared, source="excel", dataset_version=version)
    repository.record_dataset_version(conn, version, "excel", prepared, note=f"import {filename}")

    job_id = str(uuid.uuid4())
    report = {"filename": filename, "dataset_version": version,
              "rejected": rejected[:100], "rejected_count": len(rejected)}
    repository.save_job(conn, job_id, "excel", "completed", rows_ok, len(rejected), report)
    return {"job_id": job_id, "dataset_version": version, "rows_ok": rows_ok,
            "rows_rejected": len(rejected), "report": report}


def ingest_api(conn, provider: str, records: list[dict]) -> dict:
    """Nhập theo luồng API: nhận bản ghi JSON đã chuẩn (cột giống CSV gốc)."""
    df = pd.DataFrame(records)
    valid, rejected = _validate(df)
    valid = valid.copy()
    valid["timestamp"] = pd.to_datetime(valid[["year", "month", "day", "hour", "minute"]])
    prepared = features.prepare_from_records(valid)

    version = "ds_api_" + datetime.now().strftime("%Y%m%d_%H%M%S")
    rows_ok = repository.upsert_measurements(conn, prepared, source="api", dataset_version=version)
    repository.record_dataset_version(conn, version, "api", prepared, note=f"provider={provider}")

    job_id = str(uuid.uuid4())
    report = {"provider": provider, "dataset_version": version,
              "rejected": rejected[:100], "rejected_count": len(rejected)}
    repository.save_job(conn, job_id, "api", "completed", rows_ok, len(rejected), report)
    return {"job_id": job_id, "dataset_version": version, "rows_ok": rows_ok,
            "rows_rejected": len(rejected), "report": report}
