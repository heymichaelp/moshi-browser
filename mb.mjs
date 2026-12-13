#!/usr/bin/env node
// mb: find and drive Moshi-browser instances by name.
//   mb list [--json]                  running instances: name, port, URL, CDP, tabs
//   mb info <name|port>               JSON for one instance (url, cdp, isolated, tabs with targetIds)
//   mb open <name|port> <url>         open url in a new tab of that instance (shown in its viewers)
//   mb claim <name|port> <targetId|url-part>   move an unowned tab (e.g. from MCP new_page) into it
//   mb rename <name|port> <new name>  rename it (updates its <title>, so Moshi's server list follows)
//   mb resolve <name|port>            (for scripts) "port pid chromePid isolated profile" or exit 1
import fs from 'node:fs';
import { STATE } from './config.mjs';

const DIR = `${STATE}/instances`;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
function instances() {
  let files = []; try { files = fs.readdirSync(DIR).filter(f => /^\d+\.json$/.test(f)); } catch {}
  const out = [];
  for (const f of files) {
    let j; try { j = JSON.parse(fs.readFileSync(`${DIR}/${f}`, 'utf8')); } catch { continue; }
    if (!alive(j.pid)) { fs.rmSync(`${DIR}/${f}`, { force: true }); continue; }   // stale
    out.push(j);
  }
  return out.sort((a, b) => a.port - b.port);
}
function find(key) {
  const all = instances();
  const k = String(key ?? '').trim().toLowerCase();
  const hit = all.find(i => String(i.port) === k) || all.find(i => i.name.toLowerCase() === k);
  if (!hit) { console.error(`no running instance "${key}". Running: ${all.map(i => `${i.name} (:${i.port})`).join(', ') || 'none'}`); process.exit(1); }
  return hit;
}
async function api(inst, body) {
  const token = fs.readFileSync(`${DIR}/${inst.port}.token`, 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${inst.port}/api`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-viewer': '1', 'x-viewer-token': token }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  if (!j.ok) { console.error('error:', j.error); process.exit(1); }
  return j;
}
const [cmd, a1, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'list': {
    const all = instances();
    if (a1 === '--json') { console.log(JSON.stringify(all, null, 1)); break; }
    if (!all.length) { console.log('no instances running'); break; }
    for (const i of all) {
      console.log(`${i.name}  ${i.url}  cdp ${i.cdp}${i.isolated ? '  (isolated)' : ''}  ${i.tabs.length} tab(s)`);
      for (const t of i.tabs) console.log(`    ${t.id === i.active ? '*' : ' '} ${(t.title || '').slice(0, 50)}  ${t.url.slice(0, 100)}`);
    }
    break;
  }
  case 'info': console.log(JSON.stringify(find(a1), null, 1)); break;
  case 'open': { const i = find(a1); const r = await api(i, { a: 'open', url: rest.join(' ') }); console.log(JSON.stringify({ instance: i.name, cdp: i.cdp, ...r })); break; }
  case 'claim': { const i = find(a1); const v = rest.join(' '); const r = await api(i, /^[A-F0-9]{32}$/.test(v) ? { a: 'claim', id: v } : { a: 'claim', match: v }); console.log(JSON.stringify({ instance: i.name, ...r })); break; }
  case 'rename': { const i = find(a1); const r = await api(i, { a: 'rename', name: rest.join(' ') }); console.log(`${i.name} -> ${r.name}  ${i.url}`); break; }
  case 'resolve': {
    const k = String(a1 ?? '').toLowerCase();
    const i = instances().find(x => String(x.port) === k || x.name.toLowerCase() === k);
    if (!i) process.exit(1);
    console.log([i.port, i.pid, i.chromePid || '-', i.isolated ? 1 : 0, i.profile || '-'].join(' '));
    break;
  }
  default:
    console.error(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'));
    process.exit(2);
}
