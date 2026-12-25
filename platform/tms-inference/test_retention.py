"""Model file retention: which files may go, and that nothing else does."""
from __future__ import annotations

import pandas as pd
import pytest

import retention
from adapters import champion, db

NOW = pd.Timestamp("2026-12-25T08:00:00Z")
POLICY = {"stale_days": 30, "keep_retired": 3}


@pytest.fixture
def dirs(tmp_path, monkeypatch):
    models, registry = tmp_path / "models", tmp_path / "registry"
    models.mkdir()
    registry.mkdir()
    monkeypatch.setattr(champion, "MODELS_DIR", models)
    monkeypatch.setattr(champion, "REGISTRY_DIR", registry)
    monkeypatch.setattr(champion, "reload_cache", lambda: None)
    return models, registry


def _model(registry, version, ftype, stage, days_ago, retired_days_ago=None, size=10, file=True, path=None):
    p = path or registry / f"{version}.joblib"
    if file and not p.exists():
        p.write_bytes(b"x" * size)
    row = {"version": version, "forecast_type": ftype, "stage": stage, "artifact_path": str(p),
           "created_at": NOW - pd.Timedelta(days=days_ago), "since": NOW - pd.Timedelta(days=days_ago),
           "retired_at": None if retired_days_ago is None else NOW - pd.Timedelta(days=retired_days_ago),
           "deleted_at": None}
    row.update(retention.file_info(version, row["artifact_path"]))
    return row


def test_only_stale_and_old_retired_files_go(dirs):
    models, registry = dirs
    (models / "extra_trees_oracle_weather.joblib").write_bytes(b"team")
    rows = [
        _model(registry, "mv-champ", "D", "champion", 90),
        _model(registry, "mv-shadow", "D", "shadow", 90),
        _model(registry, "mv-cand", "D", "candidate", 90),
        _model(registry, "mv-rej-old", "D", "rejected", 31),
        _model(registry, "mv-rej-new", "D", "rejected", 29),
        _model(registry, "mv-exp-old", "D1", "experiment", 45),
        *[_model(registry, f"mv-ret-{i}", "D", "retired", 100, retired_days_ago=i) for i in range(1, 6)],
        *[_model(registry, f"mv-d1-ret-{i}", "D1", "retired", 100, retired_days_ago=i) for i in range(1, 3)],
        _model(registry, "mv-ret-gone", "D", "retired", 100, retired_days_ago=0, file=False),
        {**_model(registry, "mv-D-oracle", "D", "retired", 400, retired_days_ago=200,
                  path=models / "extra_trees_oracle_weather.joblib")},
    ]
    why = retention.plan(rows, POLICY, NOW)
    assert set(why) == {"mv-rej-old", "mv-exp-old", "mv-ret-4", "mv-ret-5"}
    assert why["mv-rej-old"] == "bị loại hơn 30 ngày"
    assert why["mv-ret-4"] == "lưu trữ, ngoài 3 bản gần nhất"
    assert not rows[-1]["managed"]  # the research team's baseline is never ours to delete


def test_a_file_a_kept_version_uses_stays(dirs):
    _, registry = dirs
    shared = registry / "mv-a.joblib"
    rows = [_model(registry, "mv-a", "D", "rejected", 60), _model(registry, "mv-b", "D", "shadow", 60, path=shared)]
    assert retention.plan(rows, POLICY, NOW) == {}


def test_baseline_is_unmanaged_even_when_registry_is_the_models_dir(dirs, monkeypatch):
    models, _ = dirs
    monkeypatch.setattr(champion, "REGISTRY_DIR", models)
    (models / "extra_trees_next_day_oracle.joblib").write_bytes(b"team")
    (models / "mv-x.joblib").write_bytes(b"ours")
    assert not retention.file_info("mv-D1-oracle", "extra_trees_next_day_oracle.joblib")["managed"]
    assert retention.file_info("mv-x", str(models / "mv-x.joblib")) == {"present": True, "bytes": 4, "managed": True}


class _Cursor:
    def __init__(self, rows):
        self.rows, self.sql, self.description, self._out = rows, [], None, []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, q, params=()):
        self.sql.append((q, params))
        if q.startswith("WITH a"):
            cols = list(self.rows[0])
            self.description = [type("D", (), {"name": c}) for c in cols]
            self._out = [tuple(r[c] for c in cols) for r in self.rows]
        else:
            self._out = [self.rows[0]] if isinstance(self.rows[0], tuple) else []

    def fetchall(self):
        return self._out

    def fetchone(self):
        return self._out[0] if self._out else None


class _Conn:
    def __init__(self, cur):
        self.cur = cur

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def cursor(self):
        return self.cur


def test_cleanup_rechecks_the_rule_and_audits_each_file(dirs, monkeypatch):
    _, registry = dirs
    raw = [_model(registry, "mv-rej-old", "D", "rejected", 40, size=7), _model(registry, "mv-champ", "D", "champion", 40)]
    cur = _Cursor([{k: r[k] for k in ("version", "forecast_type", "stage", "artifact_path", "created_at",
                                      "retired_at", "since", "deleted_at")} for r in raw])
    monkeypatch.setattr(db, "_connect", lambda: _Conn(cur))
    monkeypatch.setattr(retention, "policy", lambda: POLICY)
    monkeypatch.setattr(pd.Timestamp, "now", classmethod(lambda cls, tz=None: NOW))
    out = retention.cleanup(["mv-champ", "mv-rej-old"])
    assert out == {"deleted": [{"version": "mv-rej-old", "bytes": 7}], "skipped": ["mv-champ"], "freed_bytes": 7}
    assert not (registry / "mv-rej-old.joblib").exists() and (registry / "mv-champ.joblib").exists()
    assert "FOR UPDATE" in cur.sql[0][0]
    audits = [p for q, p in cur.sql if "audit_log (action" in q]
    assert len(audits) == 1 and audits[0][0] == "mv-rej-old"
    with pytest.raises(ValueError):
        retention.cleanup([])


def test_removed_file_cannot_serve_again(dirs, monkeypatch):
    _, registry = dirs
    path = str(registry / "mv-gone.joblib")
    monkeypatch.setattr(db, "model", lambda v: {"version": v, "artifact_path": path})
    with pytest.raises(ValueError, match="đã được dọn"):
        champion.load_version("mv-gone")
    cur = _Cursor([("D", "retired", path)])
    monkeypatch.setattr(db, "_connect", lambda: _Conn(cur))
    with pytest.raises(db.FileRemoved):
        db.promote("mv-gone")
    cur = _Cursor([("retired", "D", path)])
    monkeypatch.setattr(db, "_connect", lambda: _Conn(cur))
    with pytest.raises(db.FileRemoved):
        db.set_stage("mv-gone", "shadow")
