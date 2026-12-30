#!/usr/bin/env bash
# shellcheck disable=SC2015  # `check && check || fail` is the assertion form here
# shellcheck source-path=SCRIPTDIR
# Exercises gop-api-deploy.sh and gop-api-switch against stub docker/nginx/sudo/ss/curl/flock, in a temp dir:
# the slot logic, the order of up / switch / down, and what each failure leaves serving. No docker or nginx needed.
#   bash scripts/api-host/test_blue_green.sh
set -euo pipefail
# as root, gop-api-switch ignores the test paths and would rewrite the real nginx upstreams and slot file
[ "$(id -u)" != 0 ] || { echo "run as a normal user, never as root"; exit 1; }

HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
PASS=0

fail() { echo "FAIL: $*"; echo "--- calls"; cat "$T/calls" 2>/dev/null; echo "--- output"; cat "$T/out" 2>/dev/null; exit 1; }
ok() { PASS=$((PASS + 1)); echo "ok - $*"; }

mkdir -p "$T/bin" "$T/home" "$T/projects" "$T/etc"
# --- stubs: each logs its call to $T/calls ----------------------------------------------------------------------
cat > "$T/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB/calls"
proj_from_filter() { for a in "$@"; do case $a in label=com.docker.compose.project=*) echo "${a#*=*=}";; esac; done; }
case "$1" in
  ps) p=$(proj_from_filter "$@"); [ -f "$STUB/projects/$p" ] && echo "id-$p"; exit 0 ;;
  inspect)
    case "$*" in *RestartCount*) echo "${STUB_RESTARTS:-0}" ;; *Health*) echo "${STUB_HEALTH:-healthy}" ;; esac; exit 0 ;;
  compose)
    shift; p=""
    while [ $# -gt 0 ]; do case $1 in -p) p=$2; shift 2;; -f|--env-file) shift 2;; *) break;; esac; done
    case "$1" in
      up) echo "$HEAVY_PORT $LIGHT_PORT" > "$STUB/projects/$p" ;;
      down) rm -f "$STUB/projects/$p" ;;
      ps) [ "${2:-}" = -q ] && echo "cid-$p-$3" ;;
      port) read -r h l < "$STUB/projects/$p"; [ -n "${STUB_BADPORT:-}" ] && h=$STUB_BADPORT l=$STUB_BADPORT
            if [ "$2" = python ]; then echo "127.0.0.1:$h"; else echo "127.0.0.1:$l"; fi ;;
    esac ;;
esac
exit 0
EOF
# a reload that takes starts a new worker (gop-api-switch checks for one)
cat > "$T/bin/nginx" <<'EOF'
#!/usr/bin/env bash
echo "nginx $*" >> "$STUB/calls"
case "$*" in "-t -q") exit "${STUB_NGINX_T:-0}" ;; "-s reload") echo "$RANDOM$RANDOM" >> "$STUB/workers" ;; esac
exit 0
EOF
cat > "$T/bin/pgrep" <<'EOF'
#!/usr/bin/env bash
case "$*" in "-o -x nginx") echo 100 ;; "-P 100") cat "$STUB/workers" ;; esac
EOF
echo 1 > "$T/workers"
cat > "$T/bin/sudo" <<'EOF'
#!/usr/bin/env bash
echo "sudo $*" >> "$STUB/calls"
[ "$1" = -n ] && shift
[ -n "${STUB_TERM_AFTER_SWITCH:-}" ] || exec "$@"
# a cancel that lands just as a switch returns 0
"$@"; rc=$?; case "$2" in blue|green) kill -TERM "$PPID" ;; esac; exit "$rc"
EOF
cat > "$T/bin/ss" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *-Htln*) [ -n "${STUB_LISTEN:-}" ] && echo "LISTEN 0 4096 127.0.0.1:$STUB_LISTEN" ;;
  *established*) [ -n "${STUB_ESTABLISHED:-}" ] && echo "ESTAB 0 0 127.0.0.1:50000 127.0.0.1:$STUB_ESTABLISHED" ;;
esac
exit 0
EOF
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/curl"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/flock"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/sleep"
chmod +x "$T/bin/"*
cp -p "$T/bin/nginx" "$T/nginx.ok"

export STUB=$T PATH="$T/bin:$PATH"
export GOP_API_DIR=$T/home GOP_API_SLOT_FILE=$T/active-slot GOP_API_NGINX_SITE=$T/etc/site
export GOP_API_NGINX_UPSTREAMS=$T/etc/upstreams.conf GOP_API_MEMINFO=$T/meminfo GOP_API_SWITCH=$HERE/gop-api-switch
export GOP_API_SWITCH_TEST=1 TEST_INC=$T/etc/upstreams.conf TEST_SITE=$T/etc/site TEST_SLOT_FILE=$T/active-slot
export TEST_ERROR_LOG=$T/error.log TEST_LOCK=$T/switch.lock
echo "MemAvailable:   9971712 kB" > "$T/meminfo"
touch "$T/home/docker-compose.yml" "$T/home/.env" "$T/error.log"

# reset STATE PROJECTS...: nginx and the slot file on STATE, these compose projects running
reset() {
  local state=$1; shift
  rm -f "$T/projects/"* "$T/calls" "$T/out" "$T/active-slot.pending"
  echo "include $TEST_INC;" > "$T/etc/site"
  bash "$HERE/gop-api-switch" render "$state" > "$T/etc/upstreams.conf"
  echo "$state" > "$T/active-slot"
  local p; for p in "$@"; do echo "x x" > "$T/projects/$p"; done
}
deploy() { bash "$HERE/gop-api-deploy.sh" "$@" > "$T/out" 2>&1; }
slot_inc() { awk '$2 == "slot:" { print $3 }' "$T/etc/upstreams.conf"; }
line_of() { grep -n -- "$1" "$T/calls" | head -1 | cut -d: -f1; }
running() { [ -f "$T/projects/$1" ]; }

# 1. dry run of the first deploy (the pre-blue/green project gop-api serves as blue): prints, changes nothing
reset blue gop-api
DRY_RUN=1 deploy bluegreen || fail "dry run exited non-zero"
grep -q "deploying to green" "$T/out" || fail "dry run: no plan for green"
grep -q "DRY-RUN: dc gop-api-green up -d" "$T/out" || fail "dry run: no up of green"
grep -q "DRY-RUN: sudo -n $GOP_API_SWITCH green" "$T/out" || fail "dry run: no switch"
grep -q "DRY-RUN: dc gop-api down" "$T/out" || fail "dry run: the old project is not removed"
! grep -q "compose.* up" "$T/calls" || fail "dry run ran compose up"
[ "$(cat "$T/active-slot")" = blue ] && running gop-api || fail "dry run changed state"
ok "dry run prints the migration plan and changes nothing"

# 2. the first real deploy: green up, checked, nginx switched, then the old project removed
reset blue gop-api
deploy bluegreen || fail "migration deploy failed"
[ "$(cat "$T/active-slot")" = green ] && [ "$(slot_inc)" = green ] || fail "slot not recorded as green"
grep -q "server 127.0.0.1:3010 max_fails" "$T/etc/upstreams.conf" || fail "upstreams not on 3010"
running gop-api-green && ! running gop-api || fail "wrong projects left: $(ls "$T/projects")"
up=$(line_of "compose -p gop-api-green .* up -d"); sw=$(line_of "nginx -s reload"); dn=$(line_of "compose -p gop-api .* down")
[ -n "$up" ] && [ -n "$sw" ] && [ -n "$dn" ] && [ "$up" -lt "$sw" ] && [ "$sw" -lt "$dn" ] || fail "order up<switch<down: $up $sw $dn"
[ -f "$T/home/docker-compose.green.yml" ] && [ -f "$T/home/.env.green" ] || fail "no green compose/env copy"
ok "migration: gop-api (blue) -> green, switch between up and down"

# 3. the next deploy goes back to blue
deploy bluegreen || fail "green -> blue failed"
[ "$(cat "$T/active-slot")" = blue ] && running gop-api-blue && ! running gop-api-green || fail "green -> blue state wrong"
grep -q "server 127.0.0.1:3000 max_fails" "$T/etc/upstreams.conf" || fail "upstreams not back on 3000"
ok "green -> blue"

# 4. the new slot never gets healthy: nothing switches, the new slot is removed, the old one keeps serving
reset blue gop-api-blue
STUB_HEALTH=exited deploy bluegreen && fail "unhealthy deploy succeeded"
[ "$(cat "$T/active-slot")" = blue ] && [ "$(slot_inc)" = blue ] || fail "slot changed after a failed check"
running gop-api-blue && ! running gop-api-green || fail "unhealthy: wrong projects $(ls "$T/projects")"
! grep -q "nginx -s reload" "$T/calls" || fail "unhealthy: nginx reloaded"
ok "unhealthy new slot: removed, old slot untouched"

# 5. a restart during the deploy fails it the same way
reset green gop-api-green
STUB_RESTARTS=1 deploy bluegreen && fail "restarted deploy succeeded"
[ "$(cat "$T/active-slot")" = green ] && running gop-api-green && ! running gop-api-blue || fail "restart: wrong state"
ok "restart count: removed, old slot untouched"

# 6. nginx -t rejects the switch: upstreams put back, new slot removed
reset blue gop-api-blue
STUB_NGINX_T=1 deploy bluegreen && fail "deploy succeeded with nginx -t failing"
[ "$(cat "$T/active-slot")" = blue ] && [ "$(slot_inc)" = blue ] || fail "nginx -t failure left the switch half done"
running gop-api-blue && ! running gop-api-green || fail "nginx -t failure: wrong projects"
ok "nginx -t failure: upstreams restored, new slot removed"

# 7. a switch interrupted earlier (upstream file and slot file disagree): refuse, change nothing
reset blue gop-api-blue
echo green > "$T/active-slot"
deploy bluegreen && fail "deploy ran on a half-switched host"
running gop-api-blue && ! grep -q "compose.* up" "$T/calls" || fail "half-switched: something changed"
ok "half-switched host: refused before any change"

# 8. not enough memory for a second slot: refuse before any change
reset blue gop-api-blue
GOP_API_MIN_AVAIL_MB=999999 deploy bluegreen && fail "deploy ran without the memory"
! grep -q "docker compose" "$T/calls" || fail "low memory: compose ran"
ok "low memory: refused before any change"

# 9. a port of the idle slot is taken by something else: refuse, old slot untouched
reset blue gop-api-blue
STUB_LISTEN=3010 deploy bluegreen && fail "deploy ran with 3010 taken"
running gop-api-blue && [ "$(cat "$T/active-slot")" = blue ] || fail "busy port: state changed"
ok "busy port: refused"

# 10. auto before the host setup (no gop-api-switch, upstreams still in the site file): the legacy down/up, no sudo
reset blue gop-api
echo "upstream api_light {}" > "$T/etc/site"
GOP_API_SWITCH=$T/nonexistent deploy auto || fail "auto/legacy failed"
grep -q "auto: legacy" "$T/out" || fail "auto did not pick legacy"
dn=$(line_of "compose -p gop-api .* down"); up=$(line_of "compose -p gop-api .* up -d")
[ -n "$dn" ] && [ -n "$up" ] && [ "$dn" -lt "$up" ] && ! grep -q "^sudo" "$T/calls" || fail "legacy order or sudo: $dn $up"
ok "auto without the setup: legacy down then up"

# 11. auto after the setup picks bluegreen
reset blue gop-api-blue
deploy auto || fail "auto/bluegreen failed"
grep -q "auto: bluegreen" "$T/out" && [ "$(cat "$T/active-slot")" = green ] || fail "auto did not run bluegreen"
ok "auto with the setup: bluegreen"

# 12. legacy as the rollback while green serves: both slots removed, gop-api on 3000/3001, nginx pointed at blue
reset green gop-api-green
deploy legacy || fail "legacy rollback failed"
running gop-api && ! running gop-api-green && [ "$(cat "$T/active-slot")" = blue ] && [ "$(slot_inc)" = blue ] \
  || fail "legacy rollback state: $(ls "$T/projects") $(cat "$T/active-slot")"
ok "legacy rollback from green: gop-api on blue, nginx on blue"

# 13. boot: gop-api.service starts the serving slot
reset green gop-api-green
touch "$T/home/docker-compose.green.yml"
deploy start || fail "boot start failed"
grep -q "compose -p gop-api-green .* up -d" "$T/calls" || fail "boot did not start green"
reset blue gop-api
deploy start || fail "boot start (pre-blue/green project) failed"
grep -q "compose -p gop-api -f docker-compose.yml .* up -d --no-recreate" "$T/calls" || fail "boot recreates gop-api"
ok "boot starts the serving slot without recreating it"

# 13b. a published port nginx would not use fails the deploy before the switch
reset blue gop-api-blue
STUB_BADPORT=9999 deploy bluegreen && fail "deploy passed with a wrong published port"
running gop-api-blue && ! running gop-api-green && [ "$(cat "$T/active-slot")" = blue ] || fail "bad port: wrong state"
ok "wrong published port: refused, new slot removed"

# 13c. drain: an old-slot connection that never ends holds the removal for DRAIN_MAX, then it goes ahead
reset blue gop-api-blue
STUB_ESTABLISHED=3000 GOP_API_DRAIN_MAX=10 deploy bluegreen || fail "deploy with a stuck connection failed"
grep -q "still open to the blue slot after 10s" "$T/out" && ! running gop-api-blue || fail "drain cap not applied"
reset blue gop-api-blue
deploy bluegreen && grep -q "the blue slot drained after 0s" "$T/out" || fail "idle old slot not drained at once"
ok "drain: waits for old-slot connections, capped"

# 13d. half set up (gop-api-switch installed, nginx not moved to the include): auto stays on legacy
reset blue gop-api
echo "upstream api_light {}" > "$T/etc/site"
deploy auto || fail "auto on a half-set-up host failed"
grep -q "auto: legacy" "$T/out" && ! grep -q "sudo -n .* blue" "$T/calls" || fail "half set up: auto did not stay on legacy"
ok "auto on a half-set-up host: legacy"

# 13e. auto on a half-switched host refuses (a legacy fallback would take the serving slot down)
reset blue gop-api-blue
echo green > "$T/active-slot"
deploy auto && fail "auto ran on a half-switched host"
grep -q "auto: bluegreen" "$T/out" && running gop-api-blue && ! grep -q "compose.* up" "$T/calls" || fail "half-switched auto changed something"
ok "auto on a half-switched host: refused"

# 13f. an interrupted run left the idle slot up: it is removed before the memory check, which then passes
reset blue gop-api-blue gop-api-green
deploy bluegreen || fail "deploy after an interrupted run failed"
dn=$(line_of "compose -p gop-api-green .* down"); up=$(line_of "compose -p gop-api-green .* up -d")
[ -n "$dn" ] && [ -n "$up" ] && [ "$dn" -lt "$up" ] && [ "$(cat "$T/active-slot")" = green ] || fail "leftover not removed first"
reset blue gop-api-blue gop-api-green
GOP_API_MIN_AVAIL_MB=999999 deploy bluegreen && fail "low memory passed"
running gop-api-blue && ! running gop-api-green || fail "low memory: the leftover slot is still up"
ok "interrupted run: the leftover idle slot is removed first"

# 13f2. the memory gate is the compose limits of one slot + 512 MB (NM-0297): a limit change must move the gate too
compose=$(tr -d '\r' < "$HERE/../../docker-compose.do.yml")  # a Windows checkout may have CRLF
lim=$(awk '$1 == "mem_limit:" { v = $2; n = v + 0; if (v ~ /g$/) n *= 1024; s += n } END { print s }' <<< "$compose")
# shellcheck disable=SC2016  # the pattern matches a literal ${...}
gate=$(sed -n 's/^MIN_AVAIL_MB=\${GOP_API_MIN_AVAIL_MB:-\([0-9]*\)}$/\1/p' "$HERE/gop-api-deploy.sh")
[ "$(grep -c '^ *mem_limit: [0-9]*[mg]$' <<< "$compose")" = 2 ] && [ -n "$gate" ] \
  && [ "$gate" = $((lim + 512)) ] || fail "memory gate $gate MB != compose limits $lim MB + 512"
ok "memory gate matches the compose limits ($lim MB + 512)"

# 13g. a TERM before the switch (a cancelled run) removes the new slot too
reset blue gop-api-blue
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
kill -TERM "$PPID"
EOF
deploy bluegreen && fail "a TERMed deploy exited 0"
running gop-api-blue && ! running gop-api-green && [ "$(cat "$T/active-slot")" = blue ] || fail "TERM: new slot left up"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/curl"
ok "TERM before the switch: new slot removed"

# 13h. a TERM as the switch returns: nginx serves the new slot, so it stays up, and the switch finished (no pending
# mark), so the old slot is drained and removed as after any switch
reset blue gop-api-blue
STUB_TERM_AFTER_SWITCH=1 deploy bluegreen && fail "a TERMed deploy exited 0"
running gop-api-green && ! running gop-api-blue && [ "$(cat "$T/active-slot")" = green ] \
  || fail "TERM as the switch returns: projects=$(ls "$T/projects")"
ok "TERM as the switch returns: the serving slot stays, the old one goes"

# 13i. the run is cut off while the old slot drains (a cancel here; a dropped SSH session's HUP or PIPE takes the same
# exit path, and either may be ignored where this test runs): the old slot is still drained and removed
reset blue gop-api-blue
cat > "$T/bin/sleep" <<'EOF'
#!/usr/bin/env bash
# the drain's first wait, not gop-api-switch's reload wait (it ignores TERM)
grep -q gop-api-deploy "/proc/$PPID/cmdline" && [ ! -f "$STUB/killed" ] && { touch "$STUB/killed"; kill -TERM "$PPID"; }
exit 0
EOF
rc=0; STUB_ESTABLISHED=3000 GOP_API_DRAIN_MAX=10 deploy bluegreen || rc=$?
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/sleep"; rm -f "$T/killed"
[ "$rc" = 143 ] && running gop-api-green && ! running gop-api-blue && [ "$(cat "$T/active-slot")" = green ] \
  && grep -q "stopped after the nginx switch: green serves; draining and removing the blue slot" "$T/out" \
  || fail "cut off after the switch: rc=$rc projects=$(ls "$T/projects")"
ok "cut off after the switch: old slot drained and removed, the run still fails"

# 13i2. someone switches nginx back to the old slot during the drain: the old slot is not removed
reset blue gop-api-blue
cat > "$T/bin/sleep" <<'EOF'
#!/usr/bin/env bash
grep -q gop-api-deploy "/proc/$PPID/cmdline" && bash "$GOP_API_SWITCH" render blue > "$TEST_INC"
exit 0
EOF
STUB_ESTABLISHED=3000 GOP_API_DRAIN_MAX=10 deploy bluegreen && fail "switched-back deploy exited 0"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/sleep"
running gop-api-blue && running gop-api-green && grep -q "nginx no longer serves green" "$T/out" \
  || fail "switched back during the drain: projects=$(ls "$T/projects")"
ok "switched back by hand during the drain: the old slot stays, the deploy fails"

# 13j. the same after a dropped SSH session (SIGHUP): output goes to the host's log, the old slot still goes. Skipped
# where this shell started with SIGHUP ignored (bash cannot trap it then).
if [ $(( 0x$(awk '/^SigIgn:/ { print $2 }' /proc/$$/status 2>/dev/null || echo 1) & 1 )) = 0 ]; then
  reset blue gop-api-blue
  cat > "$T/bin/sleep" <<'EOF'
#!/usr/bin/env bash
grep -q gop-api-deploy "/proc/$PPID/cmdline" && [ ! -f "$STUB/killed" ] && { touch "$STUB/killed"; kill -HUP "$PPID"; }
exit 0
EOF
  rm -f "$T/home/gop-api-deploy.log"
  rc=0; STUB_ESTABLISHED=3000 GOP_API_DRAIN_MAX=10 deploy bluegreen || rc=$?
  printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/sleep"; rm -f "$T/killed"
  [ "$rc" = 129 ] && running gop-api-green && ! running gop-api-blue \
    && grep -q "the SSH session ended (exit 129)" "$T/home/gop-api-deploy.log" \
    && grep -q "stopped after the nginx switch: green serves; draining and removing the blue slot" "$T/home/gop-api-deploy.log" \
    || fail "SIGHUP after the switch: rc=$rc projects=$(ls "$T/projects")"
  ok "SSH session lost after the switch: logged on the host, old slot drained and removed"
else
  echo "skip - SIGHUP after the switch (SIGHUP is ignored in this shell)"
fi

# 14. gop-api-switch: a reload that logs [emerg] is undone and exits 1
reset blue
cat > "$T/bin/nginx" <<'EOF'
#!/usr/bin/env bash
echo "nginx $*" >> "$STUB/calls"
if [ "$*" = "-s reload" ]; then
  if [ ! -f "$STUB/reloaded" ]; then touch "$STUB/reloaded"; echo "[emerg] bind() failed" >> "$TEST_ERROR_LOG"
  else echo "$RANDOM$RANDOM" >> "$STUB/workers"; fi
fi
exit 0
EOF
rc=0; bash "$HERE/gop-api-switch" green > "$T/out" 2>&1 || rc=$?
[ "$rc" = 1 ] && [ "$(cat "$T/active-slot")" = blue ] && [ "$(slot_inc)" = blue ] || fail "emerg reload: rc=$rc slot=$(cat "$T/active-slot")"
ok "switch: failed reload undone (exit 1)"

# 14b. a reload that fails and keeps failing on the way back: exit 2, and the deploy leaves both slots up
cat > "$T/bin/nginx" <<'EOF'
#!/usr/bin/env bash
echo "nginx $*" >> "$STUB/calls"
[ "$*" = "-s reload" ] && echo "[emerg] bind() failed" >> "$TEST_ERROR_LOG"
exit 0
EOF
reset blue gop-api-blue
deploy bluegreen && fail "deploy passed with nginx failing every reload"
grep -q "could not be undone" "$T/out" && running gop-api-blue && running gop-api-green || fail "exit 2: a slot was removed"
ok "switch exit 2: both slots left up"

# 15b. a legacy deploy from green whose switch fails: green keeps serving
cp -p "$T/nginx.ok" "$T/bin/nginx"
reset green gop-api-green
STUB_NGINX_T=1 deploy legacy && fail "legacy with a failed switch exited 0"
running gop-api-green && running gop-api && [ "$(slot_inc)" = green ] || fail "a failed legacy switch removed the serving slot"
ok "legacy: a failed switch leaves green serving"

# 15b2. legacy from green without memory for both: green goes before gop-api starts
reset green gop-api-green
echo "MemAvailable:   2097152 kB" > "$T/meminfo"
deploy legacy || fail "legacy on low memory failed: $(cat "$T/out")"
echo "MemAvailable:   9971712 kB" > "$T/meminfo"
[ "$(line_of "compose -p gop-api-green .* down")" -lt "$(line_of "compose -p gop-api .* up -d")" ] && ! running gop-api-green && running gop-api \
  || fail "low-memory legacy: green not stopped first"
ok "legacy on low memory: green stopped before gop-api starts"

# 15b3. ... and if that run's switch then fails, it says the API is down (nginx still on the stopped green slot)
reset green gop-api-green
echo "MemAvailable:   2097152 kB" > "$T/meminfo"
STUB_NGINX_T=1 deploy legacy && fail "low-memory legacy with a failed switch exited 0"
echo "MemAvailable:   9971712 kB" > "$T/meminfo"
grep -q "the API is down until 'sudo .*gop-api-switch blue' works" "$T/out" && [ "$(slot_inc)" = green ] \
  || fail "low-memory legacy, failed switch: wrong message or state"
reset blue gop-api-blue
STUB_NGINX_T=1 deploy legacy && fail "legacy from blue with a failed switch exited 0"
grep -q "it still serves the blue slot" "$T/out" && ! grep -q "the API is down" "$T/out" || fail "legacy from blue: wrong message"
ok "legacy on low memory, failed switch: says the API is down (and only then)"

# 15b4. legacy whose switch cannot run (no sudo rule or helper): refused before anything is taken down
reset green gop-api-green
GOP_API_SWITCH=$T/nonexistent deploy legacy && fail "legacy ran without a usable gop-api-switch"
grep -q "nothing was taken down" "$T/out" && running gop-api-green && ! grep -q "compose.* \(down\|up\)" "$T/calls" \
  || fail "legacy preflight: something changed"
ok "legacy: an unusable switch is refused before any downtime"

# 15c. check refuses what it cannot trust: a pending switch, a commented-out include, edited upstreams
sw() { bash "$HERE/gop-api-switch" "$@" > "$T/out" 2>&1; }
reset blue gop-api-blue; touch "$T/active-slot.pending"
sw check && fail "check passed with a pending switch"
deploy bluegreen && fail "deploy ran over a pending switch"
running gop-api-blue && ! running gop-api-green || fail "a refused deploy changed slots"
reset blue gop-api-blue; echo "# include $TEST_INC;" > "$T/etc/site"
sw check && fail "check passed with a commented-out include"
reset blue gop-api-blue; sed -i 's/:3000/:3010/' "$T/etc/upstreams.conf"
sw check && fail "check passed with upstreams that do not match the slot line"
ok "check: pending switch, commented include and edited upstreams refused"

# 15d. a switch that expects another slot than the recorded one changes nothing
reset blue gop-api-blue
sw green green && fail "switch from the wrong slot exited 0"
[ "$(slot_inc)" = blue ] && [ "$(cat "$T/active-slot")" = blue ] && [ ! -e "$T/active-slot.pending" ] || fail "a refused switch changed files"
sw green blue || fail "switch from the right slot failed: $(cat "$T/out")"
[ "$(slot_inc)" = green ] && [ ! -e "$T/active-slot.pending" ] || fail "switch left a pending mark"
ok "switch FROM: refused when another switch ran, done otherwise"

# 15. setup: the site file edit moves exactly the two upstream blocks into the include
cat > "$T/site.in" <<'EOF'
# header comment

# backend comment
upstream api_backend {
    server 127.0.0.1:3000 max_fails=3 fail_timeout=10s;
    keepalive 32;
}

# light pool comment
upstream api_light {
    server 127.0.0.1:3001 max_fails=3 fail_timeout=10s;
    server 127.0.0.1:3000 backup;
    keepalive 16;
}

server {
    location / {
        proxy_pass http://api_backend;
    }
}
EOF
# shellcheck source=setup-blue-green.sh
( source "$HERE/setup-blue-green.sh"; edited_site "$T/site.in" ) > "$T/site.out"
! grep -q '^upstream' "$T/site.out" && [ "$(grep -c '^include /etc/nginx/gop-api-upstream.conf;$' "$T/site.out")" = 1 ] \
  && grep -q 'proxy_pass http://api_backend;' "$T/site.out" && grep -q '^server {' "$T/site.out" \
  && grep -q '^# header comment' "$T/site.out" && ! grep -q 'backend comment\|light pool comment' "$T/site.out" \
  || { cat "$T/site.out"; fail "site edit"; }
ok "setup: site file edit"

# --- gop-healthprobe.sh check 1b (edge via Cloudflare) against a stub curl reply --------------------------------
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
# headers (only with -D -) then the status (-w), as curl -s -o /dev/null -D - -w '%{http_code}' prints them
case " $* " in *" -D - "*) hdr=1 ;; *) hdr="" ;; esac
reply() { [ -n "$hdr" ] && printf 'HTTP/2 %s\r\nserver: cloudflare\r\n%s\r\n' "$1" "$2"; printf '%s' "$1"; }
case "$STUB_EDGE" in
  ok)        reply 200 "" ;;
  challenge) reply 403 $'cf-mitigated: challenge\r\n' ;;
  block)     reply 403 "" ;;
  origin)    reply 522 "" ;;
  down)      printf '000'; exit 7 ;;
esac
EOF
# probe_1b REPLY: the probe's own helpers and check 1b block, run alone with the stub reply; prints the DETAILS
# lines, then failures=N (how many would alert)
# shellcheck disable=SC2034,SC2031,SC2329  # the eval'd block reads HOSTNAME_FQDN and calls pass/fail
probe_1b() {
  ( set +e; export STUB_EDGE=$1; HOSTNAME_FQDN=api.example.test; DETAILS=(); FAILURES=()
    eval "$(grep -E '^(pass|fail|warn)\(\) \{' "$HERE/gop-healthprobe.sh")"
    eval "$(sed -n '/^# --- 1b\./,/^# --- 2\./p' "$HERE/gop-healthprobe.sh")"
    printf '%s\n' "${DETAILS[@]}" "failures=${#FAILURES[@]}" )
}
nl=$'\n'
[ "$(probe_1b ok)" = "[ok]   edge via Cloudflare -> 200${nl}failures=0" ] || fail "probe 1b: 200 $(probe_1b ok)"
[ "$(probe_1b challenge)" = "[FAIL] edge via Cloudflare -> 403 challenge, origin not reached (skip rule for this box's IPv4 on /healthz missing or not matching, or Under Attack mode or another challenge rule)${nl}failures=1" ] \
  || fail "probe 1b: challenge $(probe_1b challenge)"
case "$(probe_1b block)" in "[FAIL] edge via Cloudflare -> 403 ("*"${nl}failures=1") ;; *) fail "probe 1b: plain 403 $(probe_1b block)" ;; esac
case "$(probe_1b origin)" in "[FAIL] edge via Cloudflare -> 522 ("*"${nl}failures=1") ;; *) fail "probe 1b: 522 $(probe_1b origin)" ;; esac
case "$(probe_1b down)" in "[FAIL] edge via Cloudflare -> no response ("*"${nl}failures=1") ;; *) fail "probe 1b: no response $(probe_1b down)" ;; esac
ok "probe: edge check passes 200, fails a Cloudflare challenge (named), a plain 403, a 5xx and no response"

# --- gop-healthprobe.sh check 6 (Cloudflare refresh) against a stub systemctl, with the probe's saved record --------
cat > "$T/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
# show UNIT -p ...: KEY=VALUE lines in systemd's own order; after a reboot both timestamps are empty and the status 0
[ "${STUB_CF_LOAD:-loaded}" = unreachable ] && exit 1
printf '%s\n' "ExecMainStartTimestamp=${STUB_CF_START:-}" "ExecMainExitTimestamp=${STUB_CF_END:-}" \
  "ExecMainStatus=${STUB_CF_EXIT:-0}" "LoadState=${STUB_CF_LOAD:-loaded}"
EOF
chmod +x "$T/bin/systemctl"
mkdir -p "$T/state"
# probe_6 START EXIT: check 6 alone; START is what systemd shows ("" after a reboot), and the run has ended unless
# STUB_CF_RUNNING is set. The record stays in $CF_STATE.
# shellcheck disable=SC2034,SC2030,SC2031,SC2329  # the eval'd block reads STATE_DIR and calls pass/fail
probe_6() {
  ( set +e; export STUB_CF_START=$1 STUB_CF_EXIT=$2 STUB_CF_END=$1; [ -n "${STUB_CF_RUNNING:-}" ] && STUB_CF_END=""
    STATE_DIR=$CF_STATE; DETAILS=(); FAILURES=()
    eval "$(grep -E '^(pass|fail|warn)\(\) \{' "$HERE/gop-healthprobe.sh")"
    eval "$(sed -n '/^# --- 6\./,/^# --- 7\./p' "$HERE/gop-healthprobe.sh")"
    printf '%s\n' "${DETAILS[@]}" "failures=${#FAILURES[@]}" )
}
expect_6() {  # NAME START EXIT EXPECTED
  local got; got=$(probe_6 "$2" "$3")
  [ "$got" = "$4" ] || fail "probe 6: $1: got $got"
}
CF_STATE=$T/state
cf_ago() { date -d "@$(( $(date +%s) - $1 * 86400 ))" '+%a %Y-%m-%d %H:%M:%S %Z'; }   # as systemd prints it
saved=" (saved record)"
expect_6 "never ran" "" 0 "[FAIL] Cloudflare refresh has no recorded run${nl}failures=1"
[ ! -e "$T/state/cloudflare-refresh" ] || fail "probe 6: a missing run was saved"
expect_6 "good run" "$(cf_ago 3)" 0 "[ok]   Cloudflare refresh ran 3d ago, exit 0${nl}failures=0"
expect_6 "reboot after a good run" "" 0 "[ok]   Cloudflare refresh ran 3d ago, exit 0$saved${nl}failures=0"
before=$(cat "$T/state/cloudflare-refresh")
STUB_CF_RUNNING=1 expect_6 "a run still going" "$(cf_ago 0)" 0 "[ok]   Cloudflare refresh ran 3d ago, exit 0$saved${nl}failures=0"
[ "$(cat "$T/state/cloudflare-refresh")" = "$before" ] || fail "probe 6: an unfinished run was saved"
export STUB_CF_LOAD=not-found
expect_6 "unit missing" "" 0 "[FAIL] Cloudflare refresh unit is not-found in systemd${nl}failures=1"
export STUB_CF_LOAD=unreachable
expect_6 "systemctl fails" "" 0 "[FAIL] Cloudflare refresh unit is unreadable in systemd${nl}failures=1"
unset STUB_CF_LOAD
expect_6 "failed run" "$(cf_ago 2)" 1 "[FAIL] Cloudflare refresh last exited 1${nl}failures=1"
expect_6 "reboot after a failed run" "" 0 "[FAIL] Cloudflare refresh last exited 1$saved${nl}failures=1"
expect_6 "stalled timer" "$(cf_ago 12)" 0 "[FAIL] Cloudflare refresh last ran 12d ago (weekly timer stalled)${nl}failures=1"
expect_6 "stalled timer, then a reboot" "" 0 "[FAIL] Cloudflare refresh last ran 12d ago (weekly timer stalled)$saved${nl}failures=1"
echo "$(( $(date +%s) + 86400 )) 0" > "$T/state/cloudflare-refresh"
expect_6 "record from the future" "" 0 "[FAIL] Cloudflare refresh start is in the future (clock changed?)$saved${nl}failures=1"
for bad in "" junk "123" "123 x"; do
  echo "$bad" > "$T/state/cloudflare-refresh"
  expect_6 "unreadable record '$bad'" "" 0 "[FAIL] Cloudflare refresh has no recorded run${nl}failures=1"
done
CF_STATE=$T/no-such-dir
expect_6 "record can't be saved" "$(cf_ago 3)" 0 "[FAIL] Cloudflare refresh ran 3d ago, exit 0, but its record can't be saved to $CF_STATE/cloudflare-refresh${nl}failures=1"
rm "$T/bin/systemctl"
ok "probe: the Cloudflare refresh record survives a reboot; a failed, stalled, missing or unsaved run still fails"

# --- gop-api-smoke.sh (the deploy's API smoke check) against a stub curl ------------------------------------------
cat > "$T/bin/curl" <<'STUBEOF'
#!/usr/bin/env bash
# as curl -o FILE -w '%{http_code} %{time_total}' URL: the body to FILE, then "<code> <seconds>"; logs the URL
out=""; prev=""
for a in "$@"; do [ "$prev" = -o ] && out=$a; prev=$a; done
url=${*: -1}
echo "curl $url" >> "$STUB/calls"
body=${STUB_BODY-'{"status":"ok"}'}
code=200
# the processor's compact JSON for a final: a non-empty plays list and the advanced box score
case "$url" in
  *:3011/healthcheck)
    if [ -n "${STUB_SWITCH_DURING_HEALTH:-}" ]; then echo blue > "$TEST_SLOT_FILE"; fi
    body=${STUB_LIGHT_BODY-$body} ;;
  */process)
    if [ -n "${STUB_SWITCH_DURING_PROCESS:-}" ]; then echo blue > "$TEST_SLOT_FILE"; fi
    if [ -n "${STUB_PROCESS_TRANSFER_EXIT:-}" ]; then exit "$STUB_PROCESS_TRANSFER_EXIT"; fi
    code=${STUB_PROCESS_CODE:-200}; body=${STUB_PROCESS_BODY-'{"plays":[{"id":"1"}],"advBoxScore":{"drives":[]}}'} ;;
  https://site.api.espn.com/*) code=${STUB_ESPN_CODE:-200}; body=${STUB_ESPN_BODY-'{"header":{"id":"401856682"}}'} ;;  # ESPN, asked by the host
esac
[ -n "$out" ] && printf '%s' "$body" > "$out"
printf '%s 0.01' "$code"
exit "${STUB_TRANSFER_EXIT:-0}"
STUBEOF
# no gop-api-switch here unless a test makes one: the slot file decides
export GOP_API_SWITCH=$T/bin/no-gop-api-switch
# shellcheck disable=SC2031  # HERE is set once, at the top; the subshell above sources a script with its own
smoke() { : > "$T/calls"; bash "$HERE/gop-api-smoke.sh" "$@" > "$T/out" 2>&1; }
echo 'PYTHON_HTTP_TOKEN=test-token' > "$T/home/.env"

echo blue > "$T/active-slot"
smoke || fail "smoke: a healthy blue slot failed"
grep -qx "all API smoke checks passed" "$T/out" || fail "smoke: no pass line"
grep -qx "curl http://127.0.0.1:3000/cfb/401856682/process" "$T/calls" && grep -qx "curl http://127.0.0.1:3001/healthcheck" "$T/calls" \
  || fail "smoke: blue is not checked on 3000/3001"
grep -q "test-token" "$T/out" && fail "smoke: the token is printed"
ok "smoke: healthy blue slot passes on 3000/3001, token not printed"

echo green > "$T/active-slot"
smoke || fail "smoke: a healthy green slot failed"
grep -qx "curl http://127.0.0.1:3010/cfb/401856682/process" "$T/calls" && grep -qx "curl http://127.0.0.1:3011/healthcheck" "$T/calls" \
  || fail "smoke: green is not checked on 3010/3011"
ok "smoke: green slot is checked on 3010/3011"

# Recovery must not accept another game, a partial transfer or an unverified SDK.
healthy='{"status":"ok","sportsdataverse":{"sha":"0123456789abcdef0123456789abcdef01234567"}}'
final='{"header":{"id":"401856682","competitions":[{"id":"401856682","status":{"type":{"completed":true}},"competitors":[{"homeAway":"away","score":"31"},{"homeAway":"home","score":"51"}]}]},"gameId":401856682,"plays":[{"id":"401856682101849907"},{"id":"401856682104996201","homeScore":51,"awayScore":31}],"advBoxScore":{"drives":[]}}'
recovery() { STUB_BODY=$healthy STUB_PROCESS_BODY=$1 smoke --recovery "${@:2}"; }
recovery "$final" || fail "recovery: full final failed"
grep -q '^both pools report sportsdataverse-py ' "$T/out" || fail "recovery: no pool comparison"
sdk=0123456789abcdef0123456789abcdef01234567
recovery "$final" "$sdk" || fail "recovery: correct SDK did not match"
recovery "$final" "${sdk/0123/1123}" && fail "recovery: both pools used the wrong SDK"
grep -q 'pool SDK differs' "$T/out" || fail "recovery: wrong SDK not identified"
grep -q '/process$' "$T/calls" && fail "recovery: processed on wrong SDK"
recovery "$final" short && fail "recovery: accepted a short expected SDK"
recovery "${final/true/true,\"state\":\"in\"}" && fail "recovery: live status passed"
STUB_LIGHT_BODY="${healthy/0123/1123}" recovery "$final" && fail "recovery: mismatched pools passed"
grep -q '/process$' "$T/calls" && fail "recovery: processed on mismatched pools"
STUB_LIGHT_BODY="${healthy/\"sha\":/\"sha\":\"stale\",\"sha\":}" recovery "$final" && fail "recovery: duplicate SDK markers passed"
grep -q '/process$' "$T/calls" && fail "recovery: processed with ambiguous SDK"
STUB_SWITCH_DURING_HEALTH=1 recovery "$final" && fail "recovery: a retired pool processed"
grep -q '^FAIL serving slot changed' "$T/out" || fail "recovery: missed early slot change"
grep -q '/process$' "$T/calls" && fail "recovery: requested a final after retiring the pool"
echo green > "$T/active-slot"
ok "recovery: reject failed prerequisites before processing"
BUSY='{"status":"busy","message":"Processor busy, retry shortly."}'
STUB_PROCESS_CODE=503 recovery "$BUSY" && fail "recovery: a busy processor passed"
[ "$(grep -c '/process$' "$T/calls")" = 3 ] || fail "recovery: busy response did not retry"
for ambiguous in '{"status":"busy"}' '{"status":"busy","message":"backend unavailable"}' \
    "${BUSY%?},\"plays\":[]}" "{\"status\":\"bad\",${BUSY#?}"; do
    STUB_PROCESS_CODE=503 recovery "$ambiguous" && fail "recovery: ambiguous refusal passed"
    [ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an ambiguous refusal"
done
ok "recovery: only an unambiguous processor refusal allows another request"
STUB_SWITCH_DURING_PROCESS=1 STUB_PROCESS_CODE=503 recovery "$BUSY" && fail "recovery: retired pool passed on retry"
grep -q '^FAIL serving slot changed' "$T/out" || fail "recovery: missed slot change on retry"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried a retired pool"
echo green > "$T/active-slot"
ok "recovery: recheck the serving slot before retrying a busy processor"
recovery "${final/401856682/401856683}" && fail "recovery: wrong game passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried a wrong game"
recovery "${final/\"homeScore\":/\"homeScore\":45,\"homeScore\":}" && fail "recovery: duplicate scores passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an ambiguous final"
ok "recovery: ambiguous SDK or score cannot verify a pool or repeat processing"
for illegal in NaN Infinity -Infinity; do
    recovery "${final/\"advBoxScore\":\{/\"advBoxScore\":\{\"epa\":$illegal,}" && fail "recovery: non-JSON metric passed"
    [ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an invalid response"
done
recovery "${final/\}\]\},\"gameId\"/\},\{\}\]\},\"gameId\"}" && fail "recovery: ambiguous competition passed"
ok "recovery: require one final and JSON numbers"
recovery "${final/\"id\":\"401856682104996201\"/\"id\":\"401856682101849907\"}" && fail "recovery: repeated play passed"
recovery "${final/\"id\":\"401856682104996201\"/\"id\":401856682101849907}" && fail "recovery: mixed-type duplicate passed"
recovery "${final/\"id\":\"401856682104996201\"/\"id\":null}" && fail "recovery: absent terminal play identity passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried invalid play identity"
recovery "${final/401856682101849907/401729745101849907}" && fail "recovery: play from another game passed"
recovery "${final/401856682101849907/401856682}" && fail "recovery: bare game ID passed"
ok "recovery: require a distinct play identity for every processed play"
# Optional per-play game IDs are checked whenever present.
with_ids=${final/\"id\":\"401856682104996201\"/\"id\":\"401856682104996201\",\"game_id\":401856682}
recovery "$with_ids" || fail "recovery: repeated game ID rejected"
recovery "${with_ids%401856682*}401856683${with_ids##*401856682}" && fail "recovery: mixed game plays passed"
recovery "${final/\"id\":\"401856682101849907\"/}" && fail "recovery: empty play passed"
recovery "${final/homeScore\":51/homeScore\":45}" && fail "recovery: stale terminal score passed"
recovery "${final/awayScore/missing}" && fail "recovery: absent terminal score passed"
recovery "${final/homeAway\":\"away/homeAway\":\"home}" && fail "recovery: duplicate home side passed"
recovery "${final/gameId/unverified}" && fail "recovery: missing processor game passed"
recovery "${final/gameId\":401856682/gameId\":401856683}" && fail "recovery: wrong processor game passed"
# Only replace the second ID. A correct header must not hide the wrong competition.
wrong_competition=${final/401856682\",\"status/401856683\",\"status}
recovery "$wrong_competition" && fail "recovery: wrong competition passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried a wrong competition"
STUB_SWITCH_DURING_PROCESS=1 recovery "$final" && fail "recovery: a retired slot passed"
grep -q "^FAIL serving slot changed" "$T/out" || fail "recovery: slot change not named"
echo green > "$T/active-slot"
recovery "${final/true/false}" && fail "recovery: non-final passed"
STUB_TRANSFER_EXIT=18 recovery "$final" && fail "recovery: failed curl transfer passed"
STUB_PROCESS_TRANSFER_EXIT=18 recovery "$final" && fail "recovery: incomplete process transfer passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an ambiguous process transfer"
STUB_PROCESS_CODE=500 recovery "$final" && fail "recovery: processor error passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried a processor error"
ok "recovery: avoid duplicate processing after an ambiguous outcome"
recovery "${final%?}" && fail "recovery: truncated JSON passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried invalid JSON"
rc=0
STUB_PROCESS_CODE=503 recovery '{"status":"bad","message":"backend unavailable"}' && fail "recovery: unknown 503 passed"
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an unknown 503"
STUB_ESPN_CODE=503 STUB_PROCESS_CODE=503 recovery '{"status":"bad","message":"ESPN is unavailable. Try again shortly."}' || rc=$?
[ "$(grep -c '/process$' "$T/calls")" = 1 ] || fail "recovery: retried an ESPN outage"
[ "$rc" = 2 ] && grep -q '^INCOMPLETE recovery' "$T/out" || fail "recovery: skip not distinguished"
ok "recovery: require matching SDKs and the requested completed game"

# gop-api-switch check names the serving slot, as gop-healthprobe.sh reads it: it wins over a stale file
printf '#!/usr/bin/env bash\necho blue\n' > "$T/bin/switch-says-blue"; chmod +x "$T/bin/switch-says-blue"
GOP_API_SWITCH=$T/bin/switch-says-blue smoke || fail "smoke: failed with gop-api-switch naming blue"
grep -qx "curl http://127.0.0.1:3000/healthcheck" "$T/calls" || fail "smoke: gop-api-switch's slot is not the one checked"
ok "smoke: the slot gop-api-switch names is checked"

# a check that fails (mid-switch, or nginx and the file disagree) is no slot to trust: fail, do not probe the file's
printf '#!/usr/bin/env bash\nexit 1\n' > "$T/bin/switch-fails"; chmod +x "$T/bin/switch-fails"
GOP_API_SWITCH=$T/bin/switch-fails smoke && fail "smoke: passed though gop-api-switch check failed"
grep -q "^FAIL serving slot" "$T/out" && ! grep -q "healthcheck" "$T/calls" || fail "smoke: a failed check still probed a slot"
echo purple > "$T/active-slot"
smoke && fail "smoke: passed on a slot file naming neither slot"
grep -q "^FAIL serving slot" "$T/out" || fail "smoke: a bad slot file is not named"
echo green > "$T/active-slot"
ok "smoke: no trusted slot fails the check, and nothing is probed"

STUB_BODY='{"status":"bad"}' smoke && fail "smoke: an answer without the known string passed"
grep -qF "FAIL app /healthcheck (green heavy, 3010) -> the answer lacks '\"ok\"'" "$T/out" || fail "smoke: missing string not named"
ok "smoke: a 200 without the known string fails, named"

STUB_PROCESS_CODE=503 smoke && fail "smoke: a 503 data route passed"
[ "$(grep -c '/process$' "$T/calls")" = 3 ] || fail "smoke: the data route is not tried 3 times"
grep -qF "process (green, 3010) -> HTTP 503, expected 200" "$T/out" && grep -qx "1 API smoke check(s) failed" "$T/out" || fail "smoke: 503 not reported"
ok "smoke: a data route still 503 after 3 tries fails the check"

ESPN_DOWN='{"status":"bad","message":"ESPN is unavailable. Try again shortly."}'
STUB_ESPN_CODE=503 STUB_PROCESS_CODE=503 STUB_PROCESS_BODY=$ESPN_DOWN smoke || fail "smoke: ESPN's outage failed the check"
[ "$(grep -c '/process$' "$T/calls")" = 3 ] || fail "smoke: an ESPN outage is not retried 3 times"
grep -qE "^curl https://site\.api\.espn\.com/apis/site/v2/sports/football/college-football/summary\?event=401856682&_=[0-9]+$" "$T/calls" \
  || fail "smoke: ESPN is not asked for the smoke game's summary, cache-busted"
grep -q "^SKIP /cfb/401856682/process (green, 3010) -> ESPN is unavailable" "$T/out" \
  && grep -q "^::warning title=API smoke skipped::/cfb/401856682/process" "$T/out" \
  && grep -qx "all checked API smoke checks passed (1 skipped: ESPN unavailable)" "$T/out" \
  || fail "smoke: an ESPN outage is not named as a skip with a warning"
ok "smoke: the processor's ESPN-outage 503, with ESPN failing the host too, is a named skip and a warning"

STUB_ESPN_BODY='{"header":{"id":"401000001"}}' STUB_PROCESS_CODE=503 STUB_PROCESS_BODY=$ESPN_DOWN smoke \
  || fail "smoke: ESPN answering with another game counted as ESPN up"
grep -q "^SKIP /cfb/401856682/process" "$T/out" || fail "smoke: another game's summary not a skip"
ok "smoke: ESPN answering with another game (or no header) is ESPN down for the smoke game"

STUB_ESPN_CODE=503 STUB_PROCESS_CODE=503 smoke && fail "smoke: a busy 503 passed while ESPN is down"
grep -qF "process (green, 3010) -> HTTP 503, expected 200" "$T/out" || fail "smoke: the busy 503 not reported"
ok "smoke: ESPN down excuses only the processor's ESPN 503, not another 503"

STUB_PROCESS_CODE=503 STUB_PROCESS_BODY=$ESPN_DOWN smoke && fail "smoke: the ESPN-outage 503 passed while ESPN answers"
grep -qF "process (green, 3010) -> HTTP 503, expected 200" "$T/out" || fail "smoke: the 503 with ESPN up not reported"
ok "smoke: the processor's ESPN 503 fails when ESPN answers the host (another asset it could not fetch)"

STUB_ESPN_CODE=503 STUB_PROCESS_CODE=500 STUB_PROCESS_BODY=$ESPN_DOWN smoke && fail "smoke: a 500 passed as an ESPN outage"
grep -qF "process (green, 3010) -> HTTP 500, expected 200" "$T/out" || fail "smoke: the 500 not reported"
ok "smoke: only the 503 is ESPN's; a 500 that mentions ESPN still fails"

STUB_PROCESS_BODY='{"plays":[],"advBoxScore":{}}' smoke && fail "smoke: a final with no plays passed"
grep -qF "process (green, 3010) -> the answer lacks '\"plays\":[{'" "$T/out" || fail "smoke: empty plays not named"
for box in null '{}'; do
  STUB_PROCESS_BODY="{\"plays\":[{\"id\":\"1\"}],\"advBoxScore\":$box}" smoke && fail "smoke: a final with box score $box passed"
  grep -qF "process (green, 3010) -> the answer lacks '\"advBoxScore\":{\"'" "$T/out" || fail "smoke: box score $box not named"
done
ok "smoke: a final's /process needs non-empty plays and the box score"

: > "$T/home/.env"
smoke && fail "smoke: passed with no API token"
grep -qF "no PYTHON_HTTP_TOKEN in" "$T/out" || fail "smoke: missing token not named"
ok "smoke: a missing API token fails, named"

echo "all $PASS passed"
