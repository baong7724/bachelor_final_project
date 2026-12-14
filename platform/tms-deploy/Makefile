.PHONY: up down migrate seed reseed api-key demo-reset demo-bootstrap weather-backfill gen test logs ps swarm-init images build deploy update stack-ps stack-rm stack-logs health server-sync server-deploy web-deploy

up:
	docker compose up --build -d

down:
	docker compose down -v

migrate:
	docker compose exec postgres psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -v pmax=40 -f /migrations/0001_init.sql || \
	  psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -v pmax=40 -f db/migrations/0001_init.sql
	docker compose exec postgres psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -v pmax=40 -f /migrations/0002_report_views.sql || \
	  psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -v pmax=40 -f db/migrations/0002_report_views.sql
	docker compose exec -T postgres psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -v pmax=40 -f - < db/migrations/0003_forecast_lineage.sql || \
	  psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -v pmax=40 -f db/migrations/0003_forecast_lineage.sql
	docker compose exec -T postgres psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -v pmax=40 -f - < db/migrations/0004_schedules_shadow.sql || \
	  psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -v pmax=40 -f db/migrations/0004_schedules_shadow.sql
	docker compose exec -T postgres psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -f - < db/migrations/0005_curtailment.sql || \
	  psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -f db/migrations/0005_curtailment.sql
	for m in 0006_intake 0007_products 0008_reports 0009_report_quality 0010_datasets 0011_lifecycle; do \
	  docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -f - < db/migrations/$$m.sql || \
	    psql "$${TMS_PG_DSN:-postgresql://tms:tms@localhost:5432/tms}" -v ON_ERROR_STOP=1 -f db/migrations/$$m.sql || exit 1; \
	done

seed:
	python scripts/seed_csv.py

# One-off fix for DBs seeded before 2026-10-30, which stored plant-local clock
# times as UTC (7 h off). Drops forecast runs issued against the shifted data,
# then re-seeds true instants. DESTRUCTIVE for seed_csv rows + all forecast runs.
reseed:
	docker exec -i $$(docker ps -q -f name=$(STACK)_postgres | head -1) psql -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -c "DELETE FROM forecast_runs"
	TMS_PG_DSN=$${TMS_PG_DSN:-postgresql://tms:tms@127.0.0.1:5432/tms} ../../.venv/bin/python scripts/seed_csv.py

# Machine key for the public ingest API (printed once). Demo login issues an admin token.
NAME ?= demo-feeder
api-key:
	@TOKEN=$$(curl -fsS -X POST http://127.0.0.1:8080/api/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"admin@local"}' | sed 's/.*"token":"\([^"]*\)".*/\1/'); \
	curl -fsS -X POST http://127.0.0.1:8080/api/v1/admin/api-clients -H "Authorization: Bearer $$TOKEN" \
	  -H 'Content-Type: application/json' -d '{"name":"$(NAME)"}'; echo

# DESTRUCTIVE demo cut-over: drops every forecast, report, ingested measurement and demo
# weather; keeps the model registry and the Open-Meteo archive the demo weather is built from.
demo-reset:
	docker exec -i $$(docker ps -q -f name=$(STACK)_postgres | head -1) psql -v ON_ERROR_STOP=1 -U $${TMS_PG_USER:-tms} -d $${TMS_PG_DB:-tms} -c \
	  "DELETE FROM model_daily_scores; DELETE FROM daily_reports; DELETE FROM forecast_runs; DELETE FROM measurements; DELETE FROM ingestion_jobs; DELETE FROM dataset_versions d WHERE d.kind = 'measurements' AND NOT EXISTS (SELECT 1 FROM measurements m WHERE m.dataset_version = d.version); DELETE FROM weather_forecasts WHERE provider IN ('demo','solcast_replay'); UPDATE model_versions SET stage='retired' WHERE stage IN ('champion','shadow'); UPDATE forecast_schedules SET enabled=false, last_run_at=NULL, last_status=NULL, last_message=NULL"

# After demo-reset and with the feeder holding its key: onboard history, train, switch the timetable on.
demo-bootstrap:
	../../.venv/bin/python scripts/bootstrap_demo.py

# Archived Open-Meteo forecast vintages for backtests/training (2024-03 onward).
weather-backfill:
	curl -fsS -X POST http://127.0.0.1:8080/api/v1/weather/fetch -H 'Content-Type: application/json' \
	  -d '{"mode":"previous_runs","date_from":"2024-03-01","date_to":"2026-01-03"}'

gen:
	@echo "oapi-codegen + TS client generation — add when openapi.yaml stabilises"

# Same checks as CI (.github/workflows/platform-ci.yml). Locally the champion artefact
# must be present: TMS_REQUIRE_MODEL=1 turns its tests from "skipped" into failures.
test:
	cd ../tms-inference && TMS_REQUIRE_MODEL=1 ../../.venv/bin/python -m pytest -q && ../../.venv/bin/python weather.py && ../../.venv/bin/python training.py
	for m in tms-platform/go-kernel tms-ingestion tms-forecast tms-reporting tms-gateway tms-simulator; do (cd ../$$m && go vet ./... && go test ./...) || exit 1; done
	cd ../tms-web && npm run lint && npx tsc --noEmit && node --test lib/*.test.cjs components/*.test.cjs

logs:
	docker compose logs -f --tail=200

ps:
	docker compose ps

# --- Docker Swarm (persistence) ---
# Commit the images are built from (-dirty when platform/ has uncommitted changes).
# Passed to the inference build as GIT_SHA -> model_versions.code_commit, and used as
# an immutable image tag next to :latest.
GIT_SHA ?= $(shell sha=$$(git rev-parse --short=12 HEAD 2>/dev/null) && { git diff --quiet HEAD -- .. && echo $$sha || echo $$sha-dirty; } || echo unknown)
export GIT_SHA
STACK ?= tms
PW ?=
# Services that are built from source (have an image: tms/* in docker-compose.yml).
SVCS ?= ingestion inference forecast reporting gateway simulator web

swarm-init:
	docker swarm init 2>/dev/null || true

# Build every image via docker compose (single source of truth for build args +
# image tags). Swarm then deploys the exact same tms/*:latest images.
images build:
	docker compose build $(SVC)
	@for s in $(if $(SVC),$(SVC),$(SVCS)); do docker tag tms/$$s:latest tms/$$s:$(GIT_SHA) && echo ">> tms/$$s:$(GIT_SHA)"; done

deploy: swarm-init images
	set -a; [ -f .env ] && . ./.env; set +a; docker stack deploy -c docker-stack.yml $(STACK)

# Rebuild changed images and rolling-update the running services in place —
# no stack teardown, no downtime. `make update` does all; `make update SVC=gateway`
# does one. Uses --force so swarm redeploys even when the :latest tag is unchanged.
update: images
	@for s in $(if $(SVC),$(SVC),$(SVCS)); do \
	  echo ">> updating $(STACK)_$$s"; \
	  docker service update --image tms/$$s:latest --force $(STACK)_$$s || \
	    echo "!! $(STACK)_$$s not running — run 'make deploy' first"; \
	  if [ $$s = inference ]; then docker service update --image tms/inference:latest --force $(STACK)_trainer || true; fi; \
	done

# --- Production server (only these targets touch it) ---
SERVER ?= root@160.191.242.57
ROOT := /home/baonguyen-ctr/Documents/datn
SERVER_SVCS ?= ingestion inference forecast reporting gateway simulator

server-sync:
	rsync -az --exclude node_modules --exclude .next --exclude .vercel --exclude tsconfig.tsbuildinfo \
	  --exclude __pycache__ --exclude .pytest_cache --exclude tms-deploy/.env $(ROOT)/platform $(ROOT)/solarpower $(SERVER):$(ROOT)/
	rsync -azR $(ROOT)/./SolarPower/dataset/processed_nha_may/plant_power_30p.csv $(SERVER):$(ROOT)/

server-deploy: server-sync
	ssh $(SERVER) 'cd $(ROOT)/platform/tms-deploy && GIT_SHA=$(GIT_SHA) docker compose build $(if $(SVC),$(SVC),$(SERVER_SVCS)) && \
	  for s in $(if $(SVC),$(SVC),$(SERVER_SVCS)); do docker tag tms/$$s:latest tms/$$s:$(GIT_SHA); done && \
	  set -a && . ./.env && set +a && docker stack deploy -c docker-stack.yml $(STACK) && \
	  for s in $(if $(SVC),$(SVC),$(SERVER_SVCS)); do docker service update -d --image tms/$$s:latest --force $(STACK)_$$s; \
	    if [ $$s = inference ]; then docker service update -d --image tms/inference:latest --force $(STACK)_trainer; fi; done'

web-deploy:
	cd ../tms-web && vercel deploy --prod --yes --build-env API_PROXY_ORIGIN=http://$(lastword $(subst @, ,$(SERVER))):8080 --build-env NEXT_PUBLIC_API_BASE_URL=/

stack-ps:
	docker stack ps $(STACK)

stack-rm:
	docker stack rm $(STACK)

stack-logs:
	docker service logs $(STACK)_$(SVC) --tail 100

# Quick health probe of every exposed port (run after deploy/update).
health:
	@for p in 8080 8081 8082 8083 8100; do \
	  printf "gateway/svc :%s -> " $$p; curl -fsS -m 3 http://localhost:$$p/health || echo FAIL; echo; \
	done
	@printf "web :3000 -> "; curl -fsS -m 3 -o /dev/null -w "%{http_code}\n" http://localhost:3000 || echo FAIL
	@printf "site config -> "; curl -fsS -m 3 http://localhost:8080/api/v1/site || echo FAIL; echo
