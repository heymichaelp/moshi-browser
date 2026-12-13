# Sourced by the scripts. Same settings and file as config.mjs (see there): MB_* keys only, the
# environment wins, and ~, $HOME and $USER are expanded. The file is parsed, never executed.
mb_load_config() {
  local f="${MB_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/moshi-browser/config}" line k v
  if [ -f "$f" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line#"${line%%[![:space:]]*}"}"; line="${line#export }"
      [[ "$line" =~ ^(MB_[A-Z0-9_]+)=(.*)$ ]] || continue
      k="${BASH_REMATCH[1]}"; v="${BASH_REMATCH[2]}"
      v="${v%"${v##*[![:space:]]}"}"
      if [[ "$v" =~ ^\"(.*)\"$ ]] || [[ "$v" =~ ^\'(.*)\'$ ]]; then v="${BASH_REMATCH[1]}"; fi
      [[ "$v" == "~" || "$v" == "~/"* ]] && v="$HOME${v#\~}"
      v="${v//\$\{HOME\}/$HOME}"; v="${v//\$HOME/$HOME}"; v="${v//\$\{USER\}/$USER}"; v="${v//\$USER/$USER}"
      [ -n "${!k+x}" ] || export "$k=$v"
    done < "$f"
  fi
  export MB_STATE="${MB_STATE:-$HOME/.moshi-browser}"
}
# Ports are fixed; system/moshi-browser-firewall covers exactly these ranges.
MB_VIEW_PORTS="7333 7362"; MB_SHARED_CDP=9222; MB_ISO_CDP_PORTS="9223 9241"

# The Chromium binary: MB_CHROME, else the newest Playwright Chromium, else one on PATH.
mb_chrome_bin() {
  if [ -n "${MB_CHROME:-}" ]; then printf '%s\n' "$MB_CHROME"; return; fi
  local b
  b="$(ls -d "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-[0-9]*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1 || true)"
  [ -n "$b" ] || b="$(command -v chromium chromium-browser google-chrome google-chrome-stable 2>/dev/null | head -1 || true)"
  printf '%s\n' "$b"
}
# The user agent: MB_USER_AGENT, "auto" (default) = desktop Chrome on a Mac matching the binary's
# major version (headless Chromium's own UA says "HeadlessChrome", which many sign-in pages refuse).
mb_user_agent() {
  local ua="${MB_USER_AGENT:-auto}" v
  case "$ua" in
    none) ;;
    auto) v="$("$1" --version 2>/dev/null | grep -o '[0-9]\+\.' | head -1 | tr -d . || true)"
          printf 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Safari/537.36\n' "${v:-130}" ;;
    *) printf '%s\n' "$ua" ;;
  esac
}
