#!/usr/bin/env bash
# Start a named Moshi-browser instance and print its URL.
#   start.sh [--name NAME] [--isolated] [url]
# Default: shares the one signed-in Chromium on 127.0.0.1:9222 (sign-ins carry over); the
# instance gets its own viewer port (first free from 7333) and its own set of tabs.
# --isolated: its own Chromium, profile ($MB_STATE/isolated/<name>/) and CDP port (9223+).
# If an instance with that name is already running, it just opens [url] there.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/config.sh"; mb_load_config
STATE="$MB_STATE"; mkdir -p "$STATE/logs" "$STATE/instances"; chmod 700 "$STATE"
MB="$HERE/mb.mjs"
VIEW_PORTS=$(seq $MB_VIEW_PORTS); CDP_PORTS=$(seq $MB_ISO_CDP_PORTS)   # must match system/moshi-browser-firewall

NAME="Moshi-browser"; ISOLATED=0; URL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="${2:?--name needs a value}"; shift 2 ;;
    --name=*) NAME="${1#--name=}"; shift ;;
    --isolated) ISOLATED=1; shift ;;
    -h|--help) sed -n 2,8p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) URL="$1"; shift ;;
  esac
done

listening() { ss -ltnH "sport = :$1" | grep -q .; }

if node "$MB" resolve "$NAME" >/dev/null 2>&1; then
  if [ -n "$URL" ]; then node "$MB" open "$NAME" "$URL" >/dev/null && echo "opened $URL"; fi
  read -r port _ < <(node "$MB" resolve "$NAME")
  echo "$NAME is already running: http://127.0.0.1:$port/"; exit 0
fi

CHROME_PID=""; PROFILE=""
if [ "$ISOLATED" = 1 ]; then
  CDP_PORT=""; for p in $CDP_PORTS; do listening "$p" || { CDP_PORT=$p; break; }; done
  [ -n "$CDP_PORT" ] || { echo "no free CDP port in 9223-9241" >&2; exit 1; }
  SLUG="$(printf '%s' "$NAME" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9]\{1,\}/-/g; s/^-//; s/-$//')"
  PROFILE="$STATE/isolated/${SLUG:-x}/profile"
  "$HERE/chromium.sh" start "$CDP_PORT" "$PROFILE" >/dev/null
  CHROME_PID="$(cat "$STATE/chrome-$CDP_PORT.pid")"
else
  CDP_PORT=$MB_SHARED_CDP
  "$HERE/chromium.sh" start >/dev/null
fi

PORT=""; for p in $VIEW_PORTS; do listening "$p" || { PORT=$p; break; }; done
[ -n "$PORT" ] || { echo "no free viewer port in ${MB_VIEW_PORTS/ /-}" >&2; exit 1; }

PORT="$PORT" CDP="http://127.0.0.1:$CDP_PORT" MB_NAME="$NAME" MB_OPEN_URL="$URL" MB_ISOLATED="$ISOLATED" \
  MB_CHROME_PID="$CHROME_PID" MB_PROFILE="$PROFILE" \
  setsid nohup node "$HERE/viewer.mjs" >>"$STATE/logs/viewer-$PORT.log" 2>&1 < /dev/null &
for _ in $(seq 40); do [ -f "$STATE/instances/$PORT.json" ] && curl -sf -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.25; done
curl -sf -o /dev/null "http://127.0.0.1:$PORT/" || { echo "viewer failed to start; see $STATE/logs/viewer-$PORT.log" >&2; exit 1; }
echo "$NAME: http://127.0.0.1:$PORT/   (cdp http://127.0.0.1:$CDP_PORT$([ "$ISOLATED" = 1 ] && echo ', isolated'))"
