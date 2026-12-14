from __future__ import annotations


import joblib
import numpy as np
import pandas as pd
import pytest
from sklearn.ensemble import ExtraTreesRegressor

import datasets
import features as ft
import training
from adapters import champion
from conftest import MODEL, needs_model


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


def _fake_db(monkeypatch, tmp_path, records):
    """In-memory dataset_versions + model_versions over `records` as the live table."""
    from adapters import db
    monkeypatch.setattr(champion, "REGISTRY_DIR", tmp_path)
    store: dict = {}
    def load(ts_from=None, ts_to=None, ingested_before=None):
        t = pd.to_datetime(records["timestamp"])
        return records[(t >= ts_from) & (t <= ts_to)].reset_index(drop=True)
    monkeypatch.setattr(db, "load_measurements", load)
    monkeypatch.setattr(db, "insert_snapshot", lambda row: store.update({row["version"]: {**row, "kind": "snapshot", "dvc_hash": row["hash"]}}))
    monkeypatch.setattr(db, "dataset_version", store.get)
    monkeypatch.setattr(db, "observed_bounds", lambda: (pd.Timestamp(records["timestamp"].min()), pd.Timestamp(records["timestamp"].max())))
    monkeypatch.setattr(db, "models_on_dataset", lambda v: 0)
    monkeypatch.setattr(db, "delete_snapshot", store.pop)
    monkeypatch.setattr(db, "model", lambda v: {"train_to": pd.Timestamp("2025-05-30T00:00:00Z")})
    monkeypatch.setattr(db, "count_stage", lambda t, s: 0)
    monkeypatch.setattr(db, "pipeline_settings", lambda: {})
    return store


def test_training_reads_the_frozen_dataset_not_the_live_table(monkeypatch, tmp_path):
    from adapters import db
    records = _records("2025-03-01", "2025-05-31")
    _fake_db(monkeypatch, tmp_path, records)
    ds = datasets.create("Xuân 2025", "", "2025-03-01", "2025-05-20", [{"from": "2025-04-10", "to": "2025-04-12"}])
    assert ds["stats"]["days_excluded"] == 3 and ds["stats"]["days_with_data"] == 81 - 3
    records["p_thuc_phat_mw"] = 0.0  # the plant re-sends everything afterwards: the version must not move
    saved: dict = {}
    monkeypatch.setattr(db, "insert_model_version", saved.update)
    monkeypatch.setattr(training, "_champion", lambda ftype: (None, None))
    training._train("D", {"weather_source": "oracle", "holdout_days": 20, "lookback": 48, "n_estimators": 5,
                          "dataset_version": ds["version"]})
    assert saved["dataset_version"] == ds["version"] and "Xuân 2025" in saved["notes"]
    assert pd.Timestamp(saved["holdout_to"]) <= pd.Timestamp("2025-05-21T00:00:00+07:00")
    assert saved["metrics"]["mape_daytime"] > 1  # learned real output, not the zeroed live table


def test_excluded_days_remove_every_sample_that_touches_them():
    df = ft.prepare_from_records(_records("2025-05-01", "2025-05-20"))
    fut = training.future_blocks(df, 8, None)
    gone = {pd.Timestamp("2025-05-10").date()}
    _, _, origins, _, _ = training.samples_for(df, 8, fut, 48, ft.FUTURE_COLS, gone)
    _, _, every, _, _ = training.samples_for(df, 8, fut, 48, ft.FUTURE_COLS)
    lost = every[~every.isin(origins)]
    assert len(lost) and not origins.normalize().isin([pd.Timestamp("2025-05-10")]).any()
    assert not ((origins >= pd.Timestamp("2025-05-10 06:00")) & (origins < pd.Timestamp("2025-05-11 23:30"))).any()  # 24 h history
    assert lost.max() < pd.Timestamp("2025-05-12") and lost.min() >= pd.Timestamp("2025-05-09 20:00")  # targets 4 h ahead


def test_tampered_dataset_file_is_refused(monkeypatch, tmp_path):
    import gzip
    _fake_db(monkeypatch, tmp_path, _records("2025-05-01", "2025-05-05"))
    ds = datasets.create("Năm ngày", "", "2025-05-01", "2025-05-05")
    with gzip.open(ds["path"], "ab") as f:
        f.write(b"2025-05-06T05:00:00Z,40\n")
    with pytest.raises(ValueError, match="sha256"):
        datasets.load(ds["version"])


@needs_model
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
    _fake_db(monkeypatch, tmp_path, records)
    monkeypatch.setattr(db, "insert_model_version", saved.update)
    monkeypatch.setattr(db, "promote", lambda *a, **k: saved.update(promoted=True))
    monkeypatch.setattr(training, "_champion", lambda ftype: ("mv-champ", champ))

    training._train("D", {"weather_source": "oracle", "holdout_days": 20, "lookback": 48})
    model = joblib.load(saved["artifact_path"])["model"]
    assert model.n_estimators == 3 and model.min_samples_leaf == 7
    assert saved["parent_version"] == "mv-champ" and saved["metrics"]["champion_same_holdout"]
    assert saved["metrics"]["champion_saw_holdout"] is True  # champion trained to 30/05, holdout is May
    assert saved["dataset_version"].startswith("ds-")  # a scheduled retrain still records its data version
    assert saved["stage"] in ("shadow", "rejected") and "promoted" not in saved  # the offline gate never promotes

    path = tmp_path / "up.joblib"
    train_to = "2025-05-01T00:00:00+07:00"
    joblib.dump({**champ, "configuration": {**champ["configuration"], "train_to": train_to}}, path)
    saved.clear()
    training._evaluate_upload("D", {"artifact_path": str(path), "version": "mv-D-up-x", "filename": "up.joblib"})
    assert pd.Timestamp(saved["holdout_from"]) > pd.Timestamp(train_to)
    assert saved["algo"] == "ExtraTreesRegressor" and "promoted" not in saved


def test_code_commit_prefers_override_then_image_build(monkeypatch):
    monkeypatch.delenv("TMS_CODE_COMMIT", raising=False)
    monkeypatch.delenv("TMS_BUILD_COMMIT", raising=False)
    assert training.code_commit() == "unknown"
    monkeypatch.setenv("TMS_BUILD_COMMIT", "abc1234def56")
    monkeypatch.setenv("TMS_CODE_COMMIT", "unknown")  # compose default must not hide the image's commit
    assert training.code_commit() == "abc1234def56"
    monkeypatch.setenv("TMS_CODE_COMMIT", "local-dirty")
    assert training.code_commit() == "local-dirty"
