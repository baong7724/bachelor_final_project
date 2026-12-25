# Context — Thác Mơ Solar Forecasting Platform (rebuild theo plan)

> File này ghi trạng thái build để tiếp tục ở phiên sau. Đọc file này + `DESIGN_PLAN.md`
> + `IMPLEMENTATION_PLAN.md` trước khi làm tiếp.

## Quyết định đã chốt (user xác nhận)
- **Kiến trúc: Full polyrepo theo plan** — Go plane + Python plane + Next.js, NATS,
  PostgreSQL+TimescaleDB, MLflow, Docker Compose. (Không dùng lại monolith `webapp/`.)
- **Vị trí repo:** `datn/platform/tms-*`
- **Go module path:** `tms/<svc>` (nội bộ), import shared kernel qua `replace tms/go-kernel => ../tms-platform/go-kernel`
- **Ưu tiên:** sửa để chạy ổn định + thêm D1/D2 model + nâng FE + nâng BE/tests.
- **Cách giao:** theo sprint plan, mỗi lát cắt phải verify được (không scaffold rỗng).

## Môi trường máy dev (QUAN TRỌNG)
- Go 1.26 ✓, Node 22 ✓, Python `.venv` ở `datn/.venv` (pandas 3.0.6, sklearn 1.9.1, numpy 2.5.3) ✓
- **KHÔNG có Docker / Postgres / NATS / MinIO / MLflow** trên máy này.
  → Full stack chỉ chạy được bằng `docker compose up` trên máy có Docker.
  → Tại đây chỉ verify được: Go compile, Python import/inference, Next.js build, SQL/YAML hợp lệ.
- **Mạng TLS-intercept (CA lạ).** Go phải set:
  `go env -w GOINSECURE='*' GOSUMDB=off GOPROXY=direct` (ĐÃ set). Không để `-insecure` trong GOFLAGS (làm hỏng build).
  npm đã cấu hình sẵn `strict-ssl=false` → chạy được.
- Chạy Python phải dùng `/home/baonguyen-ctr/Documents/datn/.venv/bin/python`, KHÔNG dùng `python3` hệ thống (thiếu deps).
- pytest CHƯA cài trong venv → chạy test bằng cách import hàm test trực tiếp, hoặc `pip install pytest`.

## Tài sản khoa học (tái dùng NGUYÊN BẢN, không viết lại)
- `solarpower/scripts/train_evaluate.py`: `LOOKBACK=48`, `HORIZON=8`, `PMAX_MW=40`,
  `HIST_COLS` (11 cột), `FUTURE_COLS` (14 cột), night-zero + cyclical encoding, oracle weather.
- Model champion: `solarpower/models/extra_trees_oracle_weather.joblib` (chỉ có D/8-step).
- `metrics.json`: MAPE ban ngày ~10.6% (đạt ngưỡng 11.5%).
- Data: `solarpower/data/data_2024.csv`, `data_2025.csv` (29 cột, 30-phút).
- **CHƯA có** artifact 48-step (D1) và 96-step (D2) → xem `long_horizon_experiment.py` (phần Hương).

---

## ĐÃ LÀM ĐƯỢC (verified — 2026-09-29)

### `tms-platform/go-kernel` (module `tms/go-kernel`) — BUILD OK
- `config/` — đọc env (Str/Int/Float/Duration)
- `logx/` — zerolog JSON logger
- `httpx/` — error envelope + JSON/Decode helpers
- `auth/` — JWT issue/verify (HS256) + RBAC middleware (operator<analyst<admin) + RequireRole
- `bus/` — NATS wrapper (Publish/Request/Subscribe[T]/Reply[T,R]) + subject constants (§3.2)
- `contracts/` — struct payload bus (IngestCompleted, ForecastRequest/Produced, ModelPromoted, MonitorMAPE)

### `tms-platform/api` + `bus` — NEW 2026-09-29
- `api/openapi.yaml` — single source of truth tối thiểu (health, auth/login+me, measurements, forecasts, stream).
- `bus/*.json` — JSON Schema cho ingest.completed, forecast.requested/produced, model.promoted, monitor.mape.

### `tms-deploy` — NEW 2026-09-29
- `docker-compose.yml` — postgres(timescaledb 2.15-pg16), nats(jetstream), redis, minio, mlflow + ingestion/inference/forecast/gateway/web. Healthcheck + depends_on.
- `.env.example` — 12-factor mẫu (PG, NATS, Redis, MinIO, MLflow, Pmax, service URLs).
- `infra/nats/nats.conf` — JetStream enabled.
- `Makefile` — up/down/migrate/seed/gen/test(logs/ps).
- `scripts/seed_csv.py` — reuse `train_evaluate.load_and_prepare` verbatim, upsert measurements (is_observed flag), --dry-run.
- `db/migrations` — 0001_init.sql + 0002_report_views.sql (VIEW daily_mape/monthly_mape, :pmax var).
- `Dockerfile` cho `tms-ingestion`, `tms-forecast` (multi-stage Go 1.26).

### `tms-inference` (Python/FastAPI) — VERIFIED
- `features.py` — import `train_evaluate` verbatim; `prepare_from_records`, `build_feature_vector`
- `forecast_core.py` — pure predict (clip [0,Pđm] + night-zero); `rows_for`
- `adapters/db.py` — đọc measurements từ Postgres (psycopg, lazy import)
- `adapters/champion.py` — map forecast_type→.joblib, lru_cache, reload_cache; HORIZON {D:8,D1:48,D2:96}
- `main.py` — FastAPI `/predict`, `/health` + NATS responder + **fallback CSV** khi DB chưa có (demo mode)
- `test_forecast_core.py` — 3 test PASS
- Verified 2026-09-29: `D @ 2025-06-15T06:00 → 8 rows`, `night origin → all 0` PASS.

### `tms-ingestion` (Go, module `tms/ingestion`) — BUILD OK
- `internal/pg/store.go` — Measurements(from,to), Bounds()
- `internal/http/handler.go` — GET /api/v1/measurements, /measurements/bounds
- `cmd/main.go` — chi router, /health, graceful shutdown, retry connect PG. Port 8081.
- `Dockerfile` — multi-stage.
- CHƯA làm: Excel/API ingest handler (BE-5/6/7), validation, upsert, publish ingest.completed.

### `tms-forecast` (Go, module `tms/forecast`) — BUILD OK
- `internal/inference/client.go` — HTTP client gọi tms-inference /predict
- `internal/pg/store.go` — SaveRun (tx: forecast_runs + forecasts batch), ForecastsJoined (actuals join)
- `internal/http/handler.go` — POST /api/v1/forecasts (gọi inference→persist), GET /api/v1/forecasts
- `cmd/main.go` — chi router, /health, port 8082
- `Dockerfile` — multi-stage.
- Lưu ý: HTTP đồng bộ inference; NATS async là bước nâng cấp sau.

### `tms-gateway` (Go, module `tms/gateway`) — NEW 2026-09-29, BUILD OK
- `go.mod` + `Dockerfile` multi-stage.
- `internal/proxy/proxy.go` — reverse proxy stripping prefix.
- `cmd/main.go` — chi router, /health, POST /auth/login (demo issue JWT), GET /auth/me (protected), proxy /measurements→ingestion, /forecasts→forecast, WS /api/v1/stream (hub).
- `go build ./...` PASS.

### `tms-web` (Next.js 16 + TS + Tailwind 4) — REBUILT 2026-09-30, BUILD+LINT OK
- **Stack chốt đã áp:** TanStack Query (data layer) + Recharts (charts) + next-themes
  (light/dark toggle chọn được) + lucide-react + shadcn-style primitives trên radix
  (tabs/tooltip) + cva + sonner (toast). Bỏ next-intl (1 locale VI → YAGNI, thêm khi cần locale 2).
- `components/Providers.tsx` — ThemeProvider(class) + QueryClientProvider + Toaster.
- `lib/queries.ts` — toàn bộ hook TanStack Query (useSite/useBounds/useHealth/useMeasurements/
  useCreateForecast/useAccuracy/useModelVersions/useDatasetVersions/useIngest*), retry:false → degrade khi gateway offline.
- `lib/ui.tsx` — Card/Button(cva)/Stat/Badge/Alert/Tabs/Tip/Table shells/Skeleton…
- `lib/utils.ts` — cn (clsx+tailwind-merge), nf/nf2/fmtDate.
- `components/Chart.tsx` — Recharts theo kỷ luật dataviz: TimeSeriesChart (crosshair+tooltip+legend),
  HorizonBandChart (P10/P50/P90), GaugeMAPE, Sparkline. Palette categorical đã VALIDATE PASS
  light(#fff)+dark(#131720) bằng dataviz validator (CVD/normal-vision/contrast).
- `app/globals.css` — tokens light+.dark (class strategy), brand amber + 1 accent, chart-* palette tách khỏi brand.
- Pages rebuilt: page(hero+KPI+gauge), du-lieu(chart+table+CSV), du-bao(band/actual chart), bao-cao(tabs+gauge), mo-hinh, nhap-lieu(mutations+toast).
- Verify: `npm run build` PASS 7 routes, `npm run lint` PASS, `next start` 6/6 routes → 200 khi gateway offline.
- Deps thêm: recharts @tanstack/react-query next-themes lucide-react clsx tailwind-merge class-variance-authority sonner @radix-ui/react-{slot,tabs,select,dropdown-menu,tooltip,dialog}.

---

## CHƯA LÀM

### Sprint sau (S3–S6)
- `tms-registry` (Go) — mirror MLflow, champion/challenger, promote guardrail + audit.
- `tms-pipeline` (Go) — trigger/status Prefect.
- `tms-training` (Python/Prefect) — retrain cumulative, block-bootstrap CI, log MLflow, register challenger.
- `tms-monitoring` (Python) — drift PSI/KS, rolling live-MAPE vs 11.5%/15%, publish monitor.*.
- Auth/RBAC gắn vào tất cả route, audit_log, tests (Go testcontainers + pytest + Playwright e2e).
- Chuyển API viết tay → oapi-codegen (contract-first) + TS client generate cho FE.
- Nâng FE: shadcn/ui + TanStack Query + next-intl + Recharts, polish báo cáo/nhập liệu.
- MinIO + MLflow: đã gỡ khỏi stack demo (image minio kéo bị 401). Thêm lại khi cần artifact store.

### Dọn dẹp
- `webapp/` (monolith cũ) giữ làm reference; XÓA sau khi slice mới chạy tương đương end-to-end.

---

## ĐÃ CHẠY DEMO (Docker Swarm) — 2026-09-29
- Docker 29.1.3 + compose v2.29.7 cài thủ công; swarm single-node manager (NodeID 8v0t288…).
- `tms-reporting` (Go) đã tạo: QĐ67 MAPE engine + /reports/status|forecast|accuracy + /export/nsmo (CSV).
- `tms-ingestion` mở rộng: /ingest/excel|api, /ingest/jobs/{id}, /dataset-versions, /model-versions, /measurements/quality.
- Gateway proxy đủ cho reports/ingest/versions.
- **D1 (48-step) MAPE 5.31% + D2 (96-step) MAPE 5.72%** đã train (`train_long_horizon.py`), joblib ở `solarpower/models/`, mount vào inference. Forecast D/D1/D2 chạy OK qua gateway.
- DB migrate (9 bảng + 2 view) + seed 35019 measurements (19683 observed) OK.
- Stack: `platform/tms-deploy/docker-stack.yml` (9 service, deploy replicas 1 + restart_policy on-failure). Build context = `platform/` cho Go svc, `platform/` cho inference (bundle không cần, dùng volume mount solarpower). depends_on đã gỡ (swarm không hỗ trợ condition).
- Fix quan trọng: `features.py`/`champion.py` không hard-code `parents[N]` (crash trong /app); `prepare_from_records` tz-localize(None) để khớp origin_ts naive.
- Verify: 9/9 service 1/1; health 8080/8081/8082/8083/8100 ok; web 3000 = 200; accuracy D MAPE 6.34%.

## Lệnh vận hành Swarm
```bash
cd platform/tms-deploy
sudo docker swarm init                         # 1 lần
make images                                    # build tms/<svc>:latest
sudo docker stack deploy -c docker-stack.yml tms
# migrate: docker cp db/migrations/*.sql -> tms_postgres, psql -U tms -d tms -v pmax=40 -f ...
# seed: chạy scripts/seed_csv.py trong container inference (có psycopg + solarpower mount)
sudo docker service ls
sudo docker stack rm tms                        # gỡ
# Gateway http://localhost:8080  Web http://localhost:3000
```

---

## Lệnh verify nhanh (chạy lại khi tiếp tục)
```bash
# Go env (1 lần)
go env -w GOINSECURE='*' GOSUMDB=off GOPROXY=direct

# Build từng Go service
cd platform/tms-platform/go-kernel && go build ./...
cd platform/tms-ingestion && go build ./...
cd platform/tms-forecast  && go build ./...
cd platform/tms-gateway   && go build ./...

# Test inference (không cần Postgres)
cd platform/tms-inference
/home/baonguyen-ctr/Documents/datn/.venv/bin/python -c "
import sys; sys.path.insert(0,'.')
from main import _run_predict, PredictReq
r = _run_predict(PredictReq(type='D', origin_ts='2025-06-15T06:00:00', weather_source='oracle'))
print(len(r['rows']), 'rows')
"

# Web build
cd platform/tms-web && npm run build

# Full stack (chỉ trên máy có Docker):
# cd platform/tms-deploy && make up && make migrate && make seed
# Gateway: http://localhost:8080  Web: http://localhost:3000
```

---
## Phiên 2026-09-30 — Cấu hình nạp Skills + docs theo phiên

### Mục tiêu
- Đảm bảo `platform/` luôn nạp `.claude/skills/` khi prompt (trước đây không skill nào được dùng).
- Thiết lập quy tắc ghi docs theo phiên vào `platform/context.md` và cập nhật `AGENT.md`/`AGENT.md`.

### Skills đã nạp / liên quan
- Kiểm tra toàn bộ `.claude/skills/*/SKILL.md` (14 skills): `find-skills`, `frontend-design`, `iris-development`, `redis-*` (6), `supabase-postgres-best-practices`, `vercel-composition-patterns`, `vercel-react-best-practices`, `web-design-guidelines`.
- Không áp dụng sửa code platform trong phiên này — chỉ cấu hình.

### Files đổi
- `AGENT.md` (mới) + `AGENT.md` (mới) — bảng mapping domain → skill bắt buộc, quy tắc docs theo phiên, quy tắc chung platform.
- `.claude/settings.local.json` — gỡ `skillOverrides: { frontend-design/web-design-guidelines: off }` → `{}` để skills được nạp.
- `platform/context.md` — append section phiên này.

### Quy tắc mới (áp dụng từ phiên sau)
- Mọi task chạm `platform/` phải gọi `Skill` tool tương ứng trước khi đọc/sửa code (xem bảng trong `AGENT.md`).
- Cuối mỗi phiên append `## Phiên YYYY-MM-DD — <tóm tắt>` vào `platform/context.md` (skills nạp, files đổi, lệnh verify + kết quả).

### Verify
- `cat .claude/settings.local.json` → `{ skillOverrides: {} }` ✓
- `ls AGENT.md AGENT.md` tồn tại ✓
- Skills discoverable: `ls .claude/skills/` = 14 ✓

---
## Phiên 2026-09-30 — Khảo sát kiến trúc BE + lập kế hoạch refactor (Handler→controller→service/domain→repository)
### Mục tiêu
- Explore toàn bộ BE (tms-gateway, tms-ingestion, tms-forecast, tms-reporting, tms-platform/go-kernel, tms-inference) để xác định architecture violations.
- Lên plan refactor sang Clean Architecture + oapi-codegen theo DESIGN_PLAN §3.4.
### Skills đã nạp
- `supabase-postgres-best-practices` (review DB schema/queries/indexes).
### Files đọc (không sửa code)
- Go: 4 service `cmd/main.go` + `internal/http/handler.go` + `internal/pg/store.go`; go-kernel (auth/bus/config/contracts/httpx/logx); gateway proxy.
- Spec: `tms-platform/api/openapi.yaml`, `bus/*.json`; `tms-deploy/db/migrations/000{1,2}.sql`; docker-compose/Makefile.
- Python: `tms-inference/main.py`, `adapters/{champion,db}.py`, `features.py`, `forecast_core.py`.
- Docs: DESIGN_PLAN.md §3.3–3.6, IMPLEMENTATION_PLAN.md §1/§4.
### Kết quả verify
- `go build ./...` sạch cho cả 4 service + go-kernel ✓
- `go vet ./...` sạch ✓
- KHÔNG có `_test.go` nào trong Go plane (chỉ Python `test_forecast_core.py`).
### Phát hiện chính (chi tiết trong báo cáo phiên)
- Layering chỉ có 2 tầng (handler → pg.Store); không có domain/app/ports/adapters.
- `contracts` + `bus` của go-kernel là DEAD CODE (không service nào import).
- Forecast gọi inference qua HTTP sync, KHÔNG dùng NATS như DESIGN_PLAN §3.6.
- oapi-codegen/Ent/validator/viper đều CHƯA cài (Makefile `gen` là echo stub).
- openapi.yaml thiếu schemas/components, response bodies rỗng.
- Gateway auth là demo (không check password, hardcode role=admin).
- Nhiều endpoint OpenAPI không tồn tại (models, pipeline, monitor/drift).

---
## Phiên 2026-10-21 — Khảo sát deploy Vercel free
### Mục tiêu
- Deploy toàn bộ lên Vercel free. Kết luận: chỉ `tms-web` deploy được; backend (Go/Python/Postgres/NATS/MinIO/MLflow) cần host riêng.
### Skills đã nạp
- `vercel-react-best-practices`
### Files đổi
- Không sửa code.
### Verify
- `npm run build` (tms-web) ✓ — 9 route static.
- `npm i -g vercel` / `npx vercel` timeout (mạng TLS-intercept) ✗ — chưa deploy; cần user chạy login/deploy.
- `NEXT_PUBLIC_API_BASE_URL` mặc định `http://localhost:8080` (lib/api.ts) → cần set khi deploy.

---
## Phiên 2026-10-21 (2) — Khởi động lại Swarm stack `tms`
### Mục tiêu
- `docker service ls` có 7/9 service 0/1 → bật lại.
### Skills đã nạp
- Không (chỉ vận hành Docker, không sửa code/DB).
### Nguyên nhân
- postgres/nats/redis bị Shutdown 9 ngày trước (host reboot/docker restart) → ingestion/forecast/inference/reporting/web fail "kết nối Postgres thất bại" (context deadline exceeded) rồi hết `max_attempts: 5`.
### Lệnh đã chạy
- `docker service update --force tms_{postgres,nats,redis}` rồi `tms_{ingestion,inference,forecast,reporting,web}` → tất cả 1/1 ✓
- `curl http://127.0.0.1:{8080..8083,8100}/health` → 200 ✓; `/api/v1/site` ✓
### Vấn đề còn lại
- `http://localhost:PORT` treo (curl chọn `::1`, kết nối được nhưng không có phản hồi); `127.0.0.1` hoặc `curl -4` OK. `make health` dùng `localhost` nên báo FAIL giả. Nghi ngờ IPv6 của Swarm ingress. Chưa sửa.
- Web build với `NEXT_PUBLIC_API_BASE_URL=http://localhost:8080` → trình duyệt cũng dùng `localhost`.

---
## Phiên 2026-10-29 — Kiểm tra stack đang chạy
### Mục tiêu
- Xác nhận dự án hoạt động trên máy hiện tại và cung cấp địa chỉ truy cập.
### Skills đã nạp
- `run` (khởi chạy/kiểm tra ứng dụng; không có skill riêng cho dự án).
### Files đổi
- `platform/context.md` (ghi log phiên); không sửa code.
### Verify
- `docker service ls`: Swarm `tms` có 9/9 service 1/1; không cần deploy lại.
- `curl -4 http://127.0.0.1:{8080,8081,8082,8083,8100}/health`: tất cả HTTP 200.
- `curl -4 http://127.0.0.1:3000/` và `/du-bao`: HTTP 200.
- Gateway `/api/v1/site`, `/api/v1/measurements/bounds`, `/api/v1/model-versions`: trả dữ liệu thật; 35019 measurements, 3 model versions.
- Gateway `/api/v1/measurements` (khoảng 2025-06-15 06:00–07:00 UTC) và `/api/v1/reports/accuracy` (tháng 06/2025): trả dữ liệu, MAPE 6.3445%.
- `go build ./...` cho go-kernel, ingestion, forecast, reporting, gateway: PASS; `.venv/bin/python -c 'from main import _run_predict'`: PASS; `npm run build` tms-web: PASS.
- Lưu ý: trên máy này `localhost` có thể treo qua IPv6 Swarm ingress; dùng `127.0.0.1` để truy cập. Frontend build mặc định API URL `http://localhost:8080`, cần kiểm tra trên browser nếu dữ liệu không hiển thị.


---
## Phiên 2026-10-30 — Dự báo vận hành thật (không cần thực tế tương lai) + pipeline MLOps
### Mục tiêu
- Dự báo phải phát hành được TRƯỚC khi có số liệu thực tế (lịch sử đo đến origin + bản tin thời tiết phát hành trước origin), lưu bất biến; thực tế về sau tự ghép để báo cáo QĐ67 và huấn luyện lại.
- Quản lý version dữ liệu/model, champion/challenger, báo cáo hiện trạng / dự báo theo mục tiêu / độ chính xác theo khoảng ngày.
### Skills đã nạp
- `supabase-postgres-best-practices`, `vercel-react-best-practices`, `frontend-design`.
### Phát hiện quan trọng
- **Lệch múi giờ 7h**: CSV là giờ địa phương nhưng seed ghi như UTC → UI hiển thị đỉnh công suất lúc ~20h. Sửa gốc: `seed_csv.py` localize Asia/Ho_Chi_Minh; inference đổi DB→giờ địa phương trước khi tạo feature (model học trên giờ địa phương); output `valid_ts` có offset +07:00.
- `cos_zenith` của Solcast = thiên văn tại tâm kỳ 30' (t+15'), làm tròn độ (sai số ≤0.01) → `features.cos_zenith()` tái tạo cho thời tiết dự báo.
- Nguồn chỉ có hàng 06:00–19:00; ngoài khung training thấy 0 → áp cùng khung cho frame vận hành.
- Open-Meteo Previous-Runs API (miễn phí, không key) có dự báo phát hành trước 1–3 ngày từ ~03/2024 → backtest/huấn luyện bằng thời tiết dự báo thật. Không có precipitable water → mang giá trị đo cuối tại origin.
### Files đổi
- DB: `tms-deploy/db/migrations/0003_forecast_lineage.sql` (status/lineage/idempotency cho forecast_runs, index vintage, training_jobs, lineage model/dataset, 1 champion/loại, đăng ký baseline, sửa view mask cos_zenith>0 + 1 run/valid_ts). Makefile `migrate` chạy 0003; thêm `reseed`, `weather-backfill`, `test` mới.
- Inference: `features.py` (tz, cos_zenith, khung giờ), `forecast_core.py`, `adapters/db.py` (point-in-time frame, oracle frame tách riêng, upsert vintage bằng COPY, registry/promote/jobs), `adapters/champion.py` (champion từ DB, fallback file), `weather.py` (mới), `training.py` (mới: retrain tích lũy, holdout thời gian, so champion cùng holdout, CI bootstrap, auto-promote tuỳ chọn), `main.py` (endpoints /predict, /weather/*, /training/jobs, /models/{v}/promote), `test_forecast_core.py` (+4 test point-in-time).
- Forecast (Go): `internal/pg/store.go` (BeginRun/FinishRun/FailRun, idempotency, CopyFrom), `internal/http/handler.go` (Issue lifecycle, backfill, runs), `internal/http/schedule.go` (lịch TMS_SCHEDULE), `inference/client.go`, `cmd/main.go`, test.
- Reporting (Go): status theo ngày VN, forecast theo mục tiêu (D1/D2 = bản phát hành cuối trước 00:00), accuracy (ngưỡng theo loại, mask cos_zenith>0, theo ngày/tầm dự báo), export CSV thật; test `Grade`.
- Ingestion (Go): xlsx thật (excelize), mọi cột đo, validate lưới 30', API JSON push, upsert transaction + dataset_version; bỏ `quality` stub; test `Validate`.
- Gateway: route `/api/v1/{weather,training,models}/*` → inference.
- Web: `lib/queries.ts`, `lib/api.ts`, `hooks/useTable.ts`, `app/du-bao`, `app/bao-cao`, `app/mo-hinh`, `app/nhap-lieu`.
- Deploy: compose/stack thêm volume `modelregistry:/registry`, env site/threshold/schedule; `.env.example`.
### Verify (DB TimescaleDB tạm cổng 55432, đã xoá sau khi test)
- Migration 0001→0003 apply + re-apply idempotent ✓ (cũng đã apply 0003 lên DB live — tương thích service cũ).
- Weather backfill 2024-03→2026-01: 97 056 mốc, 0 lỗ hổng mỗi vintage ✓.
- Dự báo D2 từ 30/12/2025 12:00 khi chưa có thực tế 31/12 → lưu 96 bước; nạp thực tế 31/12 qua API → run cũ được chấm thêm, md5 dự báo KHÔNG đổi ✓. Retry cùng Idempotency-Key → 1 run ✓. Thiếu vintage → 400 rõ ràng, run `failed` lưu lại ✓.
- Backfill D1 59 ngày ~15s; D1 phát hành 19:00 phủ 27/27 bước ban ngày ngày mục tiêu ✓.
- Huấn luyện thời tiết dự báo (holdout 60 ngày cuối): D 11.37% vs champion oracle 12.61% (đạt 11.5) — 17s; D1 11.53% vs 11.98%; D2 12.27% vs 12.21% (không thăng cấp, đúng). Auto-promote → serve model mới → rollback, audit_log 2 dòng ✓.
- `go build/vet/test` ingestion/forecast/reporting/gateway/go-kernel ✓; pytest 7 passed; weather/training self-check ✓; `npm run build` ✓; `_run_predict` oracle không DB ✓.
### Còn lại (cần người dùng)
- DB live vẫn chứa seed lệch 7h — auto mode chặn xoá hàng loạt: chạy `cd platform/tms-deploy && make reseed && make update && make weather-backfill`.
- Chưa deploy image mới lên Swarm (làm sau reseed để tránh dữ liệu lệch giờ).

## Phiên 2026-10-30 — DatePicker dd/MM/yyyy + căn hàng FilterBar

- **Mục tiêu**: bỏ `<input type="date|datetime-local">` (hiển thị theo locale trình duyệt, sai chuẩn VN) → picker dd/MM/yyyy; sửa lệch hàng bộ lọc ở Báo cáo (Độ chính xác, So sánh mô hình).
- **Skills**: `vercel-react-best-practices`, `frontend-design`.
- **Files**:
  - `tms-web/components/DatePicker.tsx` (mới): ô nhập gõ được dd/mm/yyyy [hh:mm] + lịch popover (tuần bắt đầu T2, nút Hôm nay, chọn giờ theo bước 30'). Giá trị vẫn là ISO → query param không đổi.
  - `tms-web/components/DataTable.tsx`: `DateRangePicker` dùng 2 `Field` (nhãn phía trên như các control khác); `FilterBar` `items-end`.
  - `tms-web/app/bao-cao/page.tsx`, `app/du-bao/page.tsx`: thay toàn bộ input date/datetime-local bằng `DatePicker`.
  - `tms-web/app/du-lieu/page.tsx`: căn dòng chú thích giờ VN theo hàng control.
- **Verify**: `npm run build` OK; assert parseVN (ngày hợp lệ/không hợp lệ, giờ) OK.

---
## Phiên 2026-10-30 (2) — Dự báo realtime, lịch tự động trong DB, mô hình chạy song song, huấn luyện lại có điều kiện
### Mục tiêu
- Xem dự báo realtime trên web (chưa kiểm chứng), so sánh mô hình X với champion theo thời gian, lịch tự động (thời tiết → dự báo → huấn luyện lại), người dùng nhập thực tế cho dự báo, versioning dữ liệu/model, báo cáo so sánh mô hình.
- Nghiên cứu `SolarPower/` (yêu cầu NSMO: D+1/D+2 trước 08:00 và 15:00, intraday cuộn) và `solarpower/` (ExtraTrees, cửa sổ phẳng 48 bước, chưa có quantile/lịch/retrain).
### Skills đã nạp
- `supabase-postgres-best-practices`, `vercel-react-best-practices`, `frontend-design` (đã nạp trong phiên, áp dụng tiếp).
### Thay đổi
- DB `0004_schedules_shadow.sql`: `forecast_schedules` (weather/forecast/retrain, every_minutes hoặc at_times giờ VN, model_version NULL=champion, params, last_status/message) + 7 lịch mặc định; `forecast_runs.shadow`; `model_versions.lookback_steps` (0 = chỉ thời tiết); view `forecast_actuals` bỏ shadow. Makefile `migrate` chạy 0004.
- Inference: họ model **chỉ thời tiết** (lookback 0, `NWP_COLS`, `load_weather_frame` không đọc số liệu đo → dự báo được ngay cả khi SCADA chưa có); origin `"now"` dùng bản tin phát hành tới thời điểm phát hành thật; dải **P10–P90** từ độ phân tán các cây ExtraTrees; training tổng quát theo lookback, so champion **khác họ trên cùng mốc holdout**; `NoNewData` → 409 khi chưa đủ `min_new_days`; `load_measurements` gộp theo cột (giá trị mới nhất không null) để thực tế nhập tay chỉ có P không xoá thời tiết; job bị gián đoạn khi restart được đánh `failed`. Test mới cho model chỉ thời tiết (8 passed).
- Forecast (Go): bộ lập lịch đọc `forecast_schedules` mỗi phút (`TMS_SCHEDULER`, `TMS_MAX_DATA_AGE`); model cần lịch sử bị `skipped` (có lý do) khi số liệu đo cũ; shadow run khi chỉ định model; lưu p10/p90; `GET /forecasts/live`, CRUD `/api/v1/schedules` + `/run`; backfill nhận `model_version`. Test `due()`.
- Ingestion: tự tính `cos_zenith` (port Go của features.cos_zenith, test khớp Solcast) cho dòng thiếu → thực tế nhập tay vẫn vào mask ban ngày; API model-versions trả `lookback_steps`.
- Reporting: `Points` mặc định chỉ bản chính thức; `model_version` lọc; `GET /reports/models` so sánh mọi model + MAPE trên mốc chung.
- Gateway: route `/api/v1/schedules*`.
- Web: trang mới **Trực tiếp** (`/truc-tiep`): bản mới nhất mỗi model, dải P10–P90, vạch "Bây giờ", thực tế chồng lên, MAPE đến nay, nhập thực tế (source `manual`), dải lịch tự động + chạy ngay. Dự báo: chọn model (thử nghiệm), dải P10–P90. Mô hình: chọn họ model, quản lý lịch (tần suất, bật/tắt, chạy, thêm lịch song song), nút "Chạy song song". Báo cáo: tab **So sánh mô hình**.
- Deploy: compose/stack thay `TMS_SCHEDULE`/`TMS_WEATHER_REFRESH` bằng `TMS_SCHEDULER`/`TMS_MAX_DATA_AGE`.
### Verify
- DB tạm 55432: migration 0001→0004 + chạy lại 0004 idempotent ✓; train D1 chỉ-thời-tiết 11.97% vs champion 11.96% cùng mốc (không thăng cấp), D chỉ-thời-tiết 13.57% vs 12.60% (lịch sử quan trọng cho intraday) ✓; lịch retrain D1 tự thăng cấp 11.49% vs 11.96%, lần sau `skipped` (chưa đủ 7 ngày mới) ✓; lịch shadow phát hành realtime 30/10/2026 03:30 bằng bản tin live ✓; backfill tháng 12 champion + shadow → báo cáo so sánh 11.41% vs 11.86% trên 667 mốc chung ✓; nhập tay P=10 lúc 15/12/2025 12:00 → cos_zenith 0.8090 (khớp Solcast), báo cáo chấm theo giá trị nhập, training giữ GHI của dòng gốc ✓; vòng lặp scheduler thật chạy đủ 7 lịch ✓.
- `gofmt`/`go build`/`go vet`/`go test` go-kernel, ingestion, forecast, reporting, gateway ✓; pytest 8 passed; training/weather self-check ✓; `_run_predict` import ✓; `npm run build` ✓ (có `/truc-tiep`).
- Live: người dùng đã tự chạy `make reseed && make update && make weather-backfill` (giờ quan sát 06–19 VN, đỉnh 11–12h ✓). Áp 0004 live (cộng thêm, không xoá). `make update` + `docker stack deploy` (cần để có volume `/registry` — `make update` chỉ đổi image, không áp spec mới; Postgres không bị khởi động lại). Live: D (11.36 vs 12.60) và D1 (11.49 vs 11.96) tự thăng cấp, D2 giữ baseline; model chỉ thời tiết D1/D2 chạy song song mỗi giờ → `/truc-tiep` có dự báo thật cho hôm nay.
### Còn lại
- Số liệu đo live dừng ở 30/12/2025 → model cần lịch sử bị bỏ qua cho tới khi có SCADA/API hoặc nhập tay; dự báo realtime hiện do model chỉ thời tiết (bản thử nghiệm). Muốn chúng thành chính thức: thăng cấp ở trang Mô hình.
- Chưa làm: bước 15 phút / W+1 (NSMO), cờ cắt giảm công suất (remote mode) khi huấn luyện/đánh giá, hiệu chỉnh dải P10–P90 (conformal), đẩy tự động lên SMOV.

---
## Phiên 2026-10-30 (3) — Sửa API "Ngoại tuyến" khi truy cập qua localhost
### Nguyên nhân
- `localhost` phân giải ra `::1` (IPv6); routing mesh (ingress) của Swarm không phục vụ IPv6 → kết nối treo, FE báo "Ngoại tuyến". `127.0.0.1` vẫn chạy.
### Sửa
- `tms-deploy/docker-stack.yml`: 6 cổng ứng dụng (3000, 8080–8083, 8100) chuyển sang `mode: host` (đã thử trước bằng service tạm: `::1` → 200). Postgres/NATS/Redis giữ nguyên, không bị khởi động lại. `docker stack deploy -c docker-stack.yml tms`.
### Verify
- `http://localhost:8080/api/v1/measurements?...` → 200 qua `::1`; `/health` 8080–8083, 8100 → 200 cả localhost lẫn 127.0.0.1; web `/`, `/truc-tiep`, `/du-lieu` → 200; CORS preflight 204.

---
## Phiên 2026-10-30 (4) — Truy cập từ máy khác (VS Code Remote-SSH)
### Nguyên nhân
- Người dùng mở web từ máy 192.168.253.1, services chạy trên VM 192.168.253.129. FE gọi API cứng `http://localhost:8080` (NEXT_PUBLIC lúc build) → trình duyệt gọi localhost của máy người dùng, chỉ chạy khi VS Code forward cổng 8080. Services vẫn expose đúng (`0.0.0.0`/`[::]`, ufw tắt; gateway log toàn 200).
### Sửa
- `tms-web/lib/api.ts`: `apiBase()` — URL env khác localhost thì dùng; nếu không, trình duyệt dùng `<protocol>//<hostname đang mở trang>:8080`. Trang nhập liệu/báo cáo dùng `apiBase()`.
### Verify
- `npm run build` ✓; `make update SVC=web` ✓; bundle phục vụ có logic mới; `http://192.168.253.129:3000` và `:8080` → 200; CORS từ origin `http://192.168.253.129:3000` → 200 + Allow-Origin đúng.

---
## Phiên 2026-11-29 — Phạm vi 2024–2025 + dịch vụ mô phỏng (replay) cho demo
### Mục tiêu
- Giới hạn dự án ở dataset 2024–2025; thêm dịch vụ phụ phát lại dữ liệu vào web để demo pipeline MLOps dự báo điện mặt trời.
### Skills đã nạp
- `ponytail`, `vercel-react-best-practices`, `frontend-design`, `redis-core`, `supabase-postgres-best-practices`, `dataviz`.
### Quyết định
- `tms-simulator` (Go, stdlib, không phụ thuộc mới): đọc `solarpower/data/data_2024.csv` + `data_2025.csv` (mount read-only, 19 683 mốc 30 phút, giờ +07:00), giữ con trỏ replay trong bộ nhớ. KHÔNG ghi Postgres → không làm bẩn measurements/báo cáo/huấn luyện.
- API: `GET/POST /api/v1/simulator` (action start|pause|reset|seek, speed 1–120 mốc/giây), `GET /api/v1/simulator/stream` (SSE). Gateway proxy `/api/v1/simulator*` (`TMS_SIMULATOR_URL`).
- Web: panel "Mô phỏng dữ liệu 2024–2025" ở `/truc-tiep` (chạy/tạm dừng/về đầu/tốc độ/thanh seek), nhãn rõ "không phải SCADA thời gian thực".
### Files đổi
- Mới: `tms-simulator/{go.mod,main.go,Dockerfile}`.
- Sửa: `tms-gateway/cmd/main.go`, `tms-deploy/docker-compose.yml`, `tms-deploy/docker-stack.yml`, `tms-web/lib/queries.ts` (`useSimulator`), `tms-web/app/truc-tiep/page.tsx`.
### Verify
- `go build`+`go vet` go-kernel, ingestion, forecast, gateway, reporting, simulator ✓; `docker compose config` + `docker stack config` ✓; inference `_run_predict` oracle 8 hàng ✓; `tsc --noEmit` ✓; `npm run build` ✓ (8 route).
- Smoke simulator trên CSV thật: total 19683, seek 12000 → 2025-03-21T11:30+07:00, start → tiến cursor, SSE phát state, seek ngoài phạm vi → 400 ✓.
- `npm run lint`: 2 error có sẵn ở `components/Shell.tsx` (setState trong effect, dòng 27 và 134) + 4 warning cũ; không do phiên này.
### Còn lại
- Chưa deploy lên Swarm: `make update` chỉ đổi image, simulator là service mới → cần `make images && docker stack deploy -c docker-stack.yml tms`.
- Simulator mới chỉ phát lại hiển thị; chưa đẩy từng mốc vào `/ingest/api` để kích hoạt chuỗi dự báo → đối chiếu → huấn luyện lại theo thời gian replay. Cần chốt thiết kế (xem câu hỏi cho user).
- Open-Meteo `live` fetch và backfill tới 2026-01 vượt phạm vi 2024–2025; chưa cắt.

### Cập nhật cùng phiên 2026-11-29 — replay đẩy vào pipeline (user chọn: đẩy vào DB + thời tiết Solcast trong CSV)
- `tms-simulator`: công tắc `pipeline_on/off`. Mỗi khi replay qua hết 1 ngày: `POST ingestion /ingest/api` (source `replay`) → `POST inference /replay/vintage` (bản tin Solcast origin+1..+48 lấy từ CSV, `issued_at` = mốc cuối ngày, provider `solcast_replay`) → `POST forecast /forecasts` D1 (`forecast:solcast_replay`, idempotency `replay:D1:<ts>`) → mỗi 7 ngày `POST /training/jobs` D1 (`auto_promote`, `min_new_days=7`; 409 = chưa đủ dữ liệu, bỏ qua). Lỗi hiển thị ở UI, không dừng replay.
- Inference: `POST /replay/vintage` (`main.py`). Seed: `seed_csv.py --until`, Makefile `make reseed-demo REPLAY_FROM=2025-06-01` (XÓA forecast_runs + measurements seed_csv/replay).
- Web: checkbox "Đẩy vào pipeline" + dòng trạng thái ở `/truc-tiep`.
- Verify: mock server nhận đúng thứ tự ingest→vintage→forecast cho 16 ngày; bản tin dựng từ CSV 48 bước, 0 NaN; go build/vet, compose/stack config, tsc ✓.
- CHƯA verify: chạy với Postgres + inference thật, retrain tự động. Cần tắt lịch `weather` (Open-Meteo) và lịch forecast trên trang Mô hình khi demo replay.

### Cập nhật cùng phiên 2026-11-29 — trang Pipeline MLOps
- Web: `app/pipeline/page.tsx` (+ mục nav "Pipeline MLOps"): 6 chặng dữ liệu → huấn luyện → đánh giá → registry → phục vụ → giám sát, thẻ trạng thái simulator/champion/lượt huấn luyện, biểu đồ MAPE kiểm tra theo phiên bản so với ngưỡng QĐ67, dòng thời gian phiên bản (parent, dữ liệu), nhật ký huấn luyện. Chỉ dùng API sẵn có.
- Verify: `tsc --noEmit` ✓, `npm run build` ✓ (route `/pipeline`). Skill nạp: `vercel-react-best-practices`.
- Chưa deploy/chạy với Postgres thật.

## Cập nhật cùng phiên 2026-11-29 — kiểm tra toàn bộ web sau reseed
- Nguyên nhân "dự báo thất bại": sau reseed dữ liệu đo kết thúc 2025-05-31, nhưng các trang mặc định ngày 2025-12 / hôm nay → `POST /forecasts` trả 400 "Origin chưa có công suất thực đo", báo cáo/dữ liệu trống.
- Sửa: `useDataEnd()` (queries.ts) lấy ngày cuối dữ liệu từ `/measurements/bounds`; Dữ liệu, Dự báo (origin, thời tiết, phát hành lại), Báo cáo (khoảng ngày, ngày mục tiêu) mặc định theo ngày đó.
- Verify: `tsc` + `npm run build` ✓; redeploy web; 8 route trả 200; POST D/D1/D2 (oracle, openmeteo) tại origin trong dữ liệu → 200. Chưa chụp trình duyệt (chromium snap headless treo).
- Còn lại: lịch auto forecast D/D1/D2 (id 2,3,4) skip vì dữ liệu cũ — tắt khi demo replay.

---
## Phiên 2026-11-30 — Báo cáo "Dự báo theo mục tiêu" trống sau khi phát hành 01/05/2025
### Mục tiêu
- Điều tra: phát hành dự báo gốc 01/05/2025 thành công nhưng tab "Dự báo theo mục tiêu" trống (D) hoặc "Chưa có bản dự báo nào phủ ngày này" (D1/D2).
### Skills đã nạp
- `ponytail`, `vercel-react-best-practices`, `supabase-postgres-best-practices`, `redis-core`, `frontend-design`, `run`, `dataviz`.
### Nguyên nhân (đối chiếu dữ liệu live qua `/api/v1/forecasts/runs` và `/api/v1/reports/forecast`)
- Không phải lỗi dữ liệu/BE: báo cáo chọn theo **ngày mục tiêu**, không theo ngày gốc. D1/D2 phát hành 01/05 phủ **02/05** (D1: 27/27 bước ban ngày; D2: 54/54) — truy vấn ngày 01/05 đúng là rỗng (D1/D2 cần bản phát hành trước 00:00 ngày mục tiêu).
- D phát hành gốc 01/05 19:00 chỉ có 8 bước 19:30–23:00 (ngoài khung 06–19h) → toàn 0 MW → UI hiện nhưng không có dữ liệu.
- Tab cũ cố định `weather_source=forecast:openmeteo`, không lọc được oracle/model thử nghiệm; không có liên kết từ trang Dự báo sang báo cáo.
### Files đổi
- `tms-web/app/bao-cao/page.tsx`: tab mở theo `?tab=target&type&date&weather_source&model_version`; thêm bộ chọn nguồn thời tiết + mô hình; cảnh báo khi bản D chỉ phủ ngoài giờ phát điện; gợi ý "phát hành 01/05 → xem 02/05" cho D1/D2; bọc `Suspense` cho `useSearchParams`.
- `tms-web/app/du-bao/page.tsx`: nút "Xem trong báo cáo" tự tính ngày mục tiêu (D = ngày bước đầu tiên, D1/D2 = ngày gốc + 1).
### Verify
- `go build ./...` go-kernel/ingestion/forecast/reporting/gateway/simulator ✓; `go test` reporting ✓; `_run_predict` import ✓; `tsc --noEmit` ✓; `npm run build` ✓; eslint 2 trang ✓.
- Chưa deploy web lên Swarm; chưa kiểm tra trên trình duyệt.

### Cập nhật cùng phiên 2026-11-30 — làm rõ UX báo cáo theo mục tiêu + deploy web
- Skills nạp thêm: `web-design-guidelines` (không fetch được guideline, chỉ áp dụng theo kinh nghiệm), `vercel-react-best-practices`, `frontend-design`.
- `bao-cao/page.tsx` tab "Dự báo theo mục tiêu": nhãn "Loại dự báo" / "Ngày được dự báo"; câu giải thích cố định (chọn ngày được dự báo, không phải ngày phát hành, kèm ví dụ 01/05 → 02/05); khi rỗng hiện tiêu đề theo loại+ngày và nút các ngày đã có bản phát hành chính thức (bấm là xem luôn).
- `du-bao/page.tsx`: banner tự cập nhật theo loại+thời điểm gốc ("phát hành lúc … sẽ dự báo cho ngày …"); cảnh báo bản D gốc ngoài 06:00–15:00 sẽ ra toàn 0 MW; toast chỉ chỗ xem ở Báo cáo.
- Verify: `tsc` ✓, eslint 2 trang ✓, `npm run build` ✓, `make update SVC=web` → tms_web 1/1 converged; `/bao-cao?...` và `/du-bao` → 200. Chưa kiểm tra bằng trình duyệt.

### Cập nhật cùng phiên 2026-11-30 — trang Trực tiếp: sửa replay + giao diện dễ hiểu
- Nguyên nhân lỗi 422 "thiếu p_thuc_phat_mw": `tms-simulator` `load()` không điền `Sample.Row` nên không gửi cột đo nào sang `/ingest/api`. Sửa: đọc mọi cột trong `ingestCols`.
- Lỗi phát sinh khi chạy thật: (1) `dataset_versions_pkey` trùng khi replay nhanh vì tên phiên bản chỉ chính xác đến giây → thêm hậu tố 6 ký tự của job id (`tms-ingestion/internal/http/handler.go`); (2) image inference đang chạy chưa có `/replay/vintage` (404) → `make update SVC=inference`; (3) 409 huấn luyện (chưa đủ 7 ngày mới) bị tính là lỗi → hiện như bước bỏ qua.
- Simulator: nhật ký sự kiện theo ngày/bước (nạp số liệu → thời tiết → D1 → huấn luyện), lỗi upstream rút gọn thành 1 dòng đọc được (không còn dump map), `reset` xoá nhật ký.
- `tms-web/app/truc-tiep/page.tsx`: panel đổi tên "Chạy thử bằng dữ liệu 2024–2025", thời điểm lớn, mốc đầu/cuối + % tiến độ, tốc độ chữ (chậm/vừa/nhanh/rất nhanh), ô giải thích 4 bước pipeline, trạng thái + danh sách bước + cảnh báo lỗi, biểu đồ D1 replay (dự báo, thực tế điền dần, MAPE đến nay). Tiêu đề tách hai phần: chạy thử (dữ liệu cũ) và dự báo giờ thật hôm nay.
- Verify: replay 76 ngày (2024-11-29 → 2025-02-13) tốc độ 30: 76 bản D1 `forecast:solcast_replay` đã lưu, bước còn lại đều ✓. `go build/vet/test` ingestion, simulator ✓; `tsc`, eslint, `npm run build` ✓; deploy simulator/ingestion/inference/web converged; `/truc-tiep` 200. Chưa xem bằng trình duyệt.

### Cập nhật cùng phiên 2026-11-30 — Trực tiếp: tab nhớ lựa chọn, replay phát hành D/D1/D2, giải thích D/D2 thiếu
- Tab D/D1/D2 ở `/truc-tiep` lưu localStorage (`truc-tiep:type`, `useSyncExternalStore`), biểu đồ replay theo tab đang chọn (trước đây cố định D1).
- `tms-simulator`: mỗi ngày replay phát hành D (từ mốc 12:00, 8 bước), D1 và D2 (từ cuối ngày, bản tin 96 bước) với nguồn `forecast:solcast_replay`; sự kiện `forecast_D` / `forecast_D2`.
- Nguyên nhân D/D2 trống ngày 30/11/2026: dữ liệu đo dừng ở 31/05/2025 (13134 giờ trước) → lịch D (id 2), D1 (3), D2 (4) dùng champion cần lịch sử đo bị `skipped`. Chỉ lịch D1 (id 8) và D2 (id 9) dùng model chỉ-thời-tiết chạy được. D2 có bản chạy (origin 30/11 00:00) nhưng toàn 0 MW đầu chuỗi nên khó thấy; D chưa có model chỉ-thời-tiết nên không có bản nào. Đã huấn luyện `mv-D-nwp-20261129-175954` (D, lookback 0, chưa thăng cấp); tạo lịch cho nó bị classifier chặn (POST /schedules) — cần người dùng tạo ở trang Mô hình.

### Cập nhật cùng phiên 2026-11-30 — biểu đồ chạy thử cuộn liên tục (rolling window)
- Vấn đề cũ: biểu đồ replay lấy "run mới nhất" qua 2 query phụ thuộc `days_pushed` → mỗi ngày mới là tải lại toàn bộ, biểu đồ nhảy/trống, đường thực tế chỉ có khi đã nạp ngày đó.
- Mới: cửa sổ cuộn quanh đồng hồ phát lại (24 giờ trước + 24 giờ sau, 96 mốc). Đường thực tế nối dài theo SSE của simulator (`recent`: 96 mốc gần nhất, không refetch); đường dự báo ghép từ nhiều lần phát hành "tại thời điểm đó" (`GET /api/v1/forecasts?...&issued_before=` — thêm ở `tms-forecast`, tham số mới, tương thích cũ); chỉ refetch khi nạp xong ngày mới, giữ dữ liệu cũ trên màn hình trong lúc tải (`keepPreviousData`); `useDeferredValue` để render theo nhịp trình duyệt ở tốc độ cao; vạch "Bây giờ" cố định giữa biểu đồ, dữ liệu trượt qua.
- Files: `tms-simulator/main.go` (state.recent), `tms-forecast/internal/{pg/store.go,http/handler.go}`, `tms-web/lib/queries.ts` (`useForecastWindow`), `tms-web/app/truc-tiep/page.tsx`.
- Verify: `go build/vet` simulator + forecast ✓; `tsc`, eslint, `npm run build` ✓; deploy forecast/simulator/web converged; endpoint `issued_before` trả 87 mốc ghép đúng; SSE `recent` = 96; replay 16 ngày/45 giây (~3 giây/ngày, replay chờ pipeline có chủ ý). Chưa xem bằng trình duyệt.

### Cập nhật cùng phiên 2026-11-30 — biểu đồ chạy thử không có đường dự báo
- Nguyên nhân: đồng hồ replay chạy trước pipeline (hàng đợi 4 ngày) và `days_pushed` tăng ngay sau khi nạp số đo, trước khi D/D1/D2 được phát hành → biểu đồ refetch đúng lúc chưa có dự báo và không refetch lại → chỉ thấy đường thực tế.
- Sửa `tms-simulator/main.go`: đồng hồ chờ pipeline xong từng ngày (`pipeJob.done`) rồi mới đi tiếp; `days_pushed` chỉ tăng sau khi phát hành xong D2; `http.Client` timeout 90 giây để upstream treo không đóng băng replay.
- Verify: soak 80 giây ở tốc độ 120: 99 ngày, 0 lỗi, con trỏ tiến liên tục; tại 2024-04-09 19:00 endpoint cửa sổ trả D1 48 bước và D2 48 bước nằm phía trước đồng hồ; D chỉ phủ 4 giờ sau 12:00 nên phía trước vạch "Bây giờ" trống (đúng thiết kế). `go build` 6 module ✓, `_run_predict` import ✓, `npm run build` ✓. Một lần replay dừng bất thường ở mốc 297 trước khi thêm timeout — chưa rõ nguyên nhân, chưa tái hiện.

### Cập nhật cùng phiên 2026-11-30 — Trực tiếp: giảm số lượng API
- Log gateway 30 phút: 221 `GET /forecasts?...issued_before` (cửa sổ biểu đồ, refetch mỗi ngày replay), 83 `GET /simulator` (poll 10 giây dù đã có SSE), 28 `/forecasts/live`, 28 `/measurements/bounds`.
- Sửa: `useSimulator` bỏ `refetchInterval` (1 GET đầu + SSE đẩy); `useThrottled` (queries.ts) giới hạn refetch cửa sổ dự báo ≤ 1 lần/8 giây (`truc-tiep/page.tsx`).
- Skills nạp: `vercel-react-best-practices`. Verify: `tsc`, eslint ✓. Chưa deploy/đo lại.
- Deploy: `npm run build` ✓, `make update SVC=web` (chạy trong `tms-deploy/`) → tms_web converged, `/truc-tiep` 200. Chưa đo lại log gateway sau deploy, chưa xem bằng trình duyệt.

### Cập nhật cùng phiên 2026-11-30 — Trực tiếp: dự báo và thực tế đi theo cặp qua một luồng SSE
- Nguyên nhân hiển thị lệch: biểu đồ ghép 2 nguồn khác nhịp — thực tế đến từ SSE theo từng mốc, dự báo đến từ HTTP refetch theo ngày. Throttle 8 giây (bản trước) chỉ giảm số request, không sửa được độ lệch này.
- Sửa: `tms-simulator` giữ bản dự báo vừa phát hành trong bộ nhớ (`s.fc`, lấy từ response của `POST /forecasts`) và gửi `forecast` cùng message SSE với `recent` (24 giờ tính đến con trỏ, không vẽ phần phía trước). Web `ReplayChart` nhận cả hai từ cùng một snapshot, không còn `useForecastWindow` / `useThrottled` / refetch.
- Hệ quả: request chạy thử còn 1 GET `/simulator` + SSE; bỏ ~220 GET `/forecasts?...issued_before` mỗi 30 phút.
- Skills nạp: `vercel-react-best-practices`, `frontend-design`, `dataviz`, `ponytail`. Verify: `go build/vet` simulator ✓, `tsc`, eslint, `npm run build` ✓; deploy simulator + web converged; replay tốc độ 120 trong 45 giây: 70 ngày, 0 lỗi, SSE có D, D1, D2. Chưa xem bằng trình duyệt.
- Giới hạn: dự báo chỉ có sau khi hết ngày (phát hành lúc 12:00/19:00 thì ngày đó đã được nạp xong), nên ngày đầu tiên không có đường dự báo; `s.fc` mất khi simulator khởi động lại.

## Phiên 2026-11-30 — Cuộn ngang và hiển thị đủ ngày giờ trên biểu đồ
- Mục tiêu: xem các mốc cũ trong chuỗi dài mà vẫn thấy trục và chú giải; bỏ cắt chuỗi ngày giờ trước khi truyền vào biểu đồ và tooltip. Thanh kéo xuất hiện khi có hơn 36 mốc, mặc định mở ở phần cuối chuỗi; chỉ duyệt dữ liệu đã tải.
- Skills: `vercel-react-best-practices`, `vercel-composition-patterns`, `frontend-design`, `dataviz`, `ponytail:ponytail`.
- Files: `tms-web/components/Chart.tsx`, `tms-web/components/Chart.test.cjs`, `tms-web/app/{truc-tiep,du-bao,du-lieu,bao-cao,pipeline}/page.tsx`, `platform/context.md`.
- Verify: `go build ./...` ở 6 module ✓, `npm run build` ✓, `../../.venv/bin/python -c 'from main import _run_predict'` trong `tms-inference` ✓, `node --test components/Chart.test.cjs` 2/2 ✓, ESLint các TSX đã sửa: 0 lỗi, 3 cảnh báo sẵn có ở `du-lieu/page.tsx`. Chưa kiểm tra bằng trình duyệt, chưa deploy.

## Phiên 2026-11-30 — Trang Dữ liệu nhớ khoảng ngày và trạng thái bảng
- Mục tiêu: quay lại `/du-lieu` hoặc mở lại web vẫn thấy khoảng ngày và báo cáo lần xem gần nhất. Trang tự tải dữ liệu theo khoảng đã lưu, không cần bấm "Tải dữ liệu" lại; lần đầu dùng khoảng 2 ngày cuối của dữ liệu.
- Lưu trong localStorage: `du-lieu:picked` (ngày đang chọn), `du-lieu:applied` (khoảng đã tải), `du-lieu:table:v1` (tìm kiếm, sắp xếp, trang, cỡ trang). Dữ liệu lưu được kiểm tra khi đọc: sai định dạng thì bỏ qua và dùng mặc định. Nút Đặt lại xóa cả ba. Không lưu bản dữ liệu, chỉ lưu tham số; dữ liệu tải lại từ API.
- Ghi chú kỹ thuật: `usePersisted` dùng `useSyncExternalStore`, đọc được storage sau hydrate (giá trị thứ ba `ready`), có bộ nhớ tạm khi storage bị chặn, đồng bộ giữa các tab qua sự kiện `storage`. Số trang hiện tại bị chặn theo tổng trang để không vượt quá khi dữ liệu thay đổi. Reducer bảng xuất ra `tableReducer`; `useTableState` giữ nguyên cho các trang khác.
- Skills: `vercel-react-best-practices`, `ponytail:ponytail`.
- Files: `tms-web/hooks/usePersisted.ts` (mới), `tms-web/hooks/useTable.ts`, `tms-web/hooks/useTable.test.cjs` (mới), `tms-web/app/du-lieu/page.tsx`, `platform/context.md`.
- Verify: `npx tsc --noEmit` ✓, `npm run build` ✓, `node --test components/Chart.test.cjs` 2/2 ✓, `node --test hooks/useTable.test.cjs` 1/1 ✓, ESLint `app/du-lieu/page.tsx` + `hooks` ✓, `go build ./...` ở 6 module ✓, `../../.venv/bin/python -c 'from main import _run_predict'` trong `tms-inference` ✓. Chưa kiểm tra bằng trình duyệt, chưa deploy. Các trang `du-bao`, `bao-cao`, `mo-hinh` chưa lưu trạng thái.

## Phiên 2026-11-30 (2) — Lưu trạng thái các trang còn lại
- Mục tiêu: mọi trang giữ lại bộ lọc, bảng và kết quả đã xem khi chuyển trang hoặc mở lại web. Không tự chạy lại thao tác ghi: dự báo, huấn luyện, tải tệp, lưu thực tế.
- Phạm vi lưu (localStorage, khóa có hậu tố `:v1`): `du-bao` (loại, mô hình, nguồn thời tiết, mốc, run đang xem, bảng lịch sử/kết quả theo loại, form thời tiết và backfill); `bao-cao` (tab, khoảng ngày và bộ lọc từng tab, báo cáo đã lập, bảng); `mo-hinh` (form huấn luyện, form lịch song song, tần suất từng lịch, tìm kiếm và bảng); `pipeline` (loại); `truc-tiep` (loại, run chọn nhập thực tế, bản nháp giá trị thực tế theo run); `nhap-lieu` (kết quả job gần nhất, không lưu tệp).
- Ghi chú: link có `?tab=target&...` ở Báo cáo vẫn được ưu tiên hơn dữ liệu đã lưu. `useTableState` giờ bắt buộc có khóa lưu; `tablePage` chặn số trang vượt tổng. `useSavedState` kiểm tra kiểu dữ liệu đọc ra, sai thì dùng mặc định.
- Skills: `vercel-react-best-practices`, `ponytail:ponytail`.
- Files: `tms-web/hooks/{usePersisted,useTable}.ts`, `tms-web/hooks/useTable.test.cjs`, `tms-web/app/{bao-cao,du-bao,mo-hinh,nhap-lieu,pipeline,truc-tiep}/page.tsx`, `platform/context.md`.
- Verify: `npx tsc --noEmit` ✓, ESLint các file đã sửa ✓, `node --test hooks/useTable.test.cjs components/Chart.test.cjs` 4/4 ✓, `npm run build` ✓, `go build ./...` 6 module ✓, `_run_predict` import ✓. Chưa kiểm tra bằng trình duyệt, chưa deploy.

## Phiên 2026-11-30 (3) — Deploy lại web (chưa hoàn tất)
- Mục tiêu: build lại và cập nhật service `tms_web` trên Swarm để có thay đổi web của hai phiên trước (cuộn biểu đồ, lưu trạng thái trang).
- Skills: `find-skills`, `vercel-react-best-practices`, `run`.
- Files đổi: chỉ `platform/context.md`.
- Verify: `npm run build` ✓ (9 route), `go build ./...` 6 module ✓, `_run_predict` import ✓.
- `make update SVC=web` bị auto mode chặn (Production Deploy) → `tms_web` vẫn chạy image cũ. Cần user chạy lệnh hoặc cấp quyền.

## Phiên 2026-11-30 — Sửa lịch chọn ngày trên trang Dự báo
- Mục tiêu: chọn được cả hai đầu khoảng ngày. Trước khi sửa, lịch «Đến ngày» tràn mép phải ở 420px; lịch cũng có thể mở xuống ngoài vùng nhìn thấy. Lịch giờ dịch vào khung nhìn và mở lên khi bên dưới thiếu chỗ. Hai form Dự báo giữ ngày vừa chọn và dời đầu còn lại nếu khoảng bị đảo.
- Skills: `vercel-react-best-practices`, `frontend-design`, `ponytail:ponytail`, `run`.
- Files: `tms-web/components/DatePicker.tsx`, `tms-web/app/du-bao/page.tsx`, `tms-web/lib/datetime.ts`, `tms-web/lib/datetime.test.cjs`, `platform/context.md`.
- Verify: `npx tsc --noEmit`, ESLint các TS/TSX đã sửa, `npm run build`, `node --test lib/datetime.test.cjs components/Chart.test.cjs hooks/useTable.test.cjs` (5/5), `go build ./...` (6 module), `../../.venv/bin/python -c 'from main import _run_predict'` (từ `tms-inference`) đều đạt.
- Deploy: `make update SVC=web` hoàn tất; Swarm báo `completed`. Chromium trên bản đã deploy chọn được cả hai ô ở 420/800/1024/1280/1920px và kiểm tra đổi ngày làm đảo khoảng theo cả hai hướng. Không chạy backfill hoặc tải bản tin thật.

## Phiên 2026-11-30 (4) — Deploy lại web
- Mục tiêu: deploy bản web mới nhất lên Swarm `tms`.
- Skills: `run`, `vercel-react-best-practices`.
- Files đổi: chỉ `platform/context.md` (không sửa code).
- Verify: `npm run build` ✓ (9 route), `go build ./...` 6 module ✓, `_run_predict` import ✓.
- Deploy: `make update SVC=web` (trong `tms-deploy/`) → `tms_web` converged, `update completed`; container đang chạy trùng image `tms/web:latest` vừa build. Stack 10/10 service 1/1. Lần này task bị `no suitable node (host-mode port already in use)` ~1 phút vì cổng host 3000 còn bị task cũ giữ, rồi tự lên (không cần can thiệp).
- Smoke qua `192.168.253.129`: `/`, `/bao-cao`, `/du-bao`, `/du-lieu`, `/mo-hinh`, `/nhap-lieu`, `/truc-tiep` → 200; `/pipeline` → 307 sang `/mo-hinh` (200); gateway `/health` ok. Chưa xem bằng trình duyệt.

## Phiên 2026-12-01 — Rà soát thiết kế so với yêu cầu đồ án (chỉ đọc, không sửa code)
- Mục tiêu: đối chiếu `description.md`, `DESIGN_PLAN.md`, `IMPLEMENTATION_PLAN.md` và code `platform/` với yêu cầu đồ án; liệt kê phần thiếu/sai.
- Skills: không nạp (không sửa code/DB).
- Files đổi: chỉ `platform/context.md`.
- Phát hiện chính:
  - Bước tách P từ file gốc `BCSX hang ngay ... .xlsx` (1 sheet/ngày) và ghép Solcast chỉ có trong notebook `SolarPower/notebooks/preprocessing`; platform chỉ seed CSV đã ghép, trang Nhập liệu chỉ nhận định dạng đã ghép.
  - Cột `che_do_dieu_khien` (Remote = cắt giảm) bị bỏ: ~135 ngày/năm có cắt giảm, ~4.6% sản lượng, 1 214 mốc 30' năm 2025 → đang huấn luyện và chấm MAPE trên P bị giới hạn.
  - Rò rỉ dữ liệu khi replay: baseline D1/D2 huấn luyện 80% đầu (tới ~08/2025), D trên cả 2024; replay từ 2025-06-01 (simulator mặc định từ 2024-01-01).
  - Thời tiết replay `solcast_replay` lấy từ Solcast lịch sử (thực đo vệ tinh) → vẫn là oracle.
  - Dataset version chỉ là hash (timestamp, P), không có snapshot; không có git → `code_commit=unknown`.
  - Model được thăng cấp không refit trên 60 ngày holdout.
  - Chưa có baseline persistence/ngày trước trong báo cáo; chưa có giám sát kích hoạt retrain theo MAPE; export chỉ CSV; auth chưa gắn route, web không có đăng nhập.
  - Tài liệu thiết kế (NATS, MLflow, DVC, Prefect, MinIO, polyrepo) lệch so với bản thực tế; NATS/Redis chạy nhưng hầu như không dùng.
  - Ngoài phạm vi 2024–2025: Open-Meteo live, phần "dự báo giờ thật hôm nay", lịch mặc định theo giờ thật.
- Verify: không chạy build (không đổi code).
- Cập nhật cùng phiên (user làm rõ phạm vi): website KHÔNG xử lý dữ liệu/xây model; chỉ nhập dữ liệu đã xử lý (Excel/API), quản lý version dữ liệu/model, quản lý pipeline MLOps, dashboard.
  - Ngoài phạm vi website: tách BCSX, ghép Solcast, feature engineering, tạo nhiễu thời tiết.
  - Thiếu trong phạm vi: hợp đồng dữ liệu nhập (thêm cờ cắt giảm), snapshot dataset version, đăng ký model từ nhóm nghiên cứu (chưa có endpoint upload; model chỉ vào qua `training.py` cứng ExtraTrees 60 cây hoặc migration baseline).
  - Thời tiết: Solcast trong dataset là `estimated_actuals` (endpoint historic); Solcast có kho bản tin cũ nhưng không có API công khai. Open-Meteo Previous Runs: giá trị dự báo trước 24h/48h…, đa số model lưu từ 01/2024, global model chạy mỗi 6h, không có precipitable water. Khuyến nghị: luồng chính thức = Open-Meteo, Solcast oracle = shadow/giới hạn trên. Rủi ro: `issued_at = valid_at + 1h − N ngày` trong `weather.py` có thể sớm hơn thực tế vài giờ.

## Phiên 2026-12-01 (2) — Mốc demo 2024/2025, đăng ký model, cổng thăng cấp, hợp đồng dữ liệu
- Mục tiêu (user chọn): Open-Meteo là luồng chính thức, Solcast oracle là luồng đối chứng; làm 4 mục: mốc demo, đăng ký model từ nhóm nghiên cứu, pipeline, hợp đồng dữ liệu + cờ cắt giảm.
- Skills: `supabase-postgres-best-practices`, `vercel-react-best-practices`, `frontend-design`.
- Thay đổi:
  - DB `0005_curtailment.sql`: `measurements.curtailed` (NULL = nguồn không khai báo). Makefile `migrate` chạy 0005.
  - Ingestion: `Contract` (một nguồn cho validator và UI, `GET /api/v1/ingest/contract`), kiểm tra khoảng giá trị mọi cột, cột `che_do_dieu_khien` (0/1, Local/Remote, alias `curtailed`) → `curtailed`.
  - Reporting: `Points` lấy `bool_or(curtailed)` theo mốc; `Grade` bỏ mốc cắt giảm, trả `n_curtailed`.
  - Inference `training.py`: huấn luyện lại = `clone(champion)` khi cùng họ đặc trưng (giữ tham số nhóm nghiên cứu, `n_estimators` chỉ ghi đè khi nhập); holdout bỏ mốc cắt giảm; cổng thăng cấp cần cải thiện > `TMS_PROMOTE_MARGIN` (0.1 điểm %); `POST /models/upload` (body = tệp joblib) → kiểm tra cấu hình/số đặc trưng → job chấm trên các mốc sau `train_to`/`train_year` của model → ứng viên (không tự thăng cấp). `TrainReq.trigger`.
  - Không làm refit-trên-toàn-bộ sau cổng: champion đã refit sẽ được chấm trên chính dữ liệu đã học ở lần so sánh sau (holdout 60 ngày cuối chồng lên dữ liệu của nó) → cổng thiên vị champion.
  - Simulator: bắt đầu/đặt lại từ `TMS_REPLAY_FROM` (2025-01-01); luồng chính thức `forecast:openmeteo`; luồng đối chứng = model oracle mới nhất có `train_to` < mốc replay, chạy shadow với `forecast:solcast_replay`; đọc cờ cắt giảm từ `SolarPower/dataset/power_with_weather` (mount `/flags`); huấn luyện lại khi MAPE 7 ngày chính thức vượt ngưỡng (≥30 điểm, `min_new_days=3`) hoặc mỗi 7 ngày (`min_new_days=7`), bỏ qua nếu đã có job đang chờ/chạy.
  - Seed: ghép cờ cắt giảm từ `power_with_weather`. `make bootstrap-demo` (PHÁ HUỶ forecast_runs + hàng seed/replay): áp 0005 → seed tới 2025-01-01 → `scripts/bootstrap_demo.py` tắt lịch giờ thật, huấn luyện D/D1/D2 trên 2024 (Open-Meteo → thăng cấp; oracle → đối chứng), đặt lại simulator.
  - Web: Nhập liệu có bảng hợp đồng dữ liệu + tải tệp mẫu; Mô hình có thẻ đăng ký model, ô "Số cây" để trống = theo mô hình đang dùng (khoá `mo-hinh:training:v2`), lý do của từng lượt huấn luyện; Báo cáo hiện số điểm bỏ do cắt giảm; Trực tiếp có nhãn bước "Đối chứng oracle".
- Phát hiện dữ liệu (cần nhóm nghiên cứu sửa): `power_with_weather/data_2024_*.csv` có `che_do_dieu_khien` toàn 0, trong khi `processed_nha_may/du_lieu_hang_ngay.csv` có 960 mốc Remote năm 2024 (2025 khớp: 1 214). Baseline D tải lên chấm trên 2025, bỏ cắt giảm: 9,80% (nghiên cứu báo 10,61% gồm cả mốc cắt giảm).
- Verify: TimescaleDB tạm 55432: migration 0001→0005 ×2 ✓; seed 1 214 mốc cắt giảm ✓; ingestion thật nhận cờ + loại RH=140 ✓; reporting thật 23 mốc ban ngày − 4 cắt giảm = 19 điểm chấm ✓; `_train` clone champion + so cùng holdout + biên ✓; upload sai kỳ bị từ chối, xoá tệp ✓; upload baseline D chấm từ 2025-01-01 ✓. Simulator + mock: con trỏ đầu 2025-01-01, 210 mốc cắt giảm T1–T4, official openmeteo, đối chứng chọn đúng model không rò rỉ, MAPE trigger + lịch 7 ngày ✓. `gofmt`/`go build`/`go vet` 6 module ✓, `go test` ingestion/forecast/reporting ✓, pytest 13 passed ✓, training/weather self-check ✓, `_run_predict` 8 hàng ✓, `tsc` + eslint ✓, `npm run build` ✓.
- Deploy: áp 0005 live (chỉ thêm cột); build ingestion/inference/reporting/simulator/web; `docker stack deploy` + update → 10/10 service 1/1, health 200, `/ingest/contract` ✓, simulator ở mốc 9855 (2025-01-01) ✓, upload tệp hỏng → 400 rõ ràng ✓.
- Chưa chạy: `make bootstrap-demo` (phá huỷ dữ liệu dự báo live) — chờ user.
- Bootstrap live (user đồng ý): lần đầu bị hỏng vì còn 2 lần import Excel lúc 12:36 hôm nay (`power_with_weather` cả ngày 2024+2025, 34 992 dòng, nguồn `excel`) và simulator đang chạy → model học dữ liệu 2025. Đã dừng, user chọn xoá 2 lần import + replay + forecast_runs (dataset_versions của 2 lần import vẫn giữ làm lịch sử). Thêm chốt vào `bootstrap_demo.py`: tạm dừng simulator trước, huỷ nếu `/measurements/bounds` còn số liệu ≥ `TMS_REPLAY_FROM`.
- Bootstrap lại (5 phút, chỉ dữ liệu 2024, holdout 60 ngày cuối 2024): champion Open-Meteo D 10,75% / D1 11,00% / D2 11,22%; đối chứng oracle D 8,50% / D1 8,56% / D2 9,95%. 9/9 lịch giờ thật đã tắt.
- Replay thử trên stack thật 4 ngày (01–04/01/2025): mỗi loại có run chính thức `forecast:openmeteo` (champion 2024) + run shadow `forecast:solcast_replay` (model oracle 2024), đều succeeded. Simulator đang tạm dừng ở 04/01/2025 19:00.

## Phiên 2026-12-01 (3) — Lập plan phân tích thiết kế lại theo góp ý GVHD (chỉ đọc, không sửa code)
- Mục tiêu: thiết kế lại theo góc nhìn người dùng cuối: dữ liệu đổ về hằng ngày qua API, hệ thống tự dự báo/báo cáo/đánh giá, champion/challenger, cách huấn luyện lại trên dữ liệu mới.
- Skills: không nạp (không sửa code/DB).
- Phát hiện gốc: simulator đang là bộ điều phối pipeline (`tms-simulator/main.go` gọi ingest → vintage → forecasts → training); scheduler chạy theo giờ máy (`tms-forecast/internal/http/schedule.go:71`), không theo đồng hồ replay; báo cáo tính lúc truy vấn, không lưu bản ngày; dự báo chính thức phụ thuộc thao tác chọn model + bấm; ingest API không có API key; không có chính sách cửa sổ dữ liệu huấn luyện/snapshot; NATS chạy nhưng không dùng.
- Plan đề xuất (G0–G7): tài liệu phân tích thiết kế → Clock + simulator chỉ đẩy dữ liệu + API key → purpose official/shadow/analysis + fallback → chốt ngày & báo cáo bất biến → chính sách dữ liệu + snapshot + walk-forward → vòng đời model có shadow gate → web theo vai trò → giám sát/sự kiện NATS.
- Files đổi: chỉ `platform/context.md`. Verify: không chạy build (không đổi code).
- User chốt: thăng cấp luôn tự động khi đạt gate; API chung có hợp đồng rõ, phạm vi 1 nhà máy; demo = dữ liệu giả đẩy theo giờ thật (không cần đồng hồ replay); làm G0 trước.
- G0: viết lại `DESIGN_PLAN.md` (tiếng Anh như bản cũ): §0 thay đổi, tác nhân/use case/FR, vận hành 1 ngày, HLD theo stack thật (bỏ MLflow/DVC/Prefect/MinIO/Redis), sự kiện NATS, migration 0006 dự kiến (`api_clients`, `forecast_runs.purpose/slot_ts/fallback_reason`, `daily_reports`, `model_daily_scores`, `training_snapshots`), hợp đồng `POST /ingest/measurements`, sequence/state machine, chính sách dữ liệu huấn luyện, gate offline + online + tự thăng cấp, trang theo vai trò, demo feeder lệch ngày, lộ trình G1–G7.
- Cập nhật cùng phiên (user làm rõ từng tab): thêm `DESIGN_PLAN.md` §1.4 "Forecast products" — phát hiện D1/D2 hiện tại (48/96 bước từ mốc đo cuối) phát hành 07:30/14:30 KHÔNG phủ hết ngày mục tiêu (14:30 → chỉ tới 14:30 D+1); thiết kế mới neo origin 00:00 ngày mục tiêu, bản tin ≤ giờ phát hành, train với `issue_gap`. Thêm chế độ nhập theo ngày (batch), trainer worker tách khỏi inference, huấn luyện tùy chỉnh (khoảng train/holdout/loại trừ/chính sách/siêu tham số, kết quả `experiment`), báo cáo không hiện tên model (lineage trong drawer), `sum_ape` để gộp tuần/tháng chính xác. Viết lại `IMPLEMENTATION_PLAN.md`: thuật ngữ, hành vi đích, danh mục job, đặc tả từng trang, P1–P7 theo file/hàm + test + điều kiện xong + ước lượng ngày, cut-over, kịch bản demo bảo vệ.

## Phiên 2026-12-01 (4) — Triển khai P1–P3 của IMPLEMENTATION_PLAN: nhập liệu qua API key, phát hành tự động official/shadow + dự phòng, chốt ngày và báo cáo lưu trữ; dọn UI theo vai trò
- Mục tiêu: hệ thống tự chạy từ dữ liệu đổ về (không cần bấm), bỏ phần thừa (simulator điều phối pipeline, form "Phát hành", nhập thực tế tay, lịch ghim model), web theo người dùng cuối.
- Skills: `supabase-postgres-best-practices`, `vercel-react-best-practices`, `frontend-design`, `ponytail`.
- DB: `0006_intake.sql` (`api_clients`, `ingestion_jobs.client_id/batch_id/ts_from/ts_to/late_days`, unique batch), `0007_products.sql` (`forecast_runs.purpose/slot_ts/fallback_reason` + unique official per slot; stage experiment|candidate|shadow|champion|retired|rejected, challenger→candidate, archived→retired; lịch ghim model → model stage shadow, bỏ cột `model_version`/`weather_source` của lịch; D = 27 mốc 05:35–18:35), `0008_reports.sql` (`daily_reports`, `model_daily_scores`, bỏ view chết + cột `shadow`). Makefile `migrate` chạy 0006–0008.
- Ingestion: `POST /api/v1/ingest/measurements` (X-API-Key sha256, `batch_id` bắt buộc, replay → 200 không ghi, >10 000 dòng → 413, reject có `index/field/reason`, `late_days` = ngày đã chốt), `GET /ingest/clients/me`, `GET /sources/status` (kỳ mới nhất, số kỳ ban ngày thiếu, median gap → realtime/batch), admin `GET/POST/DELETE /admin/api-clients` (+audit_log). Bỏ `/ingest/api`.
- Inference: `PredictReq.issued_before` (bản tin ≤ giờ phát hành), D1/D2 neo 23:30 hôm trước ngày mục tiêu, D2 = 48 bước, chỉ nhận mô hình chỉ thời tiết; `future_blocks(..., issue_gap)` (D1 9 h, D2 33 h) lưu `issue_gap_minutes`; nguồn thời tiết `demo` (`copy_demo_weather`: Open-Meteo lưu trữ dời `TMS_DEMO_SHIFT_DAYS`); `POST /models/{v}/stage`; bỏ `/replay/vintage`, origin "now".
- Forecast: `products.go` (NominalOrigin, ValidUntil, ReportCutoff = trước 15:00 ngày phát hành, LastSlot/NextSlot); `IssueSlot`: 1 bản chính thức/mốc (champion → mô hình chỉ thời tiết tốt nhất → `baseline-persistence`, ghi `fallback_reason`) + 1 bản shadow/mô hình song song (≤ `TMS_MAX_SHADOW`); `POST /forecasts` chỉ tạo `analysis`; `/forecasts/backfill` = backtest theo lịch (analysis); `GET /forecasts?type&target_date[&purpose]` trả các luồng; lịch trả `next_at`; bỏ `/forecasts/live`, tạo/xoá lịch.
- Reporting: `dayclose.go` (sweep 10 phút: chốt ngày sau 00:30, chốt lại 7 ngày khi số liệu đổi; bản mới chỉ khi MAPE/độ đủ/số điểm/trạng thái đổi; final ≥ 95%; điểm mô hình trên đúng mốc của luồng chính thức), `GET /reports/daily[/{date}]`, `/reports/period` (Σ sum_ape/Σ n), `/reports/leaderboard`, `/export/nsmo` (file nộp = bản chính thức theo hạn), `/export/report`. Bỏ `/reports/forecast|accuracy|models`.
- Gateway: `/sources/*`, `/admin/*` (JWT admin), CORS thêm `X-API-Key`. Simulator viết lại thành feeder: chỉ gọi API ingest với khoá, dời ngày cố định, gửi theo ngày khi bắt kịp, pause/resume (gửi bù), mode realtime|batch (06:00), correct.
- Web: Tổng quan (công suất hiện tại, hôm nay tạm tính, hôm qua đã chốt, trạng thái hệ thống), Trực tiếp (thực tế + "đã cam kết" D1 + cập nhật D có P10–P90, sắp tới + hạn NSMO, nguồn số liệu, thời tiết), Báo cáo (file NSMO, theo ngày/tuần/tháng từ bảng lưu, chi tiết ngày + phiên bản + truy vết, vận hành), So sánh dự báo (luồng theo ngày, sai số mốc chung, xếp hạng trực tuyến, chạy phân tích), Mô hình (Chạy song song/Ngừng/Dùng làm chính/Lưu trữ; lịch chỉ giờ chạy + lần tiếp theo; D1/D2 khoá chỉ thời tiết), Nhập liệu & Nguồn (nguồn gửi, Excel, API mẫu mới, hợp đồng, feeder demo). Nav chia "Vận hành" / "Phân tích và quản trị". `lib/series.ts`, `hooks/useNow.ts`; sửa `fmtDateTime` luôn dd/MM/yyyy HH:mm:ss (Chromium vi-VN in giờ trước → mọi `.slice(0,16)` cắt sai).
- Deploy: env `TMS_WEATHER_PROVIDER`, `TMS_DEMO_SHIFT_DAYS` (730 = giữ ngày trong năm), `TMS_FEED_API_KEY`, `TMS_MAX_SHADOW`, `TMS_MAX_DATA_AGE=1h`; Makefile `api-key`, `demo-reset` (PHÁ HUỶ), `demo-bootstrap`, simulator vào `SVCS`/`test`; bỏ `reseed-demo*`, `bootstrap-demo`. `scripts/bootstrap_demo.py` viết lại.
- Verify: TimescaleDB tạm 55432 — 0001→0008 ×2 ✓; đường nâng cấp từ 0005 với dữ liệu cũ (shadow→shadow, manual→analysis, lịch ghim→stage shadow) ✓. Chạy đủ 6 dịch vụ cục bộ: admin không token 401, khoá sai/thu hồi 401; feeder nạp 336 lô/9 064 dòng tới kỳ 15:00, 0 bị loại; replay 200 không ghi, `late_days`, 413 ✓; bootstrap huấn luyện D 12,41%, D-nwp 12,12%, D1 13,21%, D2 13,45%; mốc D 15:35 = 1 chính thức + 1 song song, D1/D2 14:30 phủ trọn 02/12 và 03/12; chạy lại → unchanged; dữ liệu trễ → dự phòng chỉ thời tiết, không có → persistence ✓; chốt ngày 4 báo cáo + điểm mô hình, chốt lại không đổi → 0 bản mới, feeder sửa 30/11 → bản 2, bản 1 giữ ✓; ảnh chụp Chromium 6 trang ✓. `gofmt/go build/vet/test` 6 module ✓, pytest 15 ✓, `_run_predict` ✓, `node --test` 9 ✓, `tsc` + eslint các file sửa ✓, `npm run build` ✓, compose/stack config ✓.
- Chưa làm: deploy lên Swarm + cut-over (cần user đồng ý vì `make demo-reset` xoá dữ liệu dự báo/đo); P4 (trainer worker, snapshot, huấn luyện tuỳ chỉnh), P5 (online gate + tự thăng cấp; hiện vẫn thăng cấp tay hoặc retrain `auto_promote`), P6 (đăng nhập + RBAC trên web, lịch đo/điểm lịch sử), P7 (NATS/SSE, cảnh báo). Mốc D 05:35 luôn dự phòng vì nhà máy chỉ có số liệu từ 06:00. `power_with_weather` 2024 vẫn có cờ cắt giảm toàn 0.

### Cập nhật cùng phiên 2026-12-01 (4) — Cut-over lên Swarm live (user chọn chạy ngay)
- Sao lưu trước khi xoá: `~/tms-backup/pre-cutover-20261201.sql.gz` (data-only: forecast_runs, forecasts, measurements, ingestion_jobs, model_versions, forecast_schedules, audit_log, dataset_versions, training_jobs).
- Áp 0006→0008 lên DB live ✓; `make demo-reset` (xoá 24 run, 17 664 số đo, 3 013 job nhập, 27 216 bản tin solcast_replay; giữ 27 model + 154 113 bản tin openmeteo).
- `tms-deploy/.env` (mới, chứa khoá API của feeder — không chia sẻ): `TMS_WEATHER_PROVIDER=demo`, `TMS_DEMO_SHIFT_DAYS=730`, `TMS_FEED_API_KEY`. `make deploy` giờ nạp `.env` trước `docker stack deploy` (stack không tự đọc `.env`). Sau `make deploy` phải `make update` vì tag `:latest` không đổi spec.
- `make deploy` + `make update` → 10/10 service 1/1; `make api-key NAME=demo-feeder` → khoá vào `.env` → deploy lại → feeder nạp 336 lô tới kỳ 19:00 01/12/2026. `make demo-bootstrap`: D 12,40% (chính), D-nwp 12,12% (song song, dự phòng), D1 13,21%, D2 13,44%; bật 7 lịch.
- Scheduler tự chạy (không thao tác): bắt kịp D 18:35 (1 chính thức + 1 song song), D1/D2 14:30, thời tiết demo tới 20:00; retrain bỏ qua đúng (chưa đủ 7 ngày mới). Trực tiếp live: 27/27 kỳ ban ngày. Sửa "Kỳ tiếp theo dự kiến" sau 19:00 → "06:31 sáng mai", deploy lại web.
- Kỳ vọng: báo cáo ngày đầu tiên chốt 00:30 02/12; đường "đã cam kết" có từ 02/12; feed cần chạy liên tục ≥ 3 tuần trước bảo vệ.

## Phiên 2026-12-01 (5) — Trực tiếp: giải thích nguồn số liệu, đường trống và bằng chứng hệ thống đang chạy
- Câu hỏi user: thực tế lấy từ đâu; vì sao không có "Cập nhật trong ngày", P10–P90, "Đã cam kết"; làm sao biết trang đang chạy.
- Nguyên nhân (đối chiếu DB live): thực tế = `measurements` do feeder `demo-feeder` (data_2024.csv dời 730 ngày) đẩy qua `POST /ingest/measurements`; 27 kỳ hôm nay được đẩy dồn lúc 20:20 khi khởi động. Hệ thống bắt đầu 20:20 nên chỉ bắt kịp mốc D 18:35 (phủ 19:00–22:30, 0 MW → đường nằm ở trục); không có D1 phát hành hôm qua cho hôm nay; D1 cho 02/12 đã có (14:30, đỉnh 24,4 MW).
- Skills: `vercel-react-best-practices`, `ponytail`.
- Thay đổi: ingestion `GET /api/v1/ingest/jobs?since=` (các lô đã nhận, tên nguồn); web `useIngestJobs`, `useRunsSince`; Trực tiếp: hook `useDayChart`, chọn Hôm nay/Ngày mai, chú giải chỉ hiện đường có dữ liệu, ghi chú lý do cho từng đường trống, thẻ "Hoạt động hôm nay" (gộp lô nhận theo phút + bản chính thức đã phát hành, kèm số mô hình song song; nhãn Đang hoạt động / Ngoài giờ phát điện / Không có hoạt động 90 phút); "Kỳ mới nhất" chỉ báo trễ trong 06:30–20:00.
- Verify: `go build/vet/test` ingestion ✓, `tsc` + eslint ✓, `npm run build` ✓; `make update SVC="ingestion web"` converged; `/ingest/jobs` trả lô thật; ảnh chụp trang live đúng.

## Phiên 2026-12-01 (6) — Feed dữ liệu hằng ngày: thời tiết thực (Open-Meteo) + công suất tổng hợp từ dữ liệu 2024–2025; Trực tiếp theo sản phẩm D/D1/D2
- Skills: `vercel-react-best-practices`, `ponytail`.
- Feeder (`tms-simulator`, viết lại, thêm `synth.go`): thời tiết đo = Open-Meteo tại toạ độ nhà máy (Historical Forecast API cho quá khứ > 7 ngày, Forecast API cho 7 ngày gần nhất — Forecast API chỉ giữ ~2 tháng quá khứ, tới 27/09), nội suy tại tâm kỳ 30' như `weather.py`, gồm `precipitable_water` (= `total_column_integrated_water_vapour`, cần cho đặc trưng lịch sử của mô hình D). Công suất = kNN 12 kỳ tương tự trong 15 805 kỳ ban ngày không cắt giảm của 2024–2025 (cos_zenith, GHI, GTI, nhiệt, mây) → P/GTI trung bình × GTI hiện tại, cộng độ lệch tương đối của một láng giềng chọn theo hash(ts) (tất định), kẹp [0, Pđm]; ~12% số ngày giới hạn công suất 10:30–14:00 (cờ Remote). Tự nạp `TMS_FEED_HISTORY_DAYS` (365) rồi gửi mỗi kỳ khi kết thúc; giữ pause/resume, batch, correct. Bỏ chế độ dời ngày.
- Platform: `TMS_WEATHER_PROVIDER=openmeteo` (bản tin thật mỗi giờ); forecast `GET /forecasts?...&live=1` (bản mới nhất, không áp hạn báo cáo); `demo-reset` thêm retire champion/shadow; bootstrap lấy previous_runs 10 ngày + live thay cho demo.
- Web Trực tiếp: tab sản phẩm Trong ngày / Ngày tới / Ngày kia; cửa sổ 1/2/3 ngày (hôm nay → ngày mục tiêu xa nhất), mỗi mốc là bản mới nhất của mô hình chính (ghi tên champion), P10–P90, thực tế hôm nay, D có thêm "Ngày tới đã cam kết"; thẻ số theo sản phẩm; ghi chú đường trống theo sản phẩm. `LiveChart windowPoints`, `ChartWindow size`. Nhập liệu: mô tả feeder mới.
- Live: sao lưu `~/tms-backup/pre-synthetic-feed-20261201.sql.gz`; reset ×2 (lần 2 vì thiếu precipitable_water → huấn luyện D "0 mẫu"); feeder nạp 366 ngày / 9 882 kỳ, 40 ngày cắt giảm, 0 bị từ chối. Bootstrap: D 10,32%, D-nwp 9,85% (song song), D1 10,01%, D2 10,05% — đều đạt ngưỡng. Scheduler tự phát hành bù 18:35 (D) và 14:30 (D1 cho 02/12 đỉnh 31,3 MW, D2 cho 03/12).
- So với dữ liệu thật: mùa khô khớp (T1–T4 ~205–231 vs 211–235 MWh/ngày); mùa mưa tổng hợp cao hơn 15–25% và thiếu ngày rất tối (min ~100–180 vs 28–98 MWh) vì bức xạ mô hình Open-Meteo mượt hơn Solcast vệ tinh. Công suất suy từ chính thời tiết nên mô hình chỉ-thời-tiết trông tốt hơn thực tế.
- Verify: `go vet/test` simulator ✓ (Pending, batch, nội suy tâm kỳ, Power tất định), forecast ✓; `tsc` + eslint ✓; `node --test` 9 ✓; `make update` simulator/forecast/web converged; API live=1 trả đúng bản mới nhất từng sản phẩm; ảnh chụp Trực tiếp live ✓.

## Phiên 2026-12-01 (7) — Dự báo: chọn mô hình + khoảng ngày để dự báo lại và đánh giá; Báo cáo: hiện trạng + dự báo theo mục tiêu (chỉ bản chính thức); MLOps: chọn phiên bản dữ liệu để huấn luyện, chọn mô hình chính
- Skills: `vercel-react-best-practices`, `supabase-postgres-best-practices`, `ponytail`.
- Reporting: `Points(PointFilter)` — quy tắc hạn D1/D2 tính theo từng ngày mục tiêu (dùng được cho khoảng ngày), `WithAnalysis` cho so sánh mô hình; `GET /reports/compare?type&from&to&models&official` (mỗi mô hình: toàn bộ mốc và mốc chung; MAPE/MAE/lệch/sai lớn nhất/đạt, theo ngày và theo giờ); `GET /reports/target` (định nghĩa 3 mục tiêu; theo type+date: bản chính thức, tóm tắt, truy vết, số bản dự phòng); `GET /export/forecast` (CSV dự báo + thực tế + APE + giờ phát hành + mô hình). Test `summarize`.
- Inference: `TrainReq.dataset_version` → huấn luyện trên dữ liệu như lúc phiên bản được tạo (`ts ≤ row_to`, `ingested_at ≤ created_at`); ghi vào notes; phiên bản không tồn tại → 400. `load_measurements(..., ingested_before)`, `db.dataset_version`. Test mới (16 passed).
- Ingestion: `/dataset-versions` trả tới 1000 dòng. `demo-reset` xoá phiên bản dữ liệu loại measurements không còn dữ liệu; đã xoá 1 485 phiên bản mồ côi trên live (từ các lần reset trước).
- Web: So sánh dự báo — khối "Đánh giá mô hình trên khoảng ngày" (khoảng ngày, chọn tối đa 7 mô hình + dự báo hệ thống, "Chạy dự báo và đánh giá" chạy backtest theo lô 14 ngày (D) / 180 ngày, "Chỉ đánh giá bản đã có", bảng xếp theo MAPE mốc chung, biểu đồ sai số theo ngày và theo giờ); bỏ thẻ chạy phân tích một mô hình. Báo cáo — tab Hiện trạng / Dự báo theo mục tiêu (thẻ chọn mục tiêu, ngày, thống kê, biểu đồ, truy vết, Xuất CSV, File NSMO) / Sai số theo ngày / tuần / tháng; bỏ thẻ NSMO riêng. MLOps — Huấn luyện có "Phiên bản dữ liệu" (mặc định toàn bộ; nhận `?data=` từ bảng phiên bản dữ liệu, có nút "Huấn luyện từ phiên bản này"); Tổng quan có "Chọn mô hình chính khác".
- Verify (live): backtest D champion + chỉ-thời-tiết 28–30/11 → compare (không gồm chính thức) 66 mốc chung, 8,46% vs 8,75%; có chính thức → 0 mốc chung (chưa có bản chính thức trước 01/12, UI cảnh báo); target D1 02/12: 48 mốc, 208 MWh, bản 14:30; export CSV ✓; huấn luyện D1 trên phiên bản tới 30/09 → ứng viên, holdout tới 29/09, MAPE 10,81% (mô hình chính trên cùng mốc 7,22% vì đã học các ngày đó). `go test` reporting/ingestion ✓, pytest 16 ✓, `tsc`+eslint ✓; `make update` reporting/inference/web/ingestion converged; ảnh chụp 2 trang ✓.

## Phiên 2026-12-04 — Deploy lên VPS 160.191.242.57 + web trên Vercel (proxy, không lộ IP)
- Skills: `vercel-react-best-practices`, `ponytail`.
- Web: `next.config.ts` rewrite `/api/*` → `API_PROXY_ORIGIN` khi có biến; `lib/api.ts` `NEXT_PUBLIC_API_BASE_URL=/` → gọi cùng origin. Không đặt biến = như cũ.
- Server (Ubuntu 26.04, 4 CPU/4 GB + swap 4 GB): docker.io 29 + Swarm; mã nguồn/`solarpower`/`power_with_weather` cùng đường dẫn tuyệt đối như local; build image trên server; `.env` chép từ local (khoá feeder giữ nguyên).
- DB: dừng simulator/forecast/inference local → `pg_dump -Fc` (`~/tms-backup/tms-final.dump`) → DB mới + `timescaledb_pre_restore()` → `pg_restore` tuần tự (`-j2` làm hỏng catalog Timescale; DB mới đã có extension từ template1) → `post_restore`. Số dòng khớp local. Volume `tms_modelregistry` (~2 GB) chép nguyên.
- Tường lửa: `tms-fw.service` (`/usr/local/sbin/tms-fw.sh`), chain `DOCKER-USER`→`TMS-FW` chỉ cho 8080 từ eth0; INPUT chặn cổng swarm/service. Từ ngoài: 22, 8080 mở; 3000/5432/6379/8081/8100 đóng. `tms_web` trên server = 0 bản.
- Vercel: project `datn10/tms-web`, https://tms-web-flax.vercel.app, build-env `API_PROXY_ORIGIN=http://160.191.242.57:8080`, `NEXT_PUBLIC_API_BASE_URL=/`.
- Verify: `npm run build` + proxy cục bộ ✓; 9/9 service 1/1, health 200; feeder server nối tiếp kỳ 17:00; Vercel `/api/v1/site`, `/measurements/bounds`, export CSV, trang Trực tiếp ✓. Mốc D 17:35 dự phòng do inference đang khởi động.
- Local: simulator/forecast/inference đang scale 0 (tránh 2 nơi nhận dữ liệu).
- Cập nhật cùng phiên — cô lập local/server: reboot server phát hiện `restart_policy: on-failure` không bật lại task dừng sạch (exit 0 → `Complete`) → stack đổi sang `condition: any`, bỏ `max_attempts`. `web.replicas: ${TMS_WEB_REPLICAS:-1}` (server `.env` = 0). Makefile: `server-sync` (rsync, không ghi đè `.env` server), `server-deploy [SVC=...]` (build trên server + stack deploy + update), `web-deploy` (Vercel prod). Verify: local 0 container + reboot server ×2 → 9/9 1/1 tự lên, Vercel trang 200 + API ✓, cổng 5432/8081/3000 đóng ✓, feeder tự bù kỳ 17:30, mốc 17:35 chạy lại bằng mô hình chính ✓.

## Phiên 2026-12-10 — Báo cáo: sửa lỗi bộ lọc / chọn ngày, đề xuất nâng cấp nội dung
- Skills: `vercel-react-best-practices`, `ponytail`.
- Lỗi tìm thấy (tái hiện bằng Chrome headless trên API live): `DateRangePicker` không giữ từ ≤ đến → `/reports/daily` 400 "khoảng ngày rỗng" (gọi lại 3 lần), lỗi chung cho cả trang Dữ liệu; khoảng ngày lưu localStorage → mở lại trang vẫn là khoảng cũ, ngày mới không hiện; tab tuần/tháng cắt kỳ đầu/cuối nhưng vẫn ghi nhãn trọn kỳ; Hiện trạng lỗi API → skeleton mãi; tab tuần/tháng không hiện lỗi; đổi sắp xếp giữ trang cũ; chi tiết ngày còn mở sau khi đổi khoảng; ô ngày chỉ nhận dd/mm/yyyy.
- Sửa: `DateRangePicker` dùng `setRangeEnd` + nút khoảng nhanh (7 ngày / 30 ngày / Tháng này / Tháng trước, prop `end`); `RANGE_PRESETS`, `rangePreset`, `snapRange` trong `lib/datetime.ts`; Báo cáo: khoảng ngày không lưu (mặc định tính từ ngày dữ liệu mới nhất), tuần/tháng nới ra trọn kỳ, nhãn tuần `dd/MM–dd/MM`, hiển thị lỗi, đóng chi tiết khi đổi bộ lọc, cột tối đa 56 px; `SET_SORT` về trang 1; `parseVN` nhận `-`, `.`, `ddmmyyyy`, giờ `19h30`.
- Phát hiện nội dung (DB live): báo cáo chỉ có từ 01/12 (luồng chính thức bắt đầu khi cut-over); 04/12 D chỉ 9/23 mốc có dự báo vẫn "chính thức, đạt" vì độ đủ chỉ đo số liệu thực tế, không đo phủ dự báo; 01/12 D 0 mốc vẫn "chính thức"; mốc 05:35/06:05 luôn dự phòng → mỗi ngày D có 2 mốc dự phòng.
- Verify: `node --test lib/datetime.test.cjs` 3 ✓, `tsc` + eslint ✓, `npm run build` ✓, Chrome headless: từ > đến → kéo đến theo, `01122026` → 01/12/2026, "Tháng trước" → 01/11–30/11, tuần 21/09–13/12, tháng 01/01–31/12, không còn 400.
- Chưa deploy (chờ user).

### Cập nhật cùng phiên 2026-12-10 — Nâng cấp nội dung Báo cáo (A + B), DatePicker, giữ state tab; deploy
- User chốt: mốc thiếu dự báo chỉ ghi nhận + hạ trạng thái (không tính sai 100%); lịch sử tái lập chỉ ở So sánh dự báo, không vào Báo cáo; thứ tự A → B.
- Skills: `vercel-react-best-practices`, `supabase-postgres-best-practices`, `frontend-design`, `ponytail`.
- DB `0009_report_quality.sql` (Makefile migrate): `daily_reports.n_expected/sum_err/max_ape/max_ape_ts`, status thêm `incomplete`.
- Reporting: `ExpectedDaytime` (mốc cos_zenith>0 có thực tế); `Coverage`, `DayStatus` (thiếu thực tế → provisional; phủ dự báo < 95% → incomplete; còn lại final); ngày không có dự báo nào vẫn được ghi (incomplete) nếu sản phẩm đã phát hành trước hạn ngày đó (`IssuedBefore`); `PreData`: bản Trong ngày phát hành trước 06:30 không tính là dự phòng; `Grade` thêm lệch (sum_err) + APE lớn nhất; `summarize` thêm `bias_mw` theo giờ/ngày và nhóm mây (`cloud_opacity` < 30 / 30–70 / ≥ 70); `/reports/target` thêm `issues` (mọi bản chính thức D1/D2 trước hạn, kèm P10–P90), `coverage`, `n_expected`; `/reports/period` thêm `days_incomplete`, `n_expected`, `bias_mw`, `max_ape`; `/reports/status` thêm `n_curtailed`; CSV báo cáo/hiện trạng thêm cột. Sweep chốt lại một lần mọi ngày có `n_expected` NULL (sinh bản 2).
- Ingestion: `/measurements` trả `curtailed`.
- Web: Báo cáo tách `app/bao-cao/{shared,AccuracyTab,StatusTab,TargetTab}.tsx`.
  - Sai số theo ngày: 3 thẻ sản phẩm (MAPE kỳ Σ/Σ, ngày đạt, phủ, lệch, sản lượng), lịch đạt/vượt (bấm ô → chi tiết), cột theo ngày + trung bình 7 ngày, sai số theo giờ + theo mức mây (`/reports/compare` chỉ luồng chính thức), bảng thêm lệch/APE lớn nhất/phủ; chi tiết ngày có sai số từng mốc.
  - Hiện trạng: 5 thẻ (sản lượng vs Ngày tới cam kết, đỉnh %Pđm, bức xạ + nhiệt độ, giờ giới hạn công suất, độ đầy đủ), cột sản lượng + đường cam kết, bản đồ nhiệt ngày × 27 mốc (≤ 92 ngày), bảng thêm cam kết/lệch/nhiệt độ/giới hạn.
  - Dự báo theo mục tiêu: nút ngày trước/sau, câu tóm tắt tự động, 5 thẻ (thêm lệch TB, phủ dự báo), chồng bản 07:30 + 14:30 + P10–P90, sai số từng mốc, bảng các bản phát hành (sai số trên cùng mốc).
  - Tuần/Tháng: cột lệch, APE lớn nhất, ngày thiếu dự báo, phủ.
  - Giữ state: `KeptTabContent` (Radix forceMount + React `Activity`) — chuyển tab không mất bộ lọc/ngày đang xem; khoảng ngày, ngày mục tiêu, ngày mở chi tiết lưu `sessionStorage` (`usePersisted(..., session)`), không lưu lâu dài nên không bị cũ.
  - DatePicker: bấm vào ô để mở; tiêu đề → chọn tháng → chọn năm (lưới 12); phím mũi tên ±1/±7 ngày, PageUp/Down tháng (Shift = năm), Home/End, Enter, Esc; tô khoảng từ–đến (`highlight`).
- Verify: `go test` reporting (+3 test: phủ/trạng thái/PreData, nhóm mây) + ingestion ✓; TimescaleDB tạm 55432 khôi phục `tms-final.dump`: 0009 ×2 ✓, chốt lại → bản 2, chạy lại không sinh bản mới ✓, ngày trước khi sản phẩm chạy không bị ghi ✓; `go build/vet` 6 module ✓, `_run_predict` ✓, `node --test` 10 ✓, `tsc` + eslint các file sửa ✓, `npm run build` ✓; Chrome headless: giữ ngày mục tiêu khi đổi tab ✓, chọn năm→tháng→ngày + bàn phím ✓, Dữ liệu/Nhập liệu/So sánh không lỗi ✓.
- Deploy (user đồng ý): sao lưu `~/tms-backup/pre-0009-*.sql.gz` trên server → áp 0009 → `make server-deploy SVC="reporting ingestion"` → 9/9 1/1; chốt lại 01–09/12 (01/12 và 04/12 Trong ngày → thiếu dự báo; mốc dự phòng 05:35/06:05 không còn đếm) → `make web-deploy` (https://tms-web-flax.vercel.app) — 3 tab không lỗi API.

## Phiên 2026-12-10 (2) — Feeder dùng công suất thật, phiên bản dữ liệu theo lịch, P4 trainer worker, P5 vòng đời + cổng trực tuyến
- Mục tiêu: feeder chuyên nghiệp hơn (công suất thật 2024–2026 + tổng hợp ngoài vùng); người dùng tự tạo phiên bản dữ liệu (chọn khoảng ngày trên lịch, loại ngày) và huấn luyện trên đó; P4 (trainer chạy riêng, snapshot đóng băng) và P5 (vòng đời, cổng trực tuyến, tự thăng cấp sau chạy song song) theo DESIGN_PLAN/IMPLEMENTATION_PLAN; UX trang Mô hình & MLOps.
- Skills: `vercel-react-best-practices`, `frontend-design`, `supabase-postgres-best-practices`, `ponytail`.
- Feeder: `tms-deploy/scripts/build_plant_power.py` → `SolarPower/dataset/processed_nha_may/plant_power_30p.csv` (SCADA Ptotal + bù `p_inverter_2026`, 26 350 kỳ, 976 ngày, 04/2024 → 03/12/2026). `tms-simulator/plant.go` (công suất thật theo kỳ, thư viện tương tự từ số đo thật + Open-Meteo), `main.go` (nguồn real/synthetic, cờ cắt giảm chỉ khi nhà máy khai báo, action `resend {from,to}`, state thêm thư viện/đã gửi theo nguồn), `validate_test.go` (opt-in `TMS_SIM_VALIDATE=1`: tổng hợp 2026 lệch +1,5% với Open-Meteo, +6,2% với Solcast). Volume `/plant` + `TMS_SIM_PLANT_CSV`.
- DB: `0010_datasets.sql` (dataset_versions: name/description/spec/stats/path/created_by, unique tên không phân biệt hoa thường cho snapshot), `0011_lifecycle.sql` (training_jobs.progress/started_at + index hàng chờ; model_versions.shadow_since/retired_at/reject_reason; candidate cũ → experiment; bảng `pipeline_settings`; index audit_log). Makefile migrate thêm 0010/0011.
- Inference: `datasets.py` (tạo/đọc/xoá phiên bản đóng băng `/registry/datasets/<v>.csv.gz` + sha256, `auto` theo chính sách expanding/sliding), `lifecycle.py` (cài đặt + validate, stage sau cổng offline, cổng trực tuyến, kích hoạt MAPE/PSI), `worker.py` (service `trainer` mới: nhận job `SKIP LOCKED`, chạy cổng mỗi 600 s, kích hoạt mỗi 3600 s), `training.py` (chỉ tạo job; mẫu chạm ngày loại trừ bị bỏ; `min_samples_leaf`/`max_features`/`weight_half_life_days`; `champion_saw_holdout`; không bao giờ thăng cấp), `main.py` (`POST/DELETE /datasets`, `GET/PUT /pipeline/settings`, `GET /pipeline/online`, `GET /models/history`, bỏ `auto_promote`). Ingestion `/dataset-versions` chỉ trả snapshot; gateway route `/datasets*`, `/pipeline/*`; forecast lịch retrain gửi `result=candidate`.
- Web: Mô hình → tab Tổng quan (bảng vòng đời Thử nghiệm → Chờ chạy song song → Chạy song song [ngày/tối thiểu, MAPE so với chính thức, kết luận, hạn] → Mô hình chính [chọn tay/khôi phục], trạng thái kích hoạt, lịch sử), Dữ liệu huấn luyện (`Datasets.tsx`: lịch tháng × ngày kéo chọn/loại trừ, preset, thống kê, danh sách phiên bản), Huấn luyện (chọn phiên bản dữ liệu, thanh chia học/kiểm tra, kết quả Thử nghiệm/Ứng viên, siêu tham số, tiến độ), Phiên bản mô hình (cột dữ liệu, lý do loại), Tự động hoá (form `pipeline_settings` + lịch chạy). Dữ liệu → "Dùng khoảng này để huấn luyện"; Nhập liệu → thẻ feeder mới + gửi lại khoảng ngày. `lib/datasets.ts` + test.
- Docs: IMPLEMENTATION_PLAN P4/P5 thêm "Status (2026-12-10)" (sai khác so với kế hoạch), DESIGN_PLAN ghi chú bảng thực tế `dataset_versions` thay `training_snapshots` + feeder.
- Verify: pytest 23 ✓, `python lifecycle.py` / `datasets.py` demo ✓, `from main import _run_predict` + `import worker` ✓; `go build/vet/test` 5 module ✓ (simulator +2 test); `tsc` ✓, eslint các file sửa ✓ (lỗi còn lại có sẵn: `*.test.cjs` require, `Shell.tsx`), `node --test` datasets + datetime 7 ✓, `npm run build` ✓; `docker compose config` + `docker stack config` ✓. DB tạm 55432 (khôi phục `tms-final.dump`) + inference/trainer mã mới: 0010/0011 ×2 idempotent ✓; tạo phiên bản 8 829 dòng/7 ngày loại ✓, trùng tên/khoảng rỗng → 400 ✓; worker nhận job, progress, experiment + audit ✓; D1 trên phiên bản 10,28% vs 9,98% cùng mốc ✓; chuyển stage trái phép bị chặn, đúng 1 champion, rollback ✓; `/pipeline/online`, `/models/history`, PUT settings sai → 400 ✓. Tự thăng cấp thật chưa chạy được (dump chỉ có 2 ngày có điểm) — bao bởi `test_lifecycle.py`. Đã dọn container/volume tạm.
- Commit `81ce5b9` (user đồng ý commit + deploy).
- Deploy: sao lưu `/root/backups/tms_pre_p4p5_20261210_0321.dump` (5,3 MB) → áp 0009 (đã có, no-op)/0010/0011 trên server (17 candidate cũ → experiment, 1 shadow được gắn `shadow_since`) → `make server-deploy` lần 1 lỗi build simulator (`Dockerfile` chưa COPY `plant.go`) → sửa Dockerfile → lần 2 ✓, tạo `tms_trainer`, 10/10 service 1/1, health 8080–8083/8100 ✓. Feeder: `/plant/plant_power_30p.csv` 26 350 kỳ; `resend 2025-12-01→2026-12-10` → 375 lần đẩy, 9 909 kỳ thật + 197 tổng hợp (sau 03/12), không lỗi; reporting tự chốt lại các ngày có số đo đổi (bản mới). `/pipeline/online`, `/models/history` qua gateway ✓. `make web-deploy` → https://tms-web-flax.vercel.app READY, `/mo-hinh` 200, proxy `/api/v1/pipeline/online` ✓.

## Phiên 2026-12-10 (3) — Lịch dữ liệu huấn luyện chỉ có 12/2025→, thiếu 2024
- Skills: `vercel-react-best-practices`, `frontend-design`, `ponytail`.
- Nguyên nhân 1: bảng `measurements` trên server chỉ có 01/12/2025 → nay (feeder onboard `TMS_FEED_HISTORY_DAYS=365` sau demo-reset); lịch lấy khoảng từ `/measurements/bounds` nên đúng là chỉ 12/2025–12/2026. `DatePicker` không giới hạn nên chọn được 01/01/2025 nhưng lịch không có hàng đó.
- Nguyên nhân 2 (2024): `resend` bỏ qua im lặng mọi kỳ thiếu thời tiết; Open-Meteo historical-forecast không có `total_column_integrated_water_vapour` trước ~09/2024 → `HalfHourly` loại hết kỳ 2024. Sửa: PW tuỳ chọn (NaN, không gửi `precipitable_water`), training vốn chấp nhận PW rỗng. Test `TestHalfHourlyInterpolatesAtPeriodCentre` thêm ca PW null.
- Web: `DatePicker` thêm `min`/`max` (ngày ngoài bị vô hiệu, gõ tay bị kẹp); Datasets: kẹp khoảng mẫu/URL vào vùng dữ liệu, lịch chọn bằng 2 lần bấm (đầu → cuối, xem trước khi rê, Esc huỷ) ngoài kéo thả, đổi nhãn chế độ, dòng hướng dẫn `aria-live`.
- Verify: `go vet/test` simulator ✓; `tsc` ✓, eslint 2 file ✓, `node --test` 10 ✓, `npm run build` ✓.
- Deploy (user đồng ý): `make server-deploy SVC=simulator` ✓; thử 01/04/2024 → 27 kỳ thật, PW rỗng ✓. Thư viện tương tự lần khởi động đầu chỉ 15 805 dòng (Open-Meteo trả thiếu lúc đó; local tái lập = 21 627, trước sửa ≈ 17 859) → `docker service update --force tms_simulator` → 21 627 ✓. `resend 2024-04-01→2025-11-30`: 609 lần đẩy, 16 441 kỳ thật + 2 tổng hợp, không lỗi; bounds 31/03/2024 23:00Z → nay, mỗi tháng đủ 27 kỳ/ngày, PW rỗng 04–08/2024; không sinh daily_reports cho ngày cũ ✓. `make web-deploy` READY, `/mo-hinh` + `/api/v1/measurements/bounds` 200 ✓.

## Phiên 2026-12-10 (4) — Cổng gửi số liệu của nhà máy (`/nha-may`)
- Mục tiêu: chỗ để nhà máy nhập và gửi số liệu bằng biểu mẫu theo đúng hợp đồng API, không đăng nhập (demo); kỳ đã gửi tay thì feeder không gửi nữa; dán từ Excel / CSV → bảng kiểm tra → gửi.
- Skills: `vercel-react-best-practices`, `frontend-design`, `ponytail`.
- Thiết kế: biểu mẫu đi qua feeder (hệ thống của nhà máy, giữ khoá API) → `POST /api/v1/ingest/measurements` như mọi nguồn API; trình duyệt không cầm khoá. Feeder ghi `manual[kỳ]` cho các kỳ được nhận, vòng tự động bỏ qua các kỳ đó (nếu mọi kỳ đến hạn đều đã gửi tay thì tiến `last`). Luật kỳ: phút :00/:30, 06:00–19:00, đã kết thúc.
- Feeder: `ParseSlot`, action `draft {ts}` (số hệ thống tự động sẽ gửi: P + thời tiết Open-Meteo) và `submit {rows}` (trả `rows_ok/rows_rejected/report` theo chỉ số dòng gốc; 422 của nền tảng thành báo cáo, không phải lỗi). Bỏ action `correct` và form "Sửa số liệu tại kỳ" ở Nhập liệu (cổng mới thay thế); state thêm `manual`, `pmax_mw`; `call()` trả `httpErr` giữ body. `form_test.go` (luật kỳ; submit đổi chỉ số + đánh dấu tay; vòng tự động bỏ qua).
- Web: `app/nha-may/page.tsx` — dải trạng thái gửi tự động (tạm dừng/bật lại), "Gửi số liệu một kỳ" (ngày ≤ hôm nay, kỳ 27 lựa chọn, kỳ chưa kết thúc bị khoá, "Điền số của hệ thống tự động", P bắt buộc, Local/Remote, khí tượng thu gọn theo hợp đồng, kiểm tra tại chỗ, nút "Gửi kỳ …" / "Gửi bản sửa kỳ …", tự chuyển sang kỳ thiếu tiếp theo), danh sách 27 kỳ trong ngày (P, tự động / nhập tay / chưa gửi), "Gửi nhiều kỳ từ bảng" (dán Excel/CSV, tệp mẫu cho kỳ còn thiếu, bảng kiểm tra từng dòng, gửi dòng hợp lệ, kết quả từng dòng). `lib/plantForm.ts` + `plantForm.test.cjs` (5 test). Shell: `/nha-may` không có menu nền tảng. Nhập liệu → nút "Mở cổng nhập liệu của nhà máy".
- Verify: `go vet/test` simulator ✓; `tsc` ✓, eslint file sửa ✓ (2 lỗi có sẵn ở `Shell.tsx` ThemeToggle/mobile), `node --test` 15 ✓, `npm run build` ✓; Chrome headless 1400/420 px với API live (chỉ đọc) ✓; feeder local: `draft` 09:30 trả P + 9 trường thời tiết ✓, 23:30 → "chỉ nhận kỳ 06:00–19:00" ✓, `submit` không khoá → 503 ✓.
- Commit `d6fa290`. Deploy: `make server-deploy SVC=simulator` ✓ (swarm cập nhật 2 lần, task cuối Running ổn định), live `draft` 09:30 ✓, `submit` 23:30 → báo cáo từ chối ✓; `make web-deploy` ✓ — `/nha-may`, `/nhap-lieu`, `/mo-hinh` 200, proxy `/api/v1/simulator` 200.

## Phiên 2026-12-10 (5) — Cổng nhà máy: chỉ mở kỳ đang diễn ra

- Mục tiêu: sửa UX cổng `/nha-may` theo phản hồi — nhà máy can thiệp **kỳ đang diễn ra** (14:10 → điền kỳ 14:00–14:30); nếu nhà máy gửi, feeder không dùng số của nó cho mốc đó. Không cho sửa kỳ cũ (kỳ đã kết thúc thuộc về hệ thống tự động).
- Skills: vercel-react-best-practices, frontend-design (đã nạp trong phiên).
- Feeder: `ParseSlot` nhận kỳ có đầu kỳ ≤ now < cuối kỳ + 2 phút (bấm sát giờ vẫn nhận); lỗi "chưa bắt đầu" / "đã kết thúc lúc …, chỉ nhận kỳ đang diễn ra". `resendRange` cũng bỏ qua kỳ nhà máy đã gửi (`f.hand`). `form_test.go` cập nhật.
- Web: `nha-may/page.tsx` viết lại — một thẻ "Kỳ HH:MM–HH:MM, đang diễn ra, còn N phút", trạng thái (đã gửi lúc … / nếu không gửi hệ thống sẽ gửi lúc …), P + Local/Remote + khí tượng, "Gửi kỳ"/"Gửi lại kỳ", "Điền số của hệ thống tự động"; ngoài 06:00–19:30 hiện "Ngoài giờ phát điện"; toast khi sang kỳ mới; danh sách hôm nay chỉ đọc (nhà máy / tự động / đang mở). Bỏ chọn ngày/kỳ, bảng dán Excel/CSV, dải tạm dừng (đã có ở Nhập liệu). `plantForm.ts`: `openSlot`, `plantDay`, `endMs`; bỏ `parseTable`, `hasEnded`.
- Verify: `go vet/test` ✓; `node --test` 5 ✓; `tsc` ✓; eslint ✓; `npm run build` ✓; Chrome headless 1400/420 ✓. Lưu ý: đồng hồ VM chậm ~1 giờ so với server/Vercel (06:15Z vs 07:17Z) — trang dùng giờ trình duyệt.
- Deploy (5): `make server-deploy SVC=simulator` ✓ — live `draft` kỳ 14:00 lúc 14:19 ✓, `draft` 10:00 → "kỳ 10:00 đã kết thúc lúc 10:30, chỉ nhận kỳ đang diễn ra" ✓ (thử `submit` lên live bị classifier chặn, không chạy); `make web-deploy` ✓ `/nha-may` 200.

## Phiên 2026-12-10 (6) — Lịch dữ liệu > 400 ngày; mốc chung trống

- Lỗi 1: Dữ liệu huấn luyện báo "khoảng ngày tối đa 400 ngày" — lịch hỏi `/reports/status` cho toàn bộ dữ liệu (04/2024 → nay ≈ 980 ngày). Reporting: `parseRange(r, maxDays)`; tổng hợp theo ngày (`status`, `export/status`, các bảng báo cáo ngày) tối đa 5×366 ngày, `compare` (theo mốc) giữ 400.
- Lỗi 2: "Sai số trên các mốc chung" trống — chọn một mô hình chưa có dự báo trong khoảng (vd `mv-D1-oracle`, n_forecast 0) làm giao rỗng → mọi ô "—" (live: n_common 0). `compare` và `scoreStreams` chỉ giao trên các đường đã có mốc được chấm; đường chưa có không tính (ghi chú tên ở dưới bảng). `scoreStreams` còn bỏ điểm chưa chấm của đường đó. Test mới trong `series.test.cjs`.
- Verify: reporting `go vet/test` ✓; `node --test lib/series.test.cjs` 4 ✓; tsc/eslint ✓; `npm run build` ✓.
- Deploy (6): `make server-deploy SVC=reporting` ✓ (task cũ giữ host port vài giây rồi task mới Running); live `/reports/status?from=2024-04-01&to=2026-12-10` 200 ✓; `compare` D1 03–09/12 + `mv-D1-oracle` → n_common 154 (trước: 0) ✓; `make web-deploy` ✓ `/mo-hinh`, `/du-bao`, `/nha-may` 200.

## Phiên 2026-12-14 — CI (GitHub Actions), image gắn tag commit, commit code vào lineage mô hình, pin thư viện Python

- Mục tiêu: đưa nền tảng từ MLOps mức 1 lên gần mức 2 (Google): mọi push/PR chạm `platform/` tự chạy kiểm thử thay cho `make test` chạy tay; image gắn tag theo commit thay vì `:latest`; mô hình train ra ghi lại commit mã nguồn.
- Skills: `vercel-react-best-practices` (sửa `Shell.tsx`, eslint config).
- Đối chiếu: repo GitHub (`main` = `eb7226d`) đã chứa đủ bản upload mới nhất (0009–0011, trainer, `/nha-may`) — không cần đồng bộ.
- CI `.github/workflows/platform-ci.yml` (job): `go` (6 module: `go mod tidy -diff`, build, vet, test), `python` (Python 3.11, cài bản pin, lấy `solarpower` công khai trên GitLab ở commit cố định `c647102`, pytest + `weather.py`/`training.py` tự kiểm + import `main`/`worker`), `web` (Node 22: eslint, tsc, `node --test`, `next build`), `migrations` (TimescaleDB 2.15.3-pg16 trống, áp 0001–0011 hai lần với `ON_ERROR_STOP`), `images` (7 image, chạy sau khi 4 job trên đạt; tag `ghcr.io/<owner>/tms-<svc>:<12 ký tự SHA>`, nhãn OCI revision; chỉ push GHCR khi push vào `main`, PR chỉ build).
- Mô hình nhóm (`extra_trees_oracle_weather.joblib`) không công khai → 4 test cần nó có `@needs_model` (`conftest.py`): CI báo skipped; `TMS_REQUIRE_MODEL=1` (dùng trong `make test`) biến thiếu file thành lỗi.
- Lineage: `tms-inference/Dockerfile` `ARG GIT_SHA` → `ENV TMS_BUILD_COMMIT` + nhãn revision; `training.code_commit()`: `TMS_CODE_COMMIT` (ghi đè tay, bỏ qua giá trị `unknown` mặc định của compose) → `TMS_BUILD_COMMIT` → `unknown`; ghi vào `model_versions.code_commit` (cột có từ 0001). `docker-compose.yml` truyền `GIT_SHA` cho build inference. Makefile: `GIT_SHA` = commit ngắn (+`-dirty` nếu `platform/` có thay đổi chưa commit); `images` gắn thêm tag `tms/<svc>:<GIT_SHA>`; `server-deploy` truyền `GIT_SHA` + gắn tag trên server (dịch vụ vẫn chạy `:latest` như cũ — chưa đổi cách deploy).
- Python: `requirements.in` (phụ thuộc trực tiếp) → `requirements.txt` khoá bằng `uv pip compile --python-version 3.11 --exclude-newer 2026-12-10` (ngày build image server gần nhất; numpy 2.4.6, pandas 3.1.2, scikit-learn 1.9.1); `requirements-dev.txt` (pytest 9.2.0).
- Sửa để CI xanh: `tms-reporting/go.mod` tidy (zerolog là phụ thuộc trực tiếp); eslint: tắt `no-require-imports` cho `*.test.cjs`; `Shell.tsx` bỏ 2 `setState` trong effect (menu mobile gắn với path đã mở; `useMounted` bằng `useSyncExternalStore`).
- `make test` = cùng bộ kiểm tra với CI (thêm `test_lifecycle.py`, go-kernel, gateway, web lint/tsc/test).
- Verify: `go mod tidy -diff`/build/vet/test 6 module ✓ (Go 1.26.0); pytest 20 ✓ + 4 skipped khi không có mô hình, 24 ✓ khi có (bản pin load được joblib của nhóm); `weather.py`, `training.py` demo ✓; `from main import _run_predict; import worker` ✓; eslint 0 lỗi, `tsc` ✓, `node --test` 18 ✓, `npm run build` ✓; migrations 0001–0011 ×2 trên TimescaleDB trống ✓; `docker build` inference với `GIT_SHA=test12345678` → `TMS_BUILD_COMMIT` + label đúng ✓; `actionlint` ✓.
- Chưa deploy; server không bị chạm.

## Phiên 2026-12-14 (2) — CD: tự triển khai image theo commit lên server sau khi CI xanh

- Mục tiêu: hoàn tất CI/CD (MLOps mức 2): khi `main` xanh, GitHub Actions SSH vào VPS bằng deploy key riêng, cập nhật service Swarm sang image GHCR theo commit, kiểm tra sức khoẻ, tự rollback khi lỗi. Không dùng mật khẩu root.
- Skills: không chạm code `tms-web`/DB (chỉ workflow + script triển khai).
- `.github/workflows/platform-cd.yml` (reusable + chạy tay): kiểm tra đủ secrets (`DEPLOY_HOST`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `GHCR_PULL_TOKEN`, tuỳ chọn `DEPLOY_USER`); SSH với host key ghim (`StrictHostKeyChecking yes`); đọc image đang chạy của 6 service → chỉ cập nhật service có mã đổi (`tms-<svc>` + go-kernel; inference kéo theo trainer), service chưa ở image CI thì cập nhật; dừng nếu giữa commit đang chạy và commit mới có đổi `db/migrations/` hoặc `docker-stack.yml` (trừ khi chạy tay với `force`); `docker login ghcr.io --password-stdin` trên server; chạy `cd-deploy.sh` qua `bash -s`; kiểm tra gateway công khai. Environment `production` (có thể thêm người duyệt). Chạy tay: `sha`, `services` (được kiểm tra thuộc danh sách), `force` → dùng để rollback về commit cũ.
- `platform-ci.yml`: job `deploy` sau `images`, chỉ khi push `main` và biến repo `CD_ENABLED == 'true'` (mặc định tắt).
- `tms-deploy/scripts/cd-deploy.sh` (chạy trên server): kéo trước mọi image (thiếu → không chạm gì) → `docker service update --with-registry-auth --update-failure-action rollback --update-monitor 20s` từng service, ghi image cũ → smoke check tối đa 240 s (`/health` 8080–8083, 8100, 8090, `/api/v1/site`, task Running) → lỗi thì `docker service rollback` mọi service đã cập nhật; ghi `/var/lib/tms-cd/deployments.log`.
- `tms-deploy/CD.md`: hướng dẫn tạo deploy key ed25519, `ssh-copy-id`, `restrict`, kiểm vân tay host key, PAT classic `read:packages`, thêm secrets, bật `CD_ENABLED`, lần deploy đầu, rollback.
- Verify: `actionlint` (+shellcheck) ✓, `shellcheck cd-deploy.sh` ✓; Swarm giả lập cục bộ (registry:2 + 7 service Python giả, cổng host như stack thật): A deploy v2 gateway+reporting → ok; B reporting `/health` 500 → smoke lỗi → rollback về v2, khoẻ lại ✓; C inference thoát ngay → Swarm tự quay lại, script dừng, trainer không bị chạm ✓; D tag không tồn tại → dừng ở bước pull ✓; E service lạ → từ chối ✓. Mỗi service ~35 s (monitor 20 s + stop-first).
- CI trên `main` sau PR #1 xanh (lần push đầu lên GHCR).
- Chưa chạy gì lên server: chờ user thêm secrets + bật `CD_ENABLED` + đồng ý lần deploy đầu.

## Phiên 2026-12-25 — Review toàn bộ web trước bảo vệ: polish chức năng, UI/UX, hiệu năng
- Mục tiêu: rà soát trang web live (desktop 1440 px + điện thoại 390 px, đọc lỗi console và thời gian từng API) và mã nguồn, sửa các điểm chưa hoàn thiện trong phạm vi quyển ĐATN; không thêm tính năng.
- Skills: `vercel-react-best-practices`, `web-design-guidelines`, `frontend-design`, `supabase-postgres-best-practices`.
- Hiệu năng: `tms-forecast` `runCols` — đếm `n_actual` của mỗi run nay có cận `valid_ts` (origin ± 2 ngày, trong horizon) nên TimescaleDB loại chunk lúc chạy; không có cận, mỗi run dò mọi chunk của `forecasts` và `measurements` (`/forecasts/runs?from=…&limit=500` của "Hoạt động hôm nay" mất 5,7 s trên live). Đo trên TimescaleDB 2.15.3 tạm (144 chunk, 6.724 run, 213.472 dòng): 1,2 s → 0,18 s (có `from`), 5,8 s → 1,6 s (không `from`); `n_actual` cũ và mới trùng 6.724/6.724 run. Kiểm tra trên API live (chỉ đọc, 46 run mọi sản phẩm/mục đích): mọi bước nằm trong (origin, origin + horizon×30′].
- Web — lỗi: `/nha-may` lỗi hydration React #418 (giờ render lúc build ≠ giờ trình duyệt) → đọc đồng hồ chỉ ở trình duyệt (`useNow` của hooks); Tổng quan: link "Việc tự động bị lỗi" trỏ `?tab=lich` (không tồn tại) → `?tab=tu-dong`; thẻ "Hôm qua" ghi ngày thiếu dự báo là "tạm tính" → `StatusBadge` (chuyển sang `components/StatusBadge.tsx`); nạp Excel không làm mới số liệu/nguồn/báo cáo → invalidate; ví dụ curl ở Nhập liệu in đường dẫn tương đối (giữ text SSR) → lấy origin ở trình duyệt; Nhập liệu tràn ngang trên điện thoại (grid item `min-w-0`, cột Ý nghĩa `min-w-56`, `CardHeader` cho action xuống dòng).
- Web — nội dung: bỏ tên nhà máy ở mô tả Mô hình (quyển ẩn danh); thẻ "Nguồn mô phỏng (demo)/hệ thống giả" → "Luồng số liệu của nhà máy" (số đo SCADA, ngoài khoảng đo thì ước tính từ kỳ tương tự — đúng với mã); số thập phân kiểu Việt (0,1 thay 0.1; PSI; KB); mã job UUID rút còn 8 ký tự; `openmeteo` → Open-Meteo; mô tả sản phẩm viết hoa đầu câu (`productHint`); trang Dữ liệu bỏ chữ "định dạng dd/MM/yyyy", nhãn trục `dd/MM HH:mm`; thanh tiêu đề không còn ghi "Tổng quan" ở trang lạ.
- Web — biểu đồ: `ChartLegend` vẽ chú giải đúng loại nét (khoảng P10–P90 là mảng mờ, Thực tế có chấm, mô hình khác nét đứt); biểu đồ cột tô theo kết quả có chú giải "Đạt ngưỡng / Vượt ngưỡng / Thiếu dự báo" thay vì một ô màu xanh; mốc ngày dưới lịch đạt/vượt giảm một nửa trên điện thoại.
- Web — toàn app: tiêu đề tab theo trang (`layout.tsx` từng route, template "%s · Dự báo điện mặt trời"); `not-found.tsx` và `error.tsx` tiếng Việt (nút "Tải lại phần này", prop `retry` của Next 16.3); thông báo mất kết nối máy chủ dưới thanh tiêu đề; health dùng chung query `bounds` (bớt 1 request mỗi trang); `color-scheme` cho giao diện tối; `app/icon.svg` (biểu tượng mặt trời) thay favicon mặc định của Next, xoá 5 SVG mẫu trong `public/`, thêm `robots.txt` chặn lập chỉ mục; `Link` không bọc `Button` nữa (`lib/button.ts` → `buttonClass`, dùng được ở server component).
- Verify: `go build/vet` 6 module ✓, `go test` forecast ✓ (cần `GOPROXY=https://proxy.golang.org` vì `go.googlesource.com` bị chặn ở môi trường này); `tsc` ✓, `eslint .` 0 lỗi, `node --test` 20 ✓, `npm run build` ✓; chạy bản build (proxy `/api` → Vercel live, chỉ đọc) và chụp 9 trang × 2 khổ: không còn lỗi console (trừ 404 của chính trang lạ), không tràn ngang. Python không đổi; không có `.venv`/mô hình ở môi trường này nên `_run_predict` để CI chạy.
- Chưa deploy: merge vào `main` sẽ tự deploy `forecast` qua CD; web cần `make web-deploy`. Còn lại cần quyết định của user: tên nguồn API `demo-feeder` (bảng `api_clients` trên server) vẫn hiện ở Trực tiếp và Nhập liệu.

## Phiên 2026-12-25 (2) — Bộ lọc, tìm kiếm, dropdown đồng bộ; cache trình duyệt và gateway
- Mục tiêu (user): kiểm tra lại filter, search, date picker, select box; ô tìm kiếm ở Dữ liệu không chạy đúng; dropdown lệch, không cân xứng; thêm cache để biểu đồ/API không bị gọi lại nhiều lần.
- Skills: `vercel-react-best-practices`, `frontend-design`, `web-design-guidelines` (đã nạp trong phiên).
- Deploy của PR #3 (đầu phiên): CD cập nhật `tms_forecast` 2098abc, smoke check đạt; web lên Vercel bằng token user lưu làm network secret cho `api.vercel.com` (`vercel deploy --prod` từ bản `git archive` của `main`, `.vercel/project.json` trỏ project tms-web).
- Tìm kiếm: Dữ liệu so chuỗi với `ts` UTC thô của API (`2026-12-25T03:30:00Z`) và số `13.978`, nên gõ đúng cái bảng hiển thị ("10:30", "24/12", "13,98") không ra. `lib/search.ts` (mới): gập dấu tiếng Việt (đ → d), mọi từ phải khớp, chỉ mục dựng một lần khi dữ liệu đổi; Dữ liệu tìm theo giờ VN, `dd-MM`, công suất dạng 13,98 và 13.98, GHI, nguồn; danh sách phiên bản mô hình tìm thêm theo vai trò và dữ liệu huấn luyện; phiên bản dữ liệu tìm thêm theo ngày. `useDeferredValue` cho ô tìm; Esc xoá; đếm "x / y dòng khớp"; bảng rỗng ghi "Không có dòng nào khớp …".
- Dữ liệu: đổi ngày là tải ngay như các trang khác (bỏ nút "Tải dữ liệu", thêm khoảng nhanh 7 ngày/30 ngày/Tháng này/Tháng trước; khoá lưu mới `du-lieu:range:v2`, `du-lieu:table:v2`); bỏ khung trống mỗi lần làm mới nền (trước đây skeleton theo `isFetching`).
- Đồng bộ control: `inputCls` dùng chung (cao 40 px, viền, hover, focus, disabled); ô tìm kiếm cao 40 px như select/ô ngày (trước 36 px nên lệch hàng); `select.select-field` tự vẽ mũi tên ở đúng chỗ, cỡ, màu của biểu tượng lịch thay mũi tên trình duyệt sát viền; chọn số dòng/trang dùng `Select`; hai ô ngày (`RANGE_FIELD`, `RANGE_INPUT`) chung một hàng trên điện thoại ở Báo cáo, Dữ liệu, So sánh dự báo, Dữ liệu huấn luyện; `Field` nhận `className`.
- Cache trình duyệt (TanStack Query): mặc định `staleTime` 30 s, `gcTime` 10 phút (về lại trang vẽ ngay, không gọi lại); số đo trang live `staleTime` 15 s thay 0 (Trực tiếp từng gọi 4 API hai lần trong 1,5 s); `placeholderData` giữ kết quả cũ, làm mờ (`Busy`) khi đổi ngày ở Báo cáo (sai số, hiện trạng, tuần/tháng, mục tiêu), So sánh dự báo, Dữ liệu; đổi sản phẩm thì không giữ (khác bố cục); danh sách huấn luyện giữ `staleTime` 0; bỏ hook `useForecastRuns` không dùng. Đo bản build cục bộ cùng lối đi qua 9 trang: 39 → 27 request, quay lại Tổng quan/Trực tiếp/Báo cáo không gọi lại.
- Cache gateway (`tms-gateway/internal/cache`, mới): GET của reports 30 s, forecasts 20 s, measurements 15 s, sources/status 15 s, ingest/jobs (đúng đường dẫn, không gồm `/{id}`) 15 s, ingest/contract 5 phút, weather/coverage 1 phút; POST/PUT/DELETE qua gateway xoá cache (generation: câu trả lời lấy trước lúc ghi không được lưu); request giống nhau đến cùng lúc chờ chung một lần gọi service; chỉ lưu 200 ≤ 8 MiB, tối đa 512 mục; header `X-Cache: MISS|HIT|SHARED` + `Age`; tắt bằng `TMS_API_CACHE=off`. Thay đổi không đi qua gateway (luồng số liệu, lịch phát hành, chốt ngày) trễ tối đa bằng TTL.
- `tms-forecast`: `GET /forecasts/runs?actuals=0` bỏ phép đếm `n_actual` từng run (nhật ký "Hoạt động hôm nay" không dùng nó; vẫn 1,5–3 s trên live dù đã có cận thời gian).
- Quyển ĐATN: mục giao diện nói "cached hooks … every action invalidates the data it affects" (đúng); chưa có cache phía gateway → đề xuất thêm một câu khi user đồng ý.
- Verify: `go build/vet/test` 6 module ✓ (gateway 8 test mới, `-race -count=3` ✓); chạy gateway thật với service giả: MISS → HIT (giữ CORS, Content-Length), POST → MISS, `/schedules` không cache ✓; `node --test` 24 ✓ (search 4 mới), `tsc` ✓, `eslint .` 0 lỗi, `npm run build` ✓; Playwright trên bản build (proxy → Vercel live, chỉ đọc): "10:30" 3 dòng, "24/12" 27, "24/12 10:30" 1, "13,98"/"13.98" 1, Esc xoá, bấm 7 ngày tải 174 dòng không nháy skeleton, không lỗi console; chụp desktop/điện thoại/tối. Python không đổi.

## Phiên 2026-12-25 (3) — Bộ chọn mô hình cần so (So sánh dự báo)
- Mục tiêu (user): danh sách "Mô hình cần so" thô (mọi phiên bản một lưới checkbox, D có 21 bản); khi số mô hình tăng, nhiều bản lỗi/không đạt/cũ thì cần cách chọn gọn hơn; lưu trữ mô hình lâu dài cũng cần tính (đang chờ user chọn trên thẻ quyết định).
- Skills: `vercel-react-best-practices`, `frontend-design`, `web-design-guidelines` (đã nạp trong phiên).
- `app/du-bao/ModelPicker.tsx` (mới): nhóm Đang chạy (chính + song song, mặc định) / Chờ chạy song song / Thử nghiệm / Lưu trữ / Tất cả kèm số lượng; tìm theo mã, vai trò, dữ liệu, loại đầu vào (gập dấu, tìm xuyên nhóm); mỗi dòng có vai trò, sai số kiểm tra (đỏ khi vượt ngưỡng), khoảng dữ liệu học MM/yyyy; sắp xếp theo vai trò rồi mới nhất; 8 dòng rồi "Xem thêm"; ô đã chọn hiện thành thẻ có nút bỏ; nút "Chọn các mô hình đang chạy", "Bỏ chọn tất cả"; khi đủ 7 thì khoá các ô còn lại và nói lý do.
- Nhãn vai trò dùng chung `STAGE` của Mô hình (trước đây So sánh dự báo ghi "ứng viên", Mô hình ghi "chờ chạy song song").
- Ngưỡng in kiểu Việt (11,5% thay 11.5%) ở So sánh dự báo, Trực tiếp, đồng hồ sai số, Tổng quan MLOps.
- Số đo file mô hình của nhóm (project files): 32 MB (D), 125 MB (D1), 233 MB (D2); trainer lưu `joblib` compress=3 vào volume `/registry`, không có cơ chế dọn.
- Verify: `tsc` ✓, `eslint .` 0 lỗi, `node --test` 24 ✓, `npm run build` ✓; Playwright trên bản build (đọc API live): chọn nhanh 4 mô hình đang chạy, tìm "20261029" ra 2 bản ở nhóm khác, nhóm Thử nghiệm 8 dòng đầu; chụp desktop và điện thoại, không lỗi console.

## Phiên 2026-12-25 (4) — Dọn file mô hình cũ, giữ hồ sơ
- Mục tiêu (user chọn trên thẻ quyết định "Thêm, có xem trước"): giữ hồ sơ mọi phiên bản mãi mãi; chỉ dọn file của bản bị loại/thử nghiệm quá 30 ngày và bản lưu trữ ngoài 3 bản gần nhất mỗi kỳ; trang cho xem trước dung lượng, chỉ xoá khi người dùng bấm.
- Skills: `supabase-postgres-best-practices` (truy vấn audit_log một lượt, dùng chỉ mục (action, at)), `vercel-react-best-practices`, `frontend-design`.
- `tms-inference/retention.py` (mới): `plan()` thuần (luật trên), `storage()` (dung lượng từng file, dữ liệu đã chốt, ổ đĩa còn trống), `cleanup()` (khoá các dòng được chọn FOR UPDATE, tính lại luật, xoá file, ghi `audit_log` action `model.file.delete`). Chỉ file do nền tảng ghi (`<version>.joblib` trong `TMS_REGISTRY_DIR`) mới được dọn; file gốc của nhóm nghiên cứu và file một bản được giữ còn dùng thì không. "Bao lâu" tính từ lần đổi trạng thái gần nhất trong audit_log, không phải ngày tạo.
- `lifecycle.DEFAULTS["retention"] = {stale_days: 30, keep_retired: 3}` (lưu trong pipeline_settings, có kiểm tra khoảng). Không cần migration.
- API (inference, qua gateway `/api/v1/models/*`): `GET /models/storage`, `POST /models/storage/cleanup {versions}`. Chặn chạy lại bản đã dọn file: `promote` và chuyển sang shadow/candidate trả 409 (`db.FileRemoved`, kiểm tra trong cùng khoá dòng), `load_version` báo lỗi rõ (dự báo lại trả 400).
- Web: thẻ "Dung lượng file mô hình" ở Mô hình → Phiên bản mô hình (số liệu, luật, danh sách xem trước có ô bỏ chọn, nút "Dọn n file" có xác nhận); bảng phiên bản gắn "đã dọn file" và ẩn nút chạy song song/khôi phục; chọn tay mô hình chính bỏ các bản đã dọn; lịch sử ghi "Dọn file ..."; bộ chọn ở So sánh dự báo khoá bản đã dọn file và xếp chúng cuối nhóm. `fmtBytes` (1,8 GB) + test.
- Verify: pytest 32 ✓ (5 test mới), `python lifecycle.py` ✓, import main/worker ✓; DB TimescaleDB tạm với migrations 0001–0011 + uvicorn: storage đúng luật (bản bị loại 5 ngày trước dù tạo 60 ngày trước không bị dọn), cleanup xoá 4 file, bỏ qua mô hình chính và bản mới bị loại, promote bản đã dọn 409, chuyển shadow 409, predict 400, khôi phục bản còn file 200; EXPLAIN truy vấn audit_log dùng Index Scan 0,14 ms. Web: `tsc` ✓, `eslint .` 0, `node --test` 23 ✓, `npm run build` ✓; Playwright (API live + fixture cho /models/storage, POST bị chặn tại trình duyệt): xem trước 21 file, bỏ chọn 1 → "Dọn 20 file (1,9 GB)", bộ chọn khoá 4 bản đã dọn; desktop và điện thoại, không lỗi console.
