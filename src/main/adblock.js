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
    return { engine: ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(p))), fresh: Date.now() - st.mtimeMs < MAX_AGE };
  } catch { return null; } // no cache yet, or it's from an older engine version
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
  const cached = testFilters ? null : load(userData);
  if (cached) swap(cached.engine);
  if (!cached || !cached.fresh) {
    try { swap(await build(userData, testFilters)); } catch (e) { console.error('Ad blocker lists could not be downloaded:', e.message); }
  }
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
