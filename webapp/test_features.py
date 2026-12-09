"""Kiểm thử: đảm bảo tầng feature của webapp KHÔNG làm lệch khoa học gốc.

Chạy: python -m pytest webapp/test_features.py  (hoặc python webapp/test_features.py)
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from webapp import features


def test_prepare_from_records_matches_load_and_prepare():
    """prepare_from_records phải cho cùng kết quả với load_and_prepare gốc."""
    ref, _ = features.prepare_from_csv()
    # Dựng lại "raw" từ chính CSV rồi đưa qua prepare_from_records.
    raw = pd.concat(
        [pd.read_csv(p) for p in sorted((features.config.REPO_ROOT / "solarpower" / "data").glob("data_*.csv"))],
        ignore_index=True,
    )
    raw["timestamp"] = pd.to_datetime(raw[["year", "month", "day", "hour", "minute"]])
    got = features.prepare_from_records(raw)

    for col in ["p_thuc_phat_mw", "ghi", "cos_zenith", "time_sin", "month_cos"]:
        assert np.allclose(
            ref[col].to_numpy(np.float64), got[col].to_numpy(np.float64), equal_nan=True
        ), f"cột {col} lệch"
    assert (ref["is_observed_row"].to_numpy() == got["is_observed_row"].to_numpy()).all()


def test_feature_vector_length():
    """Độ dài vector = LOOKBACK*|HIST| + horizon*|FUTURE| (khớp make_samples)."""
    df, _ = features.prepare_from_csv()
    origin = df.index[100]
    horizon = 8
    x = features.build_feature_vector(df, origin, horizon)
    expected = features.LOOKBACK * len(features.HIST_COLS) + horizon * len(features.FUTURE_COLS)
    assert x.shape == (expected,)


if __name__ == "__main__":
    test_prepare_from_records_matches_load_and_prepare()
    test_feature_vector_length()
    print("OK: feature reuse khớp pipeline gốc")
