# tms-inference

Python/FastAPI service serving the champion ExtraTrees model (DESIGN_PLAN §3.5,
IMPLEMENTATION_PLAN ML-1..ML-4). Reuses the validated science in
`solarpower/scripts/train_evaluate.py` **verbatim** — no re-implementation.

## Layers
- `features.py`   — imports `train_evaluate` (windowing, night-zero, cyclical encoding)
- `forecast_core.py` — pure predict logic (feature vector → clipped, night-zero prediction)
- `adapters/db.py`   — read measurements from Postgres (SQLAlchemy async)
- `adapters/champion.py` — load champion `.joblib` by forecast_type
- `main.py`      — FastAPI `/predict`, `/health` + NATS `forecast.requested` responder
