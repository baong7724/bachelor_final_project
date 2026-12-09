"""Pure forecast core: feature vector → clipped, night-zero prediction.

No FastAPI, no DB, no NATS here — this is the domain logic, unit-testable against a
CSV frame. Adapters (db, champion loader, bus) live in adapters/ and main.py.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from features import FUTURE_COLS, LOOKBACK, PMAX_MW, RESOLUTION_MIN, SITE_TZ, build_feature_vector


def _constrain(pred: np.ndarray, df: pd.DataFrame, origin_ts: pd.Timestamp, horizon: int) -> np.ndarray:
    """train_evaluate's physical constraints: clip to [0, Pđm], night steps
    (future cos_zenith <= 0) are zero."""
    pred = np.clip(pred, 0.0, PMAX_MW)
    i = df.index.get_loc(origin_ts)
    future_zenith = df["cos_zenith"].to_numpy()[i + 1 : i + horizon + 1]
    pred[..., future_zenith <= 0] = 0.0
    return pred


def predict(model, df: pd.DataFrame, origin_ts: pd.Timestamp, horizon: int,
            lookback: int = LOOKBACK, future_cols: list[str] = FUTURE_COLS) -> np.ndarray:
    """Predict `horizon` steps from `origin_ts` using the loaded model."""
    x = build_feature_vector(df, origin_ts, horizon, lookback, future_cols)
    pred = np.asarray(model.predict(x.reshape(1, -1))).reshape(-1)
    return _constrain(pred, df, origin_ts, horizon)


def band(model, df: pd.DataFrame, origin_ts: pd.Timestamp, horizon: int,
         lookback: int = LOOKBACK, future_cols: list[str] = FUTURE_COLS):
    """P10/P90 from the spread of the ensemble's trees (no retraining needed).
    ponytail: tree spread is a heuristic band, not calibrated quantiles; add
    conformal calibration on holdout residuals if coverage must be guaranteed."""
    trees = getattr(model, "estimators_", None)
    if trees is None:
        return None, None
    x = build_feature_vector(df, origin_ts, horizon, lookback, future_cols).reshape(1, -1)
    per_tree = np.stack([np.asarray(t.predict(x)).reshape(-1) for t in trees])
    lo, hi = np.percentile(per_tree, [10, 90], axis=0)
    return _constrain(lo, df, origin_ts, horizon), _constrain(hi, df, origin_ts, horizon)


def rows_for(origin_ts: pd.Timestamp, pred: np.ndarray, lo=None, hi=None) -> list[dict]:
    """Materialise prediction into bus/DB rows with valid_ts + horizon_step.
    `origin_ts` is plant-local naive; emitted timestamps carry the site offset."""
    origin = origin_ts.tz_localize(SITE_TZ) if origin_ts.tz is None else origin_ts
    out = []
    for step, p in enumerate(pred):
        valid = origin + pd.Timedelta(minutes=RESOLUTION_MIN * (step + 1))
        row = {"valid_ts": valid.isoformat(), "horizon_step": step + 1, "p_pred_mw": float(p)}
        if lo is not None:
            row["p10_mw"], row["p90_mw"] = float(lo[step]), float(hi[step])
        out.append(row)
    return out
