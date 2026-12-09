"""Feature layer — reuse the validated science in
solarpower/scripts/train_evaluate.py verbatim. We import and glue it for a single
issue-time; we never re-implement the windowing / night-zero / encoding logic.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd

# Locate the repo root (…/datn) from …/datn/platform/tms-inference or /app in Docker.
def _repo_root() -> Path:
    p = Path(__file__).resolve()
    for anc in [p.parents[2] if len(p.parents) > 2 else None, p.parents[1] if len(p.parents) > 1 else None, Path("/app"), Path("/repo")]:
        if anc is None: continue
        if (anc / "solarpower" / "scripts" / "train_evaluate.py").exists():
            return anc
        if (anc / "scripts" / "train_evaluate.py").exists():
            return anc
    return p.parents[2] if len(p.parents) > 2 else p.parent
REPO_ROOT = _repo_root()
# scripts may be at REPO_ROOT/solarpower/scripts or /app/solarpower/scripts or /app/scripts
for cand in [REPO_ROOT / "solarpower" / "scripts", REPO_ROOT / "scripts", Path("/app/scripts"), Path("/app/solarpower/scripts")]:
    if cand.exists():
        SCRIPTS = cand
        break
else:
    SCRIPTS = REPO_ROOT / "solarpower" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import train_evaluate as te  # noqa: E402  (reuse validated pipeline)

HIST_COLS = te.HIST_COLS
FUTURE_COLS = te.FUTURE_COLS
LOOKBACK = te.LOOKBACK
PMAX_MW = te.PMAX_MW
RESOLUTION_MIN = 30
# The model's calendar features were trained on plant-local wall time.
SITE_TZ = os.getenv("TMS_SITE_TIMEZONE", "Asia/Ho_Chi_Minh")
SITE_LAT = float(os.getenv("TMS_SITE_LAT", "11.8652"))
SITE_LON = float(os.getenv("TMS_SITE_LON", "107.0174"))


def to_local_naive(ts) -> pd.Timestamp | pd.DatetimeIndex:
    """tz-aware → plant-local naive; naive input is already plant-local."""
    if getattr(ts, "tz", None) is None:
        return ts
    return ts.tz_convert(SITE_TZ).tz_localize(None)


def to_utc(ts):
    """Inverse of to_local_naive (naive = plant-local)."""
    if getattr(ts, "tz", None) is None:
        ts = ts.tz_localize(SITE_TZ)
    return ts.tz_convert("UTC")


def cos_zenith(labels_utc: pd.DatetimeIndex) -> np.ndarray:
    """Solar cos(zenith) for 30-min periods labelled by their start — matches the
    Solcast column (evaluated at period centre t+15min, whole-degree zenith)."""
    t = labels_utc + pd.Timedelta(minutes=15)
    doy = np.asarray(t.dayofyear)
    h = np.asarray(t.hour + t.minute / 60.0)
    g = 2 * np.pi / 365 * (doy - 1 + (h - 12) / 24)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g)
            + 0.000907 * np.sin(2 * g) - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqt = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g)
                    - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    ha = np.radians((h * 60 + eqt + 4 * SITE_LON) / 4 - 180)
    lat = np.radians(SITE_LAT)
    cz = np.sin(lat) * np.sin(decl) + np.cos(lat) * np.cos(decl) * np.cos(ha)
    return np.cos(np.radians(np.round(np.degrees(np.arccos(np.clip(cz, -1, 1))))))


def prepare_from_records(df_raw: pd.DataFrame, start: pd.Timestamp | None = None) -> pd.DataFrame:
    """Normalise a 30-min frame (needs a 'timestamp' column + raw columns) exactly
    like train_evaluate.load_and_prepare: reindex to a regular grid, night-zero
    fill, interpolate slow meteorology, add cyclical time/month encodings.
    """
    raw = df_raw.sort_values("timestamp").drop_duplicates("timestamp", keep="last")
    idx = pd.DatetimeIndex(raw["timestamp"])
    if idx.tz is not None:  # DB returns true instants; features use plant-local wall time
        idx = to_local_naive(idx)
        raw = raw.assign(timestamp=idx)
    full = pd.date_range(min(idx.min(), start) if start is not None else idx.min(), idx.max(), freq="30min")
    df = raw.set_index("timestamp").reindex(full)
    df.index.name = "timestamp"
    df["is_observed_row"] = df.index.isin(idx)

    zero_cols = ["p_thuc_phat_mw", "ghi", "dni", "dhi", "gti", "cos_zenith", "precipitation_rate"]
    df[zero_cols] = df[zero_cols].fillna(0.0)
    slow_cols = ["air_temp", "cloud_opacity", "relative_humidity", "precipitable_water"]
    df[slow_cols] = df[slow_cols].interpolate(method="time", limit_direction="both")

    hour = df.index.hour + df.index.minute / 60.0
    # The plant source only carries 06:00–19:00 local rows, so training saw zeros
    # outside that window; forecast weather must look the same (no-op for CSV).
    df.loc[(hour < 6) | (hour > 19), zero_cols] = 0.0
    month = df.index.month
    df["time_sin"] = np.sin(2 * np.pi * hour / 24)
    df["time_cos"] = np.cos(2 * np.pi * hour / 24)
    df["month_sin"] = np.sin(2 * np.pi * month / 12)
    df["month_cos"] = np.cos(2 * np.pi * month / 12)
    return df


# Weather-only models: future weather the provider actually issues (no
# precipitable water, which only the origin measurement carried).
NWP_COLS = [c for c in FUTURE_COLS if c != "precipitable_water"]


def config_of(artifact: dict) -> tuple[int, list[str]]:
    """(lookback steps, future columns) of a model artifact; legacy = 48 + FUTURE_COLS."""
    cfg = artifact.get("configuration", {})
    lookback = int(cfg.get("lookback_steps", LOOKBACK))
    return lookback, list(cfg.get("future_cols", FUTURE_COLS if lookback else NWP_COLS))


def build_feature_vector(df: pd.DataFrame, origin_ts: pd.Timestamp, horizon: int,
                         lookback: int = LOOKBACK, future_cols: list[str] = FUTURE_COLS) -> np.ndarray:
    """Assemble one feature vector for `origin_ts`, `horizon` future steps — mirrors
    train_evaluate.make_samples: `lookback` history rows (HIST_COLS) ending at origin
    + `horizon` future rows (`future_cols`). lookback=0 → weather-only model.
    """
    if origin_ts not in df.index:
        raise ValueError(f"origin {origin_ts} không có trong dữ liệu")
    i = df.index.get_loc(origin_ts)
    if i - lookback + 1 < 0:
        raise ValueError(f"Thiếu dữ liệu lịch sử (cần >= {lookback} bước trước origin)")
    if i + horizon >= len(df):
        raise ValueError("Thiếu dữ liệu khí tượng tương lai cho horizon yêu cầu")
    hist = df[HIST_COLS].to_numpy(dtype=np.float32)
    future = df[future_cols].to_numpy(dtype=np.float32)
    hist_block = hist[i - lookback + 1 : i + 1].reshape(-1) if lookback else np.empty(0, np.float32)
    future_block = future[i + 1 : i + horizon + 1].reshape(-1)
    return np.concatenate([hist_block, future_block])
