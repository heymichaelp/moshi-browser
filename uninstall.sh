#!/usr/bin/env bash
# Remove what install.sh added. Asks before each step; your profiles (sign-ins) are kept unless you
# say yes to deleting the state dir.
#   ./uninstall.sh [--dry-run] [--yes]
# --yes answers yes to everything EXCEPT deleting the state dir, which always needs a typed "yes".
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd -P)"
. "$DIR/config.sh"; mb_load_config
DRY=0; YES=0
for a in "$@"; do case "$a" in --dry-run) DRY=1 ;; --yes|-y) YES=1 ;; -h|--help) sed -n 2,6p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; *) echo "unknown option: $a" >&2; exit 2 ;; esac; done
step() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
run()  { if [ "$DRY" = 1 ]; then printf '   would run: %s\n' "$*"; else "$@"; fi; }
ask() {
  if [ "$DRY" = 1 ]; then printf '   (dry run) would ask: %s [y/N]\n' "$1"; return 1; fi
  if [ "$YES" = 1 ]; then printf '   %s [y/N] y (--yes)\n' "$1"; return 0; fi
  [ -t 0 ] || { printf '   %s [y/N] n (not a terminal)\n' "$1"; return 1; }
  local r; read -r -p "   $1 [y/N] " r; [[ "$r" =~ ^[Yy] ]]
}

step "Running instances"
if [ -n "$(ls "$MB_STATE"/instances/*.json 2>/dev/null)" ] || ss -ltnH "sport = :$MB_SHARED_CDP" | grep -q .; then
  if ask "Stop every instance and the shared Chromium?"; then run "$DIR/stop.sh"; else note "left running"; fi
else note "none"; fi

step "The mb command"
LINK="$HOME/.local/bin/mb"
if [ -L "$LINK" ] && [ "$(readlink -f "$LINK")" = "$DIR/mb.mjs" ]; then run rm "$LINK"; else note "no link of ours at $LINK"; fi

step "Claude Code audit hook"
SETTINGS="$HOME/.claude/settings.json"; HOOKCMD="node $DIR/hooks/audit.mjs"
if [ -f "$SETTINGS" ] && grep -qF "$HOOKCMD" "$SETTINGS"; then
  if ask "Remove the hook from $SETTINGS (kept as settings.json.bak)?"; then
    if [ "$DRY" = 1 ]; then note "would edit $SETTINGS"; else
      cp "$SETTINGS" "$SETTINGS.bak"
      HOOKCMD="$HOOKCMD" SETTINGS="$SETTINGS" node -e '
        const fs = require("fs"), f = process.env.SETTINGS, cmd = process.env.HOOKCMD;
        const s = JSON.parse(fs.readFileSync(f, "utf8"));
        s.hooks.PreToolUse = (s.hooks.PreToolUse || []).filter(e => !(e.hooks || []).some(h => h.command === cmd));
        if (!s.hooks.PreToolUse.length) delete s.hooks.PreToolUse;
        fs.writeFileSync(f, JSON.stringify(s, null, 2) + "\n");'
      note "removed"; fi
  fi
else note "not installed"; fi

step "Claude Code MCP server"
if command -v claude >/dev/null 2>&1 && claude mcp get moshi-browser >/dev/null 2>&1; then
  if ask "Remove the user-scope MCP server 'moshi-browser'?"; then run claude mcp remove moshi-browser -s user; fi
else note "not installed"; fi

step "Claude Code skill"
SK="$HOME/.claude/skills/moshi-browser"
if grep -qs "installed by moshi-browser install.sh" "$SK/SKILL.md"; then
  if ask "Remove $SK?"; then run rm -rf "$SK"; fi
elif [ -e "$SK" ]; then note "$SK wasn't installed by install.sh; left alone"
else note "not installed"; fi

step "Firewall (needs sudo)"
if [ -f /etc/systemd/system/moshi-browser-firewall.service ] || [ -f /usr/local/sbin/moshi-browser-firewall ]; then
  if ask "Remove the firewall rule, its script and unit with sudo?"; then
    run sudo systemctl disable --now moshi-browser-firewall.service
    run sudo /usr/local/sbin/moshi-browser-firewall remove
    run sudo rm -f /etc/systemd/system/moshi-browser-firewall.service /usr/local/sbin/moshi-browser-firewall /etc/default/moshi-browser
    run sudo systemctl daemon-reload
  fi
else note "not installed"; fi

step "State dir"
if [ -d "$MB_STATE" ]; then
  note "$MB_STATE holds the browser profiles (your sign-ins), tokens, logs and the audit log."
  if [ "$DRY" = 1 ]; then note "(dry run) would ask before deleting it"
  elif [ -t 0 ]; then
    read -r -p "   Type yes to delete it, anything else to keep it: " r
    if [ "$r" = yes ]; then rm -rf "$MB_STATE"; note "deleted"; else note "kept"; fi
  else note "kept (delete it yourself if you want)"; fi
else note "none"; fi
note "The config file and this folder ($DIR) are left; delete them yourself."
