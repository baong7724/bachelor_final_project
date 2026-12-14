#!/usr/bin/env bash
# Continuous deployment step, run ON THE SERVER by .github/workflows/platform-cd.yml:
#   ssh <server> 'bash -s -- <registry> <tag> <service>...' < cd-deploy.sh
#
# Rolls the Docker Swarm services of the running stack onto the images CI built for
# one git commit (<registry>/tms-<service>:<tag>), then smoke-checks the platform.
# Safe by construction:
#   1. every image is pulled first; if one is missing nothing is touched;
#   2. services are updated one by one (stop-first, host-mode ports); Swarm rolls a
#      service back by itself if its new task does not start (--update-failure-action);
#   3. after all updates, each service's /health and the gateway are probed; on any
#      failure every service updated by this run is rolled back to its previous image
#      and the run fails.
# Only images change: stack config (env, volumes), DB migrations and the web (Vercel)
# stay with `make server-deploy` / `make migrate` / `make web-deploy`.
# Every run is appended to /var/lib/tms-cd/deployments.log.
#
# Manual use on the server (same effect as the "platform-cd" workflow):
#   bash cd-deploy.sh ghcr.io/baong7724 3157af1deef7 gateway reporting
set -euo pipefail

REGISTRY=${1:?registry, e.g. ghcr.io/baong7724}
TAG=${2:?image tag (12-char commit)}
shift 2
SERVICES=("$@")
[ ${#SERVICES[@]} -gt 0 ] || { echo "no services given"; exit 2; }

STACK=${STACK:-tms}
SMOKE_TIMEOUT=${SMOKE_TIMEOUT:-240}   # inference loads the champion models on start
LOG_DIR=/var/lib/tms-cd
mkdir -p "$LOG_DIR"

declare -A PORT=([gateway]=8080 [ingestion]=8081 [forecast]=8082 [reporting]=8083 [inference]=8100 [simulator]=8090)
log() { printf '[cd %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
record() { printf '%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$TAG" "$1" "${SERVICES[*]}" >> "$LOG_DIR/deployments.log"; }

# Swarm services fed by one image: the trainer runs the inference image (worker.py).
swarm_services() {
  case "$1" in
    inference) echo "${STACK}_inference ${STACK}_trainer" ;;
    ingestion|forecast|reporting|gateway|simulator) echo "${STACK}_$1" ;;
    *) echo "unknown service: $1" >&2; return 1 ;;
  esac
}

# --- 1. pull everything before touching anything -------------------------------------
for svc in "${SERVICES[@]}"; do
  swarm_services "$svc" >/dev/null
  log "pull $REGISTRY/tms-$svc:$TAG"
  docker pull -q "$REGISTRY/tms-$svc:$TAG" >/dev/null
done

# --- 2. update, remembering what was running ------------------------------------------
declare -A PREVIOUS=()
UPDATED=()

rollback_all() {
  local s
  for s in "${UPDATED[@]}"; do
    log "rollback $s -> ${PREVIOUS[$s]}"
    docker service rollback --quiet "$s" >/dev/null 2>&1 \
      || docker service update --quiet --detach=false --with-registry-auth --image "${PREVIOUS[$s]}" "$s" >/dev/null \
      || log "!! rollback of $s failed, fix by hand"
  done
}

for svc in "${SERVICES[@]}"; do
  image="$REGISTRY/tms-$svc:$TAG"
  for s in $(swarm_services "$svc"); do
    PREVIOUS[$s]=$(docker service inspect "$s" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')
    log "update $s: ${PREVIOUS[$s]%@*} -> $image"
    if ! docker service update --quiet --detach=false --with-registry-auth \
        --image "$image" \
        --update-failure-action rollback --update-monitor 20s \
        --rollback-monitor 20s "$s" >/dev/null \
      || [[ $(docker service inspect "$s" --format '{{if .UpdateStatus}}{{.UpdateStatus.State}}{{end}}') == rollback* ]] \
      || [[ $(docker service inspect "$s" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}') != "$image"* ]]; then
      log "!! $s did not start on $image (Swarm rolled it back)"
      rollback_all
      record "failed:update:$s"
      exit 1
    fi
    UPDATED+=("$s")
  done
done

# --- 3. smoke check -------------------------------------------------------------------
probe() {
  local svc port s state
  curl -fs -m 5 "http://127.0.0.1:8080/api/v1/site" >/dev/null || return 1
  for svc in "${!PORT[@]}"; do
    port=${PORT[$svc]}
    curl -fs -m 5 "http://127.0.0.1:$port/health" >/dev/null || return 1
  done
  for s in "${UPDATED[@]}"; do
    state=$(docker service ps "$s" --filter desired-state=running --format '{{.CurrentState}}' | head -1)
    [[ $state == Running* ]] || return 1
  done
}

smoke() {
  local deadline=$((SECONDS + SMOKE_TIMEOUT))
  until probe; do
    if [ $SECONDS -ge $deadline ]; then return 1; fi
    sleep 5
  done
}

log "smoke check (up to ${SMOKE_TIMEOUT}s)"
if ! smoke; then
  log "!! smoke check failed on $TAG"
  rollback_all
  if smoke; then log "previous images healthy again"; else log "!! still unhealthy after rollback"; fi
  record "failed:smoke"
  exit 1
fi

record ok
log "deployed $TAG: ${SERVICES[*]}"
for s in "${UPDATED[@]}"; do
  printf '  %-16s %s\n' "$s" "$(docker service inspect "$s" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' | sed 's/@.*//')"
done
