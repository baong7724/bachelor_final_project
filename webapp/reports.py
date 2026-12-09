"""Báo cáo QĐ67: hiện trạng (theo khoảng ngày), dự báo theo chỉ tiêu, độ chính xác.

APEᵢ = |P_pred − P_actual| / Pđm × 100  (chuẩn hoá theo công suất định mức).
MAPE = trung bình APE. Cờ "Vượt quá" khi MAPE > ngưỡng NSMO.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config, repository


def status_report(conn, ts_from: str, ts_to: str) -> dict:
    """Báo cáo hiện trạng vận hành theo khoảng ngày (từ công suất thực tế)."""
    df = repository.load_measurements(conn, ts_from, ts_to)
    obs = df[df["is_observed_row"]] if not df.empty else df
    if obs.empty:
        return {"from": ts_from, "to": ts_to, "empty": True}
    p = obs["p_thuc_phat_mw"].astype(float)
    hours = config.RESOLUTION_MIN / 60.0
    return {
        "from": ts_from, "to": ts_to, "empty": False,
        "so_ban_ghi": int(len(obs)),
        "san_luong_mwh": round(float(p.sum() * hours), 2),
        "cong_suat_dinh_mw": round(float(p.max()), 3),
        "cong_suat_tb_mw": round(float(p.mean()), 3),
        "he_so_cong_suat_pct": round(float(p.mean() / config.PMAX_MW * 100), 2),
        "series": [
            {"ts": t.isoformat(), "p": None if pd.isna(v) else round(float(v), 3)}
            for t, v in zip(obs["timestamp"], p)
        ],
    }


def forecast_target_report(conn, forecast_type: str, ts_from: str, ts_to: str) -> dict:
    """Báo cáo dự báo so với chỉ tiêu định sẵn (sản lượng ngày, công suất đỉnh)."""
    fc = repository.load_forecasts_joined(conn, forecast_type, ts_from, ts_to)
    if fc.empty:
        return {"forecast_type": forecast_type, "empty": True}
    fc["day"] = pd.to_datetime(fc["valid_ts"]).dt.date.astype(str)
    hours = config.RESOLUTION_MIN / 60.0
    tgt = config.FORECAST_TARGETS
    days = []
    for day, g in fc.groupby("day"):
        sl = float(g["p_pred_mw"].sum() * hours)
        peak = float(g["p_pred_mw"].max())
        days.append({
            "ngay": day,
            "san_luong_du_bao_mwh": round(sl, 2),
            "chi_tieu_san_luong_mwh": tgt["san_luong_ngay_mwh"],
            "dat_san_luong": sl >= tgt["san_luong_ngay_mwh"],
            "cong_suat_dinh_mw": round(peak, 3),
            "chi_tieu_cong_suat_mw": tgt["cong_suat_dinh_mw"],
            "dat_cong_suat": peak >= tgt["cong_suat_dinh_mw"],
        })
    return {"forecast_type": forecast_type, "empty": False, "targets": tgt, "days": days}


def accuracy_report(conn, forecast_type: str, ts_from: str, ts_to: str) -> dict:
    """Báo cáo độ chính xác QĐ67: APE mỗi chu kỳ + MAPE + cờ vượt ngưỡng.

    Chỉ tính trên các chu kỳ ban ngày có công suất thực tế (đối chiếu được).
    """
    fc = repository.load_forecasts_joined(conn, forecast_type, ts_from, ts_to)
    threshold = config.FORECAST_TYPES.get(forecast_type, {}).get("threshold", config.MAPE_THRESHOLD_AHEAD)
    fc = fc.dropna(subset=["p_actual_mw"]) if not fc.empty else fc
    if fc.empty:
        return {"forecast_type": forecast_type, "empty": True, "threshold": threshold}
    day_mask = fc["p_actual_mw"].astype(float) > 0  # daytime (mirror script)
    fc = fc[day_mask]
    if fc.empty:
        return {"forecast_type": forecast_type, "empty": True, "threshold": threshold}
    ape = np.abs(fc["p_pred_mw"] - fc["p_actual_mw"]) / config.PMAX_MW * 100
    mape = float(ape.mean())
    rows = [
        {"chu_ky": t, "cs_thuc_te": round(float(a), 3), "cs_du_bao": round(float(p), 3),
         "sai_so_pct": round(float(e), 3)}
        for t, a, p, e in zip(fc["valid_ts"], fc["p_actual_mw"], fc["p_pred_mw"], ape)
    ]
    return {
        "forecast_type": forecast_type, "empty": False, "threshold": threshold,
        "mape_tb": round(mape, 3), "vuot_qua": mape > threshold,
        "so_chu_ky": int(len(fc)), "rows": rows,
    }
