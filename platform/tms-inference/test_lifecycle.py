from __future__ import annotations

import pandas as pd

import lifecycle
from adapters import champion, db

NOW = pd.Timestamp("2026-12-20T03:00:00Z")


def _days(version: str, ftype: str, n: int, ape: float, off_ape: float, cover: float = 1.0) -> list[dict]:
    return [{"version": version, "forecast_type": ftype, "score_date": f"2026-12-{d + 1:02d}",
             "n_points": int(20 * cover), "sum_ape": ape * 20 * cover, "off_n": 20, "off_sum": off_ape * 20}
            for d in range(n)]


def _setup(monkeypatch, shadows: list[tuple[str, str, str]], days: list[dict], settings=None):
    calls: list = []
    frame = pd.DataFrame([{"version": v, "forecast_type": t, "shadow_since": pd.Timestamp(since), "created_at": pd.Timestamp(since),
                           "metrics": {}} for v, t, since in shadows])
    monkeypatch.setattr(db, "models_in", lambda stage: frame if stage == "shadow" else frame.iloc[0:0])
    monkeypatch.setattr(db, "online_days", lambda: pd.DataFrame(days))
    monkeypatch.setattr(db, "pipeline_settings", lambda: settings or {"gate": {"min_shadow_days": 3, "max_shadow_days": 30}})
    monkeypatch.setattr(db, "promote", lambda v, actor: calls.append(("promote", v)))
    monkeypatch.setattr(db, "set_stage", lambda v, s, actor, reason=None: calls.append((s, v)))
    monkeypatch.setattr(db, "count_stage", lambda t, s: 3)
    monkeypatch.setattr(champion, "reload_cache", lambda: None)
    monkeypatch.setattr(pd.Timestamp, "now", classmethod(lambda cls, tz=None: NOW))
    return calls


def test_too_few_days_changes_nothing(monkeypatch):
    calls = _setup(monkeypatch, [("mv-a", "D1", "2026-12-18T00:00:00Z")], _days("mv-a", "D1", 2, 5.0, 9.0))
    assert lifecycle.run_online_gate() == [] and calls == []


def test_best_passing_shadow_wins_and_bad_coverage_days_do_not_count(monkeypatch):
    days = _days("mv-a", "D1", 4, 8.0, 9.0) + _days("mv-b", "D1", 4, 7.0, 9.0) + _days("mv-c", "D1", 4, 1.0, 9.0, cover=0.5)
    calls = _setup(monkeypatch, [(v, "D1", "2026-12-15T00:00:00Z") for v in ("mv-a", "mv-b", "mv-c")], days)
    lifecycle.run_online_gate()
    assert calls == [("promote", "mv-b")]  # mv-c covered half the official points: its days don't count


def test_margin_and_expiry(monkeypatch):
    days = _days("mv-a", "D1", 5, 8.95, 9.0)  # better, but by less than the 0.1-point margin
    calls = _setup(monkeypatch, [("mv-a", "D1", "2026-11-10T00:00:00Z")], days)
    lifecycle.run_online_gate()
    assert calls == [("rejected", "mv-a")]


def test_triggers_do_not_enqueue_while_a_job_runs(monkeypatch):
    import training
    monkeypatch.setattr(db, "pipeline_settings", lambda: {})
    monkeypatch.setattr(db, "champion", lambda t: {"version": "c", "weather_mode": "oracle"})
    monkeypatch.setattr(db, "active_job", lambda t: True)
    monkeypatch.setattr(training, "start", lambda *a: (_ for _ in ()).throw(AssertionError("must not start")))
    assert lifecycle.check_triggers() == []


def test_mape_trigger_enqueues_a_candidate(monkeypatch):
    import training
    started = []
    monkeypatch.setattr(db, "pipeline_settings", lambda: {"triggers": {"drift": {"enabled": False}}})
    monkeypatch.setattr(db, "champion", lambda t: {"version": "c", "weather_mode": "forecast:openmeteo"})
    monkeypatch.setattr(db, "active_job", lambda t: False)
    monkeypatch.setattr(db, "last_triggered", lambda t: None)
    monkeypatch.setattr(db, "official_window", lambda t, d: (200, 30.0 if t == "D2" else 5.0))
    monkeypatch.setattr(training, "start", lambda t, p: started.append((t, p["trigger"], p["result"], p["weather_source"])))
    lifecycle.check_triggers()
    assert started == [("D2", "mape", "candidate", "forecast:openmeteo")]
