"""Shared pytest setup.

The champion artefact (solarpower/models/extra_trees_oracle_weather.joblib, ~30 MB)
belongs to the research group and is not in a public repository, so CI cannot fetch
it. Tests that load it carry ``@needs_model``: they run wherever the file exists
(dev machine, server) and are reported as skipped in CI. Set TMS_REQUIRE_MODEL=1
to turn a missing artefact into a failure instead (``make test`` does).
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

MODEL = Path(__file__).resolve().parents[2] / "solarpower" / "models" / "extra_trees_oracle_weather.joblib"

needs_model = pytest.mark.skipif(
    not MODEL.exists() and os.getenv("TMS_REQUIRE_MODEL") != "1",
    reason=f"champion artefact not available: {MODEL.name}",
)
