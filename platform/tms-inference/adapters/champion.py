"""Champion loader: map forecast_type → champion .joblib, cache in memory,
warm-reload on model.promoted."""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

import joblib

def _default_models_dir() -> Path:
    p = Path(__file__).resolve()
    if len(p.parents) > 3:
        cand = p.parents[3] / "solarpower" / "models"
        if cand.exists():
            return cand
    for c in [Path("/models"), Path("/app/solarpower/models")]:
        if c.exists():
            return c
    return Path("/models")

MODELS_DIR = Path(os.getenv("TMS_MODELS_DIR") or _default_models_dir())

# forecast_type → candidate artifact filenames (first existing wins).
_CANDIDATES = {
    "D":  ["extra_trees_oracle_weather.joblib"],
    "D1": ["extra_trees_next_day_oracle.joblib", "extra_trees_48step_oracle.joblib"],
    "D2": ["extra_trees_next_two_day_oracle.joblib", "extra_trees_96step_oracle.joblib"],
}

HORIZON = {"D": 8, "D1": 48, "D2": 48}
ANCHORED = {"D1", "D2"}


# Challengers written by training jobs (writable; baselines dir may be read-only).
REGISTRY_DIR = Path(os.getenv("TMS_REGISTRY_DIR") or MODELS_DIR)


def artifact_path(forecast_type: str) -> Path | None:
    for name in _CANDIDATES.get(forecast_type, []):
        p = MODELS_DIR / name
        if p.exists():
            return p
    return None


def resolve(path: str) -> Path:
    p = Path(path)
    return p if p.is_absolute() else MODELS_DIR / p


@lru_cache(maxsize=4)
def _load(path: str) -> dict:
    return joblib.load(path)


def load_champion(forecast_type: str) -> tuple[str, dict]:
    """(model_version, artifact) — registry champion first, baseline file fallback."""
    try:
        from adapters import db
        row = db.champion(forecast_type)
    except Exception:  # registry unreachable → serve the baseline file
        row = None
    if row and row.get("artifact_path"):
        return row["version"], _load(str(resolve(row["artifact_path"])))
    p = artifact_path(forecast_type)
    if not p:
        raise ValueError(f"Chưa có model champion cho loại {forecast_type}")
    return f"file:{p.name}", _load(str(p))


def load_version(version: str) -> dict:
    from adapters import db
    row = db.model(version)
    if not row or not row.get("artifact_path"):
        raise ValueError(f"Không có artifact cho model {version}")
    p = resolve(row["artifact_path"])
    if not p.exists():
        raise ValueError(f"File của {version} đã được dọn: hồ sơ vẫn giữ nhưng không chạy lại được")
    return _load(str(p))


def reload_cache() -> None:
    _load.cache_clear()
