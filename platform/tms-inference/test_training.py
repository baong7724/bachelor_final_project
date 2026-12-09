from __future__ import annotations

from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import pytest
from sklearn.ensemble import ExtraTreesRegressor

import features as ft
import training
from adapters import champion

MODEL = Path(__file__).resolve().parents[2] / "solarpower" / "models" / "extra_trees_oracle_weather.joblib"


def _records(start: str, end: str, curtailed=()) -> pd.DataFrame:
    df, _ = ft.te.load_and_prepare()
    src = df[df["is_observed_row"]].loc[start:end]
    out = src[ft.HIST_COLS].copy()
    out["curtailed"] = src.index.isin(pd.DatetimeIndex(curtailed)).astype(float)
    out["timestamp"] = src.index.tz_localize(ft.SITE_TZ).tz_convert("UTC")
    return out.reset_index(drop=True)


def test_curtailed_steps_are_not_graded():
    ts = pd.Timestamp("2025-05-10 11:00")
    df = ft.prepare_from_records(_records("2025-05-01", "2025-05-20", [ts]))
    _, _, origins, graded, _ = training.make_samples(df, 8, training.future_blocks(df, 8, None))
    i = np.flatnonzero(origins == ts - pd.Timedelta(minutes=30))[0]
    assert not graded[i, 0] and graded[i, 1]


def test_issue_gap_uses_the_vintage_known_at_issue_time():
    idx = pd.date_range("2025-06-10", "2025-06-12", freq="30min")
    df = pd.DataFrame({c: 0.0 for c in ft.FUTURE_COLS}, index=idx)
    valid = pd.Timestamp("2025-06-11 12:00")
    utc = lambda t: ft.to_utc(pd.Timestamp(t))
    vintages = pd.DataFrame({"valid_at": [utc(valid)] * 2, "issued_at": [utc("2025-06-10 14:30"), utc("2025-06-10 20:00")],
                             "ghi": [111.0, 999.0]})
    row, k, g = idx.get_loc(valid), 25, ft.FUTURE_COLS.index("ghi")
    assert training.future_blocks(df, k, vintages)[k - 1][row, g] == 999.0
    assert training.future_blocks(df, k, vintages, issue_gap=9 * 60)[k - 1][row, g] == 111.0


def test_anchored_products_train_weather_only(monkeypatch):
    from adapters import db
    monkeypatch.setattr(db, "champion", lambda ftype: None)
    with pytest.raises(ValueError, match="chỉ thời tiết"):
        training.start("D1", {"lookback": 48})


def test_training_on_a_dataset_version_reads_the_data_as_it_was(monkeypatch, tmp_path):
    from adapters import db
    monkeypatch.setattr(champion, "REGISTRY_DIR", tmp_path)
    records = _records("2025-03-01", "2025-05-31")
    seen = {}
    def load(ts_from=None, ts_to=None, ingested_before=None):
        seen.update(ts_to=ts_to, ingested_before=ingested_before)
        return records[pd.to_datetime(records["timestamp"]) <= ts_to].reset_index(drop=True)
    cut = pd.Timestamp("2025-05-15T12:00:00Z")
    monkeypatch.setattr(db, "dataset_version", lambda v: {"version": v, "row_to": cut, "created_at": cut + pd.Timedelta(hours=1)})
    monkeypatch.setattr(db, "load_measurements", load)
    monkeypatch.setattr(db, "insert_dataset_version", lambda row: None)
    saved: dict = {}
    monkeypatch.setattr(db, "insert_model_version", saved.update)
    monkeypatch.setattr(training, "_champion", lambda ftype: (None, None))
    training._train("D", {"weather_source": "oracle", "holdout_days": 20, "lookback": 48, "n_estimators": 5, "dataset_version": "ds-x"})
    assert seen["ts_to"] == cut and seen["ingested_before"] == cut + pd.Timedelta(hours=1)
    assert pd.Timestamp(saved["holdout_to"]) <= cut and "ds-x" in saved["notes"]


def test_check_artifact_contract():
    art = joblib.load(MODEL)
    training.check_artifact(art, 8)
    with pytest.raises(ValueError, match="horizon_steps"):
        training.check_artifact(art, 48)
    bad = {**art, "configuration": {**art["configuration"], "future_cols": ft.FUTURE_COLS[:-1]}}
    with pytest.raises(ValueError, match="đặc trưng"):
        training.check_artifact(bad, 8)
    with pytest.raises(ValueError, match="dict"):
        training.check_artifact("not a model", 8)


def test_upload_rejects_unreadable_file_and_cleans_up(monkeypatch, tmp_path):
    monkeypatch.setattr(champion, "REGISTRY_DIR", tmp_path)
    with pytest.raises(ValueError, match="không đọc được tệp joblib"):
        training.start_upload("D", b"not a model", "bad.joblib", {})
    assert not any(tmp_path.iterdir())


def test_gate_requires_margin():
    m = {"mape_daytime": 10.0}
    assert not training._gate("D1", m, {"mape_daytime": 10.0}, {"mape_daytime": 9.95})["better_than_champion"]
    assert training._gate("D1", m, {"mape_daytime": 10.0}, {"mape_daytime": 9.8})["better_than_champion"]
    assert training._gate("D1", m, None, None)["better_than_champion"]


def test_retrain_clones_champion_and_upload_is_graded_after_train_to(monkeypatch, tmp_path):
    from adapters import db
    monkeypatch.setattr(champion, "REGISTRY_DIR", tmp_path)
    records = _records("2025-03-01", "2025-05-31")
    df = ft.prepare_from_records(records)
    x, y, *_ = training.make_samples(df, 8, training.future_blocks(df, 8, None))
    tiny = ExtraTreesRegressor(n_estimators=3, min_samples_leaf=7, random_state=1).fit(x[:500], y[:500])
    champ = {"model": tiny, "configuration": {"horizon_steps": 8, "lookback_steps": 48}}
    saved: dict = {}
    monkeypatch.setattr(db, "load_measurements", lambda *a: records)
    monkeypatch.setattr(db, "insert_dataset_version", lambda row: None)
    monkeypatch.setattr(db, "insert_model_version", saved.update)
    monkeypatch.setattr(db, "promote", lambda *a, **k: saved.update(promoted=True))
    monkeypatch.setattr(training, "_champion", lambda ftype: ("mv-champ", champ))

    training._train("D", {"weather_source": "oracle", "holdout_days": 20, "lookback": 48})
    model = joblib.load(saved["artifact_path"])["model"]
    assert model.n_estimators == 3 and model.min_samples_leaf == 7
    assert saved["parent_version"] == "mv-champ" and saved["metrics"]["champion_same_holdout"]

    path = tmp_path / "up.joblib"
    train_to = "2025-05-01T00:00:00+07:00"
    joblib.dump({**champ, "configuration": {**champ["configuration"], "train_to": train_to}}, path)
    saved.clear()
    training._evaluate_upload("D", {"artifact_path": str(path), "version": "mv-D-up-x", "filename": "up.joblib"})
    assert pd.Timestamp(saved["holdout_from"]) > pd.Timestamp(train_to)
    assert saved["algo"] == "ExtraTreesRegressor" and "promoted" not in saved
