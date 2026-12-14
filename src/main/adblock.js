// Ad and pop-up blocking for the built-in browser.
// Uses Ghostery's open-source blocking engine with uBlock Origin's own filter lists (plus EasyList, EasyPrivacy and
// Peter Lowe's list). uBlock Origin the extension can't run properly inside Electron, which only supports a few
// Chrome extension APIs, so this is the closest working equivalent. Lists refresh every few days and are cached on
// disk, so the browser is protected immediately at startup and also works offline.
const fs = require('fs');
const path = require('path');
const { net } = require('electron');
const { ElectronBlocker, Request, adsAndTrackingLists } = require('@ghostery/adblocker-electron');

const MAX_AGE = 3 * 24 * 3600 * 1000; // refresh lists every 3 days
let blocker = null;
let session = null;
let wanted = false;

function cachePath(userData) { return path.join(userData, 'adblock-engine.bin'); }

async function build(userData, testFilters) {
  // Test hook (running from source only): a local filter file instead of downloading the real lists.
  if (testFilters) return ElectronBlocker.parse(fs.readFileSync(testFilters, 'utf8'));
  const fetchImpl = (url) => net.fetch(url);
  const engine = await ElectronBlocker.fromLists(fetchImpl, adsAndTrackingLists);
  try { fs.writeFileSync(cachePath(userData), engine.serialize()); } catch (e) { console.error('adblock cache', e); }
  return engine;
}

function load(userData) {
  try {
    const p = cachePath(userData);
    const st = fs.statSync(p);
    const age = Math.max(0, Date.now() - st.mtimeMs);
    return { engine: ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(p))), fresh: age < MAX_AGE, age };
  } catch { return null; } // no cache yet, or it's from an older engine version
}

// Lists are fetched again when they get old, even if Couch Deck stays open for days, and a failed download (no
// internet yet at Windows startup, say) is tried again instead of leaving the browser unprotected all session.
const RETRY_UNPROTECTED = 2 * 60 * 1000; // no lists at all: try again soon
const RETRY_STALE = 60 * 60 * 1000; // old lists still working: no hurry
let timer = null;
function scheduleRefresh(userData, ms) {
  clearTimeout(timer);
  timer = setTimeout(() => refresh(userData), ms);
  if (timer.unref) timer.unref();
}
async function refresh(userData) {
  try {
    swap(await build(userData));
    scheduleRefresh(userData, MAX_AGE);
  } catch (e) {
    console.error('Ad blocker lists could not be downloaded:', e.message);
    scheduleRefresh(userData, blocker ? RETRY_STALE : RETRY_UNPROTECTED);
  }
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
  apply();
}

async function start(ses, userData, { enabled, testFilters }) {
  session = ses;
  wanted = !!enabled;
  if (testFilters) {
    try { swap(await build(userData, testFilters)); } catch (e) { console.error('Ad blocker test filters:', e.message); }
    return;
  }
  const cached = load(userData);
  if (cached) swap(cached.engine);
  if (cached && cached.fresh) scheduleRefresh(userData, MAX_AGE - cached.age);
  else await refresh(userData);
}

function setEnabled(on) { wanted = !!on; apply(); }

// Pop-ups: a website opening a known ad or tracking address in a new tab gets nothing.
function isBlockedPopup(url, sourceUrl) {
  if (!wanted || !blocker) return false;
  for (const type of ['main_frame', 'sub_frame', 'script']) {
    const { match } = blocker.match(Request.fromRawDetails({ url, sourceUrl, type }));
    if (match) return true;
  }
  return false;
}

module.exports = { start, setEnabled, isBlockedPopup };
