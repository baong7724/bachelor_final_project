"""Self-check: the inference core must reproduce train_evaluate's predictions on
2025 data within tolerance, and honour the physical constraints. Runs against the
real champion .joblib + CSVs — no DB/NATS. This is the regression guard that the
platform serves the SAME science as the research pipeline.

Run:  .venv/bin/python -m pytest platform/tms-inference/test_forecast_core.py -q
"""
from __future__ import annotations

from pathlib import Path

import joblib
import numpy as np
import pandas as pd

import features as ft
from forecast_core import predict, rows_for

REPO_ROOT = Path(__file__).resolve().parents[2]
MODEL = REPO_ROOT / "solarpower" / "models" / "extra_trees_oracle_weather.joblib"


def _prepared():
    df, _ = ft.te.load_and_prepare()
    return df


def test_matches_training_pipeline():
    """predict() on a 2025 daytime origin equals train_evaluate's own path."""
    artifact = joblib.load(MODEL)
    model = artifact["model"]
    df = _prepared()

    # Pick an observed daytime origin in 2025 with 8 future steps available.
    obs = df[df["is_observed_row"] & (df.index.year == 2025) & (df["cos_zenith"] > 0)]
    origin = obs.index[100]

    pred = predict(model, df, origin, horizon=ft.te.HORIZON)

    # Reference: build the same vector the training script builds and predict raw.
    x = ft.build_feature_vector(df, origin, ft.te.HORIZON)
    ref = np.clip(model.predict(x.reshape(1, -1)).reshape(-1), 0.0, ft.PMAX_MW)
    i = df.index.get_loc(origin)
    ref[df["cos_zenith"].to_numpy()[i + 1 : i + 9] <= 0] = 0.0

    assert np.allclose(pred, ref)
    assert pred.shape == (8,)
    assert (pred >= 0).all() and (pred <= ft.PMAX_MW).all()


def test_night_origin_is_all_zero_future_night():
    """A late-evening origin whose future steps are all night → all-zero forecast."""
    artifact = joblib.load(MODEL)
    df = _prepared()
    night = df[(df.index.hour == 20) & (df["cos_zenith"] <= 0)]
    # need 8 future steps still in night
    origin = night.index[10]
    pred = predict(artifact["model"], df, origin, horizon=8)
    assert (pred == 0).all()


def test_rows_shape():
    rows = rows_for(pd.Timestamp("2025-06-01T08:00:00"), np.array([1.0, 2.0, 3.0]))
    assert len(rows) == 3
    assert rows[0]["horizon_step"] == 1
    assert rows[2]["valid_ts"].endswith("09:30:00+07:00")


def _fake_db(monkeypatch, mutate_after=None):
    """Point-in-time loaders over the CSV frame; records every measurement read."""
    from adapters import db
    df = _prepared()
    src = df[df["is_observed_row"]].copy()
    src.index = src.index.tz_localize(ft.SITE_TZ).tz_convert("UTC")
    reads = []

    def load_measurements(ts_from=None, ts_to=None):
        reads.append(pd.Timestamp(ts_to))
        rows = src.loc[pd.Timestamp(ts_from):pd.Timestamp(ts_to)].copy()
        if mutate_after is not None:  # "late actuals" — would leak if ever read
            rows.loc[rows.index > ft.to_utc(mutate_after), "p_thuc_phat_mw"] += 5.0
        return rows[ft.HIST_COLS].assign(timestamp=rows.index).reset_index(drop=True)

    def load_weather_forecasts(provider, issued_before, valid_from, valid_to):
        idx = pd.date_range(pd.Timestamp(valid_from) + db.STEP, valid_to, freq=db.STEP)
        w = df.reindex(idx.tz_convert(ft.SITE_TZ).tz_localize(None))
        out = w[["ghi", "dni", "dhi", "gti", "cos_zenith", "air_temp", "cloud_opacity",
                 "relative_humidity", "precipitable_water", "precipitation_rate"]].reset_index(drop=True)
        return out.assign(timestamp=idx, valid_at=idx, issued_at=pd.Timestamp(issued_before))

    monkeypatch.setattr(db, "load_measurements", load_measurements)
    monkeypatch.setattr(db, "load_weather_forecasts", load_weather_forecasts)
    return db, reads


def test_point_in_time_never_reads_future_actuals(monkeypatch):
    origin = pd.Timestamp("2025-06-15 08:00")
    db, reads = _fake_db(monkeypatch)
    frame, lineage = db.load_point_in_time_frame(origin, 48, "x")
    assert max(reads) <= ft.to_utc(origin)
    assert lineage["data_cutoff_at"] == ft.to_utc(origin).isoformat()
    # future target column is never populated from actuals
    assert (frame.loc[origin + pd.Timedelta(minutes=30):, "p_thuc_phat_mw"] == 0).all()
    model = joblib.load(MODEL)["model"]
    a = predict(model, frame, origin, 8)
    # actuals arriving after the origin cannot change an already-issued forecast
    db2, _ = _fake_db(monkeypatch, mutate_after=origin)
    frame2, _ = db2.load_point_in_time_frame(origin, 48, "x")
    assert frame.equals(frame2)
    assert np.allclose(a, predict(model, frame2, origin, 8))


def test_missing_weather_coverage_rejected(monkeypatch):
    import pytest
    db, _ = _fake_db(monkeypatch)
    full = db.load_weather_forecasts
    monkeypatch.setattr(db, "load_weather_forecasts", lambda *a: full(*a).iloc[:-3])
    with pytest.raises(ValueError, match="thiếu 3/"):
        db.load_point_in_time_frame(pd.Timestamp("2025-06-15 08:00"), 8, "x")


def test_unobserved_origin_rejected(monkeypatch):
    import pytest
    db, _ = _fake_db(monkeypatch)
    with pytest.raises(ValueError, match="Origin"):
        db.load_point_in_time_frame(pd.Timestamp("2025-06-15 02:00"), 8, "x")


def test_tz_aware_db_rows_become_plant_local():
    raw = pd.DataFrame({"timestamp": pd.to_datetime(["2025-06-15T01:00:00Z", "2025-06-15T01:30:00Z"]),
                        **{c: [1.0, 2.0] for c in ft.HIST_COLS}})
    df = ft.prepare_from_records(raw)
    assert df.index[0] == pd.Timestamp("2025-06-15 08:00")  # UTC+7


def test_weather_only_model_needs_no_measurements(monkeypatch):
    """lookback=0: a night origin with no plant data still forecasts, from the
    vintage alone; the tree-spread band brackets the point forecast."""
    from sklearn.ensemble import ExtraTreesRegressor
    from forecast_core import band
    db, reads = _fake_db(monkeypatch)
    origin = pd.Timestamp("2025-06-15 22:00")  # plant reports nothing at night
    frame, lineage = db.load_weather_frame(origin, 48, "x")
    assert reads == [] and lineage["data_cutoff_at"] is None
    rng = np.random.default_rng(0)
    model = ExtraTreesRegressor(n_estimators=10, random_state=0).fit(
        rng.random((50, 48 * len(ft.NWP_COLS))), rng.random((50, 48)) * 30)
    pred = predict(model, frame, origin, 48, 0, ft.NWP_COLS)
    lo, hi = band(model, frame, origin, 48, 0, ft.NWP_COLS)
    assert (pred[:15] == 0).all()  # 22:30–05:30 is night
    assert (lo <= pred + 1e-6).all() and (pred <= hi + 1e-6).all() and (hi > lo).any()
