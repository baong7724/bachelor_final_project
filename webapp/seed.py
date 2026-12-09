"""Seed: nạp CSV gốc vào measurements, đăng ký model champion từ .joblib.

Chạy: python -m webapp.seed   (từ thư mục gốc dự án, trong venv đã cài deps)
"""
from __future__ import annotations

import json
from datetime import datetime

from . import config, db, features, repository


def seed_measurements(conn) -> str:
    df, audit = features.prepare_from_csv()
    version = "ds_seed_" + datetime.now().strftime("%Y%m%d")
    n = repository.upsert_measurements(conn, df, source="excel", dataset_version=version)
    repository.record_dataset_version(conn, version, "csv_seed", df,
                                      note=json.dumps(audit, default=str))
    print(f"[seed] measurements: {n} hàng, dataset_version={version}")
    return version


def register_joblib_models(conn, dataset_version: str) -> None:
    """Đăng ký các artifact .joblib có sẵn; đặt champion cho mỗi forecast_type."""
    registered = 0
    for ftype, spec in config.FORECAST_TYPES.items():
        # Quy ước tên artifact theo horizon; champion 4h đã có sẵn.
        candidates = {
            "D": ["extra_trees_oracle_weather.joblib"],
            "D1": ["extra_trees_next_day_oracle.joblib", "extra_trees_48step_oracle.joblib"],
            "D2": ["extra_trees_next_two_day_oracle.joblib", "extra_trees_96step_oracle.joblib"],
        }.get(ftype, [])
        path = next((config.MODELS_DIR / c for c in candidates
                     if (config.MODELS_DIR / c).exists()), None)
        if not path:
            print(f"[seed] bỏ qua {ftype}: chưa có artifact ({candidates})")
            continue
        metrics = _read_metrics(ftype)
        threshold_pass = metrics.get("mape", 999) <= spec["threshold"]
        version = f"{ftype}_champion_v1"
        repository.register_model(
            conn, version, str(path), algo="ExtraTrees", forecast_type=ftype,
            horizon_steps=spec["horizon_steps"], dataset_version=dataset_version,
            metrics=metrics, threshold_pass=threshold_pass, stage="champion")
        registered += 1
        print(f"[seed] champion {ftype}: {path.name} (mape={metrics.get('mape')})")
    print(f"[seed] đã đăng ký {registered} model")


def _read_metrics(ftype: str) -> dict:
    """Đọc MAPE ban ngày từ metrics.json của train_evaluate (chỉ cho D)."""
    mpath = config.MODELS_DIR / "metrics.json"
    if ftype == "D" and mpath.exists():
        try:
            m = json.loads(mpath.read_text())
            d = m["metrics"]["extra_trees_oracle_weather"]["daylight_actual_gt_zero"]
            return {"mape": round(d["capacity_normalized_absolute_percentage_error_mean"], 3),
                    "mae": round(d["mae_native_units"], 3), "rmse": round(d["rmse_native_units"], 3)}
        except (KeyError, json.JSONDecodeError):
            pass
    return {}


def main() -> None:
    db.init_db()
    with db.connect() as conn:
        ds = seed_measurements(conn)
        register_joblib_models(conn, ds)


if __name__ == "__main__":
    main()
