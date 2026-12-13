# Moshi-browser

A real browser on your Linux server that you can see and control from your phone, and that AI
coding agents on the same server can drive at the same time.

It runs a headless Chromium with the DevTools protocol on `127.0.0.1`, plus a small phone-first web
viewer: a live screencast of the page where taps become clicks and typing goes into the page. You
open the viewer through an SSH tunnel, for example in the preview of the iOS app Moshi, which
reaches `127.0.0.1` ports on the server over its own SSH connection. Agents use the same browser
over CDP, so you can step in for the parts that need a person: sign-ins, 2FA codes, "verify it's
you" checks, or a decision.

> Moshi-browser is an independent project. It is not affiliated with, endorsed by or supported by
> Moshi or its developers. It works with any way of reaching a `127.0.0.1` port over SSH.

- **Phone viewer:** a slim top bar (tabs, address, menu), the page at the real size of your screen,
  type in place with the right iOS keyboard and AutoFill, long-press to copy, pinch and zoom,
  phone or desktop mode, light and dark themes.
- **Named instances:** run one viewer per task, each on its own port with its own tabs, all sharing
  one signed-in browser profile, or `--isolated` with its own Chromium and profile.
- **For agents:** an `mb` helper to target instances by name, an optional Claude Code skill, an
  optional MCP server setup (chrome-devtools-mcp) and an optional audit hook.
- **Locked down:** everything binds to `127.0.0.1`; an optional firewall rule lets only your user
  reach the ports; every viewer checks the Host header and a per-instance token.

## Requirements

- Linux with bash, `curl`, `ss` (iproute2), `setsid` (util-linux) and `pgrep` (procps).
- **Node.js 22 or newer** (the viewer uses Node's built-in WebSocket; no npm install needed).
- **A Chromium build.** By default it uses the newest Playwright Chromium
  (`npx playwright install chromium`; the installer offers to run it), else `chromium` or
  `google-chrome` on PATH, or any binary you set as `MB_CHROME`. On a bare server Chromium may also
  need system libraries: `sudo npx playwright install-deps chromium`.
- Optional: `iptables` and systemd for the firewall rule; the `claude` CLI for the skill, MCP server
  and audit hook; Moshi's `moshi-hook` for asking you to approve irreversible steps.

## Quick start

```sh
git clone https://github.com/heymichaelp/moshi-browser ~/moshi-browser && ~/moshi-browser/install.sh
```

The installer checks the prerequisites, creates the state dir and a commented config file, and
links `mb` into `~/.local/bin`. It asks before each optional step (Chromium download, the sudo
firewall rule, the Claude Code skill, MCP server and audit hook). Run it again at any time; it
skips what is already done. `--dry-run` shows what it would do, `--yes` answers yes to everything,
and `--skip=firewall,mcp` leaves steps out.

Start an instance:

```sh
~/moshi-browser/start.sh --name "My task" https://example.com
# My task: http://127.0.0.1:7333/   (cdp http://127.0.0.1:9222)
```

Open the printed URL:
- **In Moshi:** open `http://127.0.0.1:7333/` in its preview. Moshi's server list also shows
  running instances by name.
- **Anywhere else:** `ssh -L 7333:127.0.0.1:7333 you@server`, then open `http://127.0.0.1:7333/`
  in a browser on your device.

## Using the viewer

- **Top bar:** the tabs button (with a count), a pill with the instance name and page title (tap it
  to type an address or a search), a chevron for a row of controls (back, forward, reload,
  keyboard, zoom), and ⋯ for the rest: Phone or Desktop, type text, copy, rename, theme and accent.
- **The page fills your screen at real size.** The viewer reports its free area and the server
  renders exactly that. Desktop mode renders 1280 wide and scales to fit; pinch or use the zoom
  buttons, and drag to pan while zoomed.
- **Type in place:** tap a field and a real input opens over it, with the right keyboard and
  `autocomplete` hints (email, password, one-time code), so iOS can offer AutoFill and texted
  codes. A key bar above the keyboard has previous and next field, Esc, ⌫, Paste, Show, Done and Go.
- **Long-press** for a link or text under your finger: copy it, open it in a new tab, right-click,
  or type there.
- **Copying out:** the viewer tries your clipboard; if the preview blocks it, you get a sheet with
  the text selected. When a page's own Copy button runs, a card offers that text.
- Settings such as the theme are saved per device. The latency chip shows the round trip to the
  server.

## Commands

```sh
start.sh [--name NAME] [--isolated] [url]   # start an instance (or open url in it, if running)
list.sh                                     # running instances: name, URL, CDP endpoint, tabs
stop.sh <name|port>                         # stop one; its tabs stay open in the shared browser
stop.sh                                     # stop every instance and the shared Chromium
stop.sh [name] --wipe                       # also delete that profile's cookies and storage
mb info <name|port>                         # JSON: url, cdp, tabs with their targetIds
mb open <name|port> <url>                   # open url in a new tab of that instance
mb claim <name|port> <targetId|url-part>    # move a tab someone else opened into that instance
mb rename <name|port> <new name>
```

- **Shared instances** (the default) all use one Chromium on `127.0.0.1:9222` with one persistent
  profile, so sign-ins carry over between tasks. Each instance owns the tabs it opened or claimed;
  popups follow their opener; tabs nobody owns are listed under "Other tabs" in the tab menu.
  Stopping an instance leaves its tabs open, and starting the same name again takes them back.
- **Isolated instances** (`--isolated`) get their own Chromium on a free port from 9223 and their
  own profile, for jobs that must stay apart.
- Viewers use the first free port from 7333 to 7362.

## For AI agents

- **Targeting:** agents name their instance after the task, start it with `start.sh`, give you the
  printed URL, and use `mb` to open pages in it.
- **MCP (optional):** the installer can add a user-scope Claude Code MCP server, `moshi-browser`,
  running `chrome-devtools-mcp` attached to `http://127.0.0.1:9222`. It never starts its own
  browser. Pages it opens with `new_page` can be moved into an instance with `mb claim`; for
  throwaway work, `new_page` takes an `isolatedContext`.
- **Playwright:** `chromium.connectOverCDP('http://127.0.0.1:9222')` (or the `cdp` from
  `mb info`). `browser.contexts()[0]` is the real profile.
- **Skill (optional):** `~/.claude/skills/moshi-browser/SKILL.md` teaches Claude Code agents how to
  use all of this and the rules: localhost only, never type the user's credentials, ask before
  anything that buys, sends, deletes or publishes.
- **Audit hook (optional):** a Claude Code PreToolUse hook on `mcp__moshi-browser__.*` appends one
  line per call to `$MB_STATE/audit.jsonl` (mode 600). Only an allowlist of harmless fields is
  copied; typed and filled values, prompt text and script bodies become `"[redacted]"`, and URLs
  keep only origin and path. It always exits 0, so it can't block a call. Playwright bypasses it.

## Configuration

Optional `KEY=value` lines in `~/.config/moshi-browser/config` (or the file named by `MB_CONFIG`).
Only `MB_*` keys are read, `~`, `$HOME` and `$USER` are expanded, and the environment overrides the
file. The file is parsed, never executed.

| Key | Default | Meaning |
|---|---|---|
| `MB_STATE` | `~/.moshi-browser` | Profiles (your sign-ins), instance registry and tokens, logs, audit log |
| `MB_CHROME` | newest Playwright Chromium, then `chromium` on PATH | Chromium binary |
| `MB_USER_AGENT` | `auto` | `auto`: desktop Chrome on a Mac, matching the binary's version (headless Chromium's own user agent is refused by many sign-in pages); `none`: Chromium's own; or any string |
| `MB_ALLOWED_HOSTS` | (none) | Extra Host names the viewer accepts, comma-separated |

Ports are fixed: viewers 7333-7362, the shared CDP port 9222, isolated CDP ports 9223-9241. The
firewall rule covers exactly these ranges.

## Security model

A browser with your sign-ins is worth protecting. CDP gives full control of it, so the design
assumes nothing but you should ever reach these ports.

- **Loopback only.** Chromium's DevTools port and every viewer bind `127.0.0.1`. You reach them
  through SSH. Never expose them with `0.0.0.0`, `tailscale serve`/`funnel`, ngrok or any other
  tunnel.
- **Firewall (optional, recommended on shared machines).** Loopback ports are open to every local
  account. The installer can add an iptables and ip6tables chain, `MOSHI-BROWSER`, that resets TCP
  connections to `lo` ports 7333-7362 and 9222-9241 from every uid except yours, root included. It
  uses its own chain, so other rules (Docker's, say) are untouched, and a systemd unit re-applies it
  at boot. Check it with `sudo moshi-browser-firewall status`. Your SSH tunnel runs as you, so it
  still gets through.
- **Host and Origin check.** Each viewer answers only when the `Host` is `127.0.0.1`, `localhost` or
  `::1` (any port), and rejects cross-origin requests, so a web page can't reach it through DNS
  rebinding. If your SSH client uses another hostname, the error page names it; add it with
  `MB_ALLOWED_HOSTS`.
- **Per-instance token.** The viewer page embeds a random token, and its event stream and API
  require it (plus a custom header). Tokens live in `$MB_STATE/instances/<port>.token` (mode 600).
- **No secrets in logs.** The viewer never logs request bodies, since typed text may be a password.
  The state dir is mode 700.
- **Your credentials stay yours.** The intended flow is that you sign in through the viewer and
  agents never type, read or store passwords or 2FA codes. The skill tells Claude Code agents so,
  but that is guidance to the agent, not an enforcement boundary.
- **Sign-ins persist** in the profile by design. `stop.sh --wipe` deletes cookies and storage.
- **Chromium runs with `--no-sandbox`**, as Playwright does by default on Linux, because many
  servers can't run Chromium's sandbox. Treat it as you would any browser on that account, and
  don't browse untrusted sites in the profile that holds important sign-ins; use `--isolated`.

## Limits

- Linux only. The firewall needs iptables and systemd, and protects one user per machine.
- Fixed port ranges (see above).
- The stream is a JPEG screencast at your screen's point size, so text is slightly soft on 3x
  screens; a sharp frame is sent after each resize.
- Not passed through yet: file uploads and downloads, drag and drop, multi-touch gestures inside
  the page (pinch zooms the viewer), and sound.
- Clipboard access depends on the app showing the viewer; there is a copy sheet as a fallback.
- Some sites detect headless Chromium or a server's cloud IP address, and may challenge or
  rate-limit it.

## Uninstall

```sh
~/moshi-browser/uninstall.sh            # asks before each step; --dry-run to preview
```

It stops the instances, removes the `mb` link, the Claude Code hook, MCP server and skill, and the
firewall rule (with sudo), each only after asking. It deletes the state dir, which holds your
sign-ins, only if you type `yes`. Then delete the clone and `~/.config/moshi-browser`.

## Troubleshooting

- **"Host not allowed" page:** the 421 page names the Host your client sent; add it to
  `MB_ALLOWED_HOSTS` and restart the instance.
- **Chromium won't start:** see `$MB_STATE/logs/chrome-<port>.log`. Usually missing system
  libraries (`sudo npx playwright install-deps chromium`) or no Chromium at all.
- **A tab disappeared during a sign-in redirect:** open the tabs menu and pick the tab, or reload
  the viewer.
- **The page looks cropped or zoomed after rotating or resizing:** tap the page once; when several
  viewers are open, the one you last touched decides the size.
- **Stopping things by hand:** use `stop.sh`. Don't `pkill -f <pattern>` from a shell whose own
  command line contains the pattern.

## License

MIT. See [LICENSE](LICENSE).
