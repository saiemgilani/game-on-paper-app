#!/usr/bin/env bash
# gop-api-deploy.sh: the API host's side of .github/workflows/deploy.yml, run as gop-api in /home/gop-api after
# the workflow uploads docker-compose.yml (the new image), .env and this script. Usage: gop-api-deploy.sh MODE
#   bluegreen  bring up the idle slot, check it, point nginx at it (gop-api-switch), drain and stop the old slot
#   legacy     the path before blue/green: compose down, then up, on 127.0.0.1:3000/3001 (the rollback switch)
#   auto       bluegreen once the host setup (setup-blue-green.sh) has moved nginx's upstreams to gop-api-switch,
#              legacy before that
#   start|stop gop-api.service's boot and shutdown commands once the setup is done
# DRY_RUN=1 runs the read-only checks and prints each change instead of making it.
#
# Slots: blue = 127.0.0.1:3000/3001, compose project gop-api-blue (the pre-blue/green project gop-api also counts
# as blue); green = 127.0.0.1:3010/3011, project gop-api-green. A slot runs from its own copy of the compose file and
# .env, and a reboot starts the containers that exist without recreating them, so it never picks up an image a failed
# deploy uploaded.
# Anything that fails before nginx switches leaves the old slot serving and tears the new one down; an interruption
# after the switch (a dropped SSH session, a cancel) still drains and removes the old slot.
set -euo pipefail

DIR=${GOP_API_DIR:-/home/gop-api}
SWITCH=${GOP_API_SWITCH:-/usr/local/sbin/gop-api-switch}
SLOT_FILE=${GOP_API_SLOT_FILE:-/var/lib/gop-api/active-slot}
NGINX_SITE=${GOP_API_NGINX_SITE:-/etc/nginx/sites-enabled/api.gameonpaper.com}
NGINX_UPSTREAMS=${GOP_API_NGINX_UPSTREAMS:-/etc/nginx/gop-api-upstream.conf}
MEMINFO=${GOP_API_MEMINFO:-/proc/meminfo}
# A second slot has to fit beside the serving one at its full memory limits (docker-compose.do.yml mem_limit: heavy
# 5632 + light 1792 MiB), plus 512 MiB for the rest of the host. The serving slot's own growth is held by its limits:
# two slots at their limits fit the droplet. test_blue_green.sh fails when this and the compose limits drift apart.
MIN_AVAIL_MB=${GOP_API_MIN_AVAIL_MB:-7936}
# How long the old slot may keep requests nginx already sent it. nginx gives up on an upstream that sends nothing for
# 120 s (proxy_read_timeout, conf.d/proxy-common.conf) and a /process call takes seconds, so this covers any request
# that is still making progress; a stuck one is cut off when the old slot stops (gunicorn's own timeout never reaps a
# stuck gthread worker, python/gunicorn.conf.py).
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
  local has_switch=0
  if grep -Fqs "include $NGINX_UPSTREAMS;" "$NGINX_SITE"; then
    has_switch=1
    # The switch to blue at the end must be able to run, or nginx is left on a slot this run removes: prove the sudo
    # rule and the helper before any downtime (render is read-only).
    sudo -n "$SWITCH" render blue > /dev/null \
      || die "cannot run 'sudo -n $SWITCH' (the sudo rule or the helper): nothing was taken down"
  fi
  # pull with the old containers still serving: a failure (disk, registry) stops here with nothing down
  run dc gop-api pull
  # After the blue/green setup the blue slot may hold 3000/3001: it goes first (the down/up outage of a legacy
  # deploy). A serving green slot stays up until nginx points at the new gop-api, so a failed switch leaves it serving.
  down_project gop-api-blue
  run dc gop-api down -t 35 --remove-orphans || true
  local avail
  avail=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$MEMINFO")
  if [ "${avail:-0}" -lt "$MIN_AVAIL_MB" ] && [ -n "$(docker ps -q --filter label=com.docker.compose.project=gop-api-green)" ]; then
    # no room for green and the new gop-api together: green goes first, as legacy deploys always did (an outage)
    log "only ${avail:-?} MB available: stopping the green slot before gop-api starts"
    down_project gop-api-green
  fi
  # no --pull always: the image is local, and a second pull could race a compose file a later run rewrote
  run dc gop-api up -d
  run dc gop-api ps
  check_pools gop-api
  if [ "$has_switch" = 1 ]; then
    # the setup moved nginx's upstreams to gop-api-switch: 3000/3001 is blue, point nginx there and record it
    if ! run sudo -n "$SWITCH" blue; then
      # what nginx serves now: the helper put the previous upstream file back, unless it could not (its pending mark)
      [ ! -e "$SLOT_FILE.pending" ] \
        || die "the API is up on 3000/3001 but the nginx switch failed and could not be undone: what nginx serves is unknown; check it, then run 'sudo $SWITCH blue'"
      if [ "$(upstream_slot)" = green ] && [ -z "$(docker ps -q --filter label=com.docker.compose.project=gop-api-green)" ]; then
        die "the API is up on 3000/3001 but nginx could not be pointed at it and still points at the green slot, which is stopped: the API is down until 'sudo $SWITCH blue' works"
      fi
      die "the API is up on 3000/3001 but nginx could not be pointed at it (it still serves the $(upstream_slot) slot): run 'sudo $SWITCH blue'"
    fi
  fi
  down_project gop-api-green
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

# the slot the upstream file names (gop-api-switch writes it, and puts it back when a switch fails)
upstream_slot() { awk '$1 == "#" && $2 == "slot:" { print $3; exit }' "$NGINX_UPSTREAMS" 2>/dev/null || true; }

# drain the old slot, then remove it, unless nginx no longer serves $TARGET (someone switched back by hand meanwhile,
# or a switch is pending): then both stay up for a person to look at, and it returns 1
retire_old() {
  local p
  drain "$ACTIVE" || true
  if [ "$DRY_RUN" != 1 ] && { [ "$(upstream_slot)" != "$TARGET" ] || [ -e "$SLOT_FILE.pending" ]; }; then
    echo "::warning::nginx no longer serves $TARGET as recorded: leaving the $ACTIVE slot up beside it; check nginx" || true
    return 1
  fi
  for p in $(slot_projects "$ACTIVE"); do
    # the new slot serves and passed every check: a failure here leaves the old slot running, worth a look, not a red deploy
    down_project "$p" || echo "::warning::could not remove $p; the $ACTIVE slot is still running beside $TARGET" || true
  done
}

PHASE=""; TARGET=""; ACTIVE=""
# On the way out before the switch, for any reason (a failed check, a dropped SSH session, a cancelled run), the new
# slot goes: it serves nothing, and left up it would hold ~5 GB the next deploy needs. Decided on PHASE, not on the
# exit status, which is 0 when a signal ends the script.
on_exit() {
  local rc=$?
  trap '' PIPE HUP TERM INT
  # the runner is gone: what is left goes to a log on the host
  case "$rc" in 129|141) exec >> "$DIR/gop-api-deploy.log" 2>&1; log "$(date -u +%FT%TZ) the SSH session ended (exit $rc)" ;; esac
  # A signal that lands as gop-api-switch returns runs this before PHASE moves on. A switch still marked pending: nobody
  # knows what nginx serves, so both slots stay up. The upstream file naming $TARGET with no mark: the switch finished
  # (the helper clears the mark only once the reload took), so this is the after-switch cleanup below.
  if [ "$PHASE" = before-switch ] && [ -e "$SLOT_FILE.pending" ]; then
    log "a switch to $TARGET is pending: leaving both slots up" || true
    PHASE=unknown
  elif [ "$PHASE" = before-switch ] && [ "$(upstream_slot)" = "$TARGET" ]; then
    PHASE=switched
  fi
  if [ "$PHASE" = before-switch ]; then
    PHASE=cleanup
    log "stopped before the nginx switch: the old slot still serves; removing the $TARGET slot" || true
    local p
    for p in $(slot_projects "$TARGET"); do down_project "$p" || true; done
    [ "$rc" -ne 0 ] || rc=1
  fi
  # After the switch the new slot serves and the old one only finishes what nginx already sent it: an interruption
  # there (the runner's SSH session gone, a cancel) still drains and removes the old slot, so both are not left up.
  # The signals stay ignored from here, and what docker runs inherits that.
  if [ "$PHASE" = switched ]; then
    PHASE=cleanup
    log "stopped after the nginx switch: $TARGET serves; draining and removing the $ACTIVE slot" || true
    retire_old || true
    [ "$rc" -ne 0 ] || rc=1
  fi
  exit "$rc"
}

bluegreen() {
  [ -x "$SWITCH" ] || die "blue/green is not set up on this host (no $SWITCH): run scripts/api-host/setup-blue-green.sh, or deploy with DEPLOY_MODE=legacy"
  local active target tp avail port rc p
  # the helper cross-checks the site file, its upstream file and the slot file, and refuses when they disagree
  active=$(sudo -n "$SWITCH" check) || die "gop-api-switch check failed (see above): nothing was changed"
  case "$active" in blue|green) ;; *) die "unexpected active slot '$active'" ;; esac
  target=$(other "$active"); tp=gop-api-$target
  log "nginx serves $active; deploying to $target (127.0.0.1:$(heavy_port "$target") and :$(light_port "$target"))"

  TARGET=$target; ACTIVE=$active; PHASE=before-switch
  # Leftovers of an interrupted run go first, before the memory check they would fail. Safe: the check above proved
  # nginx's files point at $active, and gop-api-switch only reports a switch done once the reload took.
  for p in $(slot_projects "$target"); do down_project "$p"; done
  avail=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$MEMINFO")
  [ "${avail:-0}" -ge "$MIN_AVAIL_MB" ] || die "only ${avail:-?} MB of memory available and a second slot needs ${MIN_AVAIL_MB}: the $active slot still serves"
  prepare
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
  rc=0; run sudo -n "$SWITCH" "$target" "$active" || rc=$?
  case "$rc" in
    0) ;;
    1) die "the nginx switch failed and was undone: $active still serves" ;;
    *) PHASE=unknown; die "the nginx switch failed and could not be undone: both slots are left up; check nginx now" ;;
  esac
  PHASE=switched
  log "nginx serves $target"

  # a red deploy when nginx was switched away meanwhile: what serves is not what this run deployed
  retire_old || { PHASE=finished; die "nginx stopped serving $target during the drain: both slots are left up"; }
  PHASE=finished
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
if [ "$DRY_RUN" != 1 ]; then
  # one at a time on the host, whoever starts it (the workflow queues its own runs): a deploy refuses to wait, and
  # gop-api.service's start/stop waits up to a minute (inside systemd's 90 s) rather than act under a running deploy
  exec 9>"$DIR/.gop-api-deploy.lock"
  case "$MODE" in
    start|stop) flock -w 60 9 || die "a deploy held the lock for a minute" ;;
    *) flock -n 9 || die "another gop-api-deploy.sh is running" ;;
  esac
fi
case "$MODE" in
  start) boot_start; exit 0 ;;
  stop) boot_stop; exit 0 ;;
  auto)
    # bluegreen once nginx's upstreams live in gop-api-switch's file; a host where that check then fails (an
    # interrupted switch) stops there, loudly, rather than falling back to a legacy run that would take the API down
    if [ -x "$SWITCH" ] && grep -Fqs "include $NGINX_UPSTREAMS;" "$NGINX_SITE"; then MODE=bluegreen; else MODE=legacy; fi
    log "auto: $MODE" ;;
  bluegreen|legacy) ;;
  *) die "usage: $0 auto|bluegreen|legacy|start|stop" ;;
esac
# A dropped SSH session (SIGPIPE on the next write, or SIGHUP) or a cancelled run (TERM/INT) exits through on_exit,
# which removes a slot that never served. Trapped, not ignored: children keep the default SIGPIPE.
trap 'exit 129' HUP
trap 'exit 141' PIPE
trap 'exit 143' TERM INT
log "$(date -u +%FT%TZ) $MODE"
trap on_exit EXIT
"$MODE"
