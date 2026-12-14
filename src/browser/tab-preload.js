// Runs inside every web page in the embedded browser (sandboxed, isolated from the page's own scripts).
// Gives the page a controller cursor: left stick moves it, right stick scrolls, D-pad jumps between links,
// A clicks. Every other button is forwarded to the launcher UI (tabs, address bar, menus, keyboard).
const { ipcRenderer, webFrame } = require('electron');

const DEAD = 0.18;
const NAMES = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'guide'];
let mode = 'page'; // 'page' = controller drives the cursor, 'forward' = every input goes to the launcher UI (keyboard open etc.)
const cur = { x: 0, y: 0, shownAt: 0, init: false };
let prev = [];
const held = {}; // name -> { since, last }
let stickDir = null;
let lastField = null;
let host = null, dot = null;

const YT_TEST = process.argv.includes('--couchdeck-yt-test'); // test hook: treat every page as YouTube
if (process.argv.includes('--couchdeck-adblock') && (YT_TEST || /(^|\.)youtube\.com$/i.test(location.hostname))) {
  try {
    require('electron').contextBridge.executeInMainWorld({
      func: () => {
        const KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
        const prune = (o) => {
          if (!o || typeof o !== 'object') return o;
          for (const k of KEYS) if (k in o) delete o[k];
          if (o.playerResponse && typeof o.playerResponse === 'object') for (const k of KEYS) delete o.playerResponse[k];
          return o;
        };
        const parse = JSON.parse;
        JSON.parse = function (...args) { return prune(parse.apply(this, args)); };
        const json = Response.prototype.json;
        Response.prototype.json = function (...args) { return json.apply(this, args).then(prune); };
        let initial;
        try {
          Object.defineProperty(window, 'ytInitialPlayerResponse', {
            configurable: true,
            get: () => initial,
            set: (v) => { initial = prune(v); },
          });
        } catch { /* already defined */ }
      },
    });
  } catch (e) { console.warn('CouchDeck: YouTube ad fix not applied', e); }
}

ipcRenderer.on('pad:mode', (_e, m) => { mode = m; updateCursor(); });
// How the controller behaves on this page: 'cursor' (default), 'keys' (D-pad = arrow keys, A = Enter, B = Esc,
// for TV-style sites), or 'pass' (the page reads the controller itself, for cloud gaming and web games).
let ctlMode = 'cursor';
ipcRenderer.on('pad:ctlmode', (_e, m) => { ctlMode = m; updateCursor(); });

// Simulated controller for automated tests (only enabled when the main process says so).
const FAKEPAD = process.argv.includes('--couchdeck-fakepad');
let fakeState = { buttons: [], axes: [0, 0, 0, 0] };
ipcRenderer.on('fakepad:state', (_e, st) => { fakeState = st; });
// Test hook used by the screenshot runner: simulate a controller button (only the main process can send this).
ipcRenderer.on('pad:sim', (_e, name) => onButton(name, false));

// ---------- cursor drawing ----------
function ensureCursor() {
  if (host && host.isConnected) return;
  host = document.createElement('couchdeck-cursor');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  // Built with DOM calls, not innerHTML: sites that enforce Trusted Types (YouTube, Google) reject innerHTML.
  // Styles are inline on the element, so a page's Content-Security-Policy can't block them either.
  dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;' +
    'background:radial-gradient(circle,rgba(255,255,255,.95) 0 5px,rgba(91,140,255,.35) 6px 15px,rgba(91,140,255,0) 16px);' +
    'box-shadow:0 0 0 2px rgba(255,255,255,.85),0 4px 14px rgba(0,0,0,.45);transition:opacity .25s;will-change:transform;';
  root.appendChild(dot);
  (document.documentElement || document).appendChild(host);
}
function updateCursor() {
  if (!document.documentElement) return;
  ensureCursor();
  dot.style.transform = `translate(${cur.x}px,${cur.y}px)` + (pressedUntil > performance.now() ? ' scale(.8)' : '');
  // Fades out when the stick hasn't moved for a while; much sooner while a video is fullscreen.
  const idle = performance.now() - cur.shownAt > (document.fullscreenElement ? 2500 : 6000);
  const hidden = mode !== 'page' || ctlMode !== 'cursor' || idle;
  dot.style.opacity = hidden ? '0' : '1';
  // The page's own Windows mouse pointer is hidden while the controller is in use (see pointerHidden).
  if (!hidden && !pointerHidden && padActive) setPointerHidden(true);
}
// Hide the real mouse pointer in the page while the controller drives the cursor; show it again when the mouse moves.
let pointerHidden = false;
let pressedUntil = 0;
function setPointerHidden(v) {
  if (pointerHidden === v) return;
  pointerHidden = v;
  ipcRenderer.send('page:hide-pointer', v);
}

// ---------- helpers ----------
const zoom = () => webFrame.getZoomFactor();
function sendInput(kind, extra = {}) {
  const z = zoom();
  ipcRenderer.send('page:input', { kind, x: cur.x * z, y: cur.y * z, ...extra });
}
function forward(name, repeat = false) { ipcRenderer.send('pad:forward', { type: 'btn', name, repeat }); }

function isEditable(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
  if (el.tagName === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return ['text', 'search', 'email', 'url', 'password', 'tel', 'number'].includes(t) && !el.readOnly && !el.disabled;
  }
  return false;
}
function deepActive() {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  while (a && a.tagName === 'IFRAME') {
    try { a = a.contentDocument.activeElement; } catch { break; } // cross-origin iframe: can't see inside
  }
  return a;
}
function reportField(el) {
  lastField = el;
  const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  ipcRenderer.send('page:field', {
    value: isInput ? el.value : el.innerText,
    inputType: isInput ? (el.type || 'text') : 'text',
    multiline: el.tagName === 'TEXTAREA' || el.isContentEditable,
    placeholder: el.getAttribute('placeholder') || el.getAttribute('aria-label') || '',
  });
}

ipcRenderer.on('osk:commit', (_e, { text, submit }) => {
  const el = lastField;
  if (!el || !el.isConnected) return;
  el.focus();
  // The field can be inside a same-site frame (older rich text editors): work on that frame's own document.
  const doc = el.ownerDocument || document;
  const win = doc.defaultView || window;
  if (el.isContentEditable) {
    doc.execCommand('selectAll');
    doc.execCommand('insertText', false, text);
  } else {
    // Use the native setter so React/Vue-style pages notice the change.
    const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (submit) setTimeout(() => ipcRenderer.send('page:input', { kind: 'key', key: 'Return', x: 0, y: 0 }), 30);
});

let frameScroll = { dx: 0, dy: 0, at: 0 };
function scrollAt(dx, dy) {
  let el = document.elementFromPoint(cur.x, cur.y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(cur.x, cur.y); if (!inner || inner === el) break; el = inner; }
  if (el && el.tagName === 'IFRAME') {
    let sameOrigin = false;
    try { sameOrigin = !!el.contentDocument; } catch { /* cross-origin */ }
    if (!sameOrigin) {
      // We can't reach inside, so the main process scrolls that frame. Batched to about 30 messages a second.
      frameScroll.dx += dx; frameScroll.dy += dy;
      const now = performance.now();
      if (now - frameScroll.at > 33) {
        const r = el.getBoundingClientRect();
        ipcRenderer.send('page:frame-scroll', {
          x: cur.x - r.left - el.clientLeft, y: cur.y - r.top - el.clientTop,
          dx: Math.round(frameScroll.dx), dy: Math.round(frameScroll.dy),
          src: el.src, index: [...document.querySelectorAll('iframe')].indexOf(el),
        });
        frameScroll = { dx: 0, dy: 0, at: now };
      }
      return;
    }
  }
  while (el && el !== document.documentElement) {
    const cs = getComputedStyle(el);
    const canY = dy && /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const canX = dx && /(auto|scroll|overlay)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
    if (canY || canX) {
      const before = el.scrollTop + el.scrollLeft;
      el.scrollBy(dx, dy);
      if (el.scrollTop + el.scrollLeft !== before) return;
    }
    el = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  }
  window.scrollBy(dx, dy);
}

const CLICKABLE = 'iframe,a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable=true]';
function jump(dir) {
  const vx = { left: -1, right: 1, up: 0, down: 0 }[dir], vy = { up: -1, down: 1, left: 0, right: 0 }[dir];
  let best = null, bestScore = Infinity;
  for (const el of document.querySelectorAll(CLICKABLE)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const cx = Math.min(Math.max(r.left + Math.min(r.width / 2, 40), 0), innerWidth - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
    const dx = cx - cur.x, dy = cy - cur.y;
    const along = dx * vx + dy * vy;
    if (along < 12) continue;
    const across = Math.abs(dx * vy) + Math.abs(dy * vx);
    const score = along + across * 2.5;
    if (score < bestScore) { bestScore = score; best = { x: cx, y: cy }; }
  }
  if (best) {
    glide(best.x, best.y);
  } else if (vy) {
    window.scrollBy({ top: vy * innerHeight * 0.6, behavior: 'smooth' });
  }
}
let glideAnim = null;
function glide(tx, ty) {
  cancelAnimationFrame(glideAnim);
  const sx = cur.x, sy = cur.y, t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 140), e = 1 - Math.pow(1 - k, 3);
    cur.x = sx + (tx - sx) * e; cur.y = sy + (ty - sy) * e;
    cur.shownAt = performance.now(); updateCursor();
    if (k < 1) glideAnim = requestAnimationFrame(step); else sendInput('move');
  };
  glideAnim = requestAnimationFrame(step);
}

function pressA() {
  pressedUntil = performance.now() + 120;
  updateCursor();
  setTimeout(updateCursor, 130);
  const target = document.elementFromPoint(cur.x, cur.y);
  // Drop-downs open a native list the controller can't reach, so show the choices in the launcher instead.
  const sel = target && target.closest && target.closest('select');
  if (sel && !sel.disabled && !sel.multiple) {
    lastSelect = sel;
    sel.focus();
    ipcRenderer.send('page:select', {
      title: sel.getAttribute('aria-label') || (sel.labels && sel.labels[0] && sel.labels[0].innerText) || sel.name || 'Choose',
      options: [...sel.options].map((o) => ({ label: o.label || o.text, disabled: o.disabled })),
      selected: sel.selectedIndex,
    });
    return;
  }
  // A frame from another site: we can't see inside it, so the main process clicks there for us.
  if (target && target.tagName === 'IFRAME') {
    let sameOrigin = false;
    try { sameOrigin = !!target.contentDocument; } catch { /* cross-origin */ }
    if (!sameOrigin) {
      const r = target.getBoundingClientRect();
      const frames = [...document.querySelectorAll('iframe')];
      ipcRenderer.send('page:frame-click', {
        x: cur.x - r.left - target.clientLeft, y: cur.y - r.top - target.clientTop,
        src: target.src, index: frames.indexOf(target),
      });
      return;
    }
  }
  const nowT = performance.now();
  const dbl = nowT - lastA.t < 450 && Math.hypot(cur.x - lastA.x, cur.y - lastA.y) < 12;
  lastA = dbl ? { t: 0, x: 0, y: 0 } : { t: nowT, x: cur.x, y: cur.y };
  sendInput('click', { clickCount: dbl ? 2 : 1 });
  const clickAt = performance.now();
  let deep = target;
  while (deep && deep.shadowRoot) { const inner = deep.shadowRoot.elementFromPoint(cur.x, cur.y); if (!inner || inner === deep) break; deep = inner; }
  const check = (tries) => {
    const a = deepActive();
    if (isEditable(a)) return reportField(a);
    const t = isEditable(deep) ? deep : (deep && deep.closest && deep.closest('input,textarea,[contenteditable=""],[contenteditable=true]'));
    if (isEditable(t)) { t.focus(); return reportField(t); }
    if (tries > 0 && performance.now() - clickAt < 900) setTimeout(() => check(tries - 1), 200);
  };
  setTimeout(() => check(3), 120);
}
let lastSelect = null;
let lastA = { t: 0, x: 0, y: 0 };
ipcRenderer.on('select:pick', (_e, index) => {
  const sel = lastSelect;
  if (!sel || !sel.isConnected || index < 0 || index >= sel.options.length) return;
  if (sel.selectedIndex !== index) {
    sel.selectedIndex = index;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
});

// ---------- controller loop ----------
let lastT = performance.now();
let lastMoveSent = 0;
let edgePush = 0;
let exited = false;
// The cursor coming back down from the toolbar: continue from where it crossed.
ipcRenderer.on('pad:cursor-at', (_e, { x, y }) => { const z = zoom(); cur.init = true; cur.x = Math.min(innerWidth - 2, Math.max(1, x / z)); cur.y = Math.max(1, y / z); cur.shownAt = performance.now(); updateCursor(); });
function loop(t) {
  if (!cur.init && innerWidth > 0) { cur.init = true; cur.x = innerWidth / 2; cur.y = innerHeight * 0.4; }
  const dt = Math.min(50, t - lastT) / 1000;
  lastT = t;
  const focused = document.hasFocus() && document.visibilityState === 'visible';
  // Schedule first, so one error on an odd page can't stop the controller. Without focus (a menu or another app
  // is in front) the page only checks 5 times a second instead of every frame.
  if (focused) requestAnimationFrame(loop); else setTimeout(() => requestAnimationFrame(loop), 200);
  try {
    if (focused) poll(t, dt);
    else padActive = false;
  } catch (e) { if (!loop.warned) { loop.warned = true; console.warn('CouchDeck controller:', e); } }
}

function readPad() {
  if (FAKEPAD) return { connected: true, mapping: 'standard', buttons: fakeState.buttons.map((v) => ({ pressed: v > 0.5, value: v })), axes: fakeState.axes };
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected && p.mapping === 'standard') return p;
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

function axis(v) { return Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD); }

let lastAlive = 0;
let padActive = false;
function poll(t, dt) {
  const pad = readPad();
  if (!pad) return;
  // Tell the launcher we have the controller, so it doesn't act on the same presses.
  if (t - lastAlive > 400) { lastAlive = t; ipcRenderer.send('pad:alive'); }
  const now = pad.buttons.map((b) => b.pressed || b.value > 0.5);
  // Page just got focus back: ignore buttons still held from the press that moved focus here.
  // Directions still held start their repeat over, instead of firing at once from the earlier press.
  if (!padActive) {
    padActive = true; prev = now;
    for (const k of ['up', 'down', 'left', 'right']) if (held[k]) held[k] = { since: t, last: t };
  }
  if (ctlMode === 'pass' && mode === 'page') {
    // The page owns the controller. Holding View + Menu together for a second hands it back.
    if (now[8] && now[9]) {
      held.combo = held.combo || t;
      if (t - held.combo > 1000) { held.combo = 0; ctlMode = 'cursor'; forward('ctlmode-cursor'); }
    } else held.combo = 0;
    prev = now;
    return;
  }
  const lx = axis(pad.axes[0] || 0), ly = axis(pad.axes[1] || 0);
  const rx = axis(pad.axes[2] || 0), ry = axis(pad.axes[3] || 0);

  for (let i = 0; i < NAMES.length && i < now.length; i++) {
    const name = NAMES[i];
    if (now[i] && !prev[i]) { held[name] = { since: t, last: t }; onButton(name, false); }
    else if (now[i] && held[name] && ['up', 'down', 'left', 'right'].includes(name) && t - held[name].since > 380 && t - held[name].last > 90) {
      held[name].last = t; onButton(name, true);
    } else if (!now[i]) delete held[name];
  }
  prev = now;

  if (mode === 'page' && ctlMode === 'keys') {
    // Left stick acts like the D-pad.
    const dir = Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 ? (Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 'right' : 'left') : (ly > 0 ? 'down' : 'up')) : null;
    if (dir !== stickDir) { stickDir = dir; if (dir) { held['s' + dir] = { since: t, last: t }; onButton(dir, false); } }
    else if (dir && t - held['s' + dir].since > 380 && t - held['s' + dir].last > 90) { held['s' + dir].last = t; onButton(dir, true); }
    if (rx || ry) scrollAt(Math.sign(rx) * rx * rx * 1400 * dt, Math.sign(ry) * ry * ry * 1800 * dt);
  } else if (mode === 'page') {
    if (lx || ly) {
      const mag = Math.min(1, Math.hypot(lx, ly));
      const speed = 220 + 1500 * mag * mag; // px/sec, precise when gentle, fast at full tilt
      cur.x = Math.min(innerWidth - 2, Math.max(1, cur.x + (lx / (mag || 1)) * mag * speed * dt));
      cur.y = Math.min(innerHeight - 2, Math.max(1, cur.y + (ly / (mag || 1)) * mag * speed * dt));
      // Pushing against the top/bottom edge scrolls the page.
      if (cur.y >= innerHeight - 3 && ly > 0) scrollAt(0, ly * 900 * dt);
      if (cur.y <= 2 && ly < 0) {
        // Already at the top of the page: keep pushing up and the cursor moves on into CouchDeck's toolbar
        // (back, forward, address, star...). Otherwise pushing up scrolls the page as before.
        const atTop = (document.scrollingElement ? document.scrollingElement.scrollTop : scrollY) <= 0;
        if (atTop && ly < -0.3) { edgePush += dt; if (edgePush > 0.12) { edgePush = 0; ipcRenderer.send('page:cursor-exit', { x: cur.x * zoom() }); exited = true; } }
        else scrollAt(0, ly * 900 * dt);
      } else edgePush = 0;
      cur.shownAt = exited ? -1e9 : t; // handed to the toolbar cursor: hide this one
      exited = false;
      if (t - lastMoveSent > 50) { lastMoveSent = t; sendInput('move'); }
    }
    if (rx || ry) scrollAt(Math.sign(rx) * rx * rx * 1400 * dt, Math.sign(ry) * ry * ry * 1800 * dt);
  } else {
    // Keyboard and menus: turn the stick into D-pad presses with repeat.
    const dir = Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 ? (Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 'right' : 'left') : (ly > 0 ? 'down' : 'up')) : null;
    if (dir !== stickDir) { stickDir = dir; if (dir) { held['s' + dir] = { since: t, last: t }; forward(dir); } }
    else if (dir && t - held['s' + dir].since > 380 && t - held['s' + dir].last > 90) { held['s' + dir].last = t; forward(dir, true); }
  }
  updateCursor();
}

const KEYS = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', a: 'Return', b: 'Escape' };
function onButton(name, repeat) {
  if (mode !== 'page') return forward(name, repeat);
  if (ctlMode === 'keys') {
    if (KEYS[name]) return ipcRenderer.send('page:input', { kind: 'key', key: KEYS[name], x: 0, y: 0 });
    return forward(name, repeat);
  }
  cur.shownAt = performance.now();
  if (name === 'a') return pressA();
  if (['up', 'down', 'left', 'right'].includes(name)) return jump(name);
  if (name === 'ls') { sendInput('click', { button: 'right' }); return; }
  if (name === 'b') {
    // Inside a page, B goes back; if a page dialog is focused, B sends Escape first.
    const a = deepActive();
    if (a && a !== document.body && isEditable(a)) { a.blur(); return; }
  }
  forward(name, repeat);
}

addEventListener('resize', () => {
  cur.x = Math.min(cur.x, innerWidth - 2);
  cur.y = Math.min(cur.y, innerHeight - 2);
});
// Follow a real mouse only when it is really being moved. Windows and Chromium also send one-off moves at the
// idle pointer's spot (after a click, when the page changes or is shown again); following those made the
// controller cursor twitch back to wherever the Windows pointer was left. So a move only counts when it
// continues a run of real moves: each within 150 ms of the last real one, a short distance from it, and not
// one of our own injected moves (those land exactly on the controller cursor).
let lastReal = null; // { t, x, y, run }
addEventListener('mousemove', (e) => {
  if (!e.isTrusted || synthMove(e)) return;
  const now = performance.now();
  const p = lastReal;
  const d = p ? Math.hypot(e.clientX - p.x, e.clientY - p.y) : Infinity;
  const continues = p && now - p.t < 150 && d > 0 && d < 150;
  lastReal = { t: now, x: e.clientX, y: e.clientY, run: continues ? p.run + 1 : 0 };
  if (lastReal.run >= 2) { // three real moves in a row: someone is using the mouse
    cur.x = e.clientX; cur.y = e.clientY;
    setPointerHidden(false);
    clearTimeout(idlePointer);
    idlePointer = setTimeout(() => setPointerHidden(true), 3000); // and hide it again once the mouse rests
  }
}, true);
let idlePointer = null;
// Pages start with the Windows pointer hidden too (it only shows while the mouse is actually being used).
addEventListener('DOMContentLoaded', () => setPointerHidden(true));
// Moves we injected ourselves (to make hover effects work) land exactly on the controller cursor.
function synthMove(e) { return Math.abs(e.clientX - cur.x) < 3 && Math.abs(e.clientY - cur.y) < 3; }
requestAnimationFrame(loop);
