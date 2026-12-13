// Settings, with defaults. Override in the environment, or in the config file as KEY=value lines
// (only MB_* keys; ~, $HOME and $USER are expanded):
//   ${XDG_CONFIG_HOME:-~/.config}/moshi-browser/config     (or MB_CONFIG=/path)
// The environment wins over the file. config.sh reads the same file the same way for the scripts.
//   MB_STATE          state dir: profiles, instance registry and tokens, logs, audit log (~/.moshi-browser)
//   MB_CHROME         Chromium binary (default: newest Playwright Chromium, then chromium on PATH)
//   MB_USER_AGENT     user agent ("auto": desktop Chrome on a Mac, matching the binary; "none": Chromium's own)
//   MB_ALLOWED_HOSTS  extra Host names the viewer accepts besides 127.0.0.1, localhost and ::1 (a,b)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const user = os.userInfo().username;
export const CONFIG_FILE = process.env.MB_CONFIG ||
  path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'moshi-browser', 'config');

const file = {};
try {
  for (const raw of fs.readFileSync(CONFIG_FILE, 'utf8').split('\n')) {
    const m = raw.match(/^\s*(?:export\s+)?(MB_[A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    v = v.replace(/^~(?=\/|$)/, home).replace(/\$\{?HOME\}?/g, home).replace(/\$\{?USER\}?/g, user);
    file[m[1]] = v;
  }
} catch {}

export const get = (key, dflt) => process.env[key] ?? file[key] ?? dflt;
export const STATE = get('MB_STATE', path.join(home, '.moshi-browser'));
