# Thác Mơ Solar Forecasting — Implementation Plan (revision 2026-12-01)

> Execution layer for `DESIGN_PLAN.md`: shared vocabulary, the end-to-end behaviour to reach,
> the job catalog, page specifications, then phases P1–P7 with file-level changes, tests and
> acceptance checks. Replaces the previous plan (polyrepo/MLflow/Prefect/DVC/Ent/oapi-codegen),
> which no longer matches the code or the design.

---

## 0. Conventions
- Every phase ends with the session minimum from `CLAUDE.md`: `go build ./...` in each Go
  module, `npm run build` in `tms-web`, `.venv/bin/python -c "from main import _run_predict"` in
  `tms-inference`, plus the phase's own checks.
- Migrations: plain SQL, idempotent, next number `0006`; applied migrations are never edited.
- No new dependency unless named here. Snapshots use gzip CSV (pandas, no `pyarrow`); Excel
  export in reporting reuses `excelize` (already in `tms-ingestion`).
- UI text in Vietnamese; code, tables and endpoints in English.

---

## 1. Shared vocabulary

| Term | In code | In the UI | Meaning |
|---|---|---|---|
| Product | `forecast_type` D / D1 / D2 | Trong ngày / Ngày tới / Ngày kia | What the user receives (DESIGN_PLAN §1.4) |
| Slot | `slot_ts` | Mốc phát hành | A timetable instant (e.g. 14:30) that causes runs |
| Run | `forecast_runs` | Bản dự báo | One model's prediction for one slot; immutable |
| Official run | `purpose = official` | **Dự báo hệ thống** | The champion's run (or its fallback) — the only one in reports |
| Shadow run | `purpose = shadow` | Mô hình song song | A challenger's run for the same slot and inputs |
| Analysis run | `purpose = analysis` | Phân tích | Backtest / what-if, never in reports |
| Champion | `stage = champion` | Mô hình chính | Serves official runs |
| Candidate / shadow / experiment | `stage` | Ứng viên / Đang chạy song song / Thử nghiệm | Lifecycle (DESIGN_PLAN §3.5) |
| Fallback | `fallback_reason` | Dự phòng | Official run made without the champion |
| Data cut-off | `data_cutoff_at` | Dữ liệu đến | Last observation used |
| Vintage | `weather_issued_at` | Bản tin thời tiết | Weather forecast issue used |
| Data version | `dataset_versions` (`kind = snapshot`) | Phiên bản dữ liệu | Named, frozen training rows (`/registry/datasets/<v>.csv.gz` + sha256) |
| Policy | `training_policy` | Cách chọn dữ liệu | expanding / sliding / sliding_weighted |
| Day close | `daily_reports` | Chốt ngày | Stored report of one day; new revision on late data |

---

## 2. Target behaviour (definition of done for the whole plan)

With the demo feeder pushing data on the real clock and nobody touching the UI:

1. Every 30 min a batch arrives; Trực tiếp shows the point within seconds.
2. Each :05/:35 slot has exactly one official D run and one shadow run per challenger.
3. At 07:30 and 14:30, official D1 and D2 runs exist, each covering 06:00–19:00 of its target day.
4. At 00:30 the previous day has a `daily_reports` row per product; Báo cáo shows it without
   recomputation; a back-fill of that day creates revision 2.
5. Weekly, or when the 7-day official MAPE exceeds the threshold, a training job runs on a
   snapshot; a passing model enters shadow; after the shadow period it becomes champion
   automatically, and the next slot's official run uses it.
6. An analyst can, at any time, train on a custom range, compare models on Dự báo, and run a
   backtest — none of which changes Báo cáo.

---

## 3. Job catalog

| Job | Owner | When | Input → output | Idempotency | On failure |
|---|---|---|---|---|---|
| `weather.pull` | inference (called by scheduler) | hourly :02 | provider → `weather_forecasts` | PK (issued_at, valid_at, provider) | retry next hour; alert after 3 misses |
| `forecast.intraday` | forecast scheduler | :05, :35, 05:35–18:35 | active models → D runs | `slot:D:<slot>:<model>` | champion fails → fallback chain; shadow failure stored |
| `forecast.ahead` | forecast scheduler | 07:30, 14:30 | active models → D1, D2 runs | `slot:<type>:<slot>:<model>` | same |
| `day.close` | reporting | 00:30 | official runs + actuals of D−1 → `daily_reports`, `model_daily_scores` | (date, type, revision), insert only if changed | re-run next hour |
| `day.reclose` | reporting | hourly | last 7 days whose measurements changed after `generated_at` → new revision | same | — |
| `ct.check` | trainer | after each day close | scores, drift, new-data days → enqueue `training_jobs` | one queued/running job per type | logged in job row |
| `gate.online` | trainer | after each day close | shadow models' scores → promote / reject | stage transition is a single UPDATE with expected `from` stage | — |
| `training.run` | trainer | on queued job | policy → snapshot → model → offline gate | job row lock | job `failed` with error |
| `backtest.run` | forecast (`/forecasts/backfill`) | on request | model + range → analysis runs | `analysis:<model>:<slot>` | per-slot errors listed |

Scoring has no job: accuracy is a join of runs and actuals, computed at read time for live views
and frozen by `day.close` for reports.

---

## 4. Page specifications

### 4.1 Tổng quan (`/`)
- KPI strip: current output (MW, %Pđm), today's energy so far vs official forecast, today's
  provisional MAPE per product with threshold, yesterday's final MAPE.
- "Trạng thái hệ thống": last data received (age, mode real-time/batch), last weather vintage,
  next issue, last day close, open alerts.
- Small notice when the model behind "Dự báo hệ thống" changed in the last 7 days (date only).

### 4.2 Trực tiếp (`/truc-tiep`) — everything that changes during the day
- **Main chart (today, 00:00–24:00):**
  - actual power, streamed;
  - "Đã cam kết" (the official D+1 issued yesterday at 14:30 for today);
  - "Cập nhật trong ngày" (the latest official D, P10–P90 band);
  - "Bây giờ" marker;
  - optional faint lines for earlier D issues, so the user sees the forecast evolve.
- **Now panel:** actual vs forecast for the current slot, deviation in MW and %Pđm, running
  daytime MAPE today vs threshold, and a pass/at-risk label for the day so far.
- **Timeline of today's events**, fed by the event stream: data received (n rows, rejected),
  weather vintage, forecast issued (product, fallback flag), day close, training job progress,
  model promoted.
- **Upcoming:** next expected data, next D slot, next D1/D2 slot with the NSMO deadline countdown.
- **Data feed health:** missing slots today, rejected rows, curtailment (Remote) active now.
- **Weather now:** latest vintage `issued_at`, forecast GHI/cloud for the next hours, measured
  GHI if the plant sends it.
- **Shadow toggle (analyst role):** overlays shadow runs; hidden for operators.
- Data: `GET /stream` (SSE) after P7; until then `GET /forecasts/live` + `GET /measurements`
  polled every 60 s.

### 4.3 Dữ liệu (`/du-lieu`)
- **Explorer:** date range, column picker, filters (source, quality flag, curtailed, manual
  edits), full-text search on source and job id, table + chart, CSV export (existing table and
  persistence hooks are kept).
- **Completeness calendar:** one cell per day coloured by share of daytime slots received; click
  opens that day.
- **Point history:** for one timestamp, every batch that wrote it (client, time, value).
- **Ingestion log:** batches with client, rows ok/rejected, late days, link to the validation report.
- **Dataset versions and training snapshots:** list with range, row count, hash, the models trained on each.

### 4.4 Nhập liệu & Nguồn (`/nhap-lieu`)
- Excel upload (existing), API contract table + sample file (existing), API keys (admin:
  create, shown once, revoke, last seen), feed status per client, demo feeder control (admin,
  demo builds only).

### 4.5 Dự báo (`/du-bao`) — compare models
- Pick product + target day (or a range). Overlay: official (bold), each shadow (thin), analysis
  (dashed), actual.
- Metrics table per model on common points: MAPE, MAE, bias, max error, pass/fail.
- Error views:
  - error by hour of day;
  - error by weather class, from `cloud_opacity` bins;
  - error by issue time (07:30 vs 14:30).

  These views answer the error-pattern questions in the 2026-12-01 meeting note.
- "Vintage" view: one model, all issues that covered the target day.
- Leaderboard over a range (`GET /models/leaderboard`).
- "Chạy phân tích": pick model + range → backtest (analysis runs), progress, then it appears in
  the overlay. The current "Phát hành" form is removed; official runs come only from the timetable.

### 4.6 Báo cáo (`/bao-cao`) — official only
- Tabs: Ngày / Tuần / Tháng / Khoảng tùy chọn.
- Daily table: date, product, MAPE, threshold, pass, completeness, status (tạm tính / chính
  thức), revision, fallback slots, energy forecast vs actual.
- Weekly/monthly figures are aggregated from the stored daily rows as Σ sum_ape / Σ n_points.
  This is exact, not an average of daily MAPEs.
- Day detail drawer: 30-min rows, the 07:30 and 14:30 issues, revision history, lineage (model
  version, vintage, data cut-off) for audit.
- Exports: NSMO file (CSV now, Excel template via `excelize`), report Excel, print view.

### 4.7 Mô hình & MLOps (`/mo-hinh`)
- **Pipeline:** a stage diagram showing the latest status and time for each stage:
  data → weather → issue → day close → triggers → training → offline gate → shadow → promotion.
- **Registry:** models per product with stage, family, training range, policy, offline metrics,
  online MAPE (14 days), shadow days, lineage; actions: put into shadow (experiment →
  candidate), roll back, retire.
- **Huấn luyện:** a form for:
  - product, model family, weather source;
  - training range (from/to) and holdout (last N days or an explicit range);
  - excluded date ranges, policy (expanding / sliding N months / sliding weighted);
  - hyper-parameters (`n_estimators`, `min_samples_leaf`, `max_features`; blank = champion's);
  - result type (experiment / candidate).

  The page shows a live job list with progress and the result next to the champion on the same holdout.
- **Tự động:** retrain triggers (weekly on/off, MAPE trigger threshold and window, drift PSI
  threshold, min new days), gate settings (margin, min/max shadow days), max shadow models per
  product, timetable (issue times).
- **Upload model:** existing card.
- **History:** audit of stage changes and config changes.

---

## 5. Phases

Order and rough effort (working days). The demo feed must run ≥ 3 weeks before the defense
(DESIGN_PLAN §6), so P1–P3 come first and the feed starts right after P3. P4–P7 deploy on top
without resetting data.

| Phase | Effort | Depends on |
|---|---|---|
| P1 Data intake + demo feeder | 3 | — |
| P2 Products and automatic issuance | 4 | P1 |
| P3 Day close and reports | 3 | P2 |
| — start the demo feed — | | |
| P4 Trainer worker, custom training, snapshots | 4 | P2 |
| P5 Lifecycle, online gate, automatic promotion | 3 | P3, P4 |
| P6 Pages (remaining specs of §4) | 5 | each phase ships its own minimal UI; P6 finishes them |
| P7 Events, live stream, monitoring | 3 | P1–P5 |

### P1 — Data intake + demo feeder

**DB `0006_intake.sql`**
- `api_clients` (DESIGN_PLAN §3.1).
- `ingestion_jobs`: `client_id`, `batch_id`, `ts_from`, `ts_to`, `late_days DATE[]`, `payload JSONB`
  (raw rows, the landing zone used by "point history"); unique (`client_id`, `batch_id`).
- Index `ingestion_jobs (ts_from, ts_to)` for point history.

**tms-ingestion**
- `internal/http/handler.go`: `ingestMeasurements` (`POST /api/v1/ingest/measurements`): API-key
  check (sha256 lookup, revoked → 401, update `last_seen_at`), batch replay → 200 with the
  stored report, convert JSON rows to the existing `Validate` input (same as `ingestAPI`), call
  `ingest`, compute `late_days` (days < today in plant time for now; days with a
  `daily_reports` row after P3). Keep `/ingest/api` as an alias for one release, then delete it.
- `GET /api/v1/sources/status`: per client, the last push, its age, today's missing daytime slots
  and rejected rows. Also `mode`: real-time if the median push interval today is < 2 h, otherwise batch.
- Admin `GET/POST/DELETE /api/v1/admin/api-clients` (key generated with `crypto/rand`, returned once).
- `GET /api/v1/measurements/{ts}/history` from `ingestion_jobs.payload`.

**tms-gateway** — route `/api/v1/sources/*`, `/api/v1/admin/*`; JWT role `admin` on `/admin/*`
(the auth middleware already exists in `go-kernel/auth`).

**tms-simulator → demo feeder** (rewrite of `main.go`; keep CSV loading and curtailment flags)
- Config: `TMS_FEED_API_KEY`, `TMS_DEMO_SHIFT_DAYS` (fixed integer, set once at bootstrap),
  dataset paths.
- `POST /simulator {action: bootstrap}`: push every row with `ts + shift < now` in 1-day
  batches (`batch_id = boot-<date>`).
- Live loop on the wall clock: at :01 and :31 push the slot that just ended (`ts + shift`),
  `batch_id = live-<ts>`.
- Actions: `pause` (simulates an outage), `resume` (back-fills the gap in one batch), `correct
  {ts, p}` (sends a corrected value), `mode {realtime|batch}` (batch = push yesterday at 06:00).
- Removed: every call to forecast, inference and training, the in-memory forecasts, the
  pipeline event log (that moves to the event stream in P7).

**tms-inference — demo weather provider**
- `weather.py` `fetch_demo(now, shift_days)`: copy `openmeteo` vintages with
  `issued_at ≤ now − shift` and shift `issued_at`/`valid_at` by `+shift` into provider `demo`
  (`upsert_weather`). `/weather/fetch` mode `demo`; scheduler weather job uses
  `TMS_WEATHER_PROVIDER` (openmeteo | demo).
- Delete `/replay/vintage` and `solcast_replay` usage after P2.

**Tests**
- Go: replayed `batch_id` returns the first report and writes nothing; revoked key → 401;
  `late_days`; `sources/status` mode detection.
- Feeder: shift mapping round-trip; resume back-fills exactly the paused slots.
- Python: `fetch_demo` never returns a vintage issued after `now`.

**Done when:** after bootstrap + 2 h of live feed, `/sources/status` shows age < 31 min, and
`rg -n 'forecasts|training|inference' platform/tms-simulator/main.go` finds no endpoint call.

### P2 — Products and automatic issuance

**DB `0007_products.sql`**
- `forecast_runs`: `purpose` (backfill: `shadow = true → shadow`, `trigger in ('manual',
  'backfill') → analysis`, else `official`), `slot_ts`, `fallback_reason`; drop column `shadow`
  after the code no longer reads it (in P3's migration).
- Unique official per (`forecast_type`, `slot_ts`) for succeeded runs.
- `model_versions`: `issue_gap_minutes INT` (D1/D2 anchored models), stage values mapped
  `challenger → candidate`, `archived → retired`; CHECK on the stage list.
- `forecast_schedules`: keep `kind = forecast` rows as the timetable (times only); remove
  `model_version` pinning (all active models run anyway).
- Views `forecast_actuals`, `daily_mape`: `purpose = 'official'`.

**tms-forecast**
- New `internal/http/products.go`: the three products as constants. Each has a slot rule (D:
  :05/:35 in 05:35–18:35; D1/D2: the schedule's `at_times`) and an origin rule:
  - D: last observed ≤ 60 min old;
  - D1: 00:00 of slot day + 1, minus one step;
  - D2: 00:00 of slot day + 2, minus one step.

  It also defines `reportCutoff(type, targetDay)`, the last deadline issue.
- `schedule.go`: `scheduledForecast` becomes `issueSlot(ctx, product, slot)`:
  1. `Store.ActiveModels(type)` → champion + `stage = shadow` (≤ `TMS_MAX_SHADOW` per type).
  2. Champion: `Issue(purpose=official)`; on error, the fallback chain:
     - the best weather-only model of that type (champion / shadow / retired, best offline MAPE);
     - then `persistence` (the last full observed day's profile, computed in Go, `model_version = 'baseline-persistence'`);
     - each step records `fallback_reason`.
  3. Each shadow model: `Issue(purpose=shadow)`; errors are stored as failed runs.
  4. Idempotency key `slot:<type>:<slot_ts>:<model>`; a restart re-runs only the missing models.
  - The `MaxDataAge` skip is removed: staleness now means fallback, not "no forecast".
- `handler.go`: `IssueReq` gets `Purpose`, `SlotTS`, `IssuedBefore`; `POST /forecasts` only
  accepts `purpose = analysis` (analyst role); `/forecasts/backfill` writes analysis runs and
  becomes the backtest engine.
- `GET /forecasts?type&target_date&purpose&model_version` returns all runs covering the target
  day (for Dự báo), `GET /forecasts/live` returns today's official D + "đã cam kết" D1.

**tms-inference**
- `PredictReq.issued_before`: the vintage cut-off. Anchored products send it as the slot time,
  with origin = target start − 1 step. A history model (lookback > 0) is only allowed for an
  anchored product if its `configuration.issue_gap_minutes` matches the slot; otherwise 400.
- `training.future_blocks(..., issue_gap)`: `cutoff = valid − k·STEP − issue_gap`, the same rule
  as serving. `_train` stores `issue_gap_minutes` and, for D1/D2, trains anchored samples
  (origins at 23:30 of the day before the target).
- Bootstrap trains anchored D1/D2 models (weather-only, gap for 14:30) on the onboarded history.
  The current origin-relative D1/D2 models are retired.

**tms-reporting** — `Points` filters `purpose = 'official'`. The target-day selection uses
`reportCutoff`: the last official issue at or before 14:30 of D−1 (D1) or D−2 (D2), keeping
07:30 issues accessible for the detail view.

**Tests**
- Go:
  - `slotsFor(product, day)` returns 27 D slots and 2 D1/D2 slots;
  - `originFor` returns the expected origin per product;
  - fallback order with fake inference errors;
  - a restart in the middle of a slot creates no duplicate official run (unique index);
  - `reportCutoff`.
- Python:
  - an anchored D1 run issued at 14:30 covers 06:00–19:00 of D+1;
  - it never uses a vintage issued after 14:30;
  - `future_blocks` with `issue_gap` matches the serving frame for the same origin.

**Done when:** for one full feed day: 27 official D runs, 2 official D1 and 2 official D2, each D1/D2
covering 27/27 daytime steps of its target day; pausing the feed for 2 h yields official D runs
with `fallback_reason`.

### P3 — Day close and reports

**DB `0008_reports.sql`** — `daily_reports`, `model_daily_scores` (DESIGN_PLAN §3.1); drop
`forecast_runs.shadow`.

**tms-reporting**
- New `internal/http/dayclose.go`:
  - `CloseDay(ctx, date)` per product:
    1. get the official points using the `reportCutoff` rule;
    2. `Grade`, extended to return `sum_ape`;
    3. compute completeness;
    4. set status `final` if completeness ≥ 95%, else `provisional`;
    5. insert a revision if `mape`, `completeness` or `n_points` changed since the last one.
  - Model scores: for each model with a succeeded official or shadow run for that day's report
    slot, grade on the points it shares with the official run.
- A loop in `cmd/main.go` (1-min ticker): 00:30 → `CloseDay(yesterday)`; hourly → re-close each
  of the last 7 days where `max(measurements.ingested_at)` for that day > its last `generated_at`.
- Endpoints:
  - `GET /reports/daily?from&to&type` (latest revision per day);
  - `GET /reports/daily/{date}?type` (detail, all revisions, 30-min rows, lineage);
  - `GET /reports/period?granularity=week|month&from&to&type` (Σ sum_ape / Σ n_points);
  - `GET /models/leaderboard?type&days` from `model_daily_scores`;
  - `GET /export/report.xlsx`.
- Ingestion `late_days` now checks `daily_reports`.

**tms-web** — Báo cáo rebuilt on stored reports (§4.6). The current on-the-fly "Độ chính xác"
and "Theo mục tiêu" tabs are replaced. "So sánh mô hình" moves to Dự báo.

**Tests**
- Weekly MAPE from daily `sum_ape` equals the direct grade over the week's points.
- Re-closing without changes inserts nothing.
- A back-fill changes revision 1 → 2, and revision 1 is still readable.
- Status turns final at 95% completeness.

**Done when:** after 3 feed days, Báo cáo shows 3 days × 3 products without running a query
against `forecasts`. A feeder `correct` on day 1 creates revision 2 for day 1 within an hour.

**Start the demo feed here** (reset forecasts and replayed measurements first; destructive,
needs explicit approval; keep the `openmeteo` weather archive used by the demo provider).

### P4 — Trainer worker, custom training, snapshots

**Deploy** — new service `tms-trainer`: same image as inference, command `python worker.py`,
shares `/registry`; memory limit set so a fit cannot starve inference.

**tms-inference / trainer**
- `worker.py`: loop:
  1. `UPDATE training_jobs SET status='running' ... WHERE id = (SELECT id ... status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`;
  2. dispatch to `training.run` / `_evaluate_upload` / `ct.check` / `gate.online`;
  3. heartbeat column `progress` (stage name + %).

  `training.start` / `start_upload` only insert the job (threads and `_lock` removed).
  `fail_interrupted_jobs` moves to the worker start.
- `TrainReq` adds:
  - `train_from`, `train_to`;
  - `holdout` (`{days}` or `{from, to}`);
  - `exclude: [{from, to}]`;
  - `policy: {kind, months, half_life_days}`;
  - `family: history | weather_only`;
  - `min_samples_leaf`, `max_features`;
  - `result: experiment | candidate`;
  - `trigger`.

  `auto_promote` is removed (promotion belongs to P5).
- `training._prepare(policy, range, exclude)`:
  1. load measurements within the window;
  2. drop excluded ranges;
  3. write `/registry/snapshots/<id>.csv.gz` and its sha256;
  4. insert `training_snapshots`;
  5. fit from the snapshot file, not from the live table.

  `sliding_weighted` passes `sample_weight = 0.5 ** (age_days / half_life_days)` to `fit`.
- Champion comparison stays on the same holdout points (`_versus`). The holdout must lie after
  `train_to`; this is validated before the fit.
- `POST /models/{v}/backtest {from, to}` → calls forecast `/forecasts/backfill` with
  `purpose = analysis`; the job row tracks progress.

**Tests**
- Same snapshot + same `random_state` → identical metrics.
- An exclude range removes exactly those origins.
- A holdout overlapping training → 400.
- `sliding` with 24 months on 30 months of data starts at the right date.
- Two workers never claim the same job (two threads against the DB).

**Done when:** from Mô hình → Huấn luyện, a user trains D on 2025-01..2025-06 with holdout
2025-07, sees progress, gets an `experiment` model with champion-vs-candidate metrics on the same
points, and `/predict` latency during the fit stays within 2× its idle value.

**Status (2026-12-10): implemented, with these deviations.**
- Snapshots live in `dataset_versions` (migration `0010_datasets.sql`), not a new
  `training_snapshots` table: `kind = 'snapshot'`, `name` (unique, case-insensitive), `spec`
  (`{from, to, exclude}` in local days), `stats`, `path`, `dvc_hash` = sha256. Users build them on
  Mô hình → Dữ liệu huấn luyện with a month × day calendar (drag to select, drag to exclude) or
  from Dữ liệu → "Dùng khoảng này để huấn luyện". Automatic retrains freeze one through
  `datasets.auto` using the policy in `pipeline_settings`. A dataset used by a model cannot be deleted.
- The holdout is the last N days of the chosen data version (`holdout_days`); a separate
  `{from, to}` holdout and `POST /models/{v}/backtest` are not done (backtests stay in Dự báo → So sánh).
- `sliding_weighted` is expressed as `weight_half_life_days` on the job, independent of the range.
- When the champion was trained on the holdout days, `metrics.champion_saw_holdout = true`: the
  offline gate then only requires the QĐ67 threshold and the online gate decides "better".
- Not done: the two-worker race test (the claim is a single `FOR UPDATE SKIP LOCKED` UPDATE).

### P5 — Lifecycle, online gate, automatic promotion

**DB `0009_lifecycle.sql`**
- `model_versions.shadow_since`, `retired_at`, `reject_reason`.
- `pipeline_settings` (single row JSONB):
  - triggers: weekly, MAPE window/threshold, PSI threshold, `min_new_days`;
  - gate: margin, min/max shadow days, `max_shadow_per_type`.

**trainer**
- `lifecycle.py`: `set_stage(version, from, to, reason, actor)`. Allowed transitions follow the
  state machine in DESIGN_PLAN §3.5, as one conditional UPDATE + `audit_log` row. Champion
  replacement swaps two rows in one transaction (the unique champion index holds).
- After the offline gate: pass → `candidate → shadow` (if below `max_shadow_per_type`, else it
  stays candidate in a queue); fail → `rejected`.
- `gate.online` (after day close):
  1. for each shadow model, read `model_daily_scores` since `shadow_since`;
  2. require ≥ `min_shadow_days` days with completeness ≥ 80%;
  3. require shadow MAPE on common points ≤ official − margin, and ≤ the threshold;
  4. if several pass, the lowest MAPE wins → promote;
  5. older than `max_shadow_days` → `rejected`.
- `ct.check`:
  - weekly;
  - rolling official MAPE > threshold over ≥ 30 points;
  - PSI > threshold (ghi, cloud_opacity, air_temp; last 7 days vs snapshot);
  - each requires `min_new_days` since the champion's `train_to`, and no queued/running job.

  It enqueues `result = candidate` with the champion's family and policy.
- `POST /models/{v}/rollback` (analyst): `retired → champion`, current → retired; effective at
  the next slot.

**tms-forecast** — `ActiveModels` reads stages; nothing else changes (P2 already runs every active model).

**Tests**
- Every illegal transition is refused.
- The gate with too few days → no change.
- Two passing shadows → the best wins.
- Promotion keeps exactly one champion.
- `ct.check` does not enqueue while a job is running.

**Done when (demo settings `min_shadow_days = 3`):** a weekly retrain enters shadow, and 3 days
later it is champion without any click. Báo cáo for the following day shows it in the
lineage drawer only.

**Status (2026-12-10): implemented** as `0011_lifecycle.sql` (the number 0009 was taken),
`tms-inference/lifecycle.py` and `worker.py`.
- The worker runs the online gate every `TMS_GATE_EVERY_S` (600 s) and the triggers every
  `TMS_TRIGGER_EVERY_S` (3600 s) when no job is queued, instead of hooking day close.
- Online MAPE is compared on `model_daily_scores` against the latest non-provisional
  `daily_reports` revision; a day counts only if the shadow covered ≥ `min_day_coverage` of the
  official points. `gate.auto_promote = false` turns the gate into a recommendation only.
- Rollback is `POST /models/{v}/promote` on a retired version (same transaction, audit `from = retired`).
- Pre-P5 candidates without an offline-gate audit row become `experiment` in the migration.
- UI: Mô hình → Tổng quan is the lifecycle board (experiment → candidate → shadow with day
  progress and verdict → champion) with trigger state and history; Mô hình → Tự động hoá edits
  `pipeline_settings` (`GET/PUT /pipeline/settings`, `GET /pipeline/online`, `GET /models/history`).
- The 3-day end-to-end promotion was not run on live data (the restored dump has 2 scored days);
  it is covered by `test_lifecycle.py`.

### P6 — Pages
Implement the §4 specs not yet delivered by P1–P5:
- Trực tiếp (main chart with "đã cam kết" + "cập nhật trong ngày", now panel, timeline, upcoming,
  feed health, weather);
- Dữ liệu (completeness calendar, point history, ingestion log, snapshots);
- Dự báo (overlay by purpose, metrics, error views, vintage view, backtest);
- Mô hình & MLOps (pipeline stage view, registry actions, training form, automation settings, history);
- Tổng quan (system status).

Remove the simulator panel and the "Phát hành" form. Role gating: shadow overlays, training,
settings and API keys need analyst/admin. This requires the login page and a JWT on all routes,
from the existing `go-kernel/auth`.

**Done when:** each page shows only the run purposes listed in DESIGN_PLAN §5. An operator account
sees no model names outside the lineage drawer.

### P7 — Events, live stream, monitoring
- Publish with `go-kernel/bus` (already written, unused):
  - `measurements.ingested` (ingestion);
  - `forecast.issued` (forecast);
  - `day.closed` (reporting);
  - `model.promoted` and `training.progress` (trainer, via `nats-py`).
- Gateway `GET /api/v1/stream` (SSE) subscribes and fans out; Trực tiếp and Tổng quan drop polling.
- Trainer runs `ct.check` / `gate.online` on `day.closed`; the hourly sweep stays as the safety net.
- `alerts` table (kind, severity, message, opened_at, resolved_at). Written by reporting for
  freshness, completeness and fallback slots, and by the trainer for drift, MAPE breach and job
  failure. Shown on Tổng quan and as toasts.

**Done when:** a pushed batch appears on Trực tiếp in < 5 s without polling. A feeder pause of
90 min in daytime opens a freshness alert that resolves on resume.

---

## 6. Cut-over of the running stack
1. Apply 0006–0007; deploy P1 + P2 services; bootstrap anchored D1/D2 and weather-only D models.
2. Reset demo data (approval needed): `forecast_runs` and replayed/seeded measurements. Keep
   `weather_forecasts` (openmeteo archive) and the model registry.
3. Feeder `bootstrap` (history before the anchor), then initial training on that history:
   champion per product + one weather-only fallback per product.
4. Apply 0008; deploy P3; start the live feed. From here on, deploys never reset data.

---

## 7. Defense demo script (≈ 10 min, on the running stack)
1. Trực tiếp: the latest point arrived minutes ago; today's committed D+1 vs intraday updates;
   the timeline shows the last issues and day close.
2. Nhập liệu & Nguồn: the API contract; push one corrected value with `curl` and an API key. It
   appears on Trực tiếp, and yesterday's report gets a new revision.
3. Báo cáo: daily → weekly → monthly, all from official runs; open a day's lineage drawer.
4. Dự báo: the same day with champion and shadow models overlaid; error by hour; leaderboard.
5. Mô hình & MLOps:
   - the pipeline view;
   - the training job of this week;
   - the model currently in shadow (days left, MAPE vs champion);
   - the last automatic promotion in the history;
   - a custom training run started live (experiment).
6. Pause the feeder: the next intraday issue is marked "Dự phòng" and a freshness alert opens.
   Resume: the gap is back-filled.

---

## 8. Open points
- NSMO's evaluated submission: the plan reports the 14:30 issue. If NSMO grades the 07:30 one,
  change `reportCutoff` only.
- Intraday issue window 05:35–18:35 and the 60-min freshness limit are configuration; confirm
  them with the plant.
- 2024 curtailment flags in `power_with_weather` are all 0 (DESIGN_PLAN §9); fix the source
  before the onboarding load or accept that 2024 contains unflagged curtailment.
