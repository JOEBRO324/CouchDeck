// Ad and pop-up blocking for the built-in browser.
// Uses Ghostery's open-source blocking engine with uBlock Origin's own filter lists (plus EasyList, EasyPrivacy and
// Peter Lowe's list). uBlock Origin the extension can't run properly inside Electron, which only supports a few
// Chrome extension APIs, so this is the closest working equivalent. Lists refresh every few days and are cached on
// disk, so the browser is protected immediately at startup and also works offline.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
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

// The saved list: the engine's own data, then a check mark of ours at the end (SEAL and a CRC-32 of everything before
// it), which the engine never reads. The engine can add and check the same CRC itself, but in JavaScript, and going
// through 7 MB that way was most of the time the first web page waited for the list. A list saved before this has no
// mark; the engine checks those itself, as before.
const SEAL = Buffer.from('CDCRC32:');
function seal(data) {
  const mark = Buffer.alloc(SEAL.length + 4);
  SEAL.copy(mark);
  mark.writeUInt32BE(zlib.crc32(data), SEAL.length);
  return Buffer.concat([data, mark]);
}
// The list's bytes without our mark. Throws when the file was damaged (it is then downloaded again).
function unseal(file) {
  const end = file.length - SEAL.length - 4;
  if (end < 0 || !file.subarray(end, end + SEAL.length).equals(SEAL)) return file;
  const data = file.subarray(0, end);
  if (zlib.crc32(data) !== file.readUInt32BE(end + SEAL.length)) throw new Error('the saved list is damaged');
  return data;
}

async function build(userData, testFilters) {
  // Test hook (running from source only): a local filter file instead of downloading the real lists.
  const { ElectronBlocker, adsAndTrackingLists } = ghostery();
  if (testFilters) {
    const engine = ElectronBlocker.parse(fs.readFileSync(testFilters, 'utf8'));
    const res = `${testFilters}.resources.json`; // the list scripts' code too, when the test has it
    if (fs.existsSync(res)) engine.updateResources(fs.readFileSync(res, 'utf8'), 'test');
    return engine;
  }
  const fetchImpl = (url) => net.fetch(url);
  const engine = await ElectronBlocker.fromLists(fetchImpl, adsAndTrackingLists, { integrityCheck: false }); // (see SEAL)
  try { fs.writeFileSync(cachePath(userData), seal(engine.serialize())); writeTag(userData); } catch (e) { console.error('adblock cache', e); }
  return engine;
}

function load(userData) {
  try {
    const p = cachePath(userData);
    const st = fs.statSync(p);
    const age = Math.max(0, Date.now() - st.mtimeMs);
    const file = fs.readFileSync(p);
    const data = unseal(file);
    // The engine keeps working from these bytes, so they are handed over as they are, not copied.
    const engine = ghostery().ElectronBlocker.deserialize(new Uint8Array(data.buffer, data.byteOffset, data.length));
    // Neither our mark nor the engine's own check: a list whose saving was cut off. It is downloaded again.
    if (data === file && engine.config && !engine.config.integrityCheck) throw new Error('the saved list is cut off');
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
  if (wanted && !on) { blocker.enableBlockingInSession(session); pageHeadersOnly(blocker, session); }
  if (!wanted && on) blocker.disableBlockingInSession(session);
}

// The library looks at the answer to every single request, but only ever changes a page's own (its $csp rules, see
// onHeadersReceived there). Asked for pages alone, the pictures, scripts and video pieces skip that stop.
function pageHeadersOnly(engine, ses) {
  if (!ses.webRequest || typeof engine.onHeadersReceived !== 'function') return;
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'], types: ['mainFrame'] }, (details, callback) => engine.onHeadersReceived(details, callback));
}

function swap(next) {
  if (blocker && session && blocker.isBlockingEnabled(session)) blocker.disableBlockingInSession(session);
  blocker = next;
  if (blocker) { noYoutubeScripts(blocker); watchOnlyWhereUseful(blocker); }
  apply();
}

// ---------- YouTube: Couch Deck's own ad fix, never the list's scripts ----------
// The lists answer YouTube's ads with small scripts (uBlock Origin's), and the copy of the lists this library
// downloads trails uBlock Origin's own: it still carries YouTube fixes that uBlock Origin has since withdrawn or
// rewritten (YouTube settings switched off, the page's video requests edited, YouTube's own scripts rewritten,
// timers sped up). Run on today's YouTube those stopped it loading at all (0.4.20 to 0.4.22), and run early or late
// made no difference. So on YouTube none of the list's scripts run. The tab's preload runs a small fix of Couch
// Deck's own instead, which only takes the ad lists out of what YouTube sends back and fast-forwards an ad that
// still starts (see tab-preload.js). The list's address blocking and its styles still work on YouTube as anywhere.
const YT_SITES = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/i;
let ytAll = false; // test hook (running from source only): every page counts as YouTube
function youtubeSite(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && (ytAll || YT_SITES.test(u.hostname));
  } catch { return false; }
}
// The library runs a frame's scripts in the tab's main page, so a YouTube page or a YouTube video inside another
// page both count.
function noYoutubeScripts(engine) {
  const late = engine.onInjectCosmeticFilters;
  if (typeof late !== 'function' || late.couchdeck) return;
  const wrapped = (event, url, msg) => {
    const sender = event && event.sender;
    let page = '';
    try { page = sender && typeof sender.getURL === 'function' ? sender.getURL() : ''; } catch { /* page gone */ }
    if (sender && (youtubeSite(url) || youtubeSite(page))) {
      event = { frameId: event.frameId, processId: event.processId, senderFrame: event.senderFrame, sender: {
        insertCSS: (css, o) => sender.insertCSS(css, o),
        executeJavaScript: () => Promise.resolve(),
        getURL: () => page,
      } };
    }
    return late(event, url, msg);
  };
  wrapped.couchdeck = true;
  engine.onInjectCosmeticFilters = wrapped;
}

// ---------- pages the list never hides anything on by name ----------
// The library watches every change in a page (each new element's class, id and link, sent to this process) to add
// hiding rules for the names it meets. The lists switch those rules off for whole sites ("@@||youtube.com^$generichide":
// YouTube, Reddit, Twitch, X, Discord, Wikipedia, Amazon...): there every one of those questions gets an empty answer,
// so on such a site the page isn't watched. The site's own rules and the address blocking are not part of this.
function watchOnlyWhereUseful(engine) {
  const ask = engine.onIsMutationObserverEnabled;
  if (typeof ask !== 'function' || !engine.hideExceptions) return;
  engine.onIsMutationObserverEnabled = async (event) => {
    try {
      if (event && event.senderFrame && genericHidesOff(engine, event.senderFrame.url)) return false;
    } catch { /* not sure: watch, as before */ }
    return ask(event);
  };
}
// Is "generichide" on for every address of this site? A page can change its address without loading again, so a rule
// for only some of a site's addresses doesn't count, and neither does a list holding rules that switch it back off.
const switchedBack = new WeakMap(); // engine -> the list has such rules
function genericHidesOff(engine, url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) return false;
  const { Request } = ghostery();
  const found = engine.hideExceptions.matchAll(Request.fromRawDetails({ url: `${u.origin}/`, sourceUrl: '' }), (f) => engine.isFilterExcluded(f));
  if (!found.some((f) => f.isException() && f.isGenericHide() && f.isHostnameAnchor() && f.getFilter() === '' && !f.domains)) return false;
  if (!switchedBack.has(engine)) switchedBack.set(engine, engine.hideExceptions.getFilters().some((f) => f.isGenericHide() && !f.isException()));
  return !switchedBack.get(engine);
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
  ytAll = !!youtubeTest;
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

module.exports = { start, ensure, setEnabled, isEnabled, isBlockedPopup, youtubeSite, forTests: { seal, unseal, watchOnlyWhereUseful } };
