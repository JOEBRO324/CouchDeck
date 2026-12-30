// Install and uninstall Steam games from inside CouchDeck, without Big Picture.
// Steam does the real work: steam://install/<id> and steam://uninstall/<id> open Steam's own small Install or
// Uninstall box, and Steam downloads (or removes) the game in the background, in its own queue. While that box is
// up, the Windows helper puts it in front and lets the controller drive it (left stick moves the pointer, A clicks,
// B cancels, Menu presses the box's main button). CouchDeck then follows the game's appmanifest_<id>.acf file:
// it appears when the install starts, says "fully installed" when it's done, and goes away after an uninstall.
// There's no supported way to install without that box, and Steam has no public progress feed; the percentage
// is the best its files say.
const fs = require('fs');
const path = require('path');
const library = require('./library');

let deps = null; // set by init(): what this module needs from main.js
const tracked = new Map(); // appid -> { kind: 'install' | 'uninstall', name, since, last }
let pollTimer = null;
let box = null; // the Steam box currently being shown, if any

function init(d) { deps = d; }

// Every steamapps folder on this PC (all libraries of all Steam installs). Steam's install folder comes from the
// registry, which takes a moment to ask, so the list is kept for a minute.
let dirsCache = { at: 0, dirs: [] };
function steamappsDirs() {
  if (Date.now() - dirsCache.at < 60000 && dirsCache.dirs.length) return dirsCache.dirs;
  const dirs = [];
  for (const root of library.steamRoots({ recent: true })) {
    const libs = new Set([root]);
    try {
      const data = library.parseVdf(fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8')).libraryfolders || {};
      for (const k of Object.keys(data)) if (data[k] && data[k].path) libs.add(data[k].path);
    } catch { /* no extra libraries */ }
    for (const l of libs) dirs.push(path.join(l, 'steamapps'));
  }
  dirsCache = { at: Date.now(), dirs: [...new Set(dirs)] };
  return dirsCache.dirs;
}

// Where Steam stands with one game: { present: false } when Steam has no manifest for it (not installed, or
// removed), else { present: true, name, state } with state null once it's fully installed.
function status(appid) {
  for (const dir of steamappsDirs()) {
    let txt = null;
    try { txt = fs.readFileSync(path.join(dir, `appmanifest_${appid}.acf`), 'utf8'); } catch { continue; }
    const st = library.parseVdf(txt).AppState;
    if (!st) continue; // half-written file: look again on the next check
    return { present: true, name: st.name || '', state: library.steamInstallState(st) };
  }
  return { present: false };
}

const appidOf = (id) => { const m = /^(?:steam|stream):(\d{1,10})$/.exec(String(id || '')); return m ? m[1] : null; };

// ---- following installs and uninstalls ----
function track(appid, kind, name) {
  const was = tracked.get(appid);
  tracked.set(appid, { kind, name: name || (was && was.name) || '', since: was && was.kind === kind ? was.since : Date.now(), last: was ? was.last : '', seen: !!(was && was.seen) });
  schedule();
}
// After each library scan: also follow games Steam is installing or removing that CouchDeck didn't start
// (from Steam itself, a phone, or before CouchDeck was restarted).
function noteScan(games) {
  for (const g of games) {
    const appid = g.source === 'Steam' ? appidOf(g.id) : null;
    if (!appid || !g.install || tracked.has(appid)) continue;
    track(appid, g.install.kind === 'uninstalling' ? 'uninstall' : 'install', g.name);
  }
}
function schedule() {
  if (pollTimer || !tracked.size) return;
  pollTimer = setTimeout(() => { pollTimer = null; poll(); schedule(); }, deps.pollEvery());
}
function poll() {
  for (const [appid, t] of [...tracked]) {
    let s;
    try { s = status(appid); } catch { continue; }
    if (t.kind === 'install') {
      if (s.present && !s.state) { tracked.delete(appid); deps.onChange({ appid, kind: 'installed', name: s.name || t.name }); continue; }
      // Never started (box closed without installing) or Steam dropped it: stop looking after 10 minutes.
      if (!s.present) {
        // Removed in Steam after it had started (download cancelled there): the card goes back to how it was.
        if (t.seen) { tracked.delete(appid); deps.onChange({ appid, kind: 'uninstalled', name: t.name }); continue; }
        if (Date.now() - t.since > 10 * 60000) tracked.delete(appid);
        continue;
      }
      t.seen = true;
      if (s.state.kind === 'uninstalling') { t.kind = 'uninstall'; t.since = Date.now(); }
      const key = `${s.state.kind}:${s.state.pct}`;
      if (key !== t.last) { t.last = key; deps.onChange({ appid, kind: s.state.kind, pct: s.state.pct, name: s.name || t.name }); }
    } else {
      if (!s.present) { tracked.delete(appid); deps.onChange({ appid, kind: 'uninstalled', name: t.name }); continue; }
      // Still there and not being removed after 2 minutes: the Uninstall box was cancelled, or Steam kept the game.
      if (s.state && s.state.kind === 'uninstalling') { t.since = Date.now(); continue; }
      if (Date.now() - t.since > 2 * 60000) tracked.delete(appid);
    }
  }
}
function progress(id) {
  const appid = appidOf(id);
  const t = appid && tracked.get(appid);
  return t ? { kind: t.kind, last: t.last } : null;
}

// ---- Steam's Install / Uninstall box ----
// result: 'started' (Steam began installing / removing), 'cancelled' (box closed without it), 'nobox' (Steam never
// showed a box: not signed in, offline, or the game can't be installed here), 'nosteam' (Steam didn't finish
// starting), 'busy' (another box is up).
//
// When Steam is closed, steam://install starts it first, and on a slow PC (the EliteDesk) starting and signing in
// can take longer than the whole wait for the box. So the wait for the box only starts counting once Steam is
// running and signed in; until then Steam gets up to STEAM_START_MAX to get there.
const BOX_WAIT = 45000;          // Steam is up: how long its box may take to show (with the helper)
const BOX_WAIT_NO_HELPER = 120000;
const STEAM_START_MAX = 150000;  // Steam was closed: how long it may take to start and sign in
const RESEND_AFTER = 12000;      // Steam came up but no box yet: ask once more (a request sent while Steam was still
                                 // starting can get lost)
const BOX_MAX = 5 * 60000;
function ask(kind, id, name) {
  const appid = appidOf(id);
  if (!appid) return Promise.resolve('nobox');
  if (box) return Promise.resolve('busy');
  return new Promise((resolve) => {
    // upAt: when Steam was known to be running and signed in (the box wait counts from there). null while unknown.
    const b = { kind, appid, name, started: Date.now(), sawWindow: false, timers: [], gone: null, done: null, upAt: null, steamWasDown: false, resent: false, steamCheck: null };
    box = b;
    const finish = (result) => {
      if (b.done) return;
      b.done = result;
      b.timers.forEach(clearInterval);
      clearInterval(b.gone);
      clearTimeout(b.steamCheck);
      if (box === b) box = null;
      deps.helper({ cmd: 'steambox', value: false });
      deps.log(`Steam ${kind} box for ${name || appid}: ${result}`);
      if (result === 'started') track(appid, kind, name);
      deps.comeBack();
      resolve(result);
    };
    b.finish = finish;
    const begun = () => {
      const s = status(appid);
      return kind === 'install' ? s.present : (!s.present || (s.state && s.state.kind === 'uninstalling'));
    };
    if (kind === 'uninstall' && !status(appid).present) { box = null; resolve('cancelled'); return; }
    const url = `steam://${kind}/${appid}`;
    const helperOn = deps.helper({ cmd: 'steambox', value: true, kind, name: name || '' });
    deps.openUrl(url);
    // Without the helper the box can't be brought forward, so step aside and let Windows show it.
    if (!helperOn) deps.stepAside();
    // Is Steam up? Asked now, then every 1.5 seconds until it is (or a Steam window shows, which means it is).
    const checkSteam = () => {
      b.steamCheck = null;
      if (b.done || b.upAt != null) return;
      Promise.resolve().then(() => (deps.steamState ? deps.steamState() : null)).catch(() => null).then((st) => {
        if (b.done || b.upAt != null) return;
        if (!st || st.signedIn) {
          // Up (or can't tell): if it was already up when the box was asked for, the wait counts from then.
          b.upAt = b.steamWasDown ? Date.now() : b.started;
          if (b.steamWasDown) deps.log(`Steam is up after ${Math.round((Date.now() - b.started) / 1000)} s; waiting for its ${kind} box`);
          return;
        }
        if (!b.steamWasDown) {
          b.steamWasDown = true;
          deps.log(`Steam is ${st.running ? 'running but not signed in yet' : 'not running'}; waiting for it to start before timing the ${kind} box`);
          if (deps.notify) deps.notify(`Steam is starting. Its ${kind} box comes up once Steam is ready, which can take a minute`);
        }
        b.steamCheck = setTimeout(checkSteam, 1500);
      });
    };
    checkSteam();
    b.timers.push(setInterval(() => {
      // While the helper can see Steam's box, wait for it to close: Steam may write the game's file while the box
      // is still up (and then CouchDeck would jump in front of it). Without the helper, the file is all there is.
      if (!(helperOn && b.sawWindow) && begun()) return finish('started');
      const now = Date.now();
      const age = now - b.started;
      if (!b.sawWindow) {
        if (b.upAt == null) {
          if (age > STEAM_START_MAX) return finish('nosteam');
        } else {
          const waited = now - b.upAt;
          // Steam was closed and has just come up: the request may have been dropped while it started. Ask again, once.
          if (b.steamWasDown && !b.resent && waited > RESEND_AFTER) { b.resent = true; deps.log(`no ${kind} box yet; asking Steam once more`); deps.openUrl(url); }
          if (waited > (helperOn ? BOX_WAIT : BOX_WAIT_NO_HELPER)) return finish(helperOn ? 'nobox' : 'cancelled');
        }
      }
      if (age > BOX_MAX) finish(begun() ? 'started' : 'cancelled');
    }, 700));
  });
}
// Messages from the helper about the box.
function helperEvent(msg) {
  const b = box;
  if (!b) return;
  if (msg.type === 'boxwin') {
    // A (new) Steam window: the box, or the next one (Steam asks to sign in first, then shows Install). A Steam
    // window means Steam is up, too.
    if (!b.sawWindow || msg.title) deps.log(`Steam window for the ${b.kind} box: ${msg.title ? `"${msg.title}"` : '(no title)'}${msg.match ? ` (${msg.match})` : ''}`);
    b.sawWindow = true;
    if (b.upAt == null) b.upAt = Date.now();
    clearInterval(b.gone); b.gone = null;
  } else if (msg.type === 'boxgone') {
    // Steam's windows closed. Steam writes the manifest a moment after Install is pressed, so look a few times
    // first. If another Steam window comes up meanwhile (boxwin), keep waiting for that one.
    clearInterval(b.gone);
    let n = 0;
    b.gone = setInterval(() => {
      const s = status(b.appid);
      const begun = b.kind === 'install' ? s.present : (!s.present || (s.state && s.state.kind === 'uninstalling'));
      if (begun) return b.finish('started');
      if (++n >= (msg.why === 'timeout' ? 2 : 6)) b.finish('cancelled');
    }, 500);
  }
}
const boxOpen = () => !!box;
// CouchDeck is quitting or uninstalling: stop following and let go of the controller.
function stop() { if (box && box.finish) box.finish('cancelled'); tracked.clear(); clearTimeout(pollTimer); pollTimer = null; }

module.exports = { BOX_WAIT, STEAM_START_MAX, RESEND_AFTER, init, ask, helperEvent, noteScan, status, progress, boxOpen, stop, appidOf, _poll: poll, _tracked: tracked };
