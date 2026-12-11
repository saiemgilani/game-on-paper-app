#!/usr/bin/env bash
# gop-api-deploy.sh: the API host's side of .github/workflows/deploy.yml, run as gop-api in /home/gop-api after
# the workflow uploads docker-compose.yml (the new image), .env and this script. Usage: gop-api-deploy.sh MODE
#   bluegreen  bring up the idle slot, check it, point nginx at it (gop-api-switch), drain and stop the old slot
#   legacy     the path before blue/green: compose down, then up, on 127.0.0.1:3000/3001 (the rollback switch)
#   auto       bluegreen once the host setup (setup-blue-green.sh) is complete, i.e. `gop-api-switch check` passes;
#              legacy otherwise
#   start|stop gop-api.service's boot and shutdown commands once the setup is done
# DRY_RUN=1 runs the read-only checks and prints each change instead of making it.
#
# Slots: blue = 127.0.0.1:3000/3001, compose project gop-api-blue (the pre-blue/green project gop-api also counts
# as blue); green = 127.0.0.1:3010/3011, project gop-api-green. A slot runs from its own copy of the compose file and
# .env, and a reboot starts the containers that exist without recreating them, so it never picks up an image a failed
# deploy uploaded.
# Anything that fails before nginx switches leaves the old slot serving and tears the new one down.
set -euo pipefail

DIR=${GOP_API_DIR:-/home/gop-api}
SWITCH=${GOP_API_SWITCH:-/usr/local/sbin/gop-api-switch}
SLOT_FILE=${GOP_API_SLOT_FILE:-/var/lib/gop-api/active-slot}
NGINX_SITE=${GOP_API_NGINX_SITE:-/etc/nginx/sites-enabled/api.gameonpaper.com}
NGINX_UPSTREAMS=${GOP_API_NGINX_UPSTREAMS:-/etc/nginx/gop-api-upstream.conf}
MEMINFO=${GOP_API_MEMINFO:-/proc/meminfo}
# A second pair has to fit beside the serving one: heavy ~4.4 GiB + light ~1.0 GiB on 2026-12-10, plus headroom.
MIN_AVAIL_MB=${GOP_API_MIN_AVAIL_MB:-6144}
# No request outlives nginx's proxy_read_timeout (120 s, conf.d/proxy-common.conf) or gunicorn's timeout (120 s,
# python/gunicorn.conf.py), so the old slot has drained by then.
DRAIN_MAX=${GOP_API_DRAIN_MAX:-125}
HEALTH_TRIES=${GOP_API_HEALTH_TRIES:-36}
POLL=${GOP_API_POLL_SECONDS:-5}
DRY_RUN=${DRY_RUN:-0}
MODE=${1:-auto}

log() { echo "[gop-api-deploy] $*"; }
die() { echo "::error::$*" >&2; exit 1; }
run() { if [ "$DRY_RUN" = 1 ]; then echo "DRY-RUN: $*"; else "$@"; fi; }

other() { if [ "$1" = green ]; then echo blue; else echo green; fi; }
heavy_port() { if [ "$1" = green ]; then echo 3010; else echo 3000; fi; }
light_port() { if [ "$1" = green ]; then echo 3011; else echo 3001; fi; }
# the compose projects that can hold a slot's ports
slot_projects() { if [ "$1" = green ]; then echo gop-api-green; else echo gop-api-blue gop-api; fi; }
project_slot() { if [ "$1" = gop-api-green ]; then echo green; else echo blue; fi; }
project_file() { if [ "$1" = gop-api ]; then echo docker-compose.yml; else echo "docker-compose.${1#gop-api-}.yml"; fi; }
project_env() { if [ "$1" = gop-api ]; then echo .env; else echo ".env.${1#gop-api-}"; fi; }

# dc PROJECT ARGS...: docker compose for one project, on its slot's ports
dc() {
  local p=$1 s; shift
  s=$(project_slot "$p")
  HEAVY_PORT=$(heavy_port "$s") LIGHT_PORT=$(light_port "$s") \
    docker compose -p "$p" -f "$(project_file "$p")" --env-file "$(project_env "$p")" "$@"
}
project_ids() { docker ps -aq --filter "label=com.docker.compose.project=$1"; }

# stop and remove a project's containers; 35 s covers gunicorn's graceful_timeout (30 s)
down_project() {
  local p=$1 ids
  ids=$(project_ids "$p")
  [ -n "$ids" ] || return 0
  if [ -f "$(project_file "$p")" ]; then
    run dc "$p" down -t 35 --remove-orphans
  else
    # shellcheck disable=SC2086  # one id per word
    run docker rm -f $ids
  fi
}

restart_count_zero() {
  local rc
  rc=$(docker inspect -f '{{.RestartCount}}' "$(dc "$1" ps -q "$2")")
  [ "$rc" = 0 ] || { dc "$1" logs --tail 50; die "$1 $2 restarted $rc times during the deploy; deploy-web is skipped"; }
}

# check_pools PROJECT: both pools healthy, published where nginx expects them, answering, and never restarted
check_pools() {
  local p=$1 s svc port cid st pub i
  s=$(project_slot "$p")
  for svc in python python-light; do
    if [ "$svc" = python ]; then port=$(heavy_port "$s"); else port=$(light_port "$s"); fi
    if [ "$DRY_RUN" = 1 ]; then
      echo "DRY-RUN: wait for $p $svc to be healthy on 127.0.0.1:$port with no restarts"
      continue
    fi
    cid=$(dc "$p" ps -q "$svc")
    [ -n "$cid" ] || { dc "$p" logs --tail 50; die "$p has no $svc container"; }
    # compose healthcheck: 20 s start period + 60 s interval
    for i in $(seq 1 "$HEALTH_TRIES"); do
      st=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo missing)
      log "$p $svc health: $st"
      [ "$st" = healthy ] && break
      case "$st" in exited|dead|missing) dc "$p" logs --tail 50; die "$p $svc is $st" ;; esac
      [ "$i" -lt "$HEALTH_TRIES" ] || { dc "$p" logs --tail 50; die "$p $svc not healthy after $((HEALTH_TRIES * POLL))s"; }
      sleep "$POLL"
    done
    # The health check runs inside the container, so it passes even if the published port is wrong.
    pub=$(dc "$p" port "$svc" 5000)
    [ "$pub" = "127.0.0.1:$port" ] || die "$p $svc published on '$pub', nginx expects 127.0.0.1:$port"
    # 30 s: the heavy pool runs one request per worker, so this can wait behind a game
    curl -fsS -m 30 -o /dev/null "http://127.0.0.1:$port/healthcheck" || die "127.0.0.1:$port not answering"
    # restart: unless-stopped resets health to "starting" after a crash, so a pool that crashed once and came back
    # healthy would pass the loop above
    restart_count_zero "$p" "$svc"
  done
  [ "$DRY_RUN" = 1 ] && return 0
  # once more for both, after the light pool's wait: the heavy pool could have restarted since
  restart_count_zero "$p" python
  restart_count_zero "$p" python-light
}

prepare() {
  log "disk before: $(df -h / | tail -1)"
  # Free space before pulling, touching nothing that runs: stopped containers, build cache, and images no container
  # references (the serving slot's image is referenced). Keeping every old tagged image filled the disk on 2026-08-31.
  run docker container prune -f
  run docker image prune -af
  run docker builder prune -af
  # The pool split needs nginx's api_light upstream and heavy_q bound (ClaudeCowork tools/gop-monitoring,
  # game-on-paper-app#734); after the blue/green setup the upstreams live in gop-api-switch's file.
  grep -qs 'upstream api_light' "$NGINX_SITE" "$NGINX_UPSTREAMS" \
    || die "nginx has no api_light upstream: deploy the tools/gop-monitoring nginx files first"
}

finish() {
  # the previous image is unreferenced now
  run docker image prune -af
  log "disk after: $(df -h / | tail -1)"
}

legacy() {
  prepare
  # pull with the old containers still serving: a failure (disk, registry) stops here with nothing down
  run dc gop-api pull
  # After the blue/green setup a slot may hold 3000/3001, or nginx may point at green: stop every project.
  local p
  for p in gop-api-green gop-api-blue; do down_project "$p"; done
  run dc gop-api down -t 35 --remove-orphans || true
  # no --pull always: the image is local, and a second pull could race a compose file a later run rewrote
  run dc gop-api up -d
  run dc gop-api ps
  check_pools gop-api
  if grep -Fqs "include $NGINX_UPSTREAMS;" "$NGINX_SITE"; then
    # the setup moved nginx's upstreams to gop-api-switch: 3000/3001 is blue, point nginx there and record it
    run sudo -n "$SWITCH" blue || die "the API is up on 3000/3001 but nginx could not be pointed at it: run 'sudo $SWITCH blue'"
  fi
  finish
}

# wait until nothing is connected to the old slot's ports: nginx's old workers finish their requests and exit
drain() {
  local h l n waited=0
  h=$(heavy_port "$1"); l=$(light_port "$1")
  if [ "$DRY_RUN" = 1 ]; then
    echo "DRY-RUN: wait up to ${DRAIN_MAX}s for connections to 127.0.0.1:$h and :$l to end"
    return 0
  fi
  while :; do
    n=$(ss -Htn state established "( dport = :$h or dport = :$l )" | wc -l)
    if [ "$n" -eq 0 ]; then log "the $1 slot drained after ${waited}s"; return 0; fi
    if [ "$waited" -ge "$DRAIN_MAX" ]; then
      echo "::warning::$n connections still open to the $1 slot after ${waited}s; stopping it anyway"
      return 0
    fi
    sleep "$POLL"; waited=$((waited + POLL))
  done
}

PHASE=""; TARGET=""
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$PHASE" = before-switch ]; then
    log "failed before the nginx switch: the old slot still serves; removing the $TARGET slot"
    local p
    for p in $(slot_projects "$TARGET"); do down_project "$p" || true; done
  fi
}

bluegreen() {
  [ -x "$SWITCH" ] || die "blue/green is not set up on this host (no $SWITCH): run scripts/api-host/setup-blue-green.sh, or deploy with DEPLOY_MODE=legacy"
  local active target tp avail port rc p
  # the helper cross-checks the site file, its upstream file and the slot file, and refuses when they disagree
  active=$(sudo -n "$SWITCH" check) || die "gop-api-switch check failed (see above): nothing was changed"
  case "$active" in blue|green) ;; *) die "unexpected active slot '$active'" ;; esac
  target=$(other "$active"); tp=gop-api-$target
  log "nginx serves $active; deploying to $target (127.0.0.1:$(heavy_port "$target") and :$(light_port "$target"))"

  avail=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$MEMINFO")
  [ "${avail:-0}" -ge "$MIN_AVAIL_MB" ] || die "only ${avail:-?} MB of memory available and a second slot needs ${MIN_AVAIL_MB}: nothing was changed"
  prepare

  TARGET=$target; PHASE=before-switch
  # leftovers of a failed run (nginx never pointed at the idle slot)
  for p in $(slot_projects "$target"); do down_project "$p"; done
  for port in "$(heavy_port "$target")" "$(light_port "$target")"; do
    [ -z "$(ss -Htln "( sport = :$port )")" ] || die "127.0.0.1:$port is in use by something outside the $target slot"
  done
  run cp docker-compose.yml "docker-compose.$target.yml"
  run install -m 600 .env ".env.$target"
  # pull with the old slot still serving: a failure (disk, registry) stops here
  run dc "$tp" pull
  run dc "$tp" up -d
  run dc "$tp" ps
  check_pools "$tp"

  # gop-api-switch rewrites the upstream file, runs nginx -t, records the slot and reloads; it undoes all of it
  # when a step fails (exit 1). Exit 2: it could not undo, so the state is unknown and nothing more is removed.
  rc=0; run sudo -n "$SWITCH" "$target" || rc=$?
  case "$rc" in
    0) ;;
    1) die "the nginx switch failed and was undone: $active still serves" ;;
    *) PHASE=unknown; die "the nginx switch failed and could not be undone: both slots are left up; check nginx now" ;;
  esac
  PHASE=switched
  log "nginx serves $target"

  drain "$active"
  for p in $(slot_projects "$active"); do
    # the new slot serves and passed every check: a failure here leaves the old slot running, worth a look, not a red deploy
    down_project "$p" || echo "::warning::could not remove $p; the $active slot is still running beside $target"
  done
  finish
}

# gop-api.service, after the setup: start the slot nginx serves; stop every project
boot_start() {
  local slot p
  slot=$(cat "$SLOT_FILE" 2>/dev/null || echo blue)
  case "$slot" in blue|green) ;; *) die "bad slot file $SLOT_FILE: '$slot'" ;; esac
  for p in $(slot_projects "$slot"); do
    if [ -n "$(project_ids "$p")" ] && [ -f "$(project_file "$p")" ]; then
      # --no-recreate: docker-compose.yml may name an image a failed deploy uploaded; start what was checked
      run dc "$p" up -d --no-recreate --remove-orphans
      return 0
    fi
  done
  # the containers were removed: recreate the slot from its compose file (pre-blue/green: the legacy project)
  if [ -f "$(project_file "gop-api-$slot")" ]; then run dc "gop-api-$slot" up -d --remove-orphans
  else run dc gop-api up -d --remove-orphans; fi
}
boot_stop() {
  local p ids
  for p in gop-api gop-api-blue gop-api-green; do
    ids=$(docker ps -q --filter "label=com.docker.compose.project=$p")
    # shellcheck disable=SC2086  # one id per word
    [ -z "$ids" ] || run docker stop -t 35 $ids
  done
}

cd "$DIR"
case "$MODE" in
  start) boot_start; exit 0 ;;
  stop) boot_stop; exit 0 ;;
  auto)
    if [ -x "$SWITCH" ] && sudo -n "$SWITCH" check >/dev/null; then MODE=bluegreen
    else
      MODE=legacy
      [ ! -e "$SWITCH" ] || echo "::warning::gop-api-switch is installed but its check fails (see above): legacy deploy"
    fi
    log "auto: $MODE" ;;
  bluegreen|legacy) ;;
  *) die "usage: $0 auto|bluegreen|legacy|start|stop" ;;
esac
if [ "$DRY_RUN" != 1 ]; then
  # one deploy at a time on the host, whoever starts it (the workflow queues its own runs)
  exec 9>"$DIR/.gop-api-deploy.lock"
  flock -n 9 || die "another gop-api-deploy.sh is running"
fi
trap on_exit EXIT
"$MODE"
