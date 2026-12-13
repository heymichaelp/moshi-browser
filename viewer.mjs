// Phone viewer for the box's headless Chromium (CDP), one process per named instance.
// Live screencast of the instance's active tab, taps -> clicks, swipe/buttons -> scroll,
// a text box that types into the focused field, keys, back/forward, URL bar, tabs.
// Binds 127.0.0.1 only. Never logs request bodies (typed text may be a password).
// Started by start.sh; env:
//   PORT (7333)  CDP (http://127.0.0.1:9222)  MB_NAME ("Moshi-browser")  MB_OPEN_URL
//   MB_ISOLATED=1 MB_CHROME_PID MB_PROFILE (isolated instances)  MB_ALLOWED_HOSTS=a,b
// Instances sharing one Chromium split its tabs by ownership: a tab belongs to the instance that
// opened or claimed it, and popups follow their opener. State: $MB_STATE/instances/<port>.json
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { STATE, get } from './config.mjs';

const PORT = +process.env.PORT || 7333;
const CDP = process.env.CDP || 'http://127.0.0.1:9222';
const ISOLATED = process.env.MB_ISOLATED === '1';
const cleanName = n => String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 60);
let NAME = cleanName(process.env.MB_NAME) || 'Moshi-browser';
const slug = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Host check: only loopback names (any port, since Moshi's tunnel may use another local port).
// Blocks DNS rebinding. Extra names can be added with MB_ALLOWED_HOSTS=a,b.
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '::1',
  ...String(get('MB_ALLOWED_HOSTS', '')).split(',').map(h => h.trim().toLowerCase()).filter(Boolean)]);
const hostName = h => { h = String(h || '').toLowerCase(); const m = h.match(/^\[([^\]]+)\](:\d+)?$/); return m ? m[1] : h.replace(/:\d+$/, ''); };
const hostOk = h => ALLOWED_HOSTS.has(hostName(h));
const originOk = o => { if (!o) return true; try { return ALLOWED_HOSTS.has(hostName(new URL(o).host)); } catch { return false; } };

// Registry + per-instance token (mode 600). The token is embedded in the page; /events and /api need it.
const DIR = `${STATE}/instances`;
fs.mkdirSync(`${DIR}/stopped`, { recursive: true, mode: 0o700 });
const STATE_FILE = `${DIR}/${PORT}.json`;
const TOKEN_FILE = `${DIR}/${PORT}.token`;
let TOKEN;
try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
if (!/^[a-f0-9]{32,}$/.test(TOKEN || '')) {
  TOKEN = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, TOKEN + '\n', { mode: 0o600 });
}
const tokenOk = t => typeof t === 'string' && t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

const owned = new Set();         // targetIds this instance owns
function claimedByOthers() {     // targetId -> instance name, for live instances on the same CDP
  const m = new Map();
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.json') || f === `${PORT}.json`) continue;
    const j = readJSON(`${DIR}/${f}`);
    if (!j || j.cdp !== CDP || !alive(j.pid)) continue;
    for (const t of j.tabs || []) m.set(t.id, j.name);
  }
  return m;
}
let saveTimer = null;
function saveState() {
  if (saveTimer) return;           // throttle, not debounce: frequent events must not starve the write
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const j = { name: NAME, port: PORT, url: `http://127.0.0.1:${PORT}/`, pid: process.pid, cdp: CDP, isolated: ISOLATED,
      chromePid: +process.env.MB_CHROME_PID || null, profile: process.env.MB_PROFILE || null, startedAt: STARTED,
      active: active?.targetId || null, tabs: [...owned].filter(id => tabs.has(id)).map(id => ({ id, url: tabs.get(id).url, title: tabs.get(id).title })) };
    fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(j, null, 1)); fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
  }, 150);
}
const STARTED = new Date().toISOString();

let ws = null, nextId = 1;
const pending = new Map();
const tabs = new Map();          // targetId -> {url, title, openerId}
let active = null;               // {targetId, sessionId}
let meta = { w: 0, h: 0 };       // CSS px of the screencast viewport
let mode = 'phone';
let vp = { w: 412, h: 820, dpr: 2 };   // phone viewport: the free area of the viewer's screen (CSS px)
let lastFrame = null;
const clients = new Set();

function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) return reject(new Error('cdp not connected'));
    const id = nextId++;
    const t = setTimeout(() => { if (pending.delete(id)) reject(new Error(`cdp timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
const S = (m, p) => send(m, p, active?.sessionId);

function broadcast(event, data) {
  const chunk = `event: ${event}\ndata: ${data}\n\n`;
  for (const c of clients) {
    if (event === 'f' && c.busy) continue;           // drop frames for slow clients
    if (!c.res.write(chunk)) { c.busy = true; c.res.once('drain', () => { c.busy = false; }); }
  }
}
function metaJSON() {
  const others = claimedByOthers();
  const tab = id => ({ id, url: tabs.get(id).url, title: tabs.get(id).title });
  return JSON.stringify({
    v: PAGE_V, name: NAME, port: PORT, isolated: ISOLATED, mode, vp, w: meta.w, h: meta.h, active: active?.targetId || null,
    tabs: [...owned].filter(id => tabs.has(id)).map(tab),
    free: [...tabs.keys()].filter(id => !owned.has(id) && !others.has(id)).map(tab),
  });
}
const pushMeta = () => { saveState(); broadcast('m', metaJSON()); };

function onMsg(msg) {
  if (msg.id) {
    const p = pending.get(msg.id); if (!p) return; pending.delete(msg.id);
    return msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  }
  const { method, params, sessionId } = msg;
  if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
    const t = params.targetInfo;
    if (t.type !== 'page') return;
    const isNew = !tabs.has(t.targetId);
    tabs.set(t.targetId, { url: t.url, title: t.title, openerId: t.openerId });
    if (isNew && t.openerId && owned.has(t.openerId)) owned.add(t.targetId);       // popups follow their opener
    if (isNew && ISOLATED) owned.add(t.targetId);                                   // an isolated Chromium is all ours
    if (isNew && active && t.openerId === active.targetId) attach(t.targetId).catch(err);
    pushMeta();
  } else if (method === 'Target.targetDestroyed') {
    tabs.delete(params.targetId); owned.delete(params.targetId);
    if (active?.targetId === params.targetId) { active = null; pickTab().catch(err); }
    pushMeta();
  } else if (method === 'Target.detachedFromTarget') {
    if (active?.sessionId === params.sessionId) { active = null; pickTab().catch(err); }
  } else if (method === 'Page.loadEventFired' && sessionId === active?.sessionId) {
    S('Runtime.evaluate', { expression: COPY_JS }).catch(() => {}); scanSoon(300);
  } else if (method === 'Page.frameNavigated' && sessionId === active?.sessionId && !params.frame.parentId) {
    S('Emulation.resetPageScaleFactor').catch(() => {});
  } else if (method === 'Page.screencastFrame' && sessionId === active?.sessionId) {
    S('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    const { deviceWidth: w, deviceHeight: h } = params.metadata;
    if (w !== meta.w || h !== meta.h) { meta = { w, h }; pushMeta(); }
    lastFrame = params.data;
    broadcast('f', params.data);
    if (Date.now() - lastScan > 900) scanSoon(0);
  }
}
const err = e => console.error(new Date().toISOString(), e.message);

async function applyMode() {
  if (mode === 'phone') {
    await S('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: vp.dpr, mobile: true, screenWidth: vp.w, screenHeight: vp.h });
    // keep the page's initial zoom for the new size (fixed-width desktop sites zoom out to fit)
    await S('Emulation.resetPageScaleFactor').catch(() => {});
  } else {
    const h = Math.max(600, Math.min(2400, Math.round(vp.h * 1280 / vp.w)));
    await S('Emulation.setDeviceMetricsOverride', { width: 1280, height: h, deviceScaleFactor: 1, mobile: false });
    await S('Emulation.resetPageScaleFactor').catch(() => {});
  }
}
// Static pages don't repaint after a viewport change, so the screencast sends nothing new:
// push one fresh frame by hand.
async function freshFrame() {
  try {
    const sid = active?.sessionId;
    const lm = await S('Page.getLayoutMetrics');
    const v = lm.cssVisualViewport;
    // clip = exactly what is visible (zoomed-out desktop pages too), output at the viewport's size
    const shot = await S('Page.captureScreenshot', { format: 'jpeg', quality: 60, optimizeForSpeed: true,
      clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale: v.scale || 1 } });
    if (!active || active.sessionId !== sid) return;
    const [w, h] = mode === 'phone' ? [vp.w, vp.h] : [1280, Math.max(600, Math.min(2400, Math.round(vp.h * 1280 / vp.w)))];
    meta = { w, h }; pushMeta();        // device size in CSS px, the same units as screencast frames and taps
    lastFrame = shot.data; broadcast('f', shot.data);
  } catch (e) { err(e); }
}
async function startCast() {
  await S('Page.stopScreencast').catch(() => {});
  const [mw, mh] = mode === 'phone' ? [vp.w * vp.dpr, vp.h * vp.dpr] : [1280, 2400];
  await S('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: Math.round(mw), maxHeight: Math.round(mh), everyNthFrame: 1 });
  setTimeout(freshFrame, 150);
}

// Field map: where the page's editable fields are (CSS px of the viewport), so the phone can put a
// real input over a field in the same tap that focuses it. Values are never read.
const FIELDS_JS = `(()=>{const out=[],skip=/^(hidden|checkbox|radio|submit|button|reset|image|file|range|color)$/;
for(const e of document.querySelectorAll('input,textarea,[contenteditable]')){if(out.length>=80)break;
 const t=(e.type||'').toLowerCase();if(e.tagName==='INPUT'&&skip.test(t))continue;if(e.disabled||e.readOnly)continue;
 if(e.tagName!=='INPUT'&&e.tagName!=='TEXTAREA'&&!e.isContentEditable)continue;
 const r=e.getBoundingClientRect();if(r.width<4||r.height<4||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)continue;
 const cs=getComputedStyle(e);if(cs.visibility==='hidden'||cs.display==='none'||+cs.opacity===0)continue;
 out.push([Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height),e.tagName==='TEXTAREA'?'textarea':e.isContentEditable?'ce':(t||'text'),e.autocomplete||'',e.inputMode||'',(e.maxLength>0&&e.maxLength<10)?e.maxLength:0,e.name||e.id||''])}
return out})()`;
const FOCUS_JS = `(()=>{const e=document.activeElement;if(!e||e===document.body)return{editable:false};
 if(e.tagName==='IFRAME'){const r=e.getBoundingClientRect();return{editable:'maybe',kind:'iframe',rect:[r.left,r.top,r.width,r.height].map(Math.round)}}
 const t=(e.type||'').toLowerCase(),ed=e.isContentEditable||e.tagName==='TEXTAREA'||(e.tagName==='INPUT'&&!/^(hidden|checkbox|radio|submit|button|reset|image|file|range|color)$/.test(t));
 if(!ed)return{editable:false};const r=e.getBoundingClientRect();
 return{editable:true,kind:e.tagName==='TEXTAREA'?'textarea':e.isContentEditable?'ce':(t||'text'),ac:e.autocomplete||'',im:e.inputMode||'',max:(e.maxLength>0&&e.maxLength<10)?e.maxLength:0,rect:[r.left,r.top,r.width,r.height].map(Math.round)}})()`;
// Copy catcher: the page's own Copy buttons write to the box's clipboard. This records the text in
// the page (window.__mbc) so the next tap response can offer it to the phone. Never logged.
const COPY_JS = `(()=>{if(window.__mbc)return;const st={t:'',n:0};Object.defineProperty(window,'__mbc',{value:st});
 const put=t=>{if(typeof t==='string'&&t.trim()){st.t=t.slice(0,20000);st.n++}};
 try{const c=navigator.clipboard;if(c&&c.writeText){const o=c.writeText.bind(c);c.writeText=t=>{put(String(t));return o(t).catch(()=>{})}}}catch{}
 addEventListener('copy',e=>{try{put((e.clipboardData&&e.clipboardData.getData('text/plain'))||String(getSelection()))}catch{}})})()`;
const copySeen = new Map();     // targetId -> last copy counter handed to the phone
async function newCopy() {
  try {
    const v = await evalVal('window.__mbc&&window.__mbc.n?{n:window.__mbc.n,t:window.__mbc.t}:null');
    if (!v || !active || copySeen.get(active.targetId) === v.n) return null;
    copySeen.set(active.targetId, v.n); return v.t;
  } catch { return null; }
}
let lastScan = 0, scanTimer = null;
function scanSoon(ms = 250) {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(async () => {
    if (!active) return; lastScan = Date.now();
    try {
      const r = await S('Runtime.evaluate', { expression: FIELDS_JS, returnByValue: true });
      broadcast('fl', JSON.stringify({ t: active.targetId, fields: r.result?.value || [] }));
    } catch {}
  }, ms);
}
async function focusInfo() {
  try { return (await S('Runtime.evaluate', { expression: FOCUS_JS, returnByValue: true })).result?.value || { editable: false }; }
  catch { return { editable: false }; }
}
const evalVal = async expr => (await S('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.value;

async function attach(targetId) {
  if (active) {
    const old = active; active = null;
    await send('Page.stopScreencast', {}, old.sessionId).catch(() => {});
    await send('Target.detachFromTarget', { sessionId: old.sessionId }).catch(() => {});
  }
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  active = { targetId, sessionId };
  await S('Page.enable');
  await S('Page.addScriptToEvaluateOnNewDocument', { source: COPY_JS }).catch(() => {});
  await S('Runtime.evaluate', { expression: COPY_JS }).catch(() => {});
  await applyMode();
  await startCast();
  await send('Target.activateTarget', { targetId }).catch(() => {});
  pushMeta(); scanSoon(300);
}
let picking = null;
function pickTab() {
  picking ??= pickTab1().catch(e => { err(e); return new Promise(r => setTimeout(r, 1000)).then(() => { picking = null; if (!active && ws) return pickTab(); }); }).finally(() => { if (active) picking = null; });
  return picking;
}
let booted = false;
async function newTab(url = 'about:blank') {
  const { targetId } = await send('Target.createTarget', { url });
  owned.add(targetId); return targetId;
}
async function pickTab1() {
  if (!booted) {
    booted = true;
    // re-adopt tabs from an earlier run with the same name (stop.sh keeps them open)
    const prev = `${DIR}/stopped/${slug(NAME)}.json`, j = readJSON(prev);
    if (j && j.cdp === CDP) { for (const t of j.tabs || []) if (tabs.has(t.id) && !claimedByOthers().has(t.id)) owned.add(t.id); fs.rmSync(prev, { force: true }); }
    if (process.env.MB_OPEN_URL) return attach(await newTab(process.env.MB_OPEN_URL));
    if (!owned.size) {       // adopt Chromium's own startup blank tab if nobody has it
      const others = claimedByOthers();
      const blank = [...tabs].find(([id, t]) => t.url === 'about:blank' && !others.has(id));
      if (blank) owned.add(blank[0]);
    }
  }
  const mine = [...owned].filter(id => tabs.has(id));
  if (mine.length) return attach(mine[mine.length - 1]);
  return attach(await newTab());
}

async function boot() {
  try {
    const v = await (await fetch(CDP + '/json/version')).json();
    ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('cdp ws error')); });
    ws.onmessage = ev => onMsg(JSON.parse(ev.data));
    ws.onclose = () => { err(new Error('cdp closed, retrying')); ws = null; active = null; tabs.clear(); setTimeout(boot, 3000); };
    await send('Target.setDiscoverTargets', { discover: true });
    await new Promise(r => setTimeout(r, 300));     // let targetCreated events arrive
    await pickTab();
    console.error(new Date().toISOString(), 'attached');
  } catch (e) { err(e); setTimeout(boot, 3000); }
}

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ShiftTab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 },
};
const mouse = async (p, button = 'left', clickCount = 1) => {
  const buttons = button === 'right' ? 2 : 1;
  await S('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
  await S('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button, buttons, clickCount });
  await S('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button, buttons: 0, clickCount });
};

const clientVp = new Map();      // viewer page id -> its free area
let controller = null;           // the viewer page that last touched the page
const controllerAlive = () => [...clients].some(c => c.cid === controller);
const CLAIMS = new Set(['tap', 'scroll', 'type', 'key', 'batch', 'nav', 'back', 'forward', 'reload', 'tab', 'newtab', 'rightclick', 'hit', 'mode']);
async function setVp(v) {
  if (v.w === vp.w && v.h === vp.h && v.dpr === vp.dpr) return;
  vp = v; if (active) { await applyMode(); await startCast(); } pushMeta(); scanSoon(400);
}
async function act(b) {
  if (b.cid && CLAIMS.has(b.a) && controller !== b.cid) {
    controller = b.cid; const v = clientVp.get(b.cid); if (v) await setVp(v);
  }
  const at = () => ({ x: Math.round(b.x * meta.w), y: Math.round(b.y * meta.h) });
  switch (b.a) {
    case 'tap': {
      await S('Runtime.evaluate', { expression: COPY_JS }).catch(() => {});
      await mouse(at(), 'left', b.n === 2 ? 2 : 1);
      scanSoon(350);
      await new Promise(r => setTimeout(r, 120));
      return { focus: await focusInfo(), copied: await newCopy() };
    }
    case 'rightclick': return mouse(at(), 'right');
    case 'hit': {          // long-press: what is under the finger (link, image, text, field)
      const p = at();
      return { hit: await evalVal(`(()=>{const e=document.elementFromPoint(${p.x},${p.y});if(!e)return null;
        const a=e.closest('a[href]'),img=e.closest('img'),f=e.closest('input,textarea,[contenteditable]');
        const tx=(e.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,pre,blockquote,dd,dt,figcaption,label,button,a')||e).innerText||'';
        return{link:a?a.href:'',linkText:a?(a.innerText||'').trim().slice(0,200):'',img:img?img.currentSrc||img.src:'',field:!!f,text:tx.trim().slice(0,4000),tag:e.tagName.toLowerCase()}})()`) };
    }
    case 'selection': return { text: String(await evalVal('String(getSelection()||"").slice(0,20000)') || '') };
    case 'focus': return { focus: await focusInfo() };
    case 'viewport': {
      const w = Math.round(+b.w), h = Math.round(+b.h), dpr = Math.min(3, Math.max(1, Math.round((+b.dpr || 2) * 4) / 4));
      if (!(w >= 200 && w <= 2000 && h >= 200 && h <= 3000)) throw new Error('bad viewport');
      const v = { w, h, dpr };
      if (b.cid) clientVp.set(b.cid, v);
      // Only the viewer the user last touched sets the size, so two open viewers can't fight over it.
      if (!b.cid || !controllerAlive() || controller === b.cid) { if (b.cid) controller = b.cid; await setVp(v); }
      return;
    }
    case 'ping': return { t: Date.now() };
    case 'batch': {        // typed text from the phone, in order: [{a:'type',text}|{a:'key',key,n}]
      for (const op of (Array.isArray(b.ops) ? b.ops.slice(0, 500) : [])) if (op.a === 'type' || op.a === 'key') await act(op);
      return;
    }
    case 'scroll': {
      const p = b.x != null ? at() : { x: Math.round(meta.w / 2), y: Math.round(meta.h / 2) };
      await S('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: Math.round(b.dx || 0), deltaY: Math.round(b.dy || 0) });
      scanSoon(400); return;
    }
    case 'type': return S('Input.insertText', { text: String(b.text ?? '') });
    case 'key': {
      const k = KEYS[b.key]; if (!k) throw new Error('unknown key');
      for (let i = 0; i < Math.min(200, Math.max(1, +b.n || 1)); i++) {
        await S('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
        await S('Input.dispatchKeyEvent', { type: 'keyUp', ...k, text: undefined });
      }
      if (b.key === 'Tab' || b.key === 'ShiftTab' || b.key === 'Enter') { scanSoon(300); await new Promise(r => setTimeout(r, 120)); return { focus: await focusInfo() }; }
      return;
    }
    case 'back': return S('Runtime.evaluate', { expression: 'history.back()' });
    case 'forward': return S('Runtime.evaluate', { expression: 'history.forward()' });
    case 'reload': return S('Page.reload', {});
    case 'nav': {
      let u = String(b.url || '').trim(); if (!u) return;
      if (/\s/.test(u) || !/[.:]/.test(u)) u = 'https://duckduckgo.com/?q=' + encodeURIComponent(u);
      else if (!/^[a-z]+:/i.test(u)) u = 'https://' + u;
      return S('Page.navigate', { url: u });
    }
    case 'tab': {
      if (!tabs.has(b.id)) throw new Error('no such tab');
      const by = claimedByOthers().get(b.id);
      if (by && !b.force) throw new Error(`tab belongs to "${by}"`);
      owned.add(b.id); return attach(b.id);
    }
    case 'newtab': return attach(await newTab());
    case 'open': {           // used by mb open: new tab in this instance, shown in its viewers
      let u = String(b.url || '').trim(); if (!/^[a-z]+:/i.test(u)) u = 'https://' + u;
      const id = await newTab(u); await attach(id); return { targetId: id, url: u };
    }
    case 'claim': {          // used by mb claim: take an unowned tab by targetId or URL substring
      const others = claimedByOthers();
      const hit = [...tabs].find(([id, t]) => (id === b.id || (b.match && t.url.includes(b.match))) && !owned.has(id) && (!others.has(id) || b.force));
      if (!hit) throw new Error('no matching unowned tab');
      owned.add(hit[0]); await attach(hit[0]); return { targetId: hit[0], url: hit[1].url };
    }
    case 'rename': {
      const n = cleanName(b.name); if (!n) throw new Error('empty name');
      NAME = n; pushMeta(); return { name: NAME };
    }
    case 'close': { const id = b.id || active?.targetId; if (id && owned.has(id)) return send('Target.closeTarget', { targetId: id }); return; }
    case 'mode': mode = b.mode === 'desktop' ? 'desktop' : 'phone'; await applyMode(); await startCast(); pushMeta(); return;
    default: throw new Error('unknown action');
  }
}

const server = http.createServer(async (req, res) => {
  if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) {
    console.error(new Date().toISOString(), 'rejected host/origin:', JSON.stringify(String(req.headers.host || '').slice(0, 100)), JSON.stringify(String(req.headers.origin || '').slice(0, 100)));
    res.writeHead(421, { 'content-type': 'text/plain' }); return res.end(`Host not allowed: ${String(req.headers.host || '').replace(/[^\w.:\[\]-]/g, '').slice(0, 100)}\nOpen http://127.0.0.1:${PORT}/ (or start the viewer with MB_ALLOWED_HOSTS=<that name>).\n`);
  }
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    return res.end(PAGE.replaceAll('__MB_TOKEN__', TOKEN).replaceAll('__MB_TITLE__', esc(NAME)));
  }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if ((u.pathname === '/events' || u.pathname === '/api') && !tokenOk(u.searchParams.get('t') || req.headers['x-viewer-token'])) {
    res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('stale page: reload\n');
  }
  if (req.method === 'GET' && u.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const c = { res, busy: false, cid: String(u.searchParams.get('cid') || '').slice(0, 40) }; clients.add(c);
    res.write(`event: m\ndata: ${metaJSON()}\n\n`);
    if (lastFrame) res.write(`event: f\ndata: ${lastFrame}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); clients.delete(c); });
    return;
  }
  if (req.method === 'POST' && u.pathname === '/api') {
    // Custom header forces a CORS preflight we never answer, so other sites can't post here.
    if (req.headers['x-viewer'] !== '1') { res.writeHead(403); return res.end(); }
    let body = '';
    req.on('data', d => { body += d; if (body.length > 200000) req.destroy(); });
    req.on('end', async () => {
      try { const r = await act(JSON.parse(body)); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...(r && typeof r === 'object' && !Array.isArray(r) ? r : {}) })); }
      catch (e) { err(e); res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: e.message })); }
    });
    return;
  }
  res.writeHead(404); res.end();
});

const PAGE_V = String(Date.now());
const PAGE = fs.readFileSync(new URL('./viewer.html', import.meta.url), 'utf8');

server.listen(PORT, '127.0.0.1', () => { console.error(new Date().toISOString(), `viewer "${NAME}" on http://127.0.0.1:${PORT}/ (cdp ${CDP})`); saveState(); });
function shutdown() {
  // keep the tabs open; remember them so a restart with the same name takes them back
  try { fs.writeFileSync(`${DIR}/stopped/${slug(NAME)}.json`, JSON.stringify({ name: NAME, cdp: CDP, tabs: [...owned].filter(id => tabs.has(id)).map(id => ({ id })) })); } catch {}
  clearTimeout(saveTimer); fs.rmSync(STATE_FILE, { force: true }); process.exit(0);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
boot();
