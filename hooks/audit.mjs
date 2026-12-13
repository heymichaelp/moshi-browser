#!/usr/bin/env node
// Claude Code PreToolUse hook for mcp__moshi-browser__* tools.
// Appends one line per browser action to $MB_STATE/audit.jsonl (default ~/.moshi-browser).
// NEVER logs typed or filled values, prompt text, or script bodies: only an allowlist of
// harmless fields is copied; any other field is recorded by name as "[redacted]".
// URLs keep origin + path only (query strings and fragments can carry tokens or codes).
// Always exits 0 with no output, so it can never block or alter a tool call.
import fs from 'node:fs';
import { STATE } from '../config.mjs';

const SAFE = new Set(['pageId', 'uid', 'dblClick', 'includeSnapshot', 'type', 'ignoreCache', 'handleBeforeUnload',
  'timeout', 'background', 'isolatedContext', 'key', 'submitKey', 'action', 'from_uid', 'to_uid', 'filePaths',
  'filePath', 'format', 'fullPage', 'quality', 'width', 'height', 'verbose', 'dialogAction', 'waitForStableDom',
  'reqid', 'msgid', 'pageIdx', 'pageSize', 'resourceTypes', 'types', 'throttlingOption', 'cpuThrottlingRate',
  'reload', 'autoStop', 'insightName', 'insightSetId', 'colorScheme', 'viewport', 'userAgent', 'networkConditions']);
const URL_KEYS = new Set(['url']);

const cleanUrl = u => { try { const x = new URL(u); return x.protocol.startsWith('http') ? x.origin + x.pathname : x.protocol; } catch { return '[unparsed]'; } };

function clean(input) {
  const out = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (SAFE.has(k)) out[k] = v;
    else if (URL_KEYS.has(k)) out[k] = typeof v === 'string' ? cleanUrl(v) : '[redacted]';
    else if (k === 'elements' && Array.isArray(v)) out[k] = v.map(e => ({ uid: e?.uid }));   // fill_form: uids only
    else out[k] = '[redacted]';   // value, text, promptText, function, initScript, args, ...
  }
  return out;
}

let raw = '';
process.stdin.on('data', d => { raw += d; if (raw.length > 5e6) raw = ''; });
process.stdin.on('end', () => {
  try {
    const h = JSON.parse(raw);
    const line = { ts: new Date().toISOString(), session: h.session_id, cwd: h.cwd,
      tool: String(h.tool_name || '').replace(/^mcp__moshi-browser__/, ''), input: clean(h.tool_input) };
    const dir = STATE;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(`${dir}/audit.jsonl`, JSON.stringify(line) + '\n', { mode: 0o600 });
  } catch {}
  process.exit(0);
});
