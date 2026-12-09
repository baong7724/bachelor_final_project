"""Dịch vụ dự báo: nạp model champion (.joblib), sinh dự báo theo horizon."""
from __future__ import annotations

import uuid
from functools import lru_cache

import joblib
import numpy as np
import pandas as pd

from . import config, features, repository


@lru_cache(maxsize=8)
def _load_artifact(path: str) -> dict:
    """Nạp và cache artifact joblib theo đường dẫn."""
    return joblib.load(path)


def reload_cache() -> None:
    _load_artifact.cache_clear()


def issue_forecast(conn, forecast_type: str, origin_ts: str,
                   weather_source: str = "oracle") -> dict:
    """Phát hành một dự báo cho `forecast_type` tại `origin_ts`.

    Đọc measurements từ DB, dựng đặc trưng (reuse train_evaluate), dự báo bằng
    champion, clip [0, Pđm], ép đêm-bằng-0, lưu forecast_run + forecasts.
    """
    spec = config.FORECAST_TYPES.get(forecast_type)
    if not spec:
        raise ValueError(f"Loại dự báo không hợp lệ: {forecast_type}")
    champion = repository.get_champion(conn, forecast_type)
    if not champion:
        raise ValueError(f"Chưa có model champion cho loại {forecast_type}")

    horizon = spec["horizon_steps"]
    df_raw = repository.load_measurements(conn)
    if df_raw.empty:
        raise ValueError("Chưa có dữ liệu measurements")
    df = features.prepare_from_records(df_raw)

    origin = pd.Timestamp(origin_ts)
    x = features.build_feature_vector(df, origin, horizon)

    artifact = _load_artifact(champion["artifact_path"])
    model = artifact["model"]
    pred = model.predict(x.reshape(1, -1)).reshape(-1)
    pred = np.clip(pred, 0.0, config.PMAX_MW)

    # Ép đêm-bằng-0 theo cos_zenith tương lai (đêm => không phát).
    i = df.index.get_loc(origin)
    future_zenith = df["cos_zenith"].to_numpy()[i + 1 : i + horizon + 1]
    pred[future_zenith <= 0] = 0.0

    run_id = str(uuid.uuid4())
    rows, out = [], []
    for step in range(horizon):
        valid_ts = (origin + pd.Timedelta(minutes=config.RESOLUTION_MIN * (step + 1))).isoformat()
        rows.append((valid_ts, step + 1, float(pred[step])))
        out.append({"valid_ts": valid_ts, "horizon_step": step + 1, "p_pred_mw": float(pred[step])})

    repository.save_forecast_run(conn, run_id, forecast_type, origin.isoformat(),
                                 champion["version"], weather_source, rows)
    return {
        "run_id": run_id, "forecast_type": forecast_type,
        "origin_ts": origin.isoformat(), "model_version": champion["version"],
        "weather_source": weather_source, "rows": out,
    }
