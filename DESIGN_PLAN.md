# Thác Mơ Solar Power Forecasting Platform — Design

> **Scope:** an on-prem, MLOps-enabled web platform that forecasts the AC output (`P`, MW) of the
> Thác Mơ solar plant from weather forecasts and past output, reports accuracy against NSMO/QĐ67
> thresholds, and keeps its models up to date as new data arrives — without anyone pressing a button.
>
> **Revision 2026-12-01 (after supervisor review).** The previous revision was designed around the
> 2024–2025 dataset and around operator actions (pick a model → issue a forecast → run a training
> job). This revision designs from the end user's position: the plant's systems push data every day
> through a public API, and the platform forecasts, stores, reports, evaluates and retrains on its
> own. The 2024–2025 dataset is only the historical onboarding load (cold start).
>
> **Layout:** §1 Requirements & analysis → §2 HLD → §3 LLD → §4 MLOps → §5 Frontend →
> §6 Demo strategy → §7 Cross-cutting → §8 Delivery roadmap → §9 Risks & decisions.

---

## 0. What changed in this revision

| Area | Before | Now |
|---|---|---|
| Who drives the pipeline | Operator clicks, or the replay simulator calling ingest → weather → forecast → training in sequence | Data arrival + schedules. The simulator becomes a fake enterprise client that only calls the public ingest API |
| Which model forecasts | The one the user picks | Every active model, on every scheduled issue. The champion's run is the official one |
| Reports | Computed at query time from "latest run" | Official runs only, frozen per day, revised when late data arrives |
| Training data | Whatever is in `measurements` | A named training-data policy (window, filters) frozen into a snapshot per job |
| Demo feed | Replayed Solcast analogs only | Real plant output for its own period (SCADA 2024-04 → 2026-12, `plant_power_30p.csv`); kNN analogs on measured output + Open-Meteo outside it; curtailment flag sent only when the plant declares it |
| Promotion | Offline holdout comparison | Offline gate → shadow period → online gate → automatic promotion |
| Data source assumption | Fixed CSV files | Continuous push via a versioned, plant-agnostic API contract |
| Stack described | NATS + MLflow + DVC + Prefect + MinIO + Redis | What is actually built: PostgreSQL/TimescaleDB registry + file artifact volume + in-service scheduler, NATS for domain events |

---

## 1. Requirements & analysis

### 1.1 Problem
Forecast plant power output `p_thuc_phat_mw` at 30-min resolution for the regulatory horizons
**D (intraday), D+1 (day-ahead), D+2**, using observed history and issued weather forecasts. The
platform runs continuously: data arrives daily, forecasts are issued on a fixed timetable, every
result is stored, accuracy is reported against QĐ67, and models are retrained and replaced when a
challenger is provably better.

### 1.2 Operating model (one day of the system)
The platform is installed once at the plant and then runs unattended. Users consume results;
they do not trigger the core loop.

| Time (plant local) | Trigger | What the system does on its own |
|---|---|---|
| Every 30 min (real-time mode) | Enterprise system pushes a measurement batch over the API | Validate → store → push to the live page → score every forecast already issued for those timestamps |
| Once a day by a cut-off, e.g. 06:00 (batch mode) | Enterprise uploads yesterday's data (Excel or one API batch) | Same validation path; intraday D runs in fallback mode until real-time data exists |
| Every hour | Schedule | Pull the latest weather forecast vintage (stored by `issued_at`) |
| :05 and :35, 05:35–18:35 | Schedule | Issue D (next 4 h): one **official** run (champion) + one **shadow** run per challenger |
| 07:30, 14:30 | Schedule | Issue D+1 and D+2 for the **whole target day** (official + shadow) → NSMO file ready before 08:00 / 15:00 |
| 00:30 | Schedule | Close the previous day: completeness check, frozen daily report, per-model daily scores, drift check |
| Weekly, or on a trigger | Schedule / monitor | Retrain → candidate → shadow → automatic promotion if it passes the gate |

### 1.3 Regulatory constraints (EVN/NSMO)
- Error metric = **capacity-normalized APE** (QĐ67, Điều 7):
  `APEᵢ = |P_pred,i − P_actual,i| / Pđm × 100%`, `MAPE = mean(APEᵢ)` over daytime points
  (`cos_zenith > 0`), excluding curtailed points (`curtailed = true`, dispatch limit).
- **NSMO 4889/2025 thresholds (2026):** intraday **MAPE ≤ 11.5%**; D+1 / D+2 **MAPE ≤ 15%**.
- D+1/D+2 must be submitted before 08:00 and 15:00 (NSMO SMOV portal; export file, upload is manual).

### 1.4 Forecast products
A **product** is what the user receives; a **model** is how the system makes it. Users see
products only ("dự báo của hệ thống, dựa trên thời tiết và công suất phát trước đó"); model
names appear only on the Dự báo and Mô hình & MLOps pages. Products are defined by their target
window, not by a step count:

| Product (UI) | Target window | Issue times | Origin rule | Model families allowed |
|---|---|---|---|---|
| **Trong ngày** (`D`) | next 4 h (8 steps) | :05 and :35, 05:35–18:35 | last observed slot, ≤ 60 min old | history + weather (48-step lookback); fallback weather-only |
| **Ngày tới** (`D1`) | 00:00–24:00 of D+1 (48 steps) | 07:30, 14:30 | anchored at 00:00 of D+1; weather vintage issued ≤ issue time | target-day models (weather-only, or history with a fixed issue gap) |
| **Ngày kia** (`D2`) | 00:00–24:00 of D+2 (48 steps) | 07:30, 14:30 | anchored at 00:00 of D+2 | same as D1 |

Why anchored: the deployed D1/D2 models predict 48/96 steps from the last observation. Issued at
14:30, D1 reaches only 14:30 of D+1, so 15:00–19:00 of the target day has no forecast (issued at
07:30 it covers only 06:00–07:00 of D+1). Today a full target day exists only when a run is
issued around 19:00, after the NSMO deadline. Anchoring the origin at the start of the target
day makes every issue cover the whole day. Day-ahead accuracy depends mostly on weather — on the
same holdout, weather-only D1 scored 11.97% against 11.96% for the history model — so anchoring
costs little. Training must use the same lead: vintages issued ≤ origin − `issue_gap`
(16.5 h for 07:30, 9.5 h for 14:30, +24 h for D2).

**Reported value for a target day:** the last official issue before the last deadline (14:30 on
D−1 for D+1, 14:30 on D−2 for D+2). The 07:30 issue is kept and shown in the report detail.

### 1.5 Scope
**In scope:** one plant (Thác Mơ); a public, plant-agnostic ingest API with a published contract;
pulled weather forecasts; automatic forecast issuance, scoring, daily reporting and retraining;
model/data versioning and lineage; Vietnamese dashboard; demo with a fake enterprise data feed.

**Out of scope (designed for, not built):** multiple plants / tenants (the API contract has no
plant-specific fields, so a `plant_id` can be added later without breaking clients); raw plant
report parsing (BCSX workbooks) and weather merging — done by the research team before data
reaches the API; feature research; automatic upload to SMOV; IEC-104 driver; 15-min intraday and
W+1 (need data/model first).

### 1.6 Actors

| Actor | Type | Goal |
|---|---|---|
| **Enterprise data system** (SCADA/DCS gateway, ETL job) | Machine, API key | Deliver measurements on time; correct or back-fill them when needed |
| **Weather provider** (Open-Meteo) | External system, pulled by the platform | Supply forecast vintages |
| **Operator** (shift engineer) | Human, role `operator` | See live output vs forecast, receive the daily report, export the NSMO file, annotate events |
| **ML engineer / analyst** | Human, role `analyst` | Compare models, backtest, retrain with a chosen policy, register research models, roll back |
| **Administrator** | Human, role `admin` | Users, API keys, plant configuration (Pđm, coordinates, timetable, thresholds) |
| **Scheduler / monitor** | Internal actor | Run the timetable and the retraining triggers |

### 1.7 Use cases

```mermaid
flowchart LR
  ent([Enterprise data system])
  wx([Weather provider])
  op([Operator])
  ml([ML engineer])
  adm([Administrator])
  sch([Scheduler / monitor])

  subgraph Platform
    UC1[UC1 Push measurements]
    UC2[UC2 Back-fill / correct data]
    UC3[UC3 Pull weather vintages]
    UC4[UC4 Issue forecasts: official + shadow]
    UC5[UC5 Score forecasts as actuals arrive]
    UC6[UC6 Close day → daily report]
    UC7[UC7 View live output and forecast]
    UC8[UC8 View and export official reports]
    UC9[UC9 Compare models on forecasts]
    UC10[UC10 Retrain on new data]
    UC11[UC11 Register research model]
    UC12[UC12 Backtest a model]
    UC13[UC13 Promote / roll back champion]
    UC14[UC14 Manage API keys, users, plant config]
  end

  ent --> UC1 & UC2
  sch --> UC3 & UC4 & UC6 & UC10 & UC13
  UC3 --- wx
  UC1 -.triggers.-> UC5
  op --> UC7 & UC8
  ml --> UC9 & UC10 & UC11 & UC12 & UC13
  adm --> UC14
```

| ID | Primary actor | Trigger | Main success outcome |
|---|---|---|---|
| UC1 | Enterprise system | Every 30 min | Batch accepted (202), rows stored, per-row validation report, `measurements.ingested` emitted |
| UC2 | Enterprise system | Gap after outage, correction | Same endpoint; newer value wins; history kept; closed days get a new report revision |
| UC3 | Scheduler | Hourly | New vintage stored with its real `issued_at`; never overwrites an older vintage |
| UC4 | Scheduler | Timetable slot | Exactly one official run per (type, slot) + one shadow run per active challenger; fallback chain if the champion cannot run |
| UC5 | System (on UC1) | New actuals | Affected runs get scored; online metrics update |
| UC6 | Scheduler | 00:30 daily | `daily_reports` row (provisional or final) + `model_daily_scores` rows |
| UC7 | Operator | Opens Trực tiếp | Live actuals stream, latest official forecast, next issue time |
| UC8 | Operator | Opens Báo cáo | Daily / monthly / QĐ67 accuracy from official runs only; NSMO export |
| UC9 | ML engineer | Opens Dự báo | All models' runs for a target day overlaid, per-model MAPE on common points |
| UC10 | Scheduler or ML engineer | Weekly / trigger / manual | Candidate model trained on a frozen snapshot, evaluated offline, entered into shadow |
| UC11 | ML engineer | Upload `.joblib` | Validated, scored only on data after its `train_to`, becomes a candidate |
| UC12 | ML engineer | Picks model + range | Walk-forward point-in-time backtest stored as `analysis` runs; reports untouched |
| UC13 | Scheduler (auto) / ML engineer (rollback) | Online gate passes / manual | Stage flip with audit entry; next slot uses the new champion |
| UC14 | Administrator | — | Keys hashed and scoped, config versioned in audit log |

### 1.8 Functional requirements
- **FR1** Accept measurement batches over HTTP with an API key; idempotent per `batch_id`; per-row
  validation against the published contract; late and corrected data accepted.
- **FR2** Pull weather forecast vintages on a schedule and store them point-in-time.
- **FR3** On every timetable slot, issue forecasts for **all** active models; mark the champion's
  run `official`, the others `shadow`. Never require a user action to produce a forecast.
- **FR4** Always produce an official forecast: if the champion cannot run (stale history, missing
  weather), fall back to the weather-only model, then to a baseline, and record why.
- **FR5** Forecast runs are immutable once issued; actuals are joined at scoring time.
- **FR6** Close each day automatically into a stored daily report built from official runs,
  recording which model version(s) issued them; re-issue a revision when late data changes it.
- **FR7** Retrain automatically on schedule, on degraded online accuracy, or on drift, using a
  named training-data policy; freeze the training data into a snapshot.
- **FR8** Promote a challenger automatically only after it passes the offline and online gates;
  allow manual rollback; audit every stage change.
- **FR9** Let analysts compare models, backtest any model on a past range and register external
  models without touching official reports.
- **FR10** Dashboard in Vietnamese: live, forecasts, reports, models & MLOps, data & sources.

### 1.9 Non-functional targets
| Attribute | Target |
|---|---|
| Ingest acknowledgement | p95 < 1 s for a 1-day batch (48 rows) |
| Forecast issuance | All runs of a slot persisted < 2 min after the slot time |
| Official coverage | 100% of timetable slots have an official run (fallback included) |
| Day close | Daily report available by 01:00 |
| Dashboard 1-year 30-min query | < 1.5 s |
| Reproducibility | Every model ↔ training snapshot ↔ code image tag |
| Footprint | Single node, 16 GB RAM |

### 1.10 Assets reused (validated science, not rewritten)
- `solarpower/scripts/train_evaluate.py` — windowing, night-zero, chronological split, daytime
  MAPE; `confidence_analysis.py` — block-bootstrap CIs.
- Baseline artifacts in `solarpower/models/` (D 8-step, D1 48-step, D2 96-step).
- Model structure agreed for deployment (meeting 2025-10-20): ExtraTrees, `min_samples_leaf=4`,
  24 h history + future weather.

---

## 2. High-level design

### 2.1 Architectural style
Small services around one PostgreSQL/TimescaleDB database, with domain events on NATS JetStream.
- **Go** for the I/O plane: gateway, ingestion, forecast orchestration + scheduler, reporting.
- **Python** for the ML plane: inference, training, evaluation (keeps the validated scikit-learn
  pipeline in its own ecosystem).
- **Registry in the database** (`model_versions`, `training_jobs`, `training_snapshots`,
  `audit_log`) and **artifacts on a volume** (`/registry`). MLflow, DVC, Prefect, MinIO and Redis
  are not used: one plant, one node and ~1 M forecast rows/year do not need them, and each would
  cost RAM and operations without adding a capability the tables above do not already give.
- **NATS JetStream** carries the few domain events that decouple producers from consumers (§2.4);
  synchronous HTTP stays for request/response calls (inference `/predict`).

### 2.2 Container view

```mermaid
flowchart TB
  ent([Enterprise data system / demo feeder]) -->|HTTPS + API key| gw
  users([Operator · ML engineer · Admin]) --> web[Next.js dashboard]
  web -->|REST + SSE| gw[Gateway: auth, RBAC, routing]
  gw --> ing[Ingestion]
  gw --> fc[Forecast + Scheduler]
  gw --> rep[Reporting]
  gw --> inf[Inference / Training]
  fc -->|/predict| inf
  wx([Open-Meteo]) --> inf
  inf -->|enqueue training_jobs| db
  tr[Trainer worker] -->|claim job| db
  ing -- measurements.ingested --> bus[(NATS JetStream)]
  fc -- forecast.issued --> bus
  rep -- day.closed --> bus
  tr -- model.promoted --> bus
  bus --> fc & rep & tr & gw & inf
  ing & fc & rep & inf --> db[(PostgreSQL + TimescaleDB)]
  inf & tr --> vol[(/registry artifacts + snapshots)]
```

### 2.3 Container responsibilities
| Container | Lang | Responsibility |
|---|---|---|
| **Gateway** | Go | Single entry; JWT for users, API keys for machines, RBAC, routing, SSE fan-out of events |
| **Ingestion** | Go | Public ingest API + Excel, contract validation, upsert with precedence, dataset versions, `measurements.ingested` |
| **Forecast + Scheduler** | Go | Timetable (`forecast_schedules`), issues official + shadow runs, fallback chain, run lifecycle, scoring on new actuals |
| **Reporting** | Go | QĐ67 grading, day close → `daily_reports` + `model_daily_scores`, revisions, NSMO export |
| **Inference** | Python | `/predict` (+ P10–P90), weather pull, accepts training/upload requests and enqueues them |
| **Trainer worker** | Python (same image, own process) | Claims `training_jobs` (`FOR UPDATE SKIP LOCKED`), builds snapshots, fits, offline gate, retrain triggers, online gate, promotion. A long fit never slows `/predict` |
| **Demo feeder** (`tms-simulator`) | Go | Demo only: a fake enterprise client pushing time-shifted 2024–2025 data through the public API (§6) |
| **Dashboard** | Next.js | Pages by role (§5) |

### 2.4 Domain events (NATS JetStream)
| Subject | Producer | Consumers | Payload |
|---|---|---|---|
| `measurements.ingested` | Ingestion | Forecast (scoring), Reporting (revision check), Gateway (live SSE) | `{job_id, ts_from, ts_to, rows_ok}` |
| `weather.ingested` | Inference | Forecast (readiness) | `{provider, issued_at, valid_from, valid_to}` |
| `forecast.issued` | Forecast | Gateway (live SSE), Reporting | `{run_id, type, origin_ts, purpose, model_version}` |
| `day.closed` | Reporting | Inference (retrain triggers), Gateway | `{date, revision, scores:[{model_version, mape}]}` |
| `model.promoted` | Inference | Forecast (next slot), Gateway | `{model_version, type, previous, reason}` |

Durable consumers, at-least-once delivery, idempotent handlers keyed by `job_id` / `run_id` /
`(date, revision)`. A lost event is recovered by the next scheduled pass (scoring and day close
also run on schedule), so NATS is a latency optimisation, not the only path to correctness.

### 2.5 Deployment
Single-node Docker Swarm (`tms-deploy/docker-stack.yml`), one image per service, PostgreSQL
volume + `/registry` volume. Web and API ports in host mode (IPv6 `localhost` issue). Firewall
boundary between the plant network (data push) and the office network (dashboard).

---

## 3. Low-level design

### 3.1 Data model
Existing tables (migrations 0001–0005): `measurements` (hypertable, `curtailed` flag),
`weather_forecasts` (hypertable, keyed by `issued_at, valid_at, provider`), `forecast_runs`,
`forecasts` (hypertable), `dataset_versions`, `model_versions`, `training_jobs`,
`forecast_schedules`, `ingestion_jobs`, `users`, `audit_log`.

Changes in the next migration (`0006`, SQL):

```sql
-- Machine clients of the public ingest API.
CREATE TABLE api_clients (
  id           UUID PRIMARY KEY,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,          -- sha256 of the key; the key is shown once
  scopes       TEXT[] NOT NULL DEFAULT '{ingest:write}',
  revoked_at   TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ingestion_jobs ADD COLUMN client_id UUID REFERENCES api_clients(id),
                           ADD COLUMN batch_id  TEXT;
CREATE UNIQUE INDEX uq_ingestion_batch ON ingestion_jobs (client_id, batch_id) WHERE batch_id IS NOT NULL;

-- Role of a run replaces the shadow boolean.
ALTER TABLE forecast_runs
  ADD COLUMN purpose TEXT NOT NULL DEFAULT 'official'
      CHECK (purpose IN ('official', 'shadow', 'analysis')),
  ADD COLUMN slot_ts TIMESTAMPTZ,               -- timetable slot that caused the run
  ADD COLUMN fallback_reason TEXT;              -- set when the champion could not run
CREATE UNIQUE INDEX uq_official_per_slot ON forecast_runs (forecast_type, slot_ts)
  WHERE purpose = 'official' AND status = 'succeeded';

-- Frozen daily report from official runs; a revision is appended when late data changes it.
CREATE TABLE daily_reports (
  report_date    DATE NOT NULL,
  forecast_type  TEXT NOT NULL,
  revision       INT  NOT NULL DEFAULT 1,
  status         TEXT NOT NULL CHECK (status IN ('provisional', 'final')),
  completeness   REAL NOT NULL,                -- share of daytime slots with actuals
  n_points       INT, n_curtailed INT,
  sum_ape        DOUBLE PRECISION,             -- weekly/monthly MAPE = Σ sum_ape / Σ n_points
  mape           DOUBLE PRECISION, threshold DOUBLE PRECISION, pass BOOLEAN,
  model_versions TEXT[] NOT NULL,              -- versions that issued the official runs
  fallback_slots INT NOT NULL DEFAULT 0,
  detail         JSONB,                        -- per-slot rows for export
  generated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (report_date, forecast_type, revision)
);

-- Per-model online score per day (official and shadow) → leaderboard and online gate.
CREATE TABLE model_daily_scores (
  score_date    DATE NOT NULL,
  model_version TEXT NOT NULL REFERENCES model_versions(version),
  forecast_type TEXT NOT NULL,
  purpose       TEXT NOT NULL,
  n_points      INT NOT NULL,
  sum_ape       DOUBLE PRECISION,
  mape          DOUBLE PRECISION,
  PRIMARY KEY (score_date, model_version, forecast_type)
);

-- As built (0010_datasets.sql): frozen training data is a `dataset_versions` row with
-- kind = 'snapshot' — user-chosen name, spec {from, to, exclude} in local days, stats, path
-- /registry/datasets/<v>.csv.gz, dvc_hash = sha256 — and model_versions.dataset_version points at it.
-- The table below is the original sketch and was not created.
-- Frozen training data.
CREATE TABLE training_snapshots (
  id          UUID PRIMARY KEY,
  policy      JSONB NOT NULL,                 -- {kind, months, weight_half_life_days, filters}
  row_from    TIMESTAMPTZ NOT NULL,
  row_to      TIMESTAMPTZ NOT NULL,
  row_count   INT NOT NULL,
  content_hash TEXT NOT NULL,                 -- hash of the exported rows
  path        TEXT NOT NULL,                  -- /registry/snapshots/<id>.parquet
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE model_versions
  ADD COLUMN snapshot_id     UUID REFERENCES training_snapshots(id),
  ADD COLUMN training_policy JSONB,
  ADD COLUMN shadow_since    TIMESTAMPTZ,
  ADD COLUMN image_tag       TEXT;            -- code version (no git on the deploy host)
-- stage: experiment | candidate | shadow | champion | retired | rejected
```

```mermaid
erDiagram
  api_clients ||--o{ ingestion_jobs : sends
  ingestion_jobs ||--o{ dataset_versions : produces
  measurements }o--|| dataset_versions : "tagged by"
  training_snapshots ||--o{ model_versions : "trained on"
  model_versions ||--o{ forecast_runs : issues
  forecast_schedules ||--o{ forecast_runs : triggers
  forecast_runs ||--|{ forecasts : contains
  weather_forecasts }o--o{ forecast_runs : "vintage used"
  forecast_runs }o--o{ daily_reports : "official runs of the day"
  model_versions ||--o{ model_daily_scores : "scored daily"
  model_versions ||--o{ training_jobs : "result of"
```

Volume: ~670 forecast rows per model per day (D 48×8, D1 2×48, D2 2×96); with 4 active models
≈ 1 M rows/year. Timescale compression on `forecasts` after 90 days.

### 3.2 Public ingest API (contract v1)
Published at `GET /api/v1/ingest/contract` (machine-readable) and on the Dữ liệu & Nguồn page.
The contract has no plant-specific fields; units and ranges are part of it.

```
POST /api/v1/ingest/measurements
Headers: X-API-Key: <key>          Content-Type: application/json
Body:    { "batch_id": "scada-2026-12-01T10:30", "rows": [ { "ts": "2026-12-01T10:30:00+07:00",
           "p_thuc_phat_mw": 31.2, "ghi": 812, ..., "che_do_dieu_khien": 0 } ] }
202  { "job_id", "rows_ok", "rows_rejected", "rejected": [ { "index", "field", "reason" } ],
       "late_days": ["2026-11-29"] }
200  same body when batch_id was already accepted (idempotent replay)
401  missing/revoked key · 413 batch too large (> 10 000 rows) · 422 no valid row
```

Rules:
- `ts` = start of a 30-min period in plant local time or RFC 3339 with offset; one row per `ts`.
- Required: `ts`, `p_thuc_phat_mw`. Optional weather columns; `cos_zenith` is computed if absent.
- Upsert by `ts`: the newest ingested value per column wins (`ingested_at` precedence); earlier
  values stay for audit.
- A row for a day that is already closed is accepted and listed in `late_days`; Reporting
  issues a new revision of that day (§3.4.3).
- Historical onboarding (e.g. the 2024–2025 dataset) uses the same endpoint in batches, or the
  Excel upload which maps to the same validator.
- `GET /api/v1/ingest/jobs/{id}` returns the stored validation report.

Weather is not pushed by clients: a provider adapter (`openmeteo`, or `demo` in §6) is selected
by configuration and pulled by the platform.

### 3.3 API surface
| Area | Endpoint | Status |
|---|---|---|
| Ingest | `POST /ingest/measurements` (API key), `POST /ingest/excel`, `GET /ingest/contract`, `GET /ingest/jobs/{id}` | measurements endpoint replaces `/ingest/api` |
| Data | `GET /measurements`, `/measurements/bounds`, `/dataset-versions`, `GET /sources/status` (last push per client, gaps) | `sources/status` new |
| Forecasts | `GET /forecasts?target_date&type&purpose&model_version`, `GET /forecasts/live`, `GET /forecasts/runs[/{id}]`, `POST /forecasts/analysis` (analyst, past range) | `POST /forecasts` becomes analysis-only |
| Schedules | `GET/POST/PUT/DELETE /schedules`, `POST /schedules/{id}/run` | existing |
| Reports | `GET /reports/daily?from&to&type` (stored rows), `GET /reports/accuracy`, `GET /reports/models`, `GET /export/nsmo` | `reports/daily` new |
| Models | `GET /model-versions`, `GET /models/leaderboard?type&days`, `POST /training/jobs`, `POST /models/upload`, `POST /models/{v}/backtest`, `POST /models/{v}/rollback` | leaderboard, backtest, rollback new |
| Admin | `GET/POST/DELETE /admin/api-clients`, `GET /admin/audit` | new |
| Stream | `GET /stream` (SSE: measurements, forecast.issued, model.promoted, alerts) | replaces per-feature polling |

### 3.4 Key sequences

#### 3.4.1 Measurement arrives
```
Client → Gateway (API key ok) → Ingestion: validate, upsert in one transaction, ingestion_job
Ingestion → bus: measurements.ingested{ts_from, ts_to}
Forecast   consumes → score runs whose valid_ts ∈ [ts_from, ts_to]
Reporting  consumes → if a closed day is touched → mark it for revision
Gateway    consumes → SSE to Trực tiếp
```

#### 3.4.2 Scheduled issuance with fallback
```mermaid
sequenceDiagram
  participant S as Scheduler
  participant R as Registry (model_versions)
  participant I as Inference
  participant DB as forecast_runs
  S->>R: active models for type T (champion + shadow stage)
  loop each model m
    S->>I: /predict(T, origin = slot, weather issued ≤ slot, model = m)
    alt m is champion and prediction ok
      I-->>S: rows
      S->>DB: run purpose=official, slot_ts
    else m is champion and cannot run (stale history / no vintage)
      S->>I: /predict with weather-only model, then baseline
      S->>DB: run purpose=official, fallback_reason
    else m is a challenger
      S->>DB: run purpose=shadow (failure stored, never blocks official)
    end
  end
  S-->>S: publish forecast.issued per run
```
Idempotency key `slot:<type>:<slot_ts>:<model_version>` makes a restart in the middle of a slot
safe. The unique index on `(forecast_type, slot_ts)` for official runs enforces "exactly one".

#### 3.4.3 Day close and revisions
```
00:30 → Reporting for D-1, each type:
  official runs whose valid_ts falls on D-1 → grade (daytime, non-curtailed) → completeness
  completeness ≥ 95% → status final, else provisional
  insert daily_reports(revision = 1) + model_daily_scores (official + shadow, common points)
  publish day.closed
Late data for D-1 → recompute → insert revision n+1 only if mape or completeness changed
Report pages read the highest revision; older revisions stay visible in the report history.
```

#### 3.4.4 Retrain → shadow → automatic promotion
```
Trigger (weekly | day.closed shows rolling 7-day MAPE > threshold | drift | ML engineer)
→ training job: build snapshot from policy → fit (clone of champion's estimator & params)
→ offline gate on holdout after train_to (§4.4) → fail: stage rejected
→ pass: stage shadow, shadow_since = now → scheduler includes it from the next slot
→ each day.closed: evaluate online gate (§4.5) → pass: promote (auto), previous → retired,
  audit_log, model.promoted → fail after the max shadow period: rejected
```

### 3.5 State machines

**Forecast run:** `running → succeeded | failed`; once `succeeded` the rows never change.
Scoring is derived (join with actuals), so a run has no "scored" state to keep in sync.

**Daily report:** `provisional (rev n) → final (rev n)`; late data → `rev n+1`.

**Model version:**
```mermaid
stateDiagram-v2
  [*] --> experiment: manual training (default)
  experiment --> candidate: "Đưa vào chạy song song"
  [*] --> candidate: retrain trigger / upload
  candidate --> rejected: offline gate fails
  candidate --> shadow: offline gate passes
  shadow --> rejected: online gate not passed within max shadow days
  shadow --> champion: online gate passes (automatic)
  champion --> retired: replaced
  retired --> champion: manual rollback
```

### 3.6 Scheduling and time
The scheduler runs on the wall clock (`time.Now()`), reading `forecast_schedules` every minute.
Slots are computed from the timetable, not from "last run + interval", so a restart does not
shift the timetable; a missed slot younger than its horizon is issued late and flagged
`trigger = 'catch-up'`.

---

## 4. MLOps

### 4.1 Target maturity
Google MLOps **level 1**: automated continuous training, reproducible pipeline, model registry,
continuous monitoring. Level 2 (CI/CD of the pipeline itself) is out of scope.

### 4.2 Training-data policy
"Which data does the model train on after two years of operation?" is answered by a named,
stored policy, chosen per forecast type and compared by backtest:

| Policy | Rows used | Suited to |
|---|---|---|
| `expanding` | All history | < 24 months of data (default during the first two years) |
| `sliding` (N ≥ 12 months) | Last N months | Panel degradation, plant changes, seasonality still covered |
| `sliding_weighted` | Last N months, `sample_weight` halving every H days | Keep all seasons while favouring recent behaviour |

Filters in every policy: daytime only for scoring, curtailed rows excluded from targets, rows with
failed validation excluded, gaps longer than the lookback excluded from windows. Default:
`sliding` 24 months (falls back to `expanding` while history is shorter). Each training job
exports the selected rows to `/registry/snapshots/<id>.parquet` with a content hash, so a model
can be rebuilt exactly.

ExtraTrees has no `partial_fit`; "continuing to learn" means re-fitting the champion's estimator
(same hyper-parameters, `clone`) on the new window. Adding trees with `warm_start=True` on new
data is an optional experiment: old trees never forget old data and the model grows.

### 4.3 Ways to train and test on new data
| Mode | Trigger | Data | Evaluation | Result |
|---|---|---|---|---|
| Scheduled retrain | Weekly | Policy window | Offline gate | candidate → shadow |
| Performance trigger | Rolling 7-day official MAPE > threshold (≥ 30 points) | Policy window | Offline gate | candidate → shadow |
| Drift trigger | PSI > 0.2 on `ghi` / `cloud_opacity` / `air_temp` vs training snapshot | Policy window | Offline gate | candidate → shadow |
| Manual training (custom) | ML engineer: train range, holdout range, excluded dates, policy, model family, hyper-parameters, weather source | Chosen | Offline gate on the chosen holdout, champion scored on the same points | `experiment` (default, never serves) or candidate → shadow |
| External model | Upload `.joblib` from the research team | — | Only on points after its `train_to` | candidate → shadow |
| Backtest | ML engineer: model + past range | Point-in-time history and vintages | Walk-forward, `analysis` runs | Report only, stage unchanged |
| Online evaluation | Automatic, daily | Actuals arriving after issue | `model_daily_scores` | Leaderboard, online gate |

Guards: no trigger fires while a job for the same type is queued or running; a trigger needs at
least `min_new_days` of new data since the champion's `train_to`.

### 4.4 Evaluation protocols and the offline gate
- **Holdout:** last 60 days of the snapshot, chronological, never seen in training.
- **Walk-forward:** re-issue the model at each historical slot using only data and weather
  vintages available at that slot; same code path as live issuance.
- **Leakage rules:** evaluation points are after the model's `train_to`; weather is always the
  vintage issued before the origin; champion and candidate are compared on the same points.
- **Offline gate:** candidate MAPE ≤ QĐ67 threshold for its type **and** ≤ champion MAPE on the
  same holdout − `TMS_PROMOTE_MARGIN` (0.1 pt). Block-bootstrap 90% CI reported.

### 4.5 Online gate and automatic promotion
A shadow model is promoted automatically when, over its shadow period:
- at least `min_shadow_days` (default 14) days with ≥ 80% daytime completeness;
- MAPE on points common with the official runs ≤ official MAPE − `TMS_PROMOTE_MARGIN`;
- MAPE ≤ QĐ67 threshold; no more failed slots than the champion.

Not passed after `max_shadow_days` (default 30) → `rejected`. Promotion writes `audit_log` and
publishes `model.promoted`; the next slot uses the new champion. Rollback is manual from the
Mô hình page and takes effect at the next slot.

### 4.6 Lineage
`forecast row → run (model_version, weather vintage, data_cutoff_at, slot) → model_version →
training_snapshot (policy, range, hash) → dataset_versions (ingestion jobs) → image_tag`.

### 4.7 Monitoring
| Signal | Where computed | Alert |
|---|---|---|
| Data freshness (minutes since last push per client) | Ingestion | > 90 min in daytime |
| Day completeness | Day close | < 95% |
| Official MAPE rolling 7 days per type | Day close | > threshold → retrain trigger |
| Fallback slots per day | Day close | > 0 |
| Feature drift (PSI) | Day close | > 0.2 → retrain trigger |
| Pipeline job failures | Scheduler / training | any |

Alerts are shown on Tổng quan and pushed via SSE; email is out of scope.

---

## 5. Frontend (Vietnamese, by role)

| Page | For | Content | Runs shown |
|---|---|---|---|
| **Tổng quan** | Operator | Today's KPIs, current champion per type, alerts, last data received | official |
| **Trực tiếp** | Operator | Live actuals (SSE), latest official forecast per type following the timetable, next issue time, optional shadow overlay | official (+ shadow) |
| **Dự báo** | ML engineer | Pick target date + type → all models overlaid (official bold, shadow thin, analysis dashed), per-model MAPE on common points; "Chạy phân tích" for backtests | all purposes |
| **Báo cáo** | Operator | Stored daily reports with revision history, weekly/monthly roll-ups, QĐ67 accuracy, NSMO export. Shows "Dự báo hệ thống" only; model lineage sits in a detail drawer for audit, not in the table | **official only** |
| **Mô hình & MLOps** | ML engineer | Registry with lifecycle stage, leaderboard (online), training jobs and triggers, policy selector, upload, backtest, rollback, timetable | — |
| **Dữ liệu & Nguồn** | Operator / Admin | Data explorer, quality and gaps, ingestion log per client, contract, API keys, historical upload | — |

Rules: no page needs a button press to produce a forecast or a report; the operator never chooses
a model; analysis results are always labelled and never mixed into Báo cáo.

---

## 6. Demo strategy (fake enterprise feed on the real clock)

The demo runs the production path end to end; only the data source is fake.

- **Feeder (`tms-simulator`)** acts as an enterprise client with its own API key. A fixed shift
  maps the dataset onto the calendar: `shift = today − anchor` (whole days; the anchor is a date
  inside 2024–2025, configured, e.g. 2025-05-01 to leave months of data ahead).
- **Onboarding:** at setup the feeder pushes all rows before the anchor (shifted) through
  `POST /ingest/measurements` in batches. The system has history but no forecasts yet — the same
  situation as a newly connected plant. Initial models are trained on that history; walk-forward
  backtests fill the history pages as `analysis` runs.
- **Live:** every 30 min the feeder pushes the next shifted row; it can also simulate an outage
  (pause, then back-fill) and a correction, to exercise late-data revisions.
- **Weather:** the `demo` provider adapter serves archived Open-Meteo previous-run vintages for
  the source date, shifted by the same offset, with `issued_at` shifted too. Real Open-Meteo live
  data would not match the shifted power data. Production uses the `openmeteo` adapter.
- The feeder never calls forecast, training or report endpoints.
- Because the clock is real, the feed has to start ≥ 3 weeks before the defense for daily reports,
  a weekly retrain and a full shadow period (14 days) to exist.

---

## 7. Cross-cutting concerns
- **Security:** API keys (hashed, scoped, revocable) for machines; JWT + RBAC
  (operator < analyst < admin) for users on every route; audit log for config, keys, stages.
- **Observability:** structured logs with `run_id` / `job_id`; `/health` per service; pipeline
  state visible in the UI (schedules, jobs, last status).
- **Testing:** Go unit tests on grading, slot computation, fallback, idempotency; pytest on
  feature assembly, point-in-time weather selection, snapshot reproducibility, gates; migration
  apply/re-apply on TimescaleDB; one end-to-end check: feeder pushes 3 days → official + shadow
  runs per slot → daily reports exist.
- **Config:** plant parameters (Pđm, coordinates, timetable, thresholds, margins, shadow days) are
  configuration, not constants.

---

## 8. Delivery roadmap

| Step | Deliverable | Check |
|---|---|---|
| **G0** | This document | Supervisor review |
| **G1** | API clients + `POST /ingest/measurements` (key, batch idempotency, late days); feeder pushes only through it; remove orchestration from `tms-simulator` | Feeder runs for 2 days: forecasts and day closes exist, created by the scheduler; feeder code has no calls to forecast/training |
| **G2** | `purpose`, `slot_ts`, `fallback_reason`; scheduler issues official + shadow for every active model; fallback chain | Every slot: exactly 1 official, n shadow; stop the feed → official runs still issued with `fallback_reason` |
| **G3** | Day close → `daily_reports`, `model_daily_scores`; revisions on late data; Báo cáo reads stored reports | Back-fill a closed day → revision 2, revision 1 kept |
| **G4** | Training policies + snapshots + walk-forward backtest | Re-train from the same snapshot → same metrics |
| **G5** | Lifecycle candidate → shadow → champion with offline + online gates, automatic promotion, rollback | Candidate becomes champion only after the shadow period passes |
| **G6** | Web pages by role (§5) | Each page shows the runs listed in §5 |
| **G7** | NATS events + SSE stream, monitoring alerts, drift trigger | Push a batch → live page updates without polling; injected degradation triggers a retrain |

Detailed tasks, file-level changes, job catalog, page specs and acceptance checks:
`IMPLEMENTATION_PLAN.md`.

---

## 9. Risks & decisions
1. **Oracle vs issued weather.** Solcast data in the dataset are estimated actuals; operational
   accuracy uses Open-Meteo vintages (official), Solcast-based models are shadow benchmarks only.
2. **Open-Meteo `issued_at` approximation.** Previous-runs data give `issued_at = valid_at + 1h −
   N days`, possibly a few hours earlier than the real run; conservative, documented.
3. **Curtailment flags in 2024 data** are all 0 in `power_with_weather` while the plant's daily
   file shows 960 Remote points; the research team must fix the source before onboarding.
4. **Pđm.** 40 MW AC is used for APE; confirm against NSMO and keep it as configuration.
5. **Real-clock demo** needs weeks of uptime (§6); the onboarding load and backtests cover history.
6. **Automatic promotion** can promote a model that is better on average but worse at peak hours;
   mitigation: online gate on daytime points only, manual rollback, champion history in reports.
7. **15-min intraday and W+1** remain open until data and models exist.
