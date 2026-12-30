#!/usr/bin/env bash
#
# gop-api-smoke.sh -- the API half of the post-deploy smoke check. .github/workflows/deploy.yml runs it on the API
# host over ssh once gop-api-deploy.sh has finished; the web half is astro/scripts/smoke-check.mjs.
#
# It runs on the host, not the runner: Cloudflare challenges a GitHub runner's requests to api.gameonpaper.com, and
# the CI skip rule (cookie gop_evidence) covers gameonpaper.com only.
#
#   1. nginx, locally:          https://api.gameonpaper.com/healthz answers 200
#   2. the serving slot's app:  /healthcheck says ok on the heavy and the light pool
#   3. one data route:          /cfb/<game>/process, with the API token, returns the game's plays and box score
#                               (its "ESPN is unavailable" 503 is a SKIP when ESPN fails this host too: an ESPN
#                               outage says nothing about the deploy)
#
# Each check wants HTTP 200, a known string in the answer, and the answer inside its time limit. Every failure is
# printed; exit 1 when any check failed. Reads the token from the deployed .env and never prints it.
# The workflow pipes this file to `bash -s` over ssh, so nothing here may read stdin (it would eat the script).
#   bash gop-api-smoke.sh
#   bash gop-api-smoke.sh --recovery   # after maintenance, require a verified final and matching SDKs
set -uo pipefail

recovery=0
expected_sdk=
VERIFY=
if [ "$#" -gt 0 ]; then
    if [[ $1 != --recovery || $# -gt 2 || ( $# == 2 && ! ${2:-} =~ ^[0-9a-f]{40}$ ) ]]; then
        echo "usage: gop-api-smoke.sh [--recovery [expected-sdk-sha]]" >&2
        exit 2
    fi
    recovery=1
    expected_sdk=${2:-}
fi

DIR=${GOP_API_DIR:-/home/gop-api}
SLOT_FILE=${GOP_API_SLOT_FILE:-/var/lib/gop-api/active-slot}
# a final with full play-by-play, the same game the web half and the PR evidence load
GAME_ID=${GOP_API_SMOKE_GAME:-401856682}
HOSTNAME_FQDN="api.gameonpaper.com"

# The slot nginx serves. gop-api-switch check names it, and fails mid-switch or when nginx and the slot file
# disagree: then there is no slot to trust, and the smoke fails rather than probe a guess. It takes root's lock, so
# it runs through the deploy user's sudo rule, as gop-api-deploy.sh runs the switch; stdin closed, since this script
# arrives on it. A host without the switch has the slot file, or (before the blue/green setup) the compose project
# on blue's ports.
SWITCH=${GOP_API_SWITCH:-/usr/local/sbin/gop-api-switch}
# Keep the same source of truth throughout. A missing switch or slot file
# during recovery must not silently become a legacy blue deployment.
if [ -x "$SWITCH" ]; then
    serving_slot() { sudo -n "$SWITCH" check 2>/dev/null </dev/null; }
elif [ -e "$SLOT_FILE" ]; then
    serving_slot() { [ ! -x "$SWITCH" ] && cat "$SLOT_FILE"; }
else
    serving_slot() { [ ! -x "$SWITCH" ] && [ ! -e "$SLOT_FILE" ] && echo blue; }
fi
SLOT=$(serving_slot) || SLOT=
case "$SLOT" in
    blue) HEAVY_PORT=3000; LIGHT_PORT=3001 ;;
    green) HEAVY_PORT=3010; LIGHT_PORT=3011 ;;
    *) echo "FAIL serving slot -> neither gop-api-switch check nor $SLOT_FILE names blue or green"; exit 1 ;;
esac

TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
FAILS=0
SKIPS=0

# Recovery requires affirmative evidence. Read JSON from disk, never from
# the SSH input stream, and never log the response body or a parser error.
verify_recovery() {
    python3 - "$TMP" "$1" "$GAME_ID" "$expected_sdk" <<'PY' 2>/dev/null
import json
import pathlib
import re
import sys

folder, kind, game, expected = sys.argv[1:]
root = pathlib.Path(folder)
# Reject ambiguous evidence at every level, including the pool SHA
# and terminal scores. json.loads otherwise takes the last occurrence.
def unique_fields(pairs):
    result = dict(pairs)
    if len(pairs) != len(result):
        raise ValueError("duplicate response field")
    return result


def invalid_number(value):
    # Python accepts NaN and infinities, but the Worker cannot parse them.
    raise ValueError("invalid JSON number")


def distinct_plays(plays):
    # ESPN sends decimal IDs, sometimes as strings. Never convert a
    # large play ID through floating point or treat two spellings as plays.
    seen = set()
    for play in plays:
        if not isinstance(play, dict) or str(play.get("game_id", game)) != game:
            return False
        key = str(play.get("id")).lstrip("0")
        # The recovery probe targets an ESPN football final. Some SDK
        # responses omit game_id, but every play ID still starts with it.
        if not re.fullmatch(re.escape(game) + r"[0-9]+", key) or key in seen:
            return False
        seen.add(key)
    return True


body = json.loads((root / "body").read_bytes(), object_pairs_hook=unique_fields, parse_constant=invalid_number)
if kind == "busy":
    # Only app.py _busy establishes that processing never began. Do not
    # let a second status mask an error or accept a mixed result payload.
    refusal = {"status": "busy", "message": "Processor busy, retry shortly."}
    sys.exit(0 if body == refusal else 1)
if kind == "final":
    header = body["header"]
    competitions = header["competitions"]
    if not isinstance(competitions, list) or len(competitions) != 1:
        sys.exit(1)
    event = competitions[0]
    # A truncated or stale set of plays may still have the right game ID.
    # Bind the last processed score to the final by side, not array order.
    teams = event["competitors"]
    scores = {team["homeAway"]: str(team["score"]) for team in teams}
    # The summary and processed plays are separate inputs. A valid
    # header alone cannot attest to the payload from the serving pool.
    ok = (str(header["id"]) == game and str(event["id"]) == game
          and str(body.get("gameId")) == game
          and event["status"]["type"]["completed"] is True
          and event["status"]["type"].get("state", "post") == "post"
          and isinstance(body["plays"], list) and body["plays"]
          and distinct_plays(body["plays"])
          and len(teams) == 2 and set(scores) == {"home", "away"}
          and all(re.fullmatch(r"[0-9]+", score)
                  and str(body["plays"][-1].get(side + "Score")) == score
                  for side, score in scores.items())
          and isinstance(body["advBoxScore"], dict) and body["advBoxScore"])
else:
    sha = body["sportsdataverse"]["sha"]
    ok = body["status"] == "ok" and re.fullmatch("[0-9a-f]{40}", sha)
    # Both pools can agree on the same stale installation.
    if ok and expected and sha != expected:
        print("pool SDK differs from the expected release")
        sys.exit(1)
    if ok and kind == "heavy":
        (root / "heavy").write_text(sha)
    elif ok:
        ok = (root / "heavy").read_text() == sha
        if ok:
            print("both pools report sportsdataverse-py " + sha)
sys.exit(0 if ok else 1)
PY
}

# check NAME MAX_SECONDS EXPECT CURL_ARGS...: HTTP 200, every line of EXPECT in the body (when not empty), answered
# within MAX_SECONDS. TRIES=n retries a failure after 10 s (the processor answers 503 "busy" while a game holds its
# worker). ESPN_MAY_BE_DOWN=1: a last answer that is the processor's "ESPN is unavailable" 503 (python/app.py
# AssetFetchError) is a SKIP, not a failure, when ESPN fails this host too (espn_down). The processor gives the same
# 503 for any hosted asset it could not fetch, so with ESPN answering that 503 is a regression and fails.
ESPN_URL=${GOP_API_SMOKE_ESPN:-"https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary?event=${GAME_ID}"}
# true when ESPN gives this host no game summary for the smoke game (the fetch the processor makes, sportsdataverse-py
# cfb_pbp): no answer, a non-200, or a body without a header and the game's id (an error object or another game is
# no answer). Cache-busted as the processor's fetch is, so ESPN's edge cache cannot answer for an origin that is down.
espn_down() {
    local c
    c=$(curl -sS -m 15 -o "$TMP/espn" -w '%{http_code} %{time_total}' "${ESPN_URL}&_=$(date +%s%N)" 2>/dev/null) || true
    [ "${c%% *}" != 200 ] || ! grep -qF '"header"' "$TMP/espn" || ! grep -qF "\"$GAME_ID\"" "$TMP/espn"
}
check() {
    local name=$1 max=$2 expect=$3 out code secs problem i want current
    shift 3
    for i in $(seq 1 "${TRIES:-1}"); do
        [ "$i" = 1 ] || sleep 10
        problem=""
        rm -f "$TMP/body" || exit 1
        # A deploy can retire the pool during a retry delay. Verify the
        # serving slot immediately before each recovery processor request.
        if [ "$recovery" = 1 ] && [ "$VERIFY" = final ]; then
            current=$(serving_slot) || current=
            if [ "$current" != "$SLOT" ]; then
                echo "FAIL serving slot changed or could not be reverified before processing. Rerun against the active release."
                exit 1
            fi
        fi
        out=$(curl -sS -m "$max" -o "$TMP/body" -w '%{http_code} %{time_total}' "$@" 2>"$TMP/err") || out="000 0"
        code=${out%% *}
        secs=${out##* }
        if [ "$code" = 000 ] || [ -z "$code" ]; then
            problem="no answer within ${max}s ($(head -c 200 "$TMP/err" | tr '\n' ' '))"
        elif [ "$code" != 200 ]; then
            problem="HTTP $code, expected 200"
        elif [ -n "$expect" ]; then
            while IFS= read -r want; do
                grep -qF -- "$want" "$TMP/body" || { problem="the answer lacks '$want'"; break; }
            done <<< "$expect"
        fi
        if [ -z "$problem" ] && [ "$recovery" = 1 ] && [ -n "${VERIFY:-}" ] && ! verify_recovery "$VERIFY"; then
            problem="unverified $VERIFY response (check python3, pool revisions and final identity)"
        fi
        # A completed /process may already have appended per-game diagnostics.
        # Retrying a semantically invalid 200 can duplicate those rows.
        [ "$code" != 200 ] || break
        # In recovery a transfer error may follow successful processing.
        # Retry only an explicit busy refusal from the processor.
        if [ "$recovery" = 1 ] && [ "${VERIFY:-}" = final ]; then
            if [ "$code" != 503 ] || ! verify_recovery busy; then break; fi
        fi
    done
    if [ -n "$problem" ] && [ -n "${ESPN_MAY_BE_DOWN:-}" ] && [ "$code" = 503 ] && grep -qF 'ESPN is unavailable' "$TMP/body" && espn_down; then
        SKIPS=$((SKIPS + 1))
        echo "SKIP $name -> ESPN is unavailable (the processor's 503 on attempt $i, and ESPN fails this host): the processor could not be checked"
        # the runner reads ssh's output as the step's: an annotation, as the web half's skip
        echo "::warning title=API smoke skipped::$name: ESPN is unavailable, so the processor could not be checked"
    elif [ -n "$problem" ]; then
        FAILS=$((FAILS + 1))
        echo "FAIL $name -> $problem"
    else
        echo "ok   $name -> 200 in ${secs}s"
    fi
}

# --resolve, not a bare IP: the real hostname keeps SNI right, or nginx rejects the handshake (gop-healthprobe.sh)
check "nginx /healthz (local)" 10 "" --resolve "${HOSTNAME_FQDN}:443:127.0.0.1" "https://${HOSTNAME_FQDN}/healthz"
# 30 s: the heavy pool runs one request per worker, so this can wait behind a game
VERIFY=heavy check "app /healthcheck ($SLOT heavy, $HEAVY_PORT)" 30 '"ok"' "http://127.0.0.1:${HEAVY_PORT}/healthcheck"
VERIFY=light check "app /healthcheck ($SLOT light, $LIGHT_PORT)" 10 '"ok"' "http://127.0.0.1:${LIGHT_PORT}/healthcheck"

# Processing can append diagnostics. During recovery, never run it against
# an unverified or already retired pool. Still check both health endpoints
# above so the owner can diagnose a split release from one report.
if [ "$recovery" = 1 ] && [ "$FAILS" -gt 0 ]; then
    echo "FAIL recovery prerequisites -> processor not requested"
    exit 1
fi

# The data route: a full process of one final game (ESPN fetch, sportsdataverse-py, the response the game page
# renders), wanting plays and the advanced box score (orjson's compact JSON: a non-empty list, a non-empty object).
# The processor always fetches ESPN, so an ESPN outage is its 503, skipped when ESPN fails this host too. The token
# goes to curl in a header file, never on a command line another user could read.
token=$(grep -E '^PYTHON_HTTP_TOKEN=' "$DIR/.env" 2>/dev/null | head -1 | cut -d= -f2-)
if [ -z "$token" ]; then
    FAILS=$((FAILS + 1))
    echo "FAIL /cfb/$GAME_ID/process -> no PYTHON_HTTP_TOKEN in $DIR/.env"
else
    (umask 077; printf 'Authorization: Bearer %s\n' "$(printf '%s' "$token" | base64 | tr -d '\n')" > "$TMP/auth")
    TRIES=3 ESPN_MAY_BE_DOWN=1 VERIFY=final check "/cfb/$GAME_ID/process ($SLOT, $HEAVY_PORT)" 120 $'"plays":[{\n"advBoxScore":{"' \
        -H "@$TMP/auth" "http://127.0.0.1:${HEAVY_PORT}/cfb/${GAME_ID}/process"
fi

if [ "$recovery" = 1 ]; then
    current=$(serving_slot) || current=
    if [ "$current" != "$SLOT" ]; then
        echo "FAIL serving slot changed or could not be reverified during recovery. Rerun against the active release."
        FAILS=$((FAILS + 1))
    fi
fi
if [ "$FAILS" -gt 0 ]; then
    echo "$FAILS API smoke check(s) failed"
    exit 1
fi
if [ "$SKIPS" -gt 0 ] && [ "$recovery" = 1 ]; then
    echo "INCOMPLETE recovery: the processor was not verified"
    exit 2
fi
if [ "$SKIPS" -gt 0 ]; then echo "all checked API smoke checks passed ($SKIPS skipped: ESPN unavailable)"
else echo "all API smoke checks passed"; fi
