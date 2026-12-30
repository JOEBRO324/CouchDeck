// Runs inside every web page in the embedded browser (sandboxed, isolated from the page's own scripts).
// Gives the page a controller cursor: left stick moves it, right stick scrolls, D-pad jumps between links,
// A clicks, R3 (pressing the right stick in) opens the link under the cursor in a new tab. Every other button is
// forwarded to the launcher UI (tabs, address bar, menus, keyboard).
// It also turns the page into the mini player when you leave it while a video plays (see "mini player" below).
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
let drawnAt = '', drawnShown = ''; // what the cursor's element was last given (see updateCursor)

const YT_TEST = process.argv.includes('--couchdeck-yt-test'); // test hook: treat every page as YouTube
// YouTube with the ad blocker on: Couch Deck's own ad fix (below) goes in here, before the page's first script. The
// ad list's own scripts for YouTube don't run any more (see src/main/adblock.js): the list copy the blocker downloads
// carries YouTube fixes that uBlock Origin has since withdrawn, and with them YouTube didn't load at all (0.4.20 to
// 0.4.22). Asked every time a YouTube page starts, so turning the blocker on or off counts from the next page.
let ytAds = null;
if (/^https?:$/.test(location.protocol) && (YT_TEST || /(^|\.)(youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/i.test(location.hostname))) {
  try { ytAds = ipcRenderer.sendSync('page:adblock', location.href); } catch { ytAds = null; }
}
if (ytAds && ytAds.on) {
  try { require('electron').contextBridge.executeInMainWorld({ func: youtubeAdFix }); } catch (e) { console.warn('CouchDeck: YouTube ad fix not applied', e); }
}
// Runs in YouTube's own page world (nothing from this file is reachable from inside it). It never changes what the
// page asks YouTube for, never rewrites YouTube's scripts and never touches its settings or timers, so YouTube loads
// as it would with no blocker. Two parts, each wrapped so a surprise can't stop the page:
// 1. The ad lists (adPlacements, adSlots, playerAds) are taken out of the video details YouTube sends: in the page
//    itself (ytInitialPlayerResponse) and in what it fetches while you browse. The same fields uBlock Origin takes
//    out today, the same way (its json-prune and set-constant fixes).
// 2. An ad that plays anyway (YouTube sometimes stitches ads into the video itself, where no list can be taken out)
//    is muted and played at 16x speed, and its Skip button is pressed as soon as it shows. Sound and speed go back to
//    how they were when the ad ends.
// youtubeAdFix:start
function youtubeAdFix() {
  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const strip = (o) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const k of AD_KEYS) if (has(o, k)) { try { delete o[k]; } catch { /* locked */ } }
  };
  // Shorts: an ad slipped in between videos.
  const isReelAd = (e) => { try { return !!(e && e.command && e.command.reelWatchEndpoint && e.command.reelWatchEndpoint.adClientParams && e.command.reelWatchEndpoint.adClientParams.isAd); } catch { return false; } };
  const clean = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 2) return o;
    try {
      if (Array.isArray(o)) { if (o.length <= 16) for (const x of o) clean(x, depth + 1); return o; }
      strip(o);
      if (o.playerResponse && typeof o.playerResponse === 'object') strip(o.playerResponse);
      if (Array.isArray(o.entries)) for (let i = o.entries.length - 1; i >= 0; i--) if (isReelAd(o.entries[i])) o.entries.splice(i, 1);
    } catch { /* an odd answer: leave it as it is */ }
    return o;
  };
  const after = (obj, name, fn) => {
    const orig = obj && obj[name];
    if (typeof orig !== 'function') return;
    try {
      obj[name] = new Proxy(orig, { apply(target, self, args) { const r = Reflect.apply(target, self, args); try { return fn(r); } catch { return r; } } });
    } catch { /* can't wrap it: leave it */ }
  };
  after(JSON, 'parse', (r) => clean(r, 0));
  if (typeof Response === 'function') after(Response.prototype, 'json', (p) => (p && typeof p.then === 'function' ? p.then((r) => clean(r, 0)) : p));
  let initial;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', { configurable: true, enumerable: true, get: () => initial, set: (v) => { initial = clean(v, 0); } });
  } catch { /* already there */ }

  let ad = null; // { video, muted, rate } while an ad plays
  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button';
  setInterval(() => {
    try {
      const player = document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting');
      const v = player && player.querySelector('video');
      if (v) {
        if (!ad || ad.video !== v) ad = { video: v, muted: v.muted, rate: v.playbackRate === 16 ? 1 : v.playbackRate };
        if (!v.muted) v.muted = true;
        if (v.playbackRate !== 16) { try { v.playbackRate = 16; } catch { /* not allowed for this one */ } }
        const skip = player.querySelector(SKIP);
        if (skip) skip.click();
      } else if (ad) {
        const was = ad;
        ad = null;
        if (was.video.isConnected) {
          if (was.video.muted !== was.muted) was.video.muted = was.muted;
          if (was.video.playbackRate === 16) was.video.playbackRate = was.rate;
        }
      }
    } catch { /* try again on the next round */ }
  }, 250);
}
// youtubeAdFix:end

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
// Inline styles a page's own style sheets can't beat (each declaration gets !important).
function important(el, css) {
  for (const decl of css.split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim(), 'important');
  }
}
function ensureCursor() {
  if (host && host.isConnected) return;
  host = document.createElement('couchdeck-cursor');
  // Every rule is marked important, and it says outright that it is shown: sites built from web components (new
  // Reddit) hide every element the page hasn't defined (":not(:defined) { visibility: hidden }") until its script
  // loads, and this cursor is such an element, so it stayed invisible there.
  important(host, 'position:fixed;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;z-index:2147483647;pointer-events:none;' +
    'display:block;visibility:visible;opacity:1;transform:none;filter:none;clip-path:none;contain:none;');
  const root = host.attachShadow({ mode: 'closed' });
  // Built with DOM calls, not innerHTML: sites that enforce Trusted Types (YouTube, Google) reject innerHTML.
  // Styles are inline on the element, so a page's Content-Security-Policy can't block them either.
  dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;' +
    'background:radial-gradient(circle,rgba(255,255,255,.95) 0 5px,rgba(91,140,255,.35) 6px 15px,rgba(91,140,255,0) 16px);' +
    'box-shadow:0 0 0 2px rgba(255,255,255,.85),0 4px 14px rgba(0,0,0,.45);transition:opacity .25s;will-change:transform;';
  drawnAt = drawnShown = '';
  root.appendChild(dot);
  (document.documentElement || document).appendChild(host);
}
function updateCursor() {
  if (!document.documentElement) return;
  ensureCursor();
  // Only written when it changed: this runs on every controller read, about 60 times a second. Compared with what was
  // written last, not with dot.style.transform: the browser hands that back in its own spelling ("1px, 2px"), so it
  // never matched.
  const transform = `translate(${cur.x}px,${cur.y}px)` + (pressedUntil > performance.now() ? ' scale(.8)' : '');
  if (drawnAt !== transform) dot.style.transform = drawnAt = transform;
  // Fades out when the stick hasn't moved for a while; much sooner while a video is fullscreen.
  const idle = performance.now() - cur.shownAt > (document.fullscreenElement ? 2500 : 6000);
  const hidden = mode !== 'page' || ctlMode !== 'cursor' || idle;
  const opacity = hidden ? '0' : '1';
  if (drawnShown !== opacity) dot.style.opacity = drawnShown = opacity;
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
  // Moves go to the controller cursor's spot, but never onto a scrollbar (see hoverSpot). A click goes exactly
  // where the cursor is, and the pointer then rests on the nearby spot off the scrollbar.
  const h = hoverSpot(cur.x, cur.y);
  if (kind === 'move') ipcRenderer.send('page:input', { kind, x: h.x * z, y: h.y * z, ...extra });
  else ipcRenderer.send('page:input', { kind, x: cur.x * z, y: cur.y * z, hx: h.x * z, hy: h.y * z, ...extra });
}
// Chromium shows the normal arrow over a scrollbar whatever the page asks for, and that arrow is Windows' own mouse
// pointer, drawn wherever the real mouse sits (often at the edge of the screen). So with the controller cursor at
// the left or right edge of a page (the page's scrollbar, or a scrolling panel's), the Windows pointer popped up.
// The mouse moves we send stop just short of any scrollbar instead; the controller cursor itself still goes there.
function hoverSpot(x, y) {
  const de = document.documentElement;
  if (!de) return { x, y };
  // The page's own scrollbars: right (or left on right-to-left pages) and bottom.
  const cw = de.clientWidth, ch = de.clientHeight;
  if (cw > 4 && cw < innerWidth - 1) {
    const rtl = getComputedStyle(de).direction === 'rtl';
    const left = rtl ? innerWidth - cw : 0;
    x = Math.min(Math.max(x, left + 2), left + cw - 3);
  }
  if (ch > 4 && ch < innerHeight - 1) y = Math.min(y, ch - 3);
  // A scrolling box's scrollbar (a side panel, a chat list...): the box itself is what's under the point.
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  if (!el || el === de || el === document.body || !(el.clientWidth >= 0)) return { x, y };
  const sx = el.offsetWidth - el.clientWidth, sy = el.offsetHeight - el.clientHeight; // borders and scrollbars
  if (!(sx > 0 || sy > 0)) return { x, y };
  const r = el.getBoundingClientRect();
  const left = r.left + el.clientLeft, right = left + el.clientWidth;
  const top = r.top + el.clientTop, bottom = top + el.clientHeight;
  if (el.clientWidth > 4 && (x < left || x >= right)) x = Math.min(Math.max(x, left + 1), right - 2);
  if (el.clientHeight > 4 && (y < top || y >= bottom)) y = Math.min(Math.max(y, top + 1), bottom - 2);
  return { x, y };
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

ipcRenderer.on('osk:commit', (_e, { text, submit, caret }) => {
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
    // Leave the page's own cursor where it was on the keyboard (moved with LB/RB). Some field types (email,
    // number) don't allow this and throw: they keep the cursor at the end.
    if (Number.isInteger(caret) && caret >= 0 && caret <= text.length) { try { el.setSelectionRange(caret, caret); } catch { /* not allowed */ } }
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
    // Most boxes hold nothing that sticks out: those are passed without asking for their styles, on every frame.
    const canY = dy && el.scrollHeight > el.clientHeight + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);
    const canX = dx && el.scrollWidth > el.clientWidth + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowX);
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
  // Over the mini player (which sits on top of this page): A is for the mini player, not the page under it.
  const m = overMini();
  if (m) { ipcRenderer.send('page:mini-press', m); return; }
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
let padBusyAt = -1e9; // last read with a stick tilted or a button down
let lastMoveSent = 0;
let edgePush = 0;
let exited = false;
// The cursor coming back down from the toolbar: continue from where it crossed.
ipcRenderer.on('pad:cursor-at', (_e, { x, y }) => { const z = zoom(); cur.init = true; cur.x = Math.min(innerWidth - 2, Math.max(1, x / z)); cur.y = Math.max(1, y / z); cur.shownAt = performance.now(); updateCursor(); });
function loop(t) {
  if (!cur.init && innerWidth > 0) {
    cur.init = true; cur.x = innerWidth / 2; cur.y = innerHeight * 0.4;
    // Loaded without focus (reloaded from the toolbar, a background tab): no second cursor in the middle while the
    // toolbar's cursor is in use. It shows when the controller comes back to this page.
    if (!document.hasFocus()) cur.shownAt = -1e9;
  }
  const dt = Math.max(0, Math.min(50, t - lastT)) / 1000; // (a frame time can sit a hair before a timer read)
  lastT = t;
  const focused = document.hasFocus() && document.visibilityState === 'visible';
  // Schedule first, so one error on an odd page can't stop the controller. Without focus (a menu or another app
  // is in front) the page only checks 5 times a second instead of every frame, on a timer while it's in view; a page out
  // of sight waits for its next frame, which only comes when it is shown again. While the sticks rest and no
  // button is down the controller is read on a 16 ms timer instead of every frame: asking for frames makes the
  // page draw 60 times a second even when nothing on it moves. The cursor and scrolling still move frame by frame.
  if (!focused) setTimeout(() => (document.visibilityState === 'visible' ? loop(performance.now()) : requestAnimationFrame(loop)), 200);
  else if (t - padBusyAt < 300) requestAnimationFrame(loop);
  else setTimeout(() => loop(performance.now()), 16);
  try {
    // A gap since the last read means the page was away (another tab in front: a hidden page gets no frames, so
    // the step below that forgets the buttons never ran). Start over, like after losing focus. Without this, the
    // buttons remembered from before still counted: switching back to this tab with RT held read RT as a new
    // press and switched again at once, so with two tabs you landed back on the video's tab and no mini player.
    if (focused && !mini && t - lastPoll > 500) padActive = false; // (a slow frame on a busy page is shorter)
    if (focused && !mini) { poll(t, dt); lastPoll = t; }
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
let lastPoll = 0;
let padActive = false;
function poll(t, dt) {
  const pad = readPad();
  if (!pad) return;
  // Tell the launcher we have the controller, so it doesn't act on the same presses.
  if (t - lastAlive > 400) { lastAlive = t; ipcRenderer.send('pad:alive'); }
  const now = pad.buttons.map((b) => b.pressed || b.value > 0.5);
  if (now.some(Boolean) || pad.axes.some((v) => Math.abs(v) >= DEAD)) padBusyAt = t;
  // Page just got focus back: ignore buttons still held from the press that moved focus here.
  // Directions still held start their repeat over, instead of firing at once from the earlier press.
  if (!padActive) {
    padActive = true; prev = now;
    for (const k of ['up', 'down', 'left', 'right']) if (held[k]) held[k] = { since: t, last: t };
    for (const k of ['lb', 'rb', 'x']) delete held[k]; // still down from before: no repeat until pressed again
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
    // Directions repeat while held. With the on-screen keyboard open (mode 'forward'), LB/RB (move the text cursor)
    // and X (delete) do too.
    else if (now[i] && held[name] && (['up', 'down', 'left', 'right'].includes(name) || (mode === 'forward' && ['lb', 'rb', 'x'].includes(name))) &&
      t - held[name].since > 380 && t - held[name].last > 90) {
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
  syncMiniHover(t);
}

// ---------- R3: open the link under the cursor in a new tab ----------
// Like a middle click: the link opens in a tab behind this one. Links inside a frame from another site are looked up
// by the main process (this script can't see into those frames). Anything that isn't a link: a short note, nothing else.
function linkAt(doc, x, y) {
  let el = doc.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  if (el && el.tagName === 'IFRAME') {
    let inner = null;
    try { inner = el.contentDocument; } catch { /* another site */ }
    const r = el.getBoundingClientRect();
    const fx = x - r.left - el.clientLeft, fy = y - r.top - el.clientTop;
    if (inner) return linkAt(inner, fx, fy);
    return { frame: { x: fx, y: fy, src: el.src, index: [...document.querySelectorAll('iframe')].indexOf(el) } };
  }
  for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
    if (n.localName !== 'a') continue;
    if (n.namespaceURI === 'http://www.w3.org/2000/svg') {
      const h = n.getAttribute('href') || n.getAttribute('xlink:href');
      if (h) { try { return { url: new URL(h, doc.baseURI).href }; } catch { return { url: '' }; } }
    } else if (n.href) return { url: String(n.href) };
  }
  return { url: '' };
}
function pressR3() {
  pressedUntil = performance.now() + 120;
  updateCursor();
  setTimeout(updateCursor, 130);
  if (overMini()) return; // the mini player has no links
  // The cursor is a fat dot: when its very centre misses (the gap between two lines of a link), look a few pixels
  // around it too.
  let found = linkAt(document, cur.x, cur.y);
  for (const [dx, dy] of [[0, -6], [0, 6], [-6, 0], [6, 0], [-5, -5], [5, -5], [-5, 5], [5, 5]]) {
    if (found.url || found.frame) break;
    found = linkAt(document, Math.min(innerWidth - 1, Math.max(0, cur.x + dx)), Math.min(innerHeight - 1, Math.max(0, cur.y + dy)));
  }
  if (found.frame) ipcRenderer.send('page:frame-link', found.frame);
  else ipcRenderer.send('page:open-link', { url: found.url });
}

// ---------- mini player ----------
// Leaving a tab while its video plays: the main process shrinks this page into the bottom-right corner and asks for
// the video to be lifted above everything else on the page (the browser's "top layer", the same place a page's own
// pop-ups go), where it fills the small window. A pause/play button and a close button show while the mouse or the
// controller cursor is over it (and the play button stays while it's paused). Coming back to the tab puts the
// video back where it was, and the page scrolls back to where you left it.
let mini = null; // { video, host, ui, scroll, mouse, pad, padAt, timer }
const SVG = 'http://www.w3.org/2000/svg';
function svgIcon(d) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.style.cssText = 'width:52%;height:52%;display:block;fill:#fff;';
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return { svg, path };
}
const PAUSE_D = 'M6 4h4.2v16H6zM13.8 4H18v16h-4.2z', PLAY_D = 'M7 4.2v15.6L20 12z', CLOSE_D = 'M6.4 5L5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z';
// Chromium pauses a muted (or silent) video by itself as soon as its page is covered, and the new tab covers this
// one a moment before the mini player question arrives. A video that was playing until the page went out of sight
// still counts as playing, and starts again in the mini player. A video you paused yourself stays paused.
let hiddenPause = { video: null, at: 0 };
document.addEventListener('pause', (e) => {
  if (e.target instanceof HTMLVideoElement && document.visibilityState === 'hidden') hiddenPause = { video: e.target, at: performance.now() };
}, true);
document.addEventListener('play', (e) => { if (e.target === hiddenPause.video) hiddenPause = { video: null, at: 0 }; }, true);
function playingVideo() {
  // readyState 2 or more: it has a picture to show. (Only 3 and up counted before, so a video that was still
  // buffering when you switched tabs didn't go to the mini player.)
  const shows = (x) => !x.ended && x.readyState >= 2 && x.offsetWidth > 120;
  let v = [...document.querySelectorAll('video')].find((x) => !x.paused && shows(x));
  let resume = false;
  if (!v && hiddenPause.video && hiddenPause.video.isConnected && performance.now() - hiddenPause.at < 3000 && shows(hiddenPause.video) &&
    hiddenPause.video.offsetWidth > innerWidth * 0.4) { // the page's main video, not a small muted preview (YouTube's thumbnails)
    v = hiddenPause.video; resume = true;
  }
  if (!v) return { why: 'no playing video: ' + [...document.querySelectorAll('video')].map((x) => `${x.paused ? 'paused' : 'playing'}/${x.readyState}/${x.offsetWidth}`).join(' ') };
  if (v.disablePictureInPicture) return { why: 'the site turned the mini player off for this video' };
  return { v, resume };
}
function buildMiniUi() {
  const host = document.createElement('couchdeck-mini');
  host.setAttribute('popover', 'manual');
  host.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;' +
    'background:transparent;overflow:hidden;z-index:2147483647;display:block;cursor:default;';
  important(host, 'visibility:visible;opacity:1'); // shown even where the site hides elements it hasn't defined (see ensureCursor)
  const root = host.attachShadow({ mode: 'closed' });
  const shade = document.createElement('div');
  shade.style.cssText = 'position:absolute;inset:0;background:linear-gradient(rgba(0,0,0,.45),rgba(0,0,0,0) 38%,rgba(0,0,0,0) 62%,rgba(0,0,0,.45));' +
    'opacity:0;transition:opacity .18s;';
  const btn = document.createElement('div');
  btn.style.cssText = 'position:absolute;left:50%;top:50%;width:21vmin;height:21vmin;min-width:44px;min-height:44px;transform:translate(-50%,-50%);' +
    'border-radius:50%;background:rgba(18,18,22,.62);box-shadow:0 0 0 1.5px rgba(255,255,255,.55),0 6px 18px rgba(0,0,0,.45);' +
    'display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .18s,transform .12s;';
  const icon = svgIcon(PAUSE_D);
  btn.appendChild(icon.svg);
  const close = document.createElement('div');
  close.style.cssText = 'position:absolute;right:6px;top:6px;width:30px;height:30px;border-radius:50%;background:rgba(18,18,22,.62);' +
    'display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .18s;';
  close.appendChild(svgIcon(CLOSE_D).svg);
  const dot = document.createElement('div'); // the controller cursor, drawn here because the page under it is covered
  dot.style.cssText = 'position:absolute;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;pointer-events:none;' +
    'background:radial-gradient(circle,rgba(255,255,255,.95) 0 4px,rgba(91,140,255,.35) 5px 11px,rgba(91,140,255,0) 12px);' +
    'box-shadow:0 0 0 2px rgba(255,255,255,.85),0 3px 10px rgba(0,0,0,.45);opacity:0;';
  root.append(shade, btn, close, dot);
  return { host, shade, btn, icon, close, dot };
}
function drawMini() {
  if (!mini) return;
  const { video, ui } = mini;
  const over = mini.mouse || mini.pad;
  const show = over || video.paused;
  ui.icon.path.setAttribute('d', video.paused ? PLAY_D : PAUSE_D);
  ui.btn.style.opacity = show ? '1' : '0';
  ui.shade.style.opacity = show ? '1' : '0';
  ui.close.style.opacity = over ? '1' : '0';
  if (mini.pad) { ui.dot.style.opacity = '1'; ui.dot.style.transform = `translate(${mini.pad.x}px,${mini.pad.y}px)`; } else ui.dot.style.opacity = '0';
}
function overClose(x, y) { return x > innerWidth - 46 && y < 46; }
function miniPress(x, y) {
  if (!mini) return;
  const v = mini.video;
  if (overClose(x, y)) { v.pause(); endMini(); ipcRenderer.send('mini:gone'); return; }
  if (v.paused) v.play().catch(() => {}); else v.pause();
  mini.ui.btn.style.transform = 'translate(-50%,-50%) scale(.9)';
  setTimeout(() => { if (mini) mini.ui.btn.style.transform = 'translate(-50%,-50%)'; }, 120);
}
let miniAsked = 0; // the newest mini player request this page has handled
// Lift a video into the browser's top layer, where the mini player's styles make it fill the small window.
function liftVideo(v) {
  v.setAttribute('data-couchdeck-mini', '');
  v.setAttribute('popover', 'manual');
  if (!v.matches(':popover-open')) v.showPopover();
}
function dropVideo(v, hadPopover) {
  try { if (v.matches(':popover-open')) v.hidePopover(); } catch { /* gone */ }
  v.removeAttribute('data-couchdeck-mini');
  if (hadPopover === null) v.removeAttribute('popover'); else v.setAttribute('popover', hadPopover);
}
// The buttons go back on top of the video (the newest thing shown in the top layer is drawn above the others).
function raiseMiniUi(ui) {
  try { if (ui.host.matches(':popover-open')) ui.host.hidePopover(); } catch { /* not shown */ }
  if (!ui.host.isConnected) (document.body || document.documentElement).appendChild(ui.host);
  ui.host.showPopover();
}
// Sites move their video around when the page gets small. YouTube's watch page puts its player in a full-width spot
// at the top when the window is narrow, and the mini player's window is narrow: moving the video takes it out of the
// top layer, so the mini player showed for half a second and then closed (0.4.16 to 0.4.22). Now the video is put
// back up, and a site that swaps in a new video element gets that one lifted instead. The mini player only closes
// when the page has had no video for a moment, or keeps taking it down (a site that doesn't want it).
const MINI_LOST_MS = 1500;
function keepMini() {
  if (!mini) return;
  const now = performance.now();
  let v = mini.video;
  if (v.isConnected && v.matches(':popover-open')) { mini.lostAt = 0; return; }
  if (!v.isConnected) {
    // A new video in its place (playing, or the one the site put up instead): that one goes in the mini player.
    const other = [...document.querySelectorAll('video')].find((x) => x !== v && x.isConnected && !x.ended && x.readyState >= 2 && (!x.paused || x.currentSrc === v.currentSrc));
    if (other) {
      for (const ev of ['play', 'pause', 'playing']) { v.removeEventListener(ev, mini.redraw); other.addEventListener(ev, mini.redraw); }
      try { v.removeAttribute('data-couchdeck-mini'); if (mini.hadPopover === null) v.removeAttribute('popover'); } catch { /* gone */ }
      mini.hadPopover = other.getAttribute('popover');
      mini.video = v = other;
    }
  }
  if (v.isConnected) {
    mini.lifts.push(now);
    while (mini.lifts.length && now - mini.lifts[0] > 10000) mini.lifts.shift();
    if (mini.lifts.length <= 30) {
      try { liftVideo(v); raiseMiniUi(mini.ui); mini.lostAt = 0; drawMini(); return; } catch { /* try again shortly */ }
    } else { endMini(); ipcRenderer.send('mini:gone'); return; } // the site keeps closing it
  }
  if (!mini.lostAt) mini.lostAt = now;
  if (now - mini.lostAt > MINI_LOST_MS) { endMini(); ipcRenderer.send('mini:gone'); }
}
ipcRenderer.on('mini:on', (_e, { id }) => {
  miniAsked = id;
  if (mini) endMini();
  const found = playingVideo();
  if (!found.v) return ipcRenderer.send('mini:ready', { id, ok: false, why: found.why });
  const v = found.v;
  const ui = buildMiniUi();
  const hadPopover = v.getAttribute('popover');
  try {
    liftVideo(v);
    (document.body || document.documentElement).appendChild(ui.host);
    ui.host.showPopover(); // after the video, so it sits above it
  } catch (e) {
    dropVideo(v, hadPopover);
    ui.host.remove();
    return ipcRenderer.send('mini:ready', { id, ok: false, why: 'could not lift the video: ' + e.message });
  }
  mini = { video: v, ui, hadPopover, scroll: { x: scrollX, y: scrollY }, mouse: false, pad: null, padAt: 0, lostAt: 0, lifts: [] };
  if (found.resume) { hiddenPause = { video: null, at: 0 }; v.play().catch(() => {}); }
  const redraw = () => drawMini();
  mini.redraw = redraw;
  for (const ev of ['play', 'pause', 'playing']) v.addEventListener(ev, redraw);
  ui.host.addEventListener('pointerenter', () => { if (mini) { mini.mouse = true; drawMini(); } });
  ui.host.addEventListener('pointermove', () => { if (mini && !mini.mouse) { mini.mouse = true; drawMini(); } });
  ui.host.addEventListener('pointerleave', () => { if (mini) { mini.mouse = false; drawMini(); } });
  ui.host.addEventListener('click', (e) => { e.stopPropagation(); miniPress(e.clientX, e.clientY); });
  for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu']) ui.host.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'dblclick' || ev === 'contextmenu') e.preventDefault(); });
  // The site took the video out of the top layer (it moved it, or closed its pop-up layer): put it back, at once
  // when the site closes it, within a fifth of a second when the site moves it (a move closes it silently).
  mini.onToggle = (e) => { if (e.newState === 'closed' && mini && e.target === mini.video) setTimeout(keepMini, 0); };
  document.addEventListener('toggle', mini.onToggle, true);
  mini.timer = setInterval(() => {
    if (!mini) return;
    keepMini();
    if (mini && mini.pad && performance.now() - mini.padAt > 3000) { mini.pad = null; drawMini(); } // controls fade when the cursor rests
  }, 200);
  drawMini();
  const ratio = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
  ipcRenderer.send('mini:ready', { id, ok: true, aspect: ratio });
});
function endMini() {
  if (!mini) return;
  const m = mini;
  mini = null;
  clearInterval(m.timer);
  document.removeEventListener('toggle', m.onToggle, true);
  for (const ev of ['play', 'pause', 'playing']) m.video.removeEventListener(ev, m.redraw);
  try { if (m.ui.host.matches(':popover-open')) m.ui.host.hidePopover(); } catch { /* gone */ }
  m.ui.host.remove();
  dropVideo(m.video, m.hadPopover);
  // The page is about to grow back to full size: put it back where you were reading.
  const back = () => { if (Math.abs(scrollY - m.scroll.y) > 2 || Math.abs(scrollX - m.scroll.x) > 2) scrollTo(m.scroll.x, m.scroll.y); };
  const until = performance.now() + 800;
  const onResize = () => { if (performance.now() < until) back(); else removeEventListener('resize', onResize); };
  addEventListener('resize', onResize);
  setTimeout(() => { back(); removeEventListener('resize', onResize); }, 820);
}
// An answer that came too late, or isn't wanted any more, is taken back with its request's id. Leave the tab, come
// back and leave again quickly, and that can arrive after the newer request has already lifted the video: the mini
// player then showed the whole page shrunk, with no video and no buttons. Only the newest request's undo counts.
ipcRenderer.on('mini:off', (_e, p) => { if (p && p.id && p.id !== miniAsked) return; endMini(); });
// The controller cursor of the page you're on, over this mini player (null: it left). In this page's pixels.
ipcRenderer.on('mini:cursor', (_e, p) => {
  if (!mini) return;
  const z = zoom();
  mini.pad = p ? { x: p.x / z, y: p.y / z } : null;
  mini.padAt = performance.now();
  drawMini();
});
ipcRenderer.on('mini:press', (_e, p) => {
  if (!mini || !p) return;
  const z = zoom();
  mini.pad = { x: p.x / z, y: p.y / z };
  mini.padAt = performance.now();
  miniPress(p.x / z, p.y / z);
  drawMini();
});

// The other side: on the page you're looking at, where the mini player sits (in this view's DIPs), so the
// controller cursor can point at it. The mini player covers that part of the page.
let miniRect = null;
let miniHover = null;
ipcRenderer.on('pad:mini-rect', (_e, r) => { miniRect = r && r.w > 0 && r.h > 0 ? r : null; if (!miniRect) miniHover = null; });
function overMini() {
  if (!miniRect || mode !== 'page' || ctlMode !== 'cursor') return null;
  const z = zoom();
  const x = cur.x * z - miniRect.x, y = cur.y * z - miniRect.y;
  return x >= 0 && y >= 0 && x < miniRect.w && y < miniRect.h ? { x: Math.round(x), y: Math.round(y) } : null;
}
function syncMiniHover(t) {
  if (!miniRect && !miniHover) return;
  const idle = t - cur.shownAt > 6000; // the cursor faded out: so do the mini player's controls
  const p = idle ? null : overMini();
  if (p && miniHover && p.x === miniHover.x && p.y === miniHover.y) return;
  if (!p && !miniHover) return;
  miniHover = p;
  ipcRenderer.send('page:mini-cursor', p);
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
  if (name === 'rs') { pressR3(); return; }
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
addEventListener('blur', () => { padActive = false; });
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') padActive = false; });
