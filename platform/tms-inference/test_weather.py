"""The live bulletin must reach the end of D+2 at both D+2 issue times (07:30, 14:30)."""
import pandas as pd
import pytest

import features as ft
import weather


def _open_meteo(now: pd.Timestamp):
    """Stand-in for the API: hourly values for past_days + forecast_days UTC days."""
    def get(url, params):
        first = now.normalize() - pd.Timedelta(days=params["past_days"])
        t = pd.date_range(first, periods=24 * (params["past_days"] + params["forecast_days"]), freq="h")
        return {"hourly": {"time": t.strftime("%Y-%m-%dT%H:%M").tolist(), **{v: [1.0] * len(t) for v in weather.VARS}}}
    return get


@pytest.mark.parametrize("fetched_at", ["2026-12-15 06:39", "2026-12-15 07:20", "2026-12-15 14:20"])
def test_live_bulletin_covers_the_whole_of_d2(monkeypatch, fetched_at):
    now = pd.Timestamp(fetched_at, tz=ft.SITE_TZ).tz_convert("UTC")
    monkeypatch.setattr(weather, "_get", _open_meteo(now))
    have = pd.DatetimeIndex(weather.fetch_live(now=now)["valid_at"])
    d2 = pd.date_range("2026-12-17 00:00", "2026-12-17 23:30", freq="30min", tz=ft.SITE_TZ).tz_convert("UTC")
    assert d2.difference(have).empty
