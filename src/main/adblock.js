// Ad and pop-up blocking for the built-in browser.
// Uses Ghostery's open-source blocking engine with uBlock Origin's own filter lists (plus EasyList, EasyPrivacy and
// Peter Lowe's list). uBlock Origin the extension can't run properly inside Electron, which only supports a few
// Chrome extension APIs, so this is the closest working equivalent. Lists refresh every few days and are cached on
// disk, so the browser is protected immediately at startup and also works offline.
const fs = require('fs');
const path = require('path');
const { net } = require('electron');
// The blocking engine's code is only loaded when it's needed (about 20 ms and 5 MB less at every start), and a
// fresh list saved on disk is only read when the first web page opens (see ensure()): about 16 MB less in memory
// for as long as nobody uses the browser, Discord or a web tile.
let lib = null;
const ghostery = () => lib || (lib = require('@ghostery/adblocker-electron'));

const MAX_AGE = 3 * 24 * 3600 * 1000; // refresh lists every 3 days
let blocker = null;
let session = null;
let wanted = false;
let dataDir = null;

function cachePath(userData) { return path.join(userData, 'adblock-engine.bin'); }
// Which version of the blocking engine wrote the saved list. A list saved by another version can't be read (it
// happens after an update), so it is loaded and replaced at start, as before, instead of waiting for the first page.
const ENGINE = (() => {
  try { // the engine as the blocker package finds it (no version known: the list is simply loaded at start)
    const from = path.dirname(require.resolve('@ghostery/adblocker-electron/package.json'));
    return require(require.resolve('@ghostery/adblocker/package.json', { paths: [from] })).version;
  } catch { return ''; }
})();
function tagPath(userData) { return path.join(userData, 'adblock-engine.ver'); }
function writeTag(userData) {
  try { if (fs.readFileSync(tagPath(userData), 'utf8') === ENGINE) return; } catch { /* not written yet */ }
  try { fs.writeFileSync(tagPath(userData), ENGINE); } catch { /* the list is loaded at start next time */ }
}

async function build(userData, testFilters) {
  // Test hook (running from source only): a local filter file instead of downloading the real lists.
  const { ElectronBlocker, adsAndTrackingLists } = ghostery();
  if (testFilters) return ElectronBlocker.parse(fs.readFileSync(testFilters, 'utf8'));
  const fetchImpl = (url) => net.fetch(url);
  const engine = await ElectronBlocker.fromLists(fetchImpl, adsAndTrackingLists);
  try { fs.writeFileSync(cachePath(userData), engine.serialize()); writeTag(userData); } catch (e) { console.error('adblock cache', e); }
  return engine;
}

function load(userData) {
  try {
    const p = cachePath(userData);
    const st = fs.statSync(p);
    const age = Math.max(0, Date.now() - st.mtimeMs);
    const engine = ghostery().ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(p)));
    writeTag(userData); // this engine reads it
    return { engine, fresh: age < MAX_AGE, age };
  } catch { return null; } // no cache yet, or it's from an older engine version
}

// Lists are fetched again when they get old, even if Couch Deck stays open for days, and a failed download (no
// internet yet at Windows startup, say) is tried again instead of leaving the browser unprotected all session.
const RETRY_UNPROTECTED = 2 * 60 * 1000; // no lists at all: try again soon
const RETRY_STALE = 60 * 60 * 1000; // old lists still working: no hurry
let timer = null;
let busy = false; // a download is under way
function scheduleRefresh(userData, ms) {
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; refresh(userData); }, ms);
  if (timer.unref) timer.unref();
}
async function refresh(userData) {
  if (busy) return;
  busy = true;
  try {
    swap(await build(userData));
    scheduleRefresh(userData, MAX_AGE);
  } catch (e) {
    console.error('Ad blocker lists could not be downloaded:', e.message);
    if (!wanted && !blocker) { timer = null; return; } // turned off: no need to keep trying; turning it on tries again
    scheduleRefresh(userData, blocker ? RETRY_STALE : RETRY_UNPROTECTED);
  } finally { busy = false; }
}

function apply() {
  if (!blocker || !session) return;
  const on = blocker.isBlockingEnabled(session);
  if (wanted && !on) blocker.enableBlockingInSession(session);
  if (!wanted && on) blocker.disableBlockingInSession(session);
}

function swap(next) {
  if (blocker && session && blocker.isBlockingEnabled(session)) blocker.disableBlockingInSession(session);
  blocker = next;
  if (blocker) lateOnlyStyles(blocker);
  apply();
}

// ---------- YouTube: the list's ad-removing fixes, run before the page's first script ----------
// The lists (uBlock Origin's) answer YouTube's ads with small scripts. Those only work if they run before YouTube's
// own, but the blocking library runs them after a round trip to this process, when the page has already started,
// so ads got through. For YouTube pages the tab's preload asks for them at once (earlyScripts) and runs them before
// anything else on the page.
// Only the ones that take ads out of what YouTube sends back run early (EARLY_KINDS). The others change what the
// page itself asks YouTube for, or rewrite YouTube's own scripts; the copy of the lists the library downloads has
// versions of those that uBlock Origin has since withdrawn, and run early they stopped YouTube loading at all
// (0.4.20). They stay with the library, which runs them late, as before 0.4.20.
const EARLY_KINDS = new Set(['jsonPrune', 'jsonPruneFetchResponse', 'jsonPruneXhrResponse', 'setConstant',
  'trustedReplaceFetchResponse', 'trustedReplaceXhrResponse']);
// The name of the list script a piece of code runs (its last "(function name(" call), and its first argument.
function scriptKind(code) {
  const calls = [...String(code).matchAll(/\(function ([A-Za-z$_][\w$]*)\(/g)];
  const name = calls.length ? calls[calls.length - 1][1] : '';
  const arg = (String(code).match(/\}\)\(\.\.\.\[`([^`]*)`/g) || []).pop() || '';
  let first = '';
  try { first = decodeURIComponent(arg.replace(/^\}\)\(\.\.\.\[`/, '').replace(/`$/, '')); } catch { first = arg; }
  return { name, first };
}
function earlyKind(code) {
  const { name, first } = scriptKind(code);
  if (!EARLY_KINDS.has(name)) return false;
  // Ad fields only: a setting of YouTube's own (ytcfg experiment flags) is one of the withdrawn fixes.
  if (name === 'setConstant' && !/ad(Placements|Slots)|playerAds/i.test(first)) return false;
  return true;
}
const EARLY_SITES = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/i;
let earlyAll = false; // test hook (running from source only): every page counts as YouTube
function earlySite(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && (earlyAll || EARLY_SITES.test(u.hostname));
  } catch { return false; }
}
// The scripts for a page (a list), or null (blocker off, no list yet, or not YouTube).
function earlyScripts(url) {
  if (!earlySite(url)) return null;
  ensure();
  if (!wanted || !blocker) return null;
  const hostname = new URL(url).hostname;
  const domain = hostname.split('.').slice(-2).join('.');
  try {
    const { active, scripts } = blocker.getCosmeticsFilters({
      url, hostname, domain,
      getBaseRules: false, getInjectionRules: true, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false,
    });
    if (active === false || !scripts || !scripts.length) return null;
    const early = scripts.filter(earlyKind);
    return early.length ? early : null; // each one runs on its own, as the library runs them (they reuse names)
  } catch (e) { console.error('Ad blocker YouTube scripts:', e.message); return null; }
}
// ...and the library's own late copy of the same scripts is skipped on those pages (styles still go in).
// ...and the library's late copy of those same scripts is skipped on those pages (its other scripts and its
// styles still go in, as before).
function lateOnlyStyles(engine) {
  const late = engine.onInjectCosmeticFilters;
  if (typeof late !== 'function' || late.couchdeck) return;
  const wrapped = (event, url, msg) => {
    const frame = event && event.senderFrame;
    if (msg === undefined && frame && !frame.parent && earlySite(url)) {
      const ran = new Set(earlyScripts(url) || []);
      if (ran.size) {
        const sender = event.sender;
        event = { frameId: event.frameId, processId: event.processId, senderFrame: frame, sender: {
          insertCSS: (css, o) => sender.insertCSS(css, o),
          executeJavaScript: (code, g) => (ran.has(code) ? Promise.resolve() : sender.executeJavaScript(code, g)),
        } };
      }
    }
    return late(event, url, msg);
  };
  wrapped.couchdeck = true;
  engine.onInjectCosmeticFilters = wrapped;
}

// A fresh list on disk waits there until a web page needs it.
let waiting = false;
function cacheFresh(userData) {
  try {
    if (!ENGINE || fs.readFileSync(tagPath(userData), 'utf8') !== ENGINE) return false;
    return Date.now() - fs.statSync(cachePath(userData)).mtimeMs < MAX_AGE;
  } catch { return false; }
}
async function start(ses, userData, { enabled, testFilters, youtubeTest }) {
  session = ses;
  wanted = !!enabled;
  earlyAll = !!youtubeTest;
  if (testFilters) {
    try { swap(await build(userData, testFilters)); } catch (e) { console.error('Ad blocker test filters:', e.message); }
    return;
  }
  dataDir = userData;
  if (cacheFresh(userData)) { waiting = true; return; }
  // No list yet, or an old one: load and refresh it now, as before, so it's ready when the browser opens.
  const cached = load(userData);
  if (cached) swap(cached.engine);
  if (cached && cached.fresh) scheduleRefresh(userData, MAX_AGE - cached.age);
  else await refresh(userData);
}

// Called just before a web page is made (a new tab, a tab waking up, Discord): the saved list goes into effect now,
// before the page's first request.
function ensure() {
  if (!waiting) return;
  waiting = false;
  const cached = load(dataDir);
  if (cached) swap(cached.engine);
  scheduleRefresh(dataDir, cached && cached.fresh ? MAX_AGE - cached.age : 0);
}

function isEnabled() { return wanted; }
function setEnabled(on) {
  wanted = !!on;
  if (waiting) return; // the saved list goes into effect, on or off, when the first page opens
  apply();
  if (wanted && !blocker && dataDir && !timer && !busy) scheduleRefresh(dataDir, 1000); // lists never downloaded: try now
}

// Pop-ups: a website opening a known ad or tracking address in a new tab gets nothing.
function isBlockedPopup(url, sourceUrl) {
  ensure();
  if (!wanted || !blocker) return false;
  const { Request } = ghostery();
  for (const type of ['main_frame', 'sub_frame', 'script']) {
    const { match } = blocker.match(Request.fromRawDetails({ url, sourceUrl, type }));
    if (match) return true;
  }
  return false;
}

module.exports = { start, ensure, setEnabled, isEnabled, isBlockedPopup, earlyScripts, earlySite, earlyKind };
