"""Tầng đặc trưng — tái sử dụng NGUYÊN BẢN khoa học trong
`solarpower/scripts/train_evaluate.py` (windowing, dựng lại đêm-bằng-0, mã hoá
tuần hoàn). Không viết lại; chỉ import và ghép cho một thời điểm phát hành.
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from . import config

sys.path.insert(0, str(config.REPO_ROOT / "solarpower" / "scripts"))
import train_evaluate as te  # noqa: E402  (reuse validated pipeline)

HIST_COLS = te.HIST_COLS
FUTURE_COLS = te.FUTURE_COLS
LOOKBACK = te.LOOKBACK
PMAX_MW = te.PMAX_MW


def prepare_from_csv() -> tuple[pd.DataFrame, dict]:
    """Chuẩn hoá dữ liệu gốc y hệt bước huấn luyện (dùng cho seed)."""
    return te.load_and_prepare()


def prepare_from_records(df_raw: pd.DataFrame) -> pd.DataFrame:
    """Chuẩn hoá một khung dữ liệu 30-phút đã có cột 'timestamp' + các cột gốc.

    Lặp lại các bước trong `load_and_prepare` (reindex đều, fill đêm-bằng-0, nội
    suy khí tượng, đặc trưng tuần hoàn) cho dữ liệu đọc từ DB.
    """
    raw = df_raw.sort_values("timestamp").drop_duplicates("timestamp", keep="last")
    idx = pd.DatetimeIndex(raw["timestamp"])
    full = pd.date_range(idx.min(), idx.max(), freq="30min")
    df = raw.set_index("timestamp").reindex(full)
    df.index.name = "timestamp"
    df["is_observed_row"] = df.index.isin(idx)

    zero_cols = ["p_thuc_phat_mw", "ghi", "dni", "dhi", "gti", "cos_zenith", "precipitation_rate"]
    df[zero_cols] = df[zero_cols].fillna(0.0)
    slow_cols = ["air_temp", "cloud_opacity", "relative_humidity", "precipitable_water"]
    df[slow_cols] = df[slow_cols].interpolate(method="time", limit_direction="both")

    hour = df.index.hour + df.index.minute / 60.0
    month = df.index.month
    df["time_sin"] = np.sin(2 * np.pi * hour / 24)
    df["time_cos"] = np.cos(2 * np.pi * hour / 24)
    df["month_sin"] = np.sin(2 * np.pi * month / 12)
    df["month_cos"] = np.cos(2 * np.pi * month / 12)
    return df


def build_feature_vector(df: pd.DataFrame, origin_ts: pd.Timestamp, horizon: int) -> np.ndarray:
    """Ghép 1 vector đặc trưng cho thời điểm phát hành `origin_ts`, `horizon` bước.

    Bám đúng cách ghép trong `make_samples`: LOOKBACK bước lịch sử (HIST_COLS)
    kết thúc tại origin + `horizon` bước tương lai (FUTURE_COLS). Yêu cầu df đủ
    dữ liệu tương lai (oracle weather) — với dự báo thật, tương lai lấy từ
    weather_forecasts.
    """
    if origin_ts not in df.index:
        raise ValueError(f"origin {origin_ts} không có trong dữ liệu")
    i = df.index.get_loc(origin_ts)
    if i - LOOKBACK + 1 < 0:
        raise ValueError("Thiếu dữ liệu lịch sử (cần >= 48 bước trước origin)")
    if i + horizon >= len(df):
        raise ValueError("Thiếu dữ liệu khí tượng tương lai cho horizon yêu cầu")
    hist = df[HIST_COLS].to_numpy(dtype=np.float32)
    future = df[FUTURE_COLS].to_numpy(dtype=np.float32)
    hist_block = hist[i - LOOKBACK + 1 : i + 1].reshape(-1)
    future_block = future[i + 1 : i + horizon + 1].reshape(-1)
    return np.concatenate([hist_block, future_block])
