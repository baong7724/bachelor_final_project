"""Consolidate the plant's measured output into one 30-min file for the demo feeder.

Sources (SolarPower/dataset/original_nha_may_cung_cap, sent by the plant 12/2026):
- Cong_Suat_DMT_24_to_26.xlsx: SCADA every 15 min, sheets 2024/2025/2026, column
  `Ptotal (MW)` (grid output, curtailment included), 04/2024 → 01/12/2026.
- processed_nha_may/p_inverter_2026.csv (process_nha_may_2026.py): 30-min daily reports,
  28/03 → 03/12/2026; only fills days the SCADA file does not cover.

The value at label t is the SCADA sample at t (instantaneous), which matches the
2025 research dataset best (corr 0.979 vs 0.95 for 15/30-min means). Output in local
time (ICT), daytime 06:00–19:00, P clamped to [0, Pmax].

    .venv/bin/python platform/tms-deploy/scripts/build_plant_power.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

DATASET = Path(__file__).resolve().parents[3] / "SolarPower" / "dataset"
XLSX = DATASET / "original_nha_may_cung_cap" / "Cong_Suat_DMT_24_to_26.xlsx"
REPORTS = DATASET / "processed_nha_may" / "p_inverter_2026.csv"
OUT = DATASET / "processed_nha_may" / "plant_power_30p.csv"
PMAX = 40.0


def scada() -> pd.Series:
    frames = []
    with pd.ExcelFile(XLSX) as x:
        for sheet in x.sheet_names:
            d = pd.read_excel(x, sheet, header=None, skiprows=14, usecols=[0, 17], names=["t", "p"])
            d["t"] = pd.to_datetime(d["t"], errors="coerce")
            frames.append(d.dropna(subset=["t"]))
    d = pd.concat(frames)
    d["t"] = d["t"].dt.round("15min")
    s = pd.to_numeric(d.drop_duplicates("t").set_index("t")["p"], errors="coerce").sort_index()
    return s[(s.index.minute % 30) == 0]


def reports() -> pd.Series:
    d = pd.read_csv(REPORTS, encoding="utf-8-sig")
    d = d[d["hour"] != "24:00:00"]
    t = pd.to_datetime(d["date"] + " " + d["hour"])
    return pd.Series(d["p_inverter"].to_numpy(float), index=t).sort_index()


def build(a: pd.Series, b: pd.Series) -> pd.DataFrame:
    """SCADA where its day exists, the daily report for the other days."""
    extra = b[~b.index.normalize().isin(a.index.normalize().unique())]
    d = pd.concat([pd.DataFrame({"p": a, "source": "scada"}), pd.DataFrame({"p": extra, "source": "report"})]).sort_index()
    h = d.index.hour + d.index.minute / 60
    d = d[(h >= 6) & (h <= 19) & d["p"].notna()]
    return pd.DataFrame({"ts": d.index.strftime("%Y-%m-%d %H:%M"), "p_mw": d["p"].clip(0, PMAX).round(3),
                         "source": d["source"]}).reset_index(drop=True)


def demo() -> None:
    t = pd.to_datetime(["2026-01-01 05:30", "2026-01-01 12:00", "2026-01-01 12:15"])
    a = pd.Series([0.0, 41.0, 20.0], index=t)[lambda s: s.index.minute % 30 == 0]
    b = pd.Series([5.0, 7.0], index=pd.to_datetime(["2026-01-01 12:00", "2026-01-02 12:00"]))
    out = build(a, b)
    assert list(out["ts"]) == ["2026-01-01 12:00", "2026-01-02 12:00"], out  # night dropped, SCADA day kept
    assert list(out["p_mw"]) == [40.0, 7.0] and list(out["source"]) == ["scada", "report"], out


if __name__ == "__main__":
    demo()
    if "--check" in sys.argv:
        print("build_plant_power demo OK")
        sys.exit()
    out = build(scada(), reports())
    out.to_csv(OUT, index=False)
    days = out["ts"].str[:10]
    print(f"{len(out)} kỳ, {days.nunique()} ngày ({days.min()} → {days.max()}), "
          f"report bù {int((out['source'] == 'report').sum())} kỳ → {OUT}")
