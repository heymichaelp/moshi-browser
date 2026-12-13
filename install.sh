#!/usr/bin/env bash
# Install Moshi-browser for the current user. Safe to run again: each step checks first and skips
# what is already done.
#
#   ./install.sh [--dry-run] [--yes] [--skip=STEP,...]
#
#   --dry-run   print what would happen; change nothing
#   --yes       answer yes to every question (including the sudo firewall step)
#   --skip=...  skip steps: chromium, firewall, skill, mcp, hook
#
# Core (always): check prerequisites, create the state dir and a commented config file, and link
# `mb` into ~/.local/bin. Each optional step asks first:
#   chromium  download Playwright's Chromium if no Chromium is found (no sudo)
#   firewall  iptables rule so only your uid can reach the ports (needs sudo; asks before running it)
#   skill     Claude Code skill at ~/.claude/skills/moshi-browser
#   mcp       user-scope Claude Code MCP server "moshi-browser" (chrome-devtools-mcp on 127.0.0.1:9222)
#   hook      Claude Code PreToolUse audit hook for the MCP tools (never logs typed values)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd -P)"
. "$DIR/config.sh"; mb_load_config

DRY=0; YES=0; SKIP=","
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --yes|-y) YES=1 ;;
    --skip=*) SKIP=",${a#--skip=},$SKIP" ;;
    -h|--help) sed -n 2,19p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $a (see --help)" >&2; exit 2 ;;
  esac
done

MCP_PKG="chrome-devtools-mcp@1.11.0"
say()  { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
ok()   { printf '   ok: %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
run()  { if [ "$DRY" = 1 ]; then printf '   would run: %s\n' "$*"; else "$@"; fi; }
skipped() { case "$SKIP" in *",$1,"*) return 0 ;; esac; return 1; }
ask() {   # ask "question" -> 0 for yes
  if [ "$DRY" = 1 ]; then printf '   (dry run) would ask: %s [y/N]\n' "$1"; return 1; fi
  if [ "$YES" = 1 ]; then printf '   %s [y/N] y (--yes)\n' "$1"; return 0; fi
  if [ ! -t 0 ]; then printf '   %s [y/N] n (not a terminal; use --yes)\n' "$1"; return 1; fi
  local r; read -r -p "   $1 [y/N] " r; [[ "$r" =~ ^[Yy] ]]
}

say "Moshi-browser install from $DIR$([ "$DRY" = 1 ] && echo '  (dry run: nothing will change)')"

# ---------------------------------------------------------------- prerequisites
step "Prerequisites"
missing=0
for c in node curl ss setsid pgrep; do
  if command -v "$c" >/dev/null 2>&1; then ok "$c"; else note "MISSING: $c"; missing=1; fi
done
if command -v node >/dev/null 2>&1; then
  if node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 && typeof WebSocket === "function" ? 0 : 1)'; then
    ok "Node $(node -v) has built-in WebSocket"
  else note "Node $(node -v) is too old: Node 22 or newer is needed"; missing=1; fi
fi
[ "$missing" = 0 ] || { say "Install the missing pieces (curl, iproute2 for ss, util-linux for setsid, procps for pgrep, Node 22+) and run this again."; exit 1; }

# ---------------------------------------------------------------- chromium
step "Chromium"
BIN="$(mb_chrome_bin)"
if [ -n "$BIN" ] && [ -x "$BIN" ]; then
  ok "$BIN ($("$BIN" --version 2>/dev/null || echo 'version unknown'))"
elif skipped chromium; then note "none found; skipped (set MB_CHROME in the config file)"
else
  note "No Chromium found (looked for MB_CHROME, Playwright's cache, then chromium/google-chrome on PATH)."
  if ask "Download Playwright's Chromium now with 'npx -y playwright install chromium' (no sudo)?"; then
    run npx -y playwright install chromium
    note "If Chromium later fails to start for missing libraries: sudo npx -y playwright install-deps chromium"
  else note "Skipped. Install a Chromium later, or set MB_CHROME."; fi
fi

# ---------------------------------------------------------------- state + config
step "State and config"
if [ -d "$MB_STATE" ]; then ok "state dir $MB_STATE"; else run mkdir -p -m 700 "$MB_STATE"; [ "$DRY" = 1 ] || ok "created $MB_STATE"; fi
CFG="${MB_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/moshi-browser/config}"
if [ -f "$CFG" ]; then ok "config $CFG (kept as is)"
else
  run mkdir -p "$(dirname "$CFG")"
  if [ "$DRY" = 1 ]; then note "would write a commented config template to $CFG"
  else cat > "$CFG" <<'CFGEOF'
# Moshi-browser settings: KEY=value lines, MB_* keys only; ~, $HOME and $USER are expanded.
# The environment overrides this file. Everything is optional; the defaults are shown.
# MB_STATE=$HOME/.moshi-browser        # profiles (sign-ins), instance registry and tokens, logs, audit log
# MB_CHROME=                           # Chromium binary; empty = newest Playwright Chromium, then chromium on PATH
# MB_USER_AGENT=auto                   # auto = desktop Chrome on a Mac matching the binary; none = Chromium's own
# MB_ALLOWED_HOSTS=                    # extra Host names the viewer accepts (comma-separated)
CFGEOF
  ok "wrote $CFG"; fi
fi

# ---------------------------------------------------------------- mb on PATH
step "The mb command"
LINK="$HOME/.local/bin/mb"
if [ -L "$LINK" ] && [ "$(readlink -f "$LINK")" = "$DIR/mb.mjs" ]; then ok "$LINK -> $DIR/mb.mjs"
elif [ -e "$LINK" ] || [ -L "$LINK" ]; then note "$LINK already exists and isn't ours; left alone. Run $DIR/mb.mjs directly."
else run mkdir -p "$HOME/.local/bin"; run ln -s "$DIR/mb.mjs" "$LINK"; [ "$DRY" = 1 ] || ok "linked $LINK"; fi
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) note "~/.local/bin is not on your PATH; add it to use 'mb'." ;; esac
run chmod +x "$DIR/mb.mjs" "$DIR/start.sh" "$DIR/stop.sh" "$DIR/list.sh" "$DIR/chromium.sh" "$DIR/system/moshi-browser-firewall"

# ---------------------------------------------------------------- firewall
step "Firewall (optional, needs sudo)"
FW=/usr/local/sbin/moshi-browser-firewall; UNIT=/etc/systemd/system/moshi-browser-firewall.service
DEF=/etc/default/moshi-browser; MYUID="$(id -u)"
if skipped firewall; then note "skipped"
elif [ "$MYUID" = 0 ]; then note "skipped: you are root. Install as the user who will run the browser."
elif ! command -v iptables >/dev/null 2>&1 || ! command -v systemctl >/dev/null 2>&1; then
  note "skipped: needs iptables and systemd. Without it, any local account can reach the ports (see README)."
elif [ -f "$UNIT" ] && cmp -s "$DIR/system/moshi-browser-firewall" "$FW" && cmp -s "$DIR/system/moshi-browser-firewall.service" "$UNIT" \
     && grep -qx "MB_UID=$MYUID" "$DEF" 2>/dev/null && systemctl is-enabled --quiet moshi-browser-firewall.service 2>/dev/null; then
  ok "installed and enabled for uid $MYUID"
else
  note "Adds an iptables/ip6tables chain so that only uid $MYUID ($USER) can connect to 127.0.0.1"
  note "ports 7333-7362 and 9222-9241; other local accounts, root included, are refused. It runs these"
  note "with sudo: install $FW and $UNIT, write $DEF (MB_UID=$MYUID), systemctl enable --now."
  if [ -f "$DEF" ] && ! grep -qx "MB_UID=$MYUID" "$DEF"; then note "NOTE: $DEF currently allows another uid ($(grep -o 'MB_UID=[0-9]*' "$DEF")); this would replace it."; fi
  if ask "Install the firewall rule with sudo?"; then
    run sudo install -m 755 "$DIR/system/moshi-browser-firewall" "$FW"
    run sudo install -m 644 "$DIR/system/moshi-browser-firewall.service" "$UNIT"
    if [ "$DRY" = 1 ]; then note "would write MB_UID=$MYUID to $DEF"; else printf 'MB_UID=%s\n' "$MYUID" | sudo tee "$DEF" >/dev/null; fi
    run sudo systemctl daemon-reload
    run sudo systemctl enable moshi-browser-firewall.service
    run sudo systemctl restart moshi-browser-firewall.service
    [ "$DRY" = 1 ] || ok "firewall on for uid $MYUID (check: sudo $FW status)"
  else note "Skipped. Without it, any local account on this machine can reach the ports."; fi
fi

# ---------------------------------------------------------------- Claude Code: skill
step "Claude Code skill (optional)"
SK="$HOME/.claude/skills/moshi-browser/SKILL.md"
if skipped skill; then note "skipped"
else
  want="$(sed "s#{{MB_DIR}}#$DIR#g" "$DIR/skill/SKILL.md")"
  if [ -f "$SK" ] && [ "$(cat "$SK")" = "$want" ]; then ok "$SK is current"
  elif ask "Install the skill at $SK$([ -f "$SK" ] && echo ' (the existing one is kept as SKILL.md.bak)')?"; then
    run mkdir -p "$(dirname "$SK")"
    if [ -f "$SK" ]; then run cp "$SK" "$SK.bak"; fi
    if [ "$DRY" = 1 ]; then note "would write $SK"; else printf '%s\n' "$want" > "$SK"; ok "wrote $SK"; fi
  else note "skipped"; fi
fi

# ---------------------------------------------------------------- Claude Code: MCP server
step "Claude Code MCP server (optional)"
if skipped mcp; then note "skipped"
elif ! command -v claude >/dev/null 2>&1; then note "skipped: the claude CLI isn't installed"
elif claude mcp get moshi-browser >/dev/null 2>&1; then ok "an MCP server named moshi-browser already exists (left as is)"
else
  note "Adds user-scope server 'moshi-browser': npx -y $MCP_PKG attached to http://127.0.0.1:9222."
  note "It never starts its own browser. If you use the chrome-devtools-mcp plugin, consider disabling it."
  if ask "Add it?"; then
    run claude mcp add -s user moshi-browser -- npx -y "$MCP_PKG" --browserUrl "http://127.0.0.1:$MB_SHARED_CDP" \
      --pageIdRouting --no-usage-statistics --no-performance-crux --redactNetworkHeaders --workspace "$HOME" --workspace /tmp
  else note "skipped"; fi
fi

# ---------------------------------------------------------------- Claude Code: audit hook
step "Claude Code audit hook (optional)"
SETTINGS="$HOME/.claude/settings.json"; HOOKCMD="node $DIR/hooks/audit.mjs"
if skipped hook; then note "skipped"
elif [ -f "$SETTINGS" ] && grep -qF "$HOOKCMD" "$SETTINGS"; then ok "already in $SETTINGS"
else
  note "Adds a PreToolUse hook on mcp__moshi-browser__.* to $SETTINGS. It appends one line per call to"
  note "$MB_STATE/audit.jsonl (mode 600) and never records typed or filled values."
  if ask "Add it (the current file is kept as settings.json.bak)?"; then
    if [ "$DRY" = 1 ]; then note "would edit $SETTINGS"
    else
      mkdir -p "$(dirname "$SETTINGS")"; [ -f "$SETTINGS" ] && cp "$SETTINGS" "$SETTINGS.bak"
      HOOKCMD="$HOOKCMD" SETTINGS="$SETTINGS" node -e '
        const fs = require("fs"), f = process.env.SETTINGS, cmd = process.env.HOOKCMD;
        const s = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
        s.hooks ??= {}; s.hooks.PreToolUse ??= [];
        s.hooks.PreToolUse.push({ matcher: "mcp__moshi-browser__.*", hooks: [{ type: "command", command: cmd, timeout: 5 }] });
        fs.writeFileSync(f, JSON.stringify(s, null, 2) + "\n");'
      ok "added to $SETTINGS"
    fi
  else note "skipped"; fi
fi

step "Done$([ "$DRY" = 1 ] && echo ' (dry run)')"
say "Start one:   $DIR/start.sh --name \"My task\" https://example.com"
say "Then open the printed http://127.0.0.1:PORT/ in Moshi's preview, or through any SSH tunnel to this machine."
say "List / stop: $DIR/list.sh   $DIR/stop.sh [name]      Remove: $DIR/uninstall.sh"
