#!/usr/bin/env bash
# Start, stop or check a headless Chromium with the DevTools protocol on 127.0.0.1 only.
#   chromium.sh start  [port [profile-dir]]   default: the shared one, 9222 and $MB_STATE/profile
#   chromium.sh stop   [port]
#   chromium.sh status [port]
# start.sh and stop.sh call this; you rarely need it directly.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/config.sh"; mb_load_config
CMD="${1:-status}"; PORT="${2:-$MB_SHARED_CDP}"; PROFILE="${3:-$MB_STATE/profile}"
LOGS="$MB_STATE/logs"; PIDF="$MB_STATE/chrome-$PORT.pid"
mkdir -p "$LOGS"; chmod 700 "$MB_STATE"
alive() { curl -sf -o /dev/null "http://127.0.0.1:$PORT/json/version"; }
ours() { [ -n "${1:-}" ] && ps -o args= -p "$1" 2>/dev/null | grep -q -- "--remote-debugging-port=$PORT "; }

case "$CMD" in
  start)
    if alive; then echo "already running on :$PORT"; exit 0; fi
    BIN="$(mb_chrome_bin)"
    [ -n "$BIN" ] && [ -x "$BIN" ] || { echo "no Chromium found. Run: npx playwright install chromium (or set MB_CHROME)" >&2; exit 1; }
    mkdir -p "$PROFILE"; chmod 700 "$PROFILE"
    rm -f "$PROFILE/SingletonLock" "$PROFILE/SingletonSocket" "$PROFILE/SingletonCookie"
    UA="$(mb_user_agent "$BIN")"
    # --no-sandbox: as Playwright does by default on Linux; many servers can't run Chromium's sandbox.
    setsid nohup "$BIN" --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage \
      --remote-debugging-port="$PORT" --remote-debugging-address=127.0.0.1 \
      --user-data-dir="$PROFILE" --window-size=1440,1000 ${UA:+"--user-agent=$UA"} \
      --no-first-run --no-default-browser-check about:blank >"$LOGS/chrome-$PORT.log" 2>&1 < /dev/null &
    echo $! > "$PIDF"
    for _ in $(seq 40); do alive && { echo "started on :$PORT (pid $(cat "$PIDF"), profile $PROFILE)"; exit 0; }; sleep 0.25; done
    echo "Chromium failed to start; see $LOGS/chrome-$PORT.log" >&2; exit 1 ;;
  stop)
    pid="$(cat "$PIDF" 2>/dev/null || true)"
    if ours "$pid"; then kill "$pid"
    else   # no pid file: only our own process with this port AND this profile (never other users', never another Chrome)
      pid="$(pgrep -u "$(id -u)" -f -- "--remote-debugging-port=$PORT .*--user-data-dir=$PROFILE( |$)" | head -1 || true)"
      [ -n "$pid" ] && kill "$pid"
    fi
    rm -f "$PIDF"
    if [ -n "$pid" ]; then for _ in $(seq 40); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done; echo "stopped :$PORT"
    else echo "not running on :$PORT"; fi ;;
  status)
    if alive; then
      curl -s "http://127.0.0.1:$PORT/json/version" | sed -n 's/.*"Browser": "\(.*\)",/\1/p'
      curl -s "http://127.0.0.1:$PORT/json/list" | grep -o '"url": "[^"]*"' | sed 's/"url": //' | cut -c1-120
    else echo "not running on :$PORT"; exit 1; fi ;;
  *) sed -n 2,6p "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
