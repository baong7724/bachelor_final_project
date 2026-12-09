"""Cấu hình nhà máy và đường dẫn (12-factor: đọc từ env, có mặc định)."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent
DATA_DIR = ROOT / "data"
DB_PATH = Path(os.getenv("TMS_DB_PATH", DATA_DIR / "tms.db"))

# Thư mục chứa model .joblib (mặc định solarpower/models).
MODELS_DIR = Path(os.getenv("TMS_MODELS_DIR", REPO_ROOT / "solarpower" / "models"))
# Thư mục chứa CSV gốc để seed.
CSV_DIR = Path(os.getenv("TMS_CSV_DIR", REPO_ROOT / "solarpower" / "data"))

# Công suất định mức (MW) — dùng cho chuẩn hoá APE theo QĐ67.
PMAX_MW = float(os.getenv("TMS_PMAX_MW", "40.0"))
RESOLUTION_MIN = 30

# Ngưỡng MAPE theo NSMO 4889/2025.
MAPE_THRESHOLD_INTRADAY = 11.5  # trong ngày (D)
MAPE_THRESHOLD_AHEAD = 15.0     # ngày tới / D+2 / tuần tới

# Chỉ tiêu dự báo định sẵn (báo cáo dự báo theo mục tiêu).
FORECAST_TARGETS = {
    "san_luong_ngay_mwh": float(os.getenv("TMS_TARGET_DAILY_MWH", "180.0")),
    "cong_suat_dinh_mw": float(os.getenv("TMS_TARGET_PEAK_MW", "35.0")),
}

# Loại dự báo → số bước (mỗi bước 30 phút).
FORECAST_TYPES = {
    "D": {"label": "Trong ngày (4h)", "horizon_steps": 8, "threshold": MAPE_THRESHOLD_INTRADAY},
    "D1": {"label": "Ngày tới (24h)", "horizon_steps": 48, "threshold": MAPE_THRESHOLD_AHEAD},
    "D2": {"label": "Hai ngày tới (48h)", "horizon_steps": 96, "threshold": MAPE_THRESHOLD_AHEAD},
}
