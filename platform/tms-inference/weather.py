"""Open-Meteo weather vintages → `weather_forecasts` rows (feature contract columns).

Two sources, both real forecasts (never reanalysis/oracle):
- previous_runs: archived forecast as issued N days before each valid time
  (backtests from ~2024-03). issued_at = valid_at + 1h - N days (conservative:
  the hourly value behind a 30-min label is never newer than this).
- live: current forecast, issued_at = fetch time.

Open-Meteo hourly radiation is the mean of the preceding hour (centre T-30min);
Solcast labels are period start (centre t+15min). We interpolate between centres.
Precipitable water is not offered — left NULL so feature prep carries the last
observed value forward (same as train_evaluate's slow-variable interpolation).
"""
from __future__ import annotations

import json
import os
import urllib.parse
import urllib.request

import pandas as pd

import features as ft

PROVIDER = "openmeteo"
VARS = {
    "shortwave_radiation": "ghi",
    "direct_normal_irradiance": "dni",
    "diffuse_radiation": "dhi",
    "global_tilted_irradiance": "gti",
    "temperature_2m": "air_temp",
    "cloud_cover": "cloud_opacity",
    "relative_humidity_2m": "relative_humidity",
    "precipitation": "precipitation_rate",
}
IRRADIANCE = ["ghi", "dni", "dhi", "gti"]
# Panel geometry for GTI — calibration knob, not known from the source data.
TILT = os.getenv("TMS_PV_TILT", "10")
AZIMUTH = os.getenv("TMS_PV_AZIMUTH", "0")


def _get(url: str, params: dict) -> dict:
    q = urllib.parse.urlencode(params)
    with urllib.request.urlopen(f"{url}?{q}", timeout=60) as r:
        body = json.load(r)
    if body.get("error"):
        raise ValueError(f"Open-Meteo: {body.get('reason')}")
    return body


def to_half_hourly(hourly: pd.DataFrame, start: pd.Timestamp, end: pd.Timestamp) -> pd.DataFrame:
    """Hourly (index = UTC hour end) → 30-min period-start labels in [start, end]."""
    src = hourly.copy()
    src.index = src.index - pd.Timedelta(minutes=30)  # period centre
    labels = pd.date_range(start, end, freq="30min", tz="UTC")
    centres = labels + pd.Timedelta(minutes=15)
    out = (src.reindex(src.index.union(centres)).interpolate(method="time", limit=2)
           .reindex(centres))
    out.index = labels
    cz = ft.cos_zenith(labels)
    out["cos_zenith"] = cz
    out.loc[cz <= 0, IRRADIANCE] = 0.0  # night is physically zero
    return out


def fetch_previous_runs(date_from: str, date_to: str, days=(1, 2, 3)) -> pd.DataFrame:
    hourly = [f"{v}_previous_day{n}" for n in days for v in VARS]
    rows = []
    for a, b in _chunks(date_from, date_to, 31):
        body = _get("https://previous-runs-api.open-meteo.com/v1/forecast", {
            "latitude": ft.SITE_LAT, "longitude": ft.SITE_LON, "timezone": "UTC",
            "tilt": TILT, "azimuth": AZIMUTH, "hourly": ",".join(hourly),
            # one day of overlap: the chunk's last labels interpolate toward the next hour
            "start_date": a, "end_date": (pd.Timestamp(b) + pd.Timedelta(days=1)).date().isoformat(),
        })
        h = body["hourly"]
        idx = pd.DatetimeIndex(pd.to_datetime(h["time"])).tz_localize("UTC")
        last = pd.Timestamp(b, tz="UTC") + pd.Timedelta(hours=23, minutes=30)
        for n in days:
            raw = pd.DataFrame({col: h[f"{v}_previous_day{n}"] for v, col in VARS.items()},
                               index=idx, dtype="float64")
            half = to_half_hourly(raw, idx.min(), last)
            half = half.dropna(subset=["ghi", "air_temp"])
            half["issued_at"] = half.index + pd.Timedelta(hours=1) - pd.Timedelta(days=n)
            rows.append(half)
    return _finish(rows)


def fetch_live(forecast_days: int = 4, now: pd.Timestamp | None = None) -> pd.DataFrame:
    """Current forecast. Open-Meteo counts forecast_days in UTC days, and before 07:00
    plant time the UTC date is still yesterday: with 3 days the 06:39 bulletin ended at
    05:00 of D+2, so the 07:30 D+2 issue always fell back to persistence. 4 days cover
    the whole of D+2 at any hour."""
    body = _get("https://api.open-meteo.com/v1/forecast", {
        "latitude": ft.SITE_LAT, "longitude": ft.SITE_LON, "timezone": "UTC",
        "tilt": TILT, "azimuth": AZIMUTH, "hourly": ",".join(VARS),
        "forecast_days": forecast_days, "past_days": 1,
    })
    h = body["hourly"]
    idx = pd.DatetimeIndex(pd.to_datetime(h["time"])).tz_localize("UTC")
    raw = pd.DataFrame({col: h[v] for v, col in VARS.items()}, index=idx, dtype="float64")
    now = (now or pd.Timestamp.now(tz="UTC")).floor("min")
    half = to_half_hourly(raw, idx.min(), idx.max() - pd.Timedelta(hours=1))
    half = half[half.index > now].dropna(subset=["ghi", "air_temp"])  # only true forecasts
    half["issued_at"] = now
    return _finish([half])


def _chunks(date_from: str, date_to: str, size: int):
    a, end = pd.Timestamp(date_from), pd.Timestamp(date_to)
    while a <= end:
        b = min(a + pd.Timedelta(days=size - 1), end)
        yield a.date().isoformat(), b.date().isoformat()
        a = b + pd.Timedelta(days=1)


def _finish(frames: list[pd.DataFrame]) -> pd.DataFrame:
    if not frames:
        return pd.DataFrame()
    df = pd.concat(frames)
    df.index.name = "valid_at"
    df = df.reset_index()
    df["provider"] = PROVIDER
    df["precipitable_water"] = None
    return df


def demo() -> None:
    """Self-check: interpolation lands on period centres; night irradiance zeroed."""
    idx = pd.date_range("2025-06-14 15:00", "2025-06-15 12:00", freq="h", tz="UTC")
    raw = pd.DataFrame({c: range(len(idx)) for c in VARS.values()}, index=idx, dtype="float64")
    out = to_half_hourly(raw, idx[0], idx[-1] - pd.Timedelta(minutes=30))
    # label 03:00 → centre 03:15 → between hourly centres 02:30 (=12) and 03:30 (=13)
    assert abs(out.loc["2025-06-15 03:00", "air_temp"] - 12.75) < 1e-9
    night = out.index.tz_convert(ft.SITE_TZ).hour < 5
    assert night.any() and (out.loc[night, "ghi"] == 0).all()
    assert (out.loc[~night & (out["cos_zenith"] > 0.3), "ghi"] > 0).all()
    print("weather demo OK")


if __name__ == "__main__":
    demo()
