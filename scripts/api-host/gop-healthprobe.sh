#!/usr/bin/env bash
#
# gop-healthprobe.sh -- on-droplet deep health probe for api.gameonpaper.com.
#
# This is the half of the monitoring story that outside uptime monitors
# structurally cannot do. They see api.gameonpaper.com through Cloudflare, so
# they observe "the edge answered"; they cannot see Postgres on the database droplet, and they
# cannot tell a healthy origin from a cached response over a dead one. This
# runs on the box and checks the things behind the edge.
#
# Conversely it cannot report that the droplet is down -- a dead box runs no
# probes. That is what the Healthchecks.io dead-man's-switch covers: silence
# from this script is itself an alert.
#
# This copy (game-on-paper-app scripts/api-host) is ClaudeCowork tools/gop-monitoring's probe made
# blue/green-aware: it checks the slot nginx serves (/var/lib/gop-api/active-slot, written by
# gop-api-switch), not fixed container names and ports. setup-blue-green.sh installs it.

set -uo pipefail

CONF=/etc/gop-monitoring/gop-monitoring.conf
STATE_DIR=/var/lib/gop-monitoring
STATE_FILE="$STATE_DIR/last-alert"
HOSTNAME_FQDN="api.gameonpaper.com"
CERT_PATH="/etc/letsencrypt/live/${HOSTNAME_FQDN}/fullchain.pem"

# shellcheck source=/dev/null
[[ -r "$CONF" ]] && source "$CONF"
HC_PING_URL="${HC_PING_URL:-}"
DISCORD_WEBHOOK_URL="${DISCORD_WEBHOOK_URL:-}"
CERT_WARN_DAYS="${CERT_WARN_DAYS:-21}"
REALERT_INTERVAL="${REALERT_INTERVAL:-3600}"
APP_ENV_FILE_CONF="${APP_ENV_FILE:-}"

mkdir -p "$STATE_DIR"

# The serving blue/green slot (scripts/api-host). Once nginx includes gop-api-switch's upstream file, gop-api-switch
# check names it and fails when its files disagree or a switch was interrupted; before the setup, the compose project
# gop-api on 3000/3001 serves, which counts as blue.
SLOT=blue; SLOT_ERR=""
if grep -Eqs '^[[:space:]]*include[[:space:]]+/etc/nginx/gop-api-upstream\.conf;' /etc/nginx/sites-enabled/api.gameonpaper.com; then
    SLOT=$(/usr/local/sbin/gop-api-switch check 2>&1) || { SLOT_ERR=$SLOT; SLOT=$(cat /var/lib/gop-api/active-slot 2>/dev/null); }
fi
case "$SLOT" in
    green) HEAVY_PORT=3010; LIGHT_PORT=3011; PROJECTS="gop-api-green" ;;
    *)     SLOT=blue; HEAVY_PORT=3000; LIGHT_PORT=3001; PROJECTS="gop-api-blue gop-api" ;;
esac
# the slot's compose project that has containers (stopped ones too, so a crashed pool shows as exited)
PROJECT=""
for p in $PROJECTS; do
    [[ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$p" 2>/dev/null)" ]] && { PROJECT=$p; break; }
done
# project_container SERVICE: PROJECT's container for a compose service (python, python-light); empty if none
project_container() {
    local id
    [[ -n "$PROJECT" ]] || return 0
    id=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
             --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -1)
    [[ -n "$id" ]] && docker inspect -f '{{.Name}}' "$id" 2>/dev/null | sed 's#^/##'
}
HEAVY_CTR=$(project_container python)
LIGHT_CTR=$(project_container python-light)
# the .env the serving project runs with: a slot's own copy, or the uploaded one for gop-api
if [[ -n "$APP_ENV_FILE_CONF" ]]; then APP_ENV_FILE=$APP_ENV_FILE_CONF
elif [[ "$PROJECT" == gop-api-* ]]; then APP_ENV_FILE=/home/gop-api/.env.$SLOT
else APP_ENV_FILE=/home/gop-api/.env; fi

FAILURES=()
DETAILS=()

pass() { DETAILS+=("[ok]   $1"); }
fail() { DETAILS+=("[FAIL] $1"); FAILURES+=("$1"); }
warn() { DETAILS+=("[warn] $1"); FAILURES+=("$1"); }

# --- 1. nginx edge, locally ------------------------------------------------
# --resolve rather than -H "Host:" is deliberate. Pointing curl at the bare IP
# sends no SNI, so nginx falls through to the `ssl_reject_handshake on` default
# server and the TLS handshake dies before HTTP happens -- you get a connection
# error, not a status code, and the check looks like an outage every run.
# --resolve keeps the real hostname (so SNI is correct) while still dialling
# loopback, which conf.d/cloudflare.conf allowlists as 127.0.0.0/8.
code=$(curl -sk -o /dev/null -w '%{http_code}' -m 10 \
        --resolve "${HOSTNAME_FQDN}:443:127.0.0.1" \
        "https://${HOSTNAME_FQDN}/healthz" 2>/dev/null)
if [[ "$code" == "200" ]]; then
    pass "nginx edge /healthz (local) -> 200"
else
    fail "nginx edge /healthz (local) -> ${code:-connection failed}"
fi

# --- 1b. full external path through Cloudflare -----------------------------
# Exercises DNS, the Cloudflare proxy and the public cert chain -- the parts a
# loopback check deliberately bypasses. A failure here alerts like any other.
# When the local check passes, look first at DNS, Cloudflare and the
# Cloudflare-to-origin hop (a 52x), since nginx itself answered on loopback.
#
# Super Bot Fight Mode scores curl from this datacenter IP as a bot. A Cloudflare
# custom rule skips it for GET /healthz from this box's IPv4, so the full path
# answers 200; -4 keeps the probe on IPv4 should the droplet ever get IPv6 (the
# hostname has AAAA records). A 403 with `cf-mitigated: challenge` means the
# edge challenged the request and it never reached the origin. That fails like
# anything else, with the likely causes listed.
edge=$(curl -4 -s -o /dev/null -D - -w '%{http_code}' -m 15 \
        "https://${HOSTNAME_FQDN}/healthz" 2>/dev/null | tr -d '\r')
code=${edge##*$'\n'}   # -w prints the status after the headers, on the last line
[[ "$code" =~ ^[1-9][0-9][0-9]$ ]] || code="no response"
if [[ "$code" == "200" ]]; then
    pass "edge via Cloudflare -> 200"
elif [[ "$code" == "403" ]] && grep -qiE '^cf-mitigated:[[:space:]]*challenge' <<<"$edge"; then
    fail "edge via Cloudflare -> 403 challenge, origin not reached (skip rule for this box's IPv4 on /healthz missing or not matching, or Under Attack mode or another challenge rule)"
else
    fail "edge via Cloudflare -> ${code} (DNS, Cloudflare or the Cloudflare-to-origin hop)"
fi

# --- 2. application --------------------------------------------------------
# 30 s: the heavy pool runs one request per worker, so this can wait behind a football game.
body=$(curl -s -m 30 "http://127.0.0.1:${HEAVY_PORT}/healthcheck" 2>/dev/null)
if [[ "$(jq -r '.status // empty' <<<"$body" 2>/dev/null)" == "ok" ]]; then
    pass "app /healthcheck ($SLOT, ${HEAVY_PORT}) -> ok ($(jq -r '.sportsdataverse.version // "?"' <<<"$body" 2>/dev/null))"
else
    fail "app /healthcheck ($SLOT, ${HEAVY_PORT}) -> ${body:-no response}"
fi

# --- 3. container state ----------------------------------------------------
[[ -z "$SLOT_ERR" ]] || fail "blue/green slot state: $SLOT_ERR (checked $SLOT as the slot file says)"
cstate=""
[[ -n "$HEAVY_CTR" ]] && cstate=$(docker inspect "$HEAVY_CTR" --format '{{.State.Status}}/{{.State.Health.Status}}' 2>/dev/null)
if [[ "$cstate" == "running/healthy" ]]; then
    pass "container $HEAVY_CTR -> $cstate"
else
    fail "container ${HEAVY_CTR:-python ($SLOT slot)} -> ${cstate:-not found}"
fi

# --- 3b. light pool (python-light) -------------------------------------------
# nginx's api_light falls back to the heavy pool by itself, so a dead light pool would only show as slower cards and
# ingest; check it here. Skipped when the slot has no light container (before the pool split).
if [[ -n "$LIGHT_CTR" ]]; then
    lstate=$(docker inspect "$LIGHT_CTR" --format '{{.State.Status}}/{{.State.Health.Status}}' 2>/dev/null)
    lbody=$(curl -s -m 10 "http://127.0.0.1:${LIGHT_PORT}/healthcheck" 2>/dev/null)
    if [[ "$lstate" == "running/healthy" && "$(jq -r '.status // empty' <<<"$lbody" 2>/dev/null)" == "ok" ]]; then
        pass "light pool $LIGHT_CTR -> $lstate, /healthcheck ok"
    else
        fail "light pool $LIGHT_CTR -> ${lstate:-?}, /healthcheck ${lbody:-no response}"
    fi
fi

# --- 4. Postgres on the database droplet (sdv-pg) --------------------------
# The blind spot: app /healthcheck reads a version string off disk and never
# touches the database, so the DB can be gone while everything reports green.
dsn=""
if [[ -r "$APP_ENV_FILE" ]]; then
    dsn=$(grep -E '^GOP_PG_DSN_RO=' "$APP_ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//')
    [[ -z "$dsn" ]] && dsn=$(grep -E '^GOP_PG_DSN=' "$APP_ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//')
fi
if [[ -z "$dsn" ]]; then
    warn "postgres -> no DSN found in $APP_ENV_FILE (check skipped)"
elif PGCONNECT_TIMEOUT=8 psql "$dsn" -tAqc 'SELECT 1' >/dev/null 2>&1; then
    pass "postgres SELECT 1 -> ok"
else
    fail "postgres SELECT 1 -> FAILED (${dsn##*@})"  # host:port/db from the DSN, never the password
fi

# --- 5. TLS certificate ----------------------------------------------------
if [[ -r "$CERT_PATH" ]]; then
    end=$(openssl x509 -enddate -noout -in "$CERT_PATH" 2>/dev/null | cut -d= -f2)
    if [[ -n "$end" ]]; then
        days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
        if (( days < CERT_WARN_DAYS )); then
            fail "TLS cert expires in ${days}d (${end}) -- certbot renewal is not working"
        else
            pass "TLS cert ${days}d remaining"
        fi
    fi
else
    fail "TLS cert not readable at $CERT_PATH"
fi

# --- 6. Cloudflare allowlist refresh ----------------------------------------
# If the weekly refresh stops, conf.d/cloudflare.conf goes stale, and the next
# time Cloudflare adds an edge range that range's traffic starts getting 403ed
# at the origin -- a partial outage that looks like nothing from the inside.
#
# Check the unit's last run, NOT the file's "# Generated:" stamp. The refresh
# script diffs with that stamp stripped and skips the rewrite when Cloudflare
# published no changes, so a healthy timer legitimately leaves the file
# untouched for months. Reading the file's age flags that as an outage.
#
# systemd forgets the last run at every reboot, and the next one can be a week away. So each probe saves the last
# finished run systemd reports, and reads its own copy when systemd has none (or a run is still going, whose exit
# status isn't known yet). One `show` call, so the start and the exit status are always the same run's.
CFREC="$STATE_DIR/cloudflare-refresh"   # one line: "<start, epoch seconds> <exit status>"
cfload=""; cfstart=""; cfend=""; cfexit=""
while IFS='=' read -r key value; do
    case "$key" in
        LoadState) cfload=$value ;;
        ExecMainStartTimestamp) cfstart=$value ;;
        ExecMainExitTimestamp) cfend=$value ;;
        ExecMainStatus) cfexit=$value ;;
    esac
done < <(systemctl show refresh-cloudflare-ranges.service \
    -p LoadState -p ExecMainStartTimestamp -p ExecMainExitTimestamp -p ExecMainStatus 2>/dev/null)
cfepoch=""; cfnote=""; cfsave=""
if [[ -n "$cfstart" && -n "$cfend" ]] && cfepoch=$(date -d "$cfstart" +%s 2>/dev/null); then
    { printf '%s %s\n' "$cfepoch" "$cfexit" > "$CFREC.new" && mv -f "$CFREC.new" "$CFREC"; } 2>/dev/null \
        || cfsave="failed"
elif [[ -r "$CFREC" ]] && read -r cfepoch cfexit < "$CFREC" && [[ "$cfepoch $cfexit" =~ ^[0-9]+\ [0-9]+$ ]]; then
    cfnote=" (saved record)"
else
    cfepoch=""
fi
if [[ "$cfload" != "loaded" ]]; then
    fail "Cloudflare refresh unit is ${cfload:-unreadable} in systemd"
elif [[ -z "$cfepoch" ]]; then
    fail "Cloudflare refresh has no recorded run"
else
    cfage=$(( ( $(date +%s) - cfepoch ) / 86400 ))
    if (( cfepoch > $(date +%s) + 300 )); then
        fail "Cloudflare refresh start is in the future (clock changed?)$cfnote"
    elif (( cfage > 10 )); then
        fail "Cloudflare refresh last ran ${cfage}d ago (weekly timer stalled)$cfnote"
    elif [[ "$cfexit" != "0" ]]; then
        fail "Cloudflare refresh last exited ${cfexit}$cfnote"
    elif [[ -n "$cfsave" ]]; then
        fail "Cloudflare refresh ran ${cfage}d ago, exit 0, but its record can't be saved to $CFREC"
    else
        pass "Cloudflare refresh ran ${cfage}d ago, exit 0$cfnote"
    fi
fi

# --- 7. disk ---------------------------------------------------------------
diskpct=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if (( diskpct >= 85 )); then
    fail "disk / at ${diskpct}%"
else
    pass "disk / at ${diskpct}%"
fi

# --- report ----------------------------------------------------------------
report=$(printf '%s\n' "${DETAILS[@]}")
logger -t gop-healthprobe "$(printf '%s; ' "${DETAILS[@]}")"

notify_discord() {
    [[ -z "$DISCORD_WEBHOOK_URL" ]] && return 0
    local title="$1" color="$2" text="$3"
    jq -n --arg t "$title" --arg d "$text" --argjson c "$color" \
        '{embeds:[{title:$t, description:("```\n"+$d+"\n```"), color:$c,
                   footer:{text:"api-gameonpaper - gop-healthprobe"}}]}' \
    | curl -s -m 15 -H 'Content-Type: application/json' -d @- "$DISCORD_WEBHOOK_URL" >/dev/null 2>&1
}

now=$(date +%s)
if (( ${#FAILURES[@]} == 0 )); then
    echo "$report"
    # Recovery notice, only if we were previously alerting.
    if [[ -f "$STATE_FILE" ]]; then
        notify_discord "API recovered" 3066993 "$report"
        rm -f "$STATE_FILE"
    fi
    [[ -n "$HC_PING_URL" ]] && curl -fsS -m 10 --retry 3 -o /dev/null "$HC_PING_URL" 2>/dev/null
    exit 0
else
    echo "$report" >&2
    last=0; [[ -f "$STATE_FILE" ]] && last=$(cat "$STATE_FILE" 2>/dev/null || echo 0)
    if (( REALERT_INTERVAL == 0 || now - last >= REALERT_INTERVAL )); then
        notify_discord "API health check FAILED (${#FAILURES[@]})" 15158332 "$report"
        echo "$now" > "$STATE_FILE"
    fi
    # /fail also drives the Healthchecks.io email + Discord integrations.
    [[ -n "$HC_PING_URL" ]] && curl -fsS -m 10 --retry 3 -o /dev/null \
        --data-raw "$report" "${HC_PING_URL}/fail" 2>/dev/null
    exit 1
fi
