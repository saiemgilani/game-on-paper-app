#!/usr/bin/env bash
# setup-blue-green.sh: the one-time host setup for blue/green API deploys (NM-0141), run as root on api-gameonpaper
# from a copy of this folder (scripts/api-host):
#   sudo bash setup-blue-green.sh --dry-run          print every change and the site file diff, write nothing
#   sudo bash setup-blue-green.sh                    apply
#   sudo bash setup-blue-green.sh rollback STAMP     undo the run that printed STAMP
#
# What it changes (a step that is already done is skipped, so a second run changes nothing):
#   1. /usr/local/sbin/gop-api-switch (root 755) and /etc/sudoers.d/gop-api-switch: gop-api, the deploy user, may run
#      that one script as root with no password. It rewrites the nginx upstreams, nginx -t, reloads.
#   2. /home/gop-api/gop-api-deploy.sh, and a gop-api.service drop-in that boots and stops the serving slot with it
#      (the unit's own `docker compose up -d` would start the pre-blue/green project at boot).
#   3. /usr/local/sbin/gop-healthprobe.sh: the blue/green-aware probe (checks the serving slot's containers/ports).
#   4. /etc/nginx/gop-api-upstream.conf: the api_backend and api_light upstreams, for blue (3000/3001, today's
#      ports). The site file drops its two upstream blocks and includes this file instead. nginx -t, then reload.
#   5. /var/lib/gop-api/active-slot = blue: the slot nginx serves. The running compose project gop-api counts as blue,
#      so the first blue/green deploy brings up green (3010/3011), switches nginx, then removes gop-api.
#   Steps 4-5 come last: once nginx includes the upstream file, `auto` deploys run blue/green.
# Every file it replaces is first copied to <file>.bak.STAMP, and /var/lib/gop-api/setup.STAMP.manifest lists what to
# restore or delete. Nothing restarts: the API keeps serving throughout, and only the nginx reload touches traffic.
#
# Rollback (`rollback STAMP`) puts every file back, reloads systemd and nginx. It refuses while the API runs as a
# blue/green slot, because the restored nginx and gop-api.service only know the project gop-api on 3000/3001: first
# run the deploy workflow with deploy_mode=legacy (it removes both slots, brings up gop-api on 3000/3001 and points
# nginx at blue), then roll back.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SITE_LINK=/etc/nginx/sites-enabled/api.gameonpaper.com
INC=/etc/nginx/gop-api-upstream.conf
SWITCH=/usr/local/sbin/gop-api-switch
SUDOERS=/etc/sudoers.d/gop-api-switch
STATE_DIR=/var/lib/gop-api
SLOT_FILE=$STATE_DIR/active-slot
DEPLOY_SCRIPT=/home/gop-api/gop-api-deploy.sh
DROPIN=/etc/systemd/system/gop-api.service.d/blue-green.conf
PROBE=/usr/local/sbin/gop-healthprobe.sh
STAMP=$(date +%Y%m%d%H%M%S)
MANIFEST=$STATE_DIR/setup.$STAMP.manifest
DRY_RUN=0

say() { echo "[setup-blue-green] $*"; }
die() { echo "[setup-blue-green] ERROR: $*" >&2; exit 1; }
run() { if [ "$DRY_RUN" = 1 ]; then echo "DRY-RUN: $*"; else "$@"; fi; }

# note PATH in the manifest before replacing it: restore its backup on rollback, or delete it if it is new
backup() {
  local path=$1
  if [ -e "$path" ]; then
    run cp -p "$path" "$path.bak.$STAMP"
    [ "$DRY_RUN" = 1 ] || echo "restore $path $path.bak.$STAMP" >> "$MANIFEST"
  else
    [ "$DRY_RUN" = 1 ] || echo "remove $path" >> "$MANIFEST"
  fi
}

# install_file SRC DEST MODE OWNER: skip if DEST already has SRC's content
install_file() {
  local src=$1 dest=$2 mode=$3 owner=$4
  if cmp -s "$src" "$dest"; then say "$dest is current"; return 0; fi
  backup "$dest"
  run install -o "$owner" -g "$owner" -m "$mode" "$src" "$dest"
  say "installed $dest"
}

# the site file without its two upstream blocks (and the comment lines right above each), with the include where
# the first one was
edited_site() {
  awk -v inc="$INC" '
    /^#/ && !skip { held = held $0 "\n"; next }
    /^upstream api_(backend|light) \{/ {
      held = ""
      skip = 1
      if (!done) {
        print "# api_backend and api_light: the serving blue/green slot'"'"'s ports, written by gop-api-switch on each deploy."
        print "include " inc ";"
        done = 1
      }
      next
    }
    skip && /^\}/ { skip = 0; next }
    skip { next }
    { printf "%s", held; held = ""; print }
    END { printf "%s", held }
  ' "$1"
}

apply() {
  [ "$(id -u)" = 0 ] || die "run as root"
  local f site tmp
  for f in gop-api-switch gop-api-deploy.sh gop-healthprobe.sh; do [ -f "$HERE/$f" ] || die "$HERE/$f is missing"; done
  site=$(readlink -f "$SITE_LINK")
  [ -f "$site" ] || die "no site file at $SITE_LINK"
  nginx -t -q || die "nginx -t fails before any change: fix that first"
  id gop-api >/dev/null || die "no gop-api user"
  # the site file edit is checked before anything is written, so a site this setup does not expect changes nothing
  local edited=""
  if ! grep -Fq "include $INC;" "$site"; then
    # move only the upstreams this setup knows: today's blue ports
    if ! grep -Fq "server 127.0.0.1:3000 max_fails=3 fail_timeout=10s;" "$site" \
       || ! grep -Fq "server 127.0.0.1:3001 max_fails=3" "$site"; then
      die "$site's upstreams are not on 127.0.0.1:3000/3001 as expected: nothing was changed"
    fi
    edited=$(mktemp)
    edited_site "$site" > "$edited"
    if grep -q '^upstream api_' "$edited" || [ "$(grep -Fc "include $INC;" "$edited")" != 1 ]; then
      rm -f "$edited"; die "could not move the upstream blocks out of $site: nothing was changed"
    fi
  fi
  [ "$DRY_RUN" = 1 ] || { install -d -m 755 "$STATE_DIR"; : > "$MANIFEST"; }
  say "stamp $STAMP"

  # 1. the switch helper and the sudo rule for it
  install_file "$HERE/gop-api-switch" "$SWITCH" 755 root
  tmp=$(mktemp)
  echo "gop-api ALL=(root) NOPASSWD: $SWITCH" > "$tmp"
  if cmp -s "$tmp" "$SUDOERS"; then
    say "$SUDOERS is current"
  else
    visudo -cqf "$tmp" || die "the sudoers rule does not parse"
    backup "$SUDOERS"
    run install -o root -g root -m 440 "$tmp" "$SUDOERS"
    say "installed $SUDOERS"
  fi
  rm -f "$tmp"

  # 2. the deploy script and gop-api.service
  install_file "$HERE/gop-api-deploy.sh" "$DEPLOY_SCRIPT" 755 gop-api
  tmp=$(mktemp)
  cat > "$tmp" <<EOF
# blue/green deploys (game-on-paper-app scripts/api-host, setup-blue-green.sh): boot the slot nginx serves and stop
# every gop-api project at shutdown, instead of the pre-blue/green compose project in /home/gop-api.
[Service]
ExecStart=
ExecStart=/bin/bash $DEPLOY_SCRIPT start
ExecStop=
ExecStop=/bin/bash $DEPLOY_SCRIPT stop
EOF
  if cmp -s "$tmp" "$DROPIN"; then
    say "$DROPIN is current"
  else
    run mkdir -p "$(dirname "$DROPIN")"
    backup "$DROPIN"
    run install -o root -g root -m 644 "$tmp" "$DROPIN"
    # no restart: the unit stays active (RemainAfterExit) and its new commands run at the next boot or shutdown
    run systemctl daemon-reload
    say "installed $DROPIN"
  fi
  rm -f "$tmp"

  # 3. the probe, slot-aware (before any slot exists it checks gop-api on 3000/3001, as now)
  install_file "$HERE/gop-healthprobe.sh" "$PROBE" 700 root

  # 4. the slot nginx serves, before nginx includes it: a run cut off between the two leaves a host `auto` still
  # deploys the legacy way, and a second run finishes it
  if [ -f "$SLOT_FILE" ]; then
    say "$SLOT_FILE says $(cat "$SLOT_FILE")"
  else
    backup "$SLOT_FILE"
    if [ "$DRY_RUN" = 1 ]; then echo "DRY-RUN: write blue to $SLOT_FILE"; else echo blue > "$SLOT_FILE"; chmod 644 "$SLOT_FILE"; fi
  fi

  # 5. nginx: the upstream include. Last: from here on `auto` deploys are blue/green
  if [ -z "$edited" ]; then
    say "$site already includes $INC"
  else
    tmp=$edited
    say "site file change:"
    diff -u "$site" "$tmp" || true
    if [ "$DRY_RUN" = 1 ]; then
      echo "DRY-RUN: write $INC:"; bash "$HERE/gop-api-switch" render blue
      rm -f "$tmp"
    else
      backup "$site"
      backup "$INC"
      "$SWITCH" render blue > "$INC"
      chmod 644 "$INC"
      cat "$tmp" > "$site"
      rm -f "$tmp"
      if ! nginx -t -q; then
        cp -p "$site.bak.$STAMP" "$site"
        rm -f "$INC"
        die "nginx -t failed with the include; the site file is back as it was and nothing was reloaded"
      fi
    fi
  fi
  if [ "$DRY_RUN" != 1 ]; then
    "$SWITCH" check >/dev/null || die "gop-api-switch check fails after the change (see above); roll back with: sudo bash $0 rollback $STAMP"
    nginx -s reload
    sleep 2
    code=$(curl -sk -o /dev/null -w '%{http_code}' -m 10 --resolve api.gameonpaper.com:443:127.0.0.1 https://api.gameonpaper.com/healthz || true)
    [ "$code" = 200 ] || die "nginx /healthz answers '$code' after the reload; roll back with: sudo bash $0 rollback $STAMP"
    say "nginx reloaded; it serves $("$SWITCH" check)"
    # what the deploy will run: gop-api, sudo with no password
    sudo -u gop-api sudo -n "$SWITCH" check >/dev/null || die "gop-api cannot run 'sudo -n $SWITCH check'; roll back with: sudo bash $0 rollback $STAMP"
  fi

  if [ "$DRY_RUN" = 1 ]; then say "dry run: nothing was changed"; else
    say "done. Rollback: sudo bash $0 rollback $STAMP (manifest $MANIFEST)"
  fi
}

rollback() {
  [ "$(id -u)" = 0 ] || die "run as root"
  local stamp=${1:-} manifest action path bak slot
  [ -n "$stamp" ] || die "usage: $0 rollback STAMP"
  manifest=$STATE_DIR/setup.$stamp.manifest
  [ -f "$manifest" ] || die "no manifest $manifest"
  slot=$(cat "$SLOT_FILE" 2>/dev/null || echo blue)
  [ "$slot" = blue ] || die "nginx serves the $slot slot: run the deploy workflow with deploy_mode=legacy first (see the header)"
  [ -z "$(docker ps -aq --filter label=com.docker.compose.project=gop-api-blue)" ] \
    || die "the API runs as the gop-api-blue slot: run the deploy workflow with deploy_mode=legacy first (see the header)"
  # newest change first
  tac "$manifest" | while read -r action path bak; do
    case "$action" in
      restore) cp -p "$bak" "$path"; say "restored $path" ;;
      remove) rm -f "$path"; say "removed $path" ;;
      *) die "bad manifest line: $action $path" ;;
    esac
  done
  systemctl daemon-reload
  nginx -t -q || die "nginx -t fails after the rollback: fix it by hand before reloading"
  nginx -s reload
  say "rolled back $stamp"
}

# sourced by test_blue_green.sh for edited_site: define the functions only
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0
case "${1:-}" in
  --dry-run) DRY_RUN=1; apply ;;
  "") apply ;;
  rollback) rollback "${2:-}" ;;
  *) die "usage: $0 [--dry-run] | rollback STAMP" ;;
esac
