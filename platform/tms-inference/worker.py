"""Trainer worker (P4): a separate process from the inference API, so a long fit never slows
/predict. Claims queued training jobs one at a time (FOR UPDATE SKIP LOCKED), and between
jobs runs the lifecycle: online gate + automatic promotion every few minutes, performance and
drift retrain triggers every hour (DESIGN_PLAN §4.3–4.5).

    python worker.py            # loop (Docker service `trainer`)
    python worker.py --once     # one job / gate / trigger round, then exit
"""
from __future__ import annotations

import logging
import os
import sys
import time

import lifecycle
import training
from adapters import db

GATE_EVERY = float(os.getenv("TMS_GATE_EVERY_S", "600"))
TRIGGER_EVERY = float(os.getenv("TMS_TRIGGER_EVERY_S", "3600"))
log = logging.getLogger("trainer")


def tick(state: dict, now: float) -> None:
    job = db.claim_job()
    if job:
        log.info("job %s %s %s", job["id"], job["forecast_type"], job["params"].get("trigger", "manual"))
        training.run(job["id"], job["forecast_type"], job["params"])
        return
    if now - state.get("gate", 0) >= GATE_EVERY:
        state["gate"] = now
        for line in lifecycle.run_online_gate():
            log.info("gate: %s", line)
    if now - state.get("triggers", 0) >= TRIGGER_EVERY:
        state["triggers"] = now
        for line in lifecycle.check_triggers():
            log.info("trigger: %s", line)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    once = "--once" in sys.argv
    state: dict = {}
    try:
        db.fail_interrupted_jobs()
    except Exception:
        log.exception("could not clean interrupted jobs")
    while True:
        try:
            tick(state, time.monotonic() + (GATE_EVERY + TRIGGER_EVERY if once else 0))
        except Exception:  # DB down, bad settings…: log and keep the worker alive
            log.exception("trainer round failed")
        if once:
            return
        time.sleep(5)


if __name__ == "__main__":
    main()
