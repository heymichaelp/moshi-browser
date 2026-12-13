#!/usr/bin/env bash
# Stop Moshi-browser.
#   stop.sh                    stop every instance and the shared Chromium (profile and sign-ins kept)
#   stop.sh <name|port>        stop one instance; its tabs stay open in the shared Chromium and come
#                              back when you start the same name again. An isolated one also stops
#                              its own Chromium.
#   --wipe                     also delete cookies and storage (the shared
#                              profile with no name, or that isolated instance's profile)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/config.sh"; mb_load_config
STATE="$MB_STATE"
MB="$HERE/mb.mjs"
WIPE=0; TARGET=""
for a in "$@"; do case "$a" in --wipe) WIPE=1 ;; -h|--help) sed -n 2,9p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; *) TARGET="${TARGET:+$TARGET }$a" ;; esac; done

wipe_profile() {
  local P="$1/Default"
  rm -rf "$P/Cookies" "$P/Cookies-journal" "$P/Network/Cookies" "$P/Network/Cookies-journal" \
         "$P/Local Storage" "$P/LocalStorage" "$P/LocalStorage-wal" "$P/Session Storage" "$P/IndexedDB" \
         "$P/Sessions" "$P/Service Worker" "$P/Login Data" "$P/Login Data-journal" "$P/Web Data" "$P/Web Data-journal"
  echo "wiped cookies and storage in $1"
}
gone() { for _ in $(seq 40); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.25; done; return 1; }

stop_one() {   # args: port pid chromePid isolated profile
  local port=$1 pid=$2 cpid=$3 iso=$4 prof=$5
  if kill "$pid" 2>/dev/null && gone "$pid"; then echo "viewer :$port stopped"; fi
  if [ "$iso" = 1 ] && [ "$cpid" != "-" ]; then
    if kill "$cpid" 2>/dev/null && gone "$cpid"; then echo "isolated Chromium stopped"; fi
    if [ "$WIPE" = 1 ]; then wipe_profile "$(dirname "$prof")/profile"; fi
  fi
  return 0
}

if [ -n "$TARGET" ]; then
  line="$(node "$MB" resolve "$TARGET")" || { echo "no running instance \"$TARGET\""; node "$MB" list; exit 1; }
  stop_one $line
else
  for f in "$STATE"/instances/*.json; do
    [ -e "$f" ] || continue
    port="$(basename "$f" .json)"
    if line="$(node "$MB" resolve "$port")"; then stop_one $line; fi
  done
  # anything still listening on a viewer port (e.g. an old pre-instance viewer)
  for p in $(seq $MB_VIEW_PORTS); do
    pid="$(ss -ltnpH "sport = :$p" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)"
    if [ -n "$pid" ] && ps -o args= -p "$pid" | grep -q viewer.mjs; then kill "$pid" && echo "viewer :$p stopped"; fi
  done
  "$HERE/chromium.sh" stop >/dev/null 2>&1 || true
  for _ in $(seq 40); do ss -ltnH "sport = :$MB_SHARED_CDP" | grep -q . || break; sleep 0.25; done
  echo "shared Chromium stopped"
  if [ "$WIPE" = 1 ]; then wipe_profile "$STATE/profile"; fi
fi
ss -ltnH | awk '{print $4}' | grep -E '127\.0\.0\.1:(73[3-6][0-9]|92[2-4][0-9])$' | sed 's/^/still listening: /' || echo "nothing listening on the Moshi-browser ports"
