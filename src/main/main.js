// CouchDeck main process: owns the fullscreen window, the embedded browser tabs, the game library and settings.
const { app, BrowserWindow, WebContentsView, ipcMain, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const library = require('./library');
const winhelper = require('./winhelper');
const gameproc = require('./gameproc');
const bluetooth = require('./bluetooth');
const discord = require('./discord');
const discordApp = require('./discordapp');
const padmap = require('./padmap');
const collections = require('./collections');
const shots = require('./shots');
const steamfriends = require('./steamfriends');
const steamstream = require('./steamstream');
const wol = require('./wol');
const uninstaller = require('./uninstall');
const shortcut = require('./shortcut');
const updater = require('./updater');
const adblock = require('./adblock');
const artwork = require('./artwork');
const thumbs = require('./thumbs');
const bugreport = require('./bugreport');
const steaminstall = require('./steaminstall');
const miniplayer = require('./miniplayer');
const gamebar = require('./gamebar');
const styles = require('../renderer/stylelist'); // Settings > Style ids
const idleLooks = require('../renderer/idle'); // ambient screen looks
// Main-process console output also goes into the bug report log (a short list in memory, see bugreport.js).
bugreport.hookConsole();

const args = process.argv.slice(1);
const WINDOWED = args.includes('--windowed');
// Test hooks (screenshots, simulated controller) only work when running from source, never in the packaged app.
const DEV = !app.isPackaged;
const SCREENSHOT = DEV ? (args.find((a) => a.startsWith('--screenshot=')) || '').split('=')[1] : '';
const FAKEPAD = DEV && !!process.env.COUCHDECK_FAKEPAD;

// Keep Chromium lean on low-end hardware without giving up GPU compositing.
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
// Lighter on a small PC: no spellcheck dictionaries, no background network for features CouchDeck doesn't use.
app.commandLine.appendSwitch('disable-background-networking');
// Extreme performance mode (very small PCs, like compute sticks) also turns off browser features that can only
// change at start: smooth scrolling, and keeping the previous page in memory so Back is instant.
const EXTREME_AT_START = (() => {
  try { return !!JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8').replace(/^\uFEFF/, '')).extremePerformance; } catch { return false; }
})();
// Extreme also skips the spare page process Chromium keeps warm for the next web page: one less process in memory,
// at the cost of a slightly slower first load of a new site.
app.commandLine.appendSwitch('disable-features', ['HardwareMediaKeyHandling', 'MediaSessionService', ...(EXTREME_AT_START ? ['BackForwardCache', 'SpareRendererForSitePerProcess'] : [])].join(','));
if (EXTREME_AT_START) app.commandLine.appendSwitch('disable-smooth-scrolling');

// Only one copy of the launcher at a time; a second start just brings the first forward.
// A start by Windows for a Game Bar link (a controller turning on, see gamebar.js) does nothing and closes at once.
const LINK_START = gamebar.isLinkStart();
const gotLock = !LINK_START && app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win = null;
let games = [];
const USER_DATA = () => app.getPath('userData');

// ---------- settings ----------
const DEFAULT_SETTINGS = {
  searchEngine: 'google',
  performanceMode: false,
  extremePerformance: false, // for very weak PCs (compute sticks): see Settings > Performance mode > Extreme
  theme: 'midnight',
  discordPresence: true,
  quickMenuMode: 'overlay', // 'overlay' = small window over the game, 'launcher' = bring CouchDeck forward (0.2.3 style)
  animatedBackground: true,
  hiddenSources: [],
  sounds: true,
  showDemoGames: true,
  adBlock: true, // ads, trackers and ad pop-ups in the built-in browser
  startWithWindows: false,
  desktopShortcut: true, // a CouchDeck shortcut on the desktop, remade by each new version (shortcut.js)
  desktopShortcutMade: null, // { version, target, file } of the shortcut CouchDeck last made
  introAnimation: true,
  minimizeOnLaunch: true, // lets Steam/Epic pop-ups (updates, sign-in, cloud sync) show instead of hiding behind the launcher
  homePage: 'https://www.google.com',
  webShortcuts: [
    { name: 'YouTube', url: 'https://www.youtube.com/tv', color: '#ff3d3d' },
    { name: 'Twitch', url: 'https://www.twitch.tv', color: '#9147ff' },
    { name: 'Reddit', url: 'https://www.reddit.com', color: '#ff5700' },
  ],
  recent: {}, // gameId -> timestamp of last launch from CouchDeck
  playtime: {}, // gameId -> seconds played, counted by CouchDeck
  playtimeExtra: {}, // Steam games: { base, add } = Steam's total when CouchDeck counted, and the seconds counted since
  favorites: [], // gameIds
  wakePc: null, // { mac, ip, name, auto }: the PC Steam streams from, woken before a Stream game (wol.js)
  padMaps: {}, // gameId -> controller mapping for a keyboard-only game (padmap.js)
  shelves: [], // your own shelves of games: [{ id, name, games: [gameId] }] (collections.js)
  libSort: 'name', // Library order: 'name', 'recent' or 'played'
  idleMinutes: 5, // the ambient screen (a clock) after this many idle minutes; 0 = never
  idle: { style: idleLooks.DEFAULT, date: true }, // which ambient screen (renderer/idle.js), and whether it shows the date
  friendsStrip: true, // Steam friends online on Home (needs steamApiKey)
  steamApiKey: '', // your own Steam Web API key, only for the friends strip; never put in logs or bug reports
  screenshotCombo: true, // hold View and press RB in a game for a screenshot
};
let settings = { ...DEFAULT_SETTINGS };
// Performance mode is On in both "On" and "Extreme"; extreme cuts more on top of it.
const extremeMode = () => !!settings.extremePerformance;
const liteMode = () => !!(settings.performanceMode || settings.extremePerformance);
// The Discord section (Discord's web page in its own tab) isn't used while Discord opens as the desktop app.
const discordSectionOn = () => settings.discordSection !== false && !extremeMode() && !discordAppMode();
const settingsPath = () => path.join(USER_DATA(), 'settings.json');
function loadSettings() {
  let existed = false;
  let raw = null;
  try { raw = fs.readFileSync(settingsPath(), 'utf8'); } catch { /* first run */ }
  if (raw !== null) {
    existed = true;
    try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw.replace(/^﻿/, '')) }; } catch {
      // Damaged file (e.g. an older version was cut off mid-save): start from defaults without re-running first-run
      // setup, and keep the damaged copy next to it instead of overwriting it on the next save.
      try { fs.copyFileSync(settingsPath(), settingsPath() + '.damaged'); } catch { /* not important */ }
    }
  }
  // A hand-edited file with a wrong kind of value (e.g. "recent": null) used to break the Library scan every time.
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const k of ['recent', 'playtime', 'playtimeExtra', 'padMaps']) if (!isObj(settings[k])) settings[k] = {};
  settings.idle = idleLooks.clean(settings.idle); // a look from 0.4.26-0.4.28 that's gone becomes the black clock
  settings.shelves = collections.cleanShelves(settings.shelves);
  settings.libSort = collections.validSort(settings.libSort);
  for (const k of ['favorites', 'hiddenSources', 'webShortcuts']) if (!Array.isArray(settings[k])) settings[k] = [...DEFAULT_SETTINGS[k]];
  // First-run setup: only for a brand-new install; people updating from an older version skip it.
  if (settings.setupDone === undefined) settings.setupDone = existed;
  if (DEV && process.env.COUCHDECK_SETUP) settings.setupDone = false; // test hook
  // DRM video sites can't play in stock Electron (no Widevine), so drop tiles saved by older versions.
  const DRM = /^https?:\/\/(www\.)?(netflix|disneyplus|primevideo|max|hulu)\.com/i;
  if (Array.isArray(settings.webShortcuts)) settings.webShortcuts = settings.webShortcuts.filter((w) => !DRM.test(w.url || ''));
  // 0.1.5: Wikipedia is no longer a default Home tile. Only removes the untouched default.
  // 0.3.1: a Discord tile on Home (once; removing it later is respected).
  if (!settings.discordTile) {
    settings.webShortcuts = cleanShortcuts(settings.webShortcuts);
    if (!settings.webShortcuts.some((w) => /discord\.com/i.test(w.url))) settings.webShortcuts.push({ name: 'Discord', url: 'https://discord.com/app', color: '#5865f2' });
    settings.discordTile = true;
  }
  if (!settings.tilesV2) {
    settings.webShortcuts = cleanShortcuts(settings.webShortcuts).filter((w) => w.url !== 'https://www.wikipedia.org');
    settings.tilesV2 = true;
  }
  if (DEV && process.env.COUCHDECK_HOME) settings.homePage = process.env.COUCHDECK_HOME; // test hook
  settings.theme = styles.valid(settings.theme); // a style this version doesn't have (e.g. after a downgrade): Midnight
  if (DEV && process.env.COUCHDECK_THEME) settings.theme = process.env.COUCHDECK_THEME; // test hook (screenshots)
}
// Home web tiles come from the renderer: keep only plain web links with short names.
function cleanShortcuts(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((w) => w && typeof w.url === 'string' && /^https?:\/\/[^\s]+$/i.test(w.url) && w.url.length < 2048)
    .slice(0, 60)
    .map((w) => ({
      name: String(w.name || '').trim().slice(0, 40) || w.url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0],
      url: w.url,
      color: /^#[0-9a-f]{6}$/i.test(w.color || '') ? w.color : '#5b8cff',
    }));
}
// Written to a temporary file first and then swapped in, so a power cut or "Turn off PC" in the middle of a save
// can't leave a half-written settings.json (which used to bring back first-run setup and lose favourites and
// play time). If the swap is refused (an antivirus holding the file, for example), it writes in place as before.
function saveSettings() {
  const file = settingsPath();
  const data = JSON.stringify(settings, null, 2);
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch {
    try { fs.writeFileSync(file, data); } catch (e) { console.error(e); }
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}

const SEARCH = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
};
// Tabs only ever load web pages. Anything else (file://, chrome://, app links) is turned into a search,
// so a website can't open local files or other apps through window.open.
const WEB_URL = /^(https?:\/\/|about:blank$)/i;
function toUrl(input) {
  const s = String(input || '').trim();
  if (!s) return settings.homePage;
  if (WEB_URL.test(s)) return s;
  if (/^[a-z][\w+.-]*:/i.test(s) && !/^(localhost|[\w-]+(\.[\w-]+)+):\d+/i.test(s)) return (SEARCH[settings.searchEngine] || SEARCH.google) + encodeURIComponent(s);
  if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/\S*)?$/i.test(s) && !/\s/.test(s)) return 'https://' + s;
  return (SEARCH[settings.searchEngine] || SEARCH.google) + encodeURIComponent(s);
}

// ---------- embedded browser ----------
const tabs = []; // { id, view }
let activeTab = null;
let nextTabId = 1;
let browserVisible = false;
let browserBounds = { x: 0, y: 0, width: 800, height: 600 };
// Full screen (a video's full-screen button) belongs to the tab that asked for it. It used to be one flag for the whole
// browser, so leaving a full-screen video for Home and opening another page showed that page full screen with no way
// out (B only asks the page itself to leave full screen, and the new page never entered it).
const htmlFullscreen = () => !!(activeTab && activeTab.fullscreen);
const MAX_TABS = 8; // keeps memory in check

function tabState() {
  return {
    tabs: tabs.map((t) => {
      if (!t.view) return { id: t.id, title: (t.sleep && t.sleep.title) || 'Tab', url: (t.sleep && t.sleep.url) || '', loading: false, favicon: t.favicon || null, asleep: true };
      const wc = t.view.webContents;
      return {
        id: t.id,
        title: wc.getTitle() || 'New tab',
        url: wc.getURL(),
        loading: wc.isLoading(),
        favicon: t.favicon || null,
      };
    }),
    active: activeTab ? activeTab.id : null,
    canGoBack: activeTab ? activeTab.view.webContents.navigationHistory.canGoBack() : false,
    canGoForward: activeTab ? activeTab.view.webContents.navigationHistory.canGoForward() : false,
    zoom: activeTab ? activeTab.view.webContents.getZoomFactor() : 1,
    fullscreen: htmlFullscreen(),
    ctlMode: (activeTab && activeTab.ctlMode) || 'cursor',
    discord: !!(activeTab && activeTab === discordTab),
  };
}
let stateTimer = null;
function pushTabState() {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => win && !win.isDestroyed() && win.webContents.send('browser:state', tabState()), 30);
}

// Discord gets its own tab, kept out of the tab strip and the tab limit, shown in the Discord section.
let discordTab = null;
let tabBeforeDiscord = null;
const DISCORD_URL = (DEV && process.env.COUCHDECK_DISCORD_URL) || 'https://discord.com/app'; // test hook
function createTab(url, { pinned = false, background = false } = {}) {
  if (!pinned && tabs.length >= MAX_TABS) closeTab(tabs[0].id);
  const tab = { id: pinned ? 'discord' : nextTabId++, view: null, pinned };
  buildTabView(tab);
  if (pinned) { discordTab = tab; lightenDiscord(tab); } else tabs.push(tab);
  // A tab opened behind the one you're on (R3 on a link) is laid out at the browser's size right away, so the
  // page doesn't load into an empty 0 x 0 box and jump about when you switch to it.
  if (background) tab.view.setBounds(browserBounds);
  tab.view.webContents.loadURL(toUrl(url));
  if (background) pushTabState(); else activate(tab.id);
  return tab;
}
// The page itself. Built when a tab opens, and again when a sleeping tab is woken up.
function buildTabView(tab) {
  startupClear(); // web pages need the ad blocker (new tabs, and asleep ones waking up)
  adblock.ensure(); // its saved list goes into effect before the page's first request
  const pinned = tab.pinned;
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'browser', 'tab-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'persist:web',
      backgroundThrottling: true,
      spellcheck: false, // typing is done with the on-screen keyboard; the spellchecker only costs memory
      additionalArguments: [...(FAKEPAD ? ['--couchdeck-fakepad'] : []), ...(DEV && process.env.COUCHDECK_YT_TEST ? ['--couchdeck-yt-test'] : [])],
    },
  });
  view.setBackgroundColor('#ffffff');
  tab.view = view;
  const wc = view.webContents;
  // A desktop Chrome user agent so sites don't serve "unsupported browser" pages.
  wc.setUserAgent(wc.getUserAgent().replace(/ (CouchDeck|Electron)\/[\d.]+/g, ''));
  // New windows become tabs. Blank or ad pop-ups are dropped, and a pop-up never closes one of your tabs to make room.
  wc.setWindowOpenHandler(({ url: u }) => {
    if (!/^https?:\/\//i.test(u)) return { action: 'deny' };
    if (adblock.isBlockedPopup(u, wc.getURL())) { sendUi('toast', 'Blocked an ad pop-up'); return { action: 'deny' }; }
    if (tabs.length >= MAX_TABS) { sendUi('toast', `Pop-up blocked: ${MAX_TABS} tabs are already open`); return { action: 'deny' }; }
    openInTab(u, true);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, u) => { if (!WEB_URL.test(u)) e.preventDefault(); });
  for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page']) wc.on(ev, pushTabState);
  if (DEV && process.env.COUCHDECK_CURSOR_LOG) wc.on('cursor-changed', (_e, type) => console.log('CURSOR', type)); // test hook
  // A frame that loads while the controller is in use gets the hidden pointer too.
  wc.on('did-frame-finish-load', (_e, isMain, pid, rid) => {
    if (isMain || !tab.pointerCss || tab.pointerCss === 'pending') return;
    const { webFrameMain } = require('electron');
    const f = webFrameMain.fromId(pid, rid);
    if (f) framesPointer(wc, true, f);
  });
  wc.on('did-navigate', (_e, u) => { tab.pointerCss = null; if (tab === miniTab) popIn(tab); bugreport.note('web', `${tab.pinned ? 'Discord tab' : `tab ${tab.id}`} opened ${siteOf(u)}`); });
  // For bug reports: only the site and the error, never the page's own console output (Discord messages, sign-ins).
  wc.on('did-fail-load', (_e, code, desc, u, mainFrame) => { if (mainFrame && code !== -3) bugreport.note('web', `${tab.pinned ? 'Discord tab' : `tab ${tab.id}`} couldn't load ${siteOf(u)}: ${desc} (${code})`); });
  // The page preload starts fresh on every page load, so remind it of this tab's controller mode.
  wc.on('dom-ready', () => { if (tab.ctlMode && tab.ctlMode !== 'cursor') wc.send('pad:ctlmode', tab.ctlMode); if (tab === activeTab) syncMiniRect(); });
  // A mouse click on the mini player shouldn't leave the keyboard and controller with it: hand focus back.
  wc.on('focus', () => {
    if (tab === miniTab) setImmediate(focusAfterMini);
    // Back, forward or reload from the toolbar: Chromium gives the page focus as it loads. Hand it back, or the
    // toolbar's controller cursor froze up there while the page started its own in the middle.
    else if (tab.keepUiFocus > Date.now() && tab === activeTab) setImmediate(() => { if (tab.keepUiFocus > Date.now() && win && !win.isDestroyed()) win.webContents.focus(); });
  });
  wc.on('did-stop-loading', () => { if (tab.keepUiFocus) setTimeout(() => { tab.keepUiFocus = 0; }, 400); });
  wc.on('page-favicon-updated', (_e, icons) => { tab.favicon = icons[0]; pushTabState(); });
  wc.on('enter-html-full-screen', () => { tab.fullscreen = true; layoutBrowser(); pushTabState(); });
  wc.on('leave-html-full-screen', () => { tab.fullscreen = false; layoutBrowser(); pushTabState(); });
  // A crashed page can't forward the controller, so recover instead of leaving the user stuck.
  wc.on('render-process-gone', (_e, details) => {
    tab.fullscreen = false; // a crashed page is no longer full screen, and never says so
    if (tab === miniTab) popIn(tab);
    if (details.reason === 'clean-exit') return;
    bugreport.note('web', `${tab.pinned ? 'Discord tab' : `tab ${tab.id}`} (${siteOf(wc.getURL())}) crashed: ${details.reason} ${details.exitCode}`);
    const now = Date.now();
    if (now - (tab.lastCrash || 0) > 15000) {
      tab.lastCrash = now;
      sendUi('toast', 'That page crashed. Reloading…');
      wc.reload();
    } else {
      sendUi('toast', 'That page keeps crashing, so it was closed.');
      if (tab.pinned) { closeDiscord(); sendUi('browser:empty'); pushTabState(); return; }
      closeTab(tab.id);
      if (!tabs.length) sendUi('browser:empty');
    }
    pushTabState();
  });
  wc.on('unresponsive', () => { bugreport.note('web', `${siteOf(wc.getURL())} stopped responding`); sendUi('toast', 'This page is not responding. Press Start for the browser menu.'); });
}
// Just the site of a web address ("youtube.com"), for logs and bug reports.
function siteOf(u) {
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.hostname.replace(/^www\./, '') : x.protocol === 'file:' ? 'a CouchDeck page' : 'a blank page'; } catch { return 'a blank page'; }
}

// ---------- sleeping tabs ----------
// A tab you haven't looked at for a while (and that isn't playing sound or in the mini player) is unloaded to
// free its memory; it keeps its place, title and icon and reloads when you switch to it. Discord never sleeps.
// 15 minutes normally, 5 in performance mode, 1 in extreme performance mode.
const SLEEP_TEST = (DEV && Number(process.env.COUCHDECK_SLEEP_MS)) || 0; // test hook
const sleepAfter = () => SLEEP_TEST || (extremeMode() ? 60000 : liteMode() ? 5 * 60000 : 15 * 60000);
function sleepTab(tab) {
  if (!tab.view || tab === activeTab || tab.pinned) return;
  const wc = tab.view.webContents;
  tab.sleep = { url: wc.getURL(), title: wc.getTitle() };
  tab.fullscreen = false;
  if (win) win.contentView.removeChildView(tab.view);
  try { wc.close(); } catch { /* gone */ }
  tab.view = null;
  pushTabState();
}
function wakeTab(tab) {
  if (tab.view || !tab.sleep) return;
  buildTabView(tab);
  tab.view.webContents.loadURL(toUrl(tab.sleep.url || settings.homePage));
  tab.sleep = null;
}
setInterval(() => {
  const now = Date.now();
  for (const t of tabs) {
    if (t === activeTab) { t.hiddenAt = 0; continue; }
    if (!t.view) continue;
    if (!t.hiddenAt) { t.hiddenAt = now; continue; }
    if (now - t.hiddenAt < sleepAfter() || t.poppedOut || t.view.webContents.isCurrentlyAudible()) continue;
    sleepTab(t);
  }
}, Math.min(20000, SLEEP_TEST || 20000)).unref();

// ---------- Discord section ----------
// Discord's web app is heavy; these keep it lighter: animations off (reduced motion), no spellchecker and the
// browser's background throttling when it's out of sight. It is never unloaded (voice must work during games),
// except when the Discord section is turned off or extreme performance mode is on: then it is closed.
function lightenDiscord(tab) {
  const wc = tab.view.webContents;
  try {
    wc.debugger.attach('1.3');
    wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }).catch(() => {});
  } catch { /* already attached */ }
}
function closeDiscord() {
  if (!discordTab) return;
  const t = discordTab;
  forgetMini(t);
  discordTab = null;
  if (activeTab === t) activeTab = null;
  if (win) win.contentView.removeChildView(t.view);
  try { t.view.webContents.close(); } catch { /* gone */ }
  pushTabState();
}
function openDiscord() {
  if (activeTab && activeTab !== discordTab) tabBeforeDiscord = activeTab;
  if (discordTab) activate('discord'); else createTab(DISCORD_URL, { pinned: true });
}
function leaveDiscord() {
  if (activeTab !== discordTab) return;
  const back = tabs.includes(tabBeforeDiscord) ? tabBeforeDiscord : tabs[tabs.length - 1];
  // Tabs put away during a game in performance mode come back here too (going to Discord first after a game,
  // then to the browser, used to open a fresh home page and lose them).
  if (back) activate(back.id); else if (!restoreTabs()) createTab(settings.homePage);
}


// Mini player: a video playing in a tab you leave (another tab, or another launcher section) moves into a small
// player in the bottom-right corner, and goes back into its page when you return to that tab. It is the tab
// itself, shrunk, with its video lifted above the rest of the page (tab-preload.js does that part), so CouchDeck
// draws its pause button and the controller cursor can reach it. (Before 0.4.16 it was Chromium's own
// picture-in-picture window: a separate Windows window that CouchDeck couldn't size, draw on or point at.)
// None in extreme performance mode, and none while a game runs.
// The video fills the box and keeps its shape, whatever the site's own styles say. Put in by the main process so a
// site's Content-Security-Policy can't block it; it does nothing until tab-preload.js marks the video.
const MINI_CSS = `[data-couchdeck-mini]:popover-open {
  position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important;
  max-width: none !important; max-height: none !important; min-width: 0 !important; min-height: 0 !important;
  margin: 0 !important; padding: 0 !important; border: 0 !important; transform: none !important; translate: none !important;
  scale: none !important; rotate: none !important; clip-path: none !important; filter: none !important;
  opacity: 1 !important; visibility: visible !important; display: block !important;
  object-fit: contain !important; background: #000 !important; overflow: hidden !important;
}
[data-couchdeck-mini]::backdrop { background: transparent !important; }
html:has([data-couchdeck-mini]:popover-open), body:has([data-couchdeck-mini]:popover-open) { scrollbar-width: none !important; }`; // no page scroll bar over the video
let miniTab = null;
let miniBox = null; // where it sits in the window (DIPs)
let miniAspect = 16 / 9;
let uiOverlay = false; // a launcher pop-up is open (on-screen keyboard, menu): the mini player sits at the top
let miniSeq = 0;
const miniWaits = new Map(); // request id -> answer from the page
function popOut(tab) {
  if (!tab || !tab.view || tab === miniTab || gameMode || extremeMode() || !win) return Promise.resolve(false);
  const id = ++miniSeq;
  tab.miniWant = id; // cleared when you come back to the tab before the page has answered
  const wc = tab.view.webContents;
  return wc.insertCSS(MINI_CSS, { cssOrigin: 'author' }).then((key) => new Promise((resolve) => {
    // A busy page on a slow PC (YouTube on a mini PC) can take longer than 0.7 s to answer, which used to mean no
    // mini player. The page stays on screen under the new tab while it answers, so waiting longer costs nothing.
    const timer = setTimeout(() => { miniWaits.delete(id); resolve({ ok: false, key }); }, 2000);
    miniWaits.set(id, (r) => { clearTimeout(timer); miniWaits.delete(id); resolve({ ...r, key }); });
    wc.send('mini:on', { id });
  })).then((r) => {
    const still = tab.miniWant === id && tab.view && !wc.isDestroyed() && !gameMode && !extremeMode() && win && !win.isDestroyed();
    if (DEV) console.log('POPOUT', r.ok ? 'ok' : (r.why || 'none'), still ? '' : '(not wanted any more)');
    if (!r.ok || !still) {
      // Also when the page didn't answer in time: a page that answers late has already lifted its video and laid
      // the mini player's buttons over the whole page, and nothing would take them down again (the page was stuck
      // under a big pause button when you came back to it). Pages answer in order, so this lands after a late answer.
      // It names this request: when you left the tab again in the meantime, the page has a newer mini player to keep.
      if (!wc.isDestroyed()) wc.send('mini:off', { id });
      if (!wc.isDestroyed()) setTimeout(() => wc.removeInsertedCSS(r.key).catch(() => {}), 500);
      if (tab.miniWant === id) tab.miniWant = 0;
      return false;
    }
    tab.miniWant = 0;
    if (miniTab && miniTab !== tab) popIn(miniTab); // one mini player at a time, as before
    miniTab = tab;
    tab.poppedOut = true;
    tab.miniCss = r.key;
    miniAspect = r.aspect;
    layoutMini();
    syncMiniRect();
    return true;
  }).catch((e) => { if (DEV) console.log('POPOUT error', e.message); if (tab.miniWant === id) tab.miniWant = 0; return false; });
}
// The video goes back into its page. The tab's view comes off the screen unless it's the tab you're looking at.
function popIn(tab) {
  if (!tab) return;
  tab.miniWant = 0;
  if (tab !== miniTab) return;
  miniTab = null;
  miniBox = null;
  tab.poppedOut = false;
  const key = tab.miniCss;
  tab.miniCss = null;
  const wc = tab.view && tab.view.webContents;
  if (wc && !wc.isDestroyed()) {
    try { wc.send('mini:off'); } catch { /* page gone */ }
    if (key) setTimeout(() => { if (!wc.isDestroyed()) wc.removeInsertedCSS(key).catch(() => {}); }, 500);
  }
  if (tab.view && win && !win.isDestroyed() && !(tab === activeTab && browserVisible) && win.contentView.children.includes(tab.view)) win.contentView.removeChildView(tab.view);
  syncMiniRect();
}
// A tab whose page is being closed (closed tab, Discord turned off, game in performance mode).
function forgetMini(tab) {
  if (!tab) return;
  tab.miniWant = 0;
  if (tab !== miniTab) return;
  miniTab = null;
  miniBox = null;
  tab.poppedOut = false;
  tab.miniCss = null;
  syncMiniRect();
}
function layoutMini() {
  if (!miniTab || !miniTab.view || !win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  miniBox = miniplayer.miniBox(w, h, miniAspect, { top: uiOverlay });
  miniTab.view.setBounds(miniBox);
  const kids = win.contentView.children;
  if (kids[kids.length - 1] !== miniTab.view) win.contentView.addChildView(miniTab.view); // on top of the page you're on
}
// Tell the page you're looking at where the mini player is, so its controller cursor can point at it.
let miniRectTab = null;
function syncMiniRect() {
  const tab = activeTab;
  // Another page in front now: the cursor that was over the mini player belonged to the old one.
  if (tab !== miniRectTab && miniTab && miniTab.view) try { miniTab.view.webContents.send('mini:cursor', null); } catch { /* page gone */ }
  miniRectTab = tab;
  if (!tab || !tab.view || tab === miniTab) return;
  const rect = miniTab && miniBox ? miniplayer.boxInView(miniBox, tab.view.getBounds()) : null;
  try { tab.view.webContents.send('pad:mini-rect', rect); } catch { /* page gone */ }
}
function focusAfterMini() {
  if (!win || win.isDestroyed()) return;
  if (browserVisible && activeTab && activeTab !== miniTab && activeTab.view) activeTab.view.webContents.focus();
  else win.webContents.focus();
}
ipcMain.on('ui:overlay', (_e, open) => { uiOverlay = !!open; layoutMini(); syncMiniRect(); });
ipcMain.on('mini:ready', (e, r) => {
  const done = miniWaits.get(Number(r && r.id));
  const tab = tabFromSender(e.sender);
  if (done && tab && tab.miniWant === Number(r.id)) done({ ok: !!r.ok, why: String(r.why || ''), aspect: Number(r.aspect) || 16 / 9 });
});
// The page's video went away (the site removed it, or it was closed with the mini player's ×).
ipcMain.on('mini:gone', (e) => { const tab = tabFromSender(e.sender); if (tab && tab === miniTab) popIn(tab); });
// The controller cursor of the page you're on, over the mini player (null: it left), and A pressed there.
ipcMain.on('page:mini-cursor', (e, p) => {
  if (!miniTab || tabFromSender(e.sender) !== activeTab) return;
  miniTab.view.webContents.send('mini:cursor', p ? { x: Number(p.x) || 0, y: Number(p.y) || 0 } : null);
});
ipcMain.on('page:mini-press', (e, p) => {
  if (!miniTab || !p || tabFromSender(e.sender) !== activeTab) return;
  miniTab.view.webContents.send('mini:press', { x: Number(p.x) || 0, y: Number(p.y) || 0 });
});
function activate(id) {
  const tab = id === 'discord' ? discordTab : tabs.find((t) => t.id === id);
  if (!tab || !win) return;
  wakeTab(tab);
  tab.hiddenAt = 0;
  if (activeTab && activeTab !== tab) {
    const old = activeTab;
    // Switching away from a full-screen video: it leaves full screen, so it isn't full screen behind your back.
    if (old.fullscreen && old.view) old.view.webContents.executeJavaScript('document.exitFullscreen && document.exitFullscreen()', true).catch(() => {});
    // A tab already in the mini player (you left the browser while it played) stays there. Any other tab stays
    // on screen under the new one until its page says whether a video goes to the mini player: a page that is
    // taken off the screen first may pause its video.
    if (old !== miniTab) {
      popOut(old).then((ok) => {
        if (!ok && old !== activeTab && old !== miniTab && old.view && win && !win.isDestroyed() && win.contentView.children.includes(old.view)) win.contentView.removeChildView(old.view);
      });
    }
  }
  popIn(tab);
  activeTab = tab;
  layoutBrowser();
  pushTabState();
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [tab] = tabs.splice(i, 1);
  forgetMini(tab);
  if (tab.view) {
    if (win) win.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
  }
  if (activeTab === tab) {
    activeTab = null;
    if (tabs.length) activate(tabs[Math.min(i, tabs.length - 1)].id);
  }
  pushTabState();
}

function openInTab(url, newTab) {
  // Tabs put away during a game in performance mode come back first, and the link opens beside them (it used to
  // replace them when it was opened from Home before the browser had been shown again).
  if (suspendedTabs && restoreTabs({ allAsleep: true })) newTab = true;
  if (newTab || !activeTab || activeTab === discordTab) createTab(url); // links never replace Discord
  else activeTab.view.webContents.loadURL(toUrl(url));
}

// The tab view drawn on top of the others, not counting the mini player.
function topTabView() {
  const views = win.contentView.children.filter((v) => !(miniTab && v === miniTab.view));
  return views[views.length - 1];
}
function layoutBrowser() {
  if (!win) return;
  if (activeTab && activeTab !== miniTab) {
    const show = browserVisible;
    const children = win.contentView.children;
    // Adding a view that is already there puts it on top. Needed when you come back to a tab that was still on
    // screen (its page hadn't said yet whether a video goes to the mini player): the tab you had just opened sat
    // over it until that page answered, up to a few seconds.
    if (show && (!children.includes(activeTab.view) || topTabView() !== activeTab.view)) win.contentView.addChildView(activeTab.view);
    if (!show && children.includes(activeTab.view)) win.contentView.removeChildView(activeTab.view);
    if (show) {
      const [w, h] = win.getContentSize();
      activeTab.view.setBounds(htmlFullscreen() ? { x: 0, y: 0, width: w, height: h } : browserBounds);
    }
  }
  layoutMini();
  syncMiniRect();
}

// ---------- "Turn on and play" ----------
// With it on, CouchDeck starts with Windows (the same startup list as "Start CouchDeck when the PC turns on"),
// and for the first 90 seconds it takes the screen back if something else that starts with Windows covers it
// (Steam's window, another launcher, an update pop-up). After the PC wakes from sleep it comes back in front too.
// Anything you start yourself (a game, Steam's install box, Exit to desktop, Minimize) ends this at once.
let startGuardUntil = 0;
let startGuardLeft = 0;
let startGuardTimer = null;
let minimizedByUser = false;
function endStartGuard() { startGuardUntil = 0; clearInterval(startGuardTimer); startGuardTimer = null; }
function startGuard(ms, takes) {
  endStartGuard();
  startGuardUntil = Date.now() + ms;
  startGuardLeft = takes;
  let behind = 0;
  let tried = 0; // takes so far in this guard
  startGuardTimer = setInterval(() => {
    if (Date.now() > startGuardUntil || startGuardLeft <= 0 || !win || win.isDestroyed()) return endStartGuard();
    const busy = gameSession || steaminstall.boxOpen() || quickVisible() || bugPending || minimizedByUser;
    if (busy) { behind = 0; return; }
    if (win.isFocused()) { behind = 0; return; }
    if (++behind < 2) return; // covered for two checks in a row, not just a window flashing past
    behind = 0;
    startGuardLeft--;
    tried++;
    bugreport.note('app', 'turn on and play: another window covered CouchDeck, taking the screen back');
    // Windows may only hand the controller back through the helper. If something still covers CouchDeck after one
    // plain try, before Home is drawn, the helper hasn't started yet: start it now (the intro is covered
    // anyway), so the next check can really give CouchDeck the controller. Not on the first try, so a window that
    // only took focus for a moment doesn't start the heavy work over the intro.
    if (tried > 1 && !winhelper.isReady()) startupClear();
    if (!WINDOWED && !win.isFullScreen()) win.setFullScreen(true);
    bringLauncherForward();
    if (winhelper.isReady()) winhelper.send({ cmd: 'focus', value: nativeHandle(win) });
  }, 2000);
}
const consoleStartOn = () => !!settings.consoleStart && readStartup();

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    fullscreen: !WINDOWED,
    backgroundColor: '#0b0d12',
    show: false,
    autoHideMenuBar: true,
    title: 'CouchDeck',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.setMenu(null);
  // The launcher page never navigates (e.g. a file dragged onto the window) and never opens windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  logLauncherConsole(win.webContents, 'launcher');
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('resize', () => { noteLauncherDisplay(); win.webContents.send('window:resized'); layoutMini(); syncMiniRect(); });
  win.on('move', noteLauncherDisplay);
  win.on('show', noteLauncherDisplay);
  win.on('session-end', () => savePlaytimeNow()); // Windows is signing out or turning off
  win.on('focus', () => {
    minimizedByUser = false;
    exitGameMode(); // back in CouchDeck (game closed, Alt+Tab, or a game we can't watch)
    // Coming back from a game: refocus whichever surface owns input.
    if (browserVisible && activeTab) activeTab.view.webContents.focus();
    else win.webContents.focus();
    win.webContents.send('window:focus', true);
  });
  win.on('blur', () => {
    win.webContents.send('window:focus', false);
    // A game was started from CouchDeck and has taken over the screen: go quiet until we're back in front.
    if (gameSession && (gameSession.seenRunning || Date.now() - gameSession.started < 120000)) enterGameMode();
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (DEV && input.type === 'keyDown' && input.key === 'F12' && input.control) win.webContents.openDevTools({ mode: 'detach' });
  });

  if (SCREENSHOT) {
    // Test hook: run SHOT_KEYS after the UI settles, capture the screen, then quit.
    // Keys: a key name ("Right", "Return"), "wait", "type:text", "pad:<button>" (tap), "hold:<button>:ms",
    // "axis:<index>:<value>:ms" (tilt a stick for ms), "shot:<file.png>" (extra capture mid-run).
    const PAD = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'guide'];
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const capture = async (file) => {
      const shot = await win.webContents.capturePage();
      let png = shot;
      // Web pages on top of the launcher (the tab you're on, then the mini player), in their stacking order.
      const views = win.contentView.children.filter((v) => v.webContents && !v.webContents.isDestroyed());
      if (views.length) {
        const { nativeImage } = require('electron');
        const base = shot.toBitmap();
        const bw = shot.getSize().width, bh = shot.getSize().height;
        const sf = bw / win.getContentSize()[0];
        for (const v of views) {
          const page = await v.webContents.capturePage();
          const over = page.toBitmap();
          const pw = page.getSize().width, ph = page.getSize().height;
          const b = v.getBounds();
          const ox = Math.round(b.x * sf), oy = Math.round(b.y * sf);
          const cw = Math.min(pw, bw - ox);
          for (let y = 0; y < ph && oy + y < bh; y++) if (cw > 0 && oy + y >= 0) over.copy(base, ((oy + y) * bw + ox) * 4, y * pw * 4, y * pw * 4 + cw * 4);
        }
        png = nativeImage.createFromBitmap(base, shot.getSize());
      }
      fs.writeFileSync(file, png.toPNG());
    };
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      for (const k of (process.env.SHOT_KEYS || '').split(',').filter(Boolean)) {
        if (DEV && process.env.COUCHDECK_CURSOR_LOG) console.log('KEY', k); // test hook
        if (k === 'wait') { await sleep(1500); continue; }
        if (k.startsWith('qshot:')) { if (quickWin) fs.writeFileSync(path.join(path.dirname(SCREENSHOT), k.slice(6)), (await quickWin.webContents.capturePage()).toPNG()); continue; }
        if (k.startsWith('xpad:')) { const bit = { up: 1, down: 2, left: 4, right: 8, a: 0x1000, b: 0x2000, y: 0x8000 }[k.slice(5)] || 0; if (quickPrevBits < 0) quickButtons(0); quickButtons(bit); await sleep(120); quickButtons(0); await sleep(400); continue; }
        if (k === 'guide') { lastGuide = Date.now(); await openQuickMenu(); await sleep(900); continue; }
        if (k === 'dkeyboard') { await openDiscordKeyboard(); await sleep(900); continue; } // Y pressed in the Discord app
        if (k.startsWith('standin:')) { if (fakeDiscordWin) await fakeDiscordWin.webContents.executeJavaScript(k.slice(8).replace(/;/g, ',')).catch(() => {}); await sleep(300); continue; }
        if (k.startsWith('sleep:')) { await sleep(Number(k.slice(6))); continue; }
        if (k.startsWith('caption:')) { sendUi('toast', { text: decodeURIComponent(k.slice(8)), ms: Number(process.env.CAPTION_MS || 3500) }); continue; } // test hook: words on screen for demo videos
        if (k.startsWith('shot:')) { await capture(path.join(path.dirname(SCREENSHOT), k.slice(5))); continue; }
        const target = browserVisible && activeTab && process.env.SHOT_TARGET === 'page' ? activeTab.view.webContents : win.webContents;
        const [kind, a1, a2, a3] = k.split(':');
        if (kind === 'wheel') { // wheel:x:y:delta (negative delta = scroll down, as Chromium reports it)
          win.webContents.sendInputEvent({ type: 'mouseWheel', x: Number(a1), y: Number(a2), deltaX: 0, deltaY: Number(a3), canScroll: true });
          await sleep(350);
          continue;
        }
        if (kind === 'minimouse') { if (miniTab) miniTab.view.webContents.sendInputEvent({ type: 'mouseMove', x: Number(a1), y: Number(a2) }); await sleep(300); continue; } // a mouse over the mini player
        if (kind === 'miniclick') { if (miniTab) for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) miniTab.view.webContents.sendInputEvent({ type, x: Number(a1), y: Number(a2), button: 'left', clickCount: 1 }); await sleep(400); continue; }
        if (k === 'ministate') { console.log('MINISTATE', JSON.stringify({ mini: miniTab ? miniTab.id : null, box: miniBox, active: activeTab ? activeTab.id : null, tabs: tabs.map((t) => ({ id: t.id, url: t.view ? t.view.webContents.getURL() : '', poppedOut: !!t.poppedOut })), views: win.contentView.children.length })); for (const t of tabs) if (t.view) console.log('TABVIDEO', t.id, JSON.stringify(await t.view.webContents.executeJavaScript('(() => { const v = document.querySelector("video"); return v ? { vis: document.visibilityState, paused: v.paused, ready: v.readyState, w: v.offsetWidth, err: v.error && v.error.code, scrollY } : { scrollY }; })()'))); if (miniTab) console.log('MINIVIDEO', JSON.stringify(await miniTab.view.webContents.executeJavaScript('(() => { const v = document.querySelector("video"); return { paused: v.paused, open: v.matches(":popover-open"), w: innerWidth, h: innerHeight }; })()'))); continue; }
        if (kind === 'mouse' && activeTab) { activeTab.view.webContents.sendInputEvent({ type: 'mouseMove', x: Number(a1), y: Number(a2) }); await sleep(40); continue; } // a real-looking mouse move into the page
        if (kind === 'uiclick') { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Number(a1), y: Number(a2), button: 'left', clickCount: 1 }); await sleep(300); continue; } // click in the launcher UI
        if (k === 'blur' || k === 'focus') { win.emit(k); await sleep(600); continue; } // pretend a game took / gave back the screen
        if (k === 'gamestate') { console.log('GAMESTATE', JSON.stringify({ gameMode, tabs: tabs.length, poppedOut: tabs.map((t) => !!t.poppedOut), suspended: suspendedTabs && suspendedTabs.list.length })); continue; }
        if (k === 'crash') { if (activeTab) activeTab.view.webContents.forcefullyCrashRenderer(); await sleep(1500); continue; }
        if (FAKEPAD && kind === 'dbl') { // two quick presses
          const i = PAD.indexOf(a1);
          for (let n = 0; n < 2; n++) { fakePad.buttons[i] = 1; pushFakePad(); await sleep(70); fakePad.buttons[i] = 0; pushFakePad(); await sleep(110); }
          await sleep(400);
          continue;
        }
        if (FAKEPAD && (kind === 'pad' || kind === 'hold')) {
          const idx = a1.split('+').map((n) => PAD.indexOf(n)); // hold:select+start:1200 holds both
          for (const i of idx) fakePad.buttons[i] = 1;
          pushFakePad();
          await sleep(kind === 'hold' ? Number(a2 || 300) : 120);
          for (const i of idx) fakePad.buttons[i] = 0;
          pushFakePad();
          await sleep(450);
          continue;
        }
        if (FAKEPAD && kind === 'axis') {
          fakePad.axes[Number(a1)] = Number(a2); pushFakePad();
          await sleep(Number(a3 || 400));
          fakePad.axes[Number(a1)] = 0; pushFakePad();
          await sleep(300);
          continue;
        }
        if (kind === 'pad') { if (activeTab) activeTab.view.webContents.send('pad:sim', a1); await sleep(450); continue; }
        if (k.startsWith('type:')) { for (const ch of k.slice(5)) { target.sendInputEvent({ type: 'keyDown', keyCode: ch }); target.sendInputEvent({ type: 'char', keyCode: ch }); target.sendInputEvent({ type: 'keyUp', keyCode: ch }); } }
        else { target.sendInputEvent({ type: 'keyDown', keyCode: k }); target.sendInputEvent({ type: 'keyUp', keyCode: k }); }
        await sleep(450);
      }
      await sleep(900);
      await capture(SCREENSHOT);
      app.quit();
    }, Number(process.env.SHOT_DELAY || 4000)));
  }
}

// ---------- IPC ----------
function sendUi(ch, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, payload);
  if ((ch === 'quick:audio' || ch === 'quick:battery' || ch === 'bt:update') && quickWin && !quickWin.isDestroyed()) quickWin.webContents.send(ch, payload);
}
function tabFromSender(sender) { return tabs.find((t) => t.view && t.view.webContents === sender) || (discordTab && discordTab.view.webContents === sender ? discordTab : undefined); }

// "Start with Windows": registers CouchDeck in the user's Windows startup list (the same list Task Manager's
// Startup tab shows). Only for the installed/unzipped app, never when running from source.
function applyStartup(on) {
  if (process.platform !== 'win32' || DEV) return;
  app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: [] });
}
// The desktop shortcut: made or replaced when this version first runs, removed when the setting is turned off.
function syncShortcut() {
  try {
    const made = shortcut.sync(settings, (m) => bugreport.note('shortcut', m));
    if (made !== undefined) { settings.desktopShortcutMade = made; saveSettings(); }
  } catch (e) { bugreport.note('shortcut', `failed: ${e.message}`); }
}
function readStartup() {
  if (process.platform !== 'win32' || DEV) return !!settings.startWithWindows;
  return app.getLoginItemSettings({ path: process.execPath, args: [] }).openAtLogin;
}
ipcMain.handle('app:init', () => {
  settings.startWithWindows = readStartup(); // reflect changes made in Task Manager too
  return { settings, platform: process.platform, version: app.getVersion(), devIdleMs: DEV ? Number(process.env.COUCHDECK_IDLE_MS) || 0 : 0 };
});
let sourceCounts = {};
ipcMain.handle('lib:sources', () => ({ ...sourceCounts }));
// Card-sized copies of the covers (see thumbs.js).
let thumbsReady = false;
ipcMain.handle('art:thumbs', (_e, srcs, width) => {
  if (!thumbsReady) { thumbs.init(USER_DATA(), (src, url) => sendUi('art:thumb', { src, url })); thumbsReady = true; }
  return thumbs.lookup(Array.isArray(srcs) ? srcs.filter((x) => typeof x === 'string').slice(0, 5000) : [], width);
});
// A full scan reads several registry trees and starts PowerShell (Xbox games), which can freeze the launcher
// for a moment on a small PC. So scans never run two at a time, and the quick refresh CouchDeck does each time
// it comes back to the front (after a game, the quick menu, Alt+Tab) reuses a scan from the last minute.
let scannedGames = []; // every game found, before Settings > "Show games from" is applied
let scannedAt = 0;
let scanJob = null;
async function fullScan(opts) {
  const found = await library.scanAll(USER_DATA(), { includeDemo: settings.showDemoGames });
  // Owned Steam games that aren't installed here: "Stream" from another PC with Steam Remote Play.
  if (settings.steamStream !== false && !found.some((g) => g.source === 'Demo')) {
    try { found.push(...await steamstream.streamableGames(USER_DATA(), found.map((g) => g.id), { force: !!opts.forceStream })); } catch { /* offline */ }
  }
  // Test hook (running from source only): extra fake games, e.g. to try Battle.net art lookups on Linux.
  if (DEV && process.env.COUCHDECK_FAKE_GAMES) { try { found.push(...JSON.parse(fs.readFileSync(process.env.COUCHDECK_FAKE_GAMES, 'utf8'))); } catch (e) { console.error(e); } }
  if (DEV && process.env.COUCHDECK_SCAN_LOG) console.log('SCAN', Date.now());
  scannedGames = found;
  scannedAt = Date.now();
}
function scanOnce(opts) {
  if (!scanJob) scanJob = fullScan(opts).finally(() => { scanJob = null; });
  return scanJob;
}
ipcMain.handle('lib:scan', async (_e, opts = {}) => {
  const maxAge = Number(opts.maxAge) || 0;
  if (maxAge && !opts.forceStream) {
    // A quick refresh: join a scan that's already running, or reuse a recent one.
    // If that scan fails, the last good list is kept.
    if (scanJob) await scanJob.catch(() => {});
    else if (!scannedAt || Date.now() - scannedAt > maxAge) await scanOnce(opts).catch(() => {});
  } else {
    // A real rescan (Settings changed, a game added...): wait for any running scan, then scan again so the
    // result reflects the change.
    if (scanJob) await scanJob.catch(() => {});
    await scanOnce(opts);
  }
  // Stores turned off in Settings > "Show games from" (or in first-run setup) are left out everywhere.
  sourceCounts = {};
  for (const g of scannedGames) sourceCounts[g.source] = (sourceCounts[g.source] || 0) + 1;
  const hidden = new Set(settings.hiddenSources || []);
  games = scannedGames.filter((g) => !hidden.has(g.source));
  for (const g of games) {
    if (settings.recent[g.id]) g.lastPlayed = Math.max(g.lastPlayed || 0, settings.recent[g.id]);
    g.playtime = shownPlaytime(g); // seconds
    g.favorite = (settings.favorites || []).includes(g.id);
  }
  artwork.apply(games, USER_DATA(), (found) => sendUi('lib:art', found)); // Battle.net / Epic covers
  steaminstall.noteScan(games); // Steam downloads in progress: follow them for the progress shown on the cards
  return games;
});
ipcMain.handle('lib:pickProgram', async () => {
  const { dialog } = require('electron');
  endStartGuard();
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a game or emulator',
    properties: ['openFile'],
    filters: [{ name: 'Programs and shortcuts', extensions: ['exe', 'lnk', 'url', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }],
  });
  win.focus();
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.handle('lib:addManual', (_e, entry) => {
  if (!entry || typeof entry.path !== 'string' || !entry.path) throw new Error('No program chosen');
  return library.addManual(USER_DATA(), entry);
});
ipcMain.handle('lib:removeManual', (_e, id) => {
  const ok = library.removeManual(USER_DATA(), String(id));
  if (ok) { collections.forgetGame(settings, String(id)); saveSettings(); }
  return ok;
});
ipcMain.handle('lib:favorite', (_e, id, on) => {
  const f = new Set(settings.favorites || []);
  if (on) f.add(String(id)); else f.delete(String(id));
  settings.favorites = [...f];
  saveSettings();
  const g = games.find((x) => x.id === id);
  if (g) g.favorite = !!on;
  return settings.favorites;
});
let pendingUpdate = null;
ipcMain.handle('update:check', async () => { if (updateJob) return updateState.label; if (process.env.COUCHDECK_FAKE_UPDATE && !app.isPackaged) return '9.9.9'; pendingUpdate = await updater.check(settings.updateFolder); return pendingUpdate ? pendingUpdate.label : null; });
// Only one update download at a time: a second "Install" just waits on the first one.
let updateJob = null;
let updateState = { active: false, label: '', pct: 0, text: '' };
function setUpdateState(patch) { updateState = { ...updateState, ...patch }; sendUi('update:progress', updateState); }
ipcMain.handle('update:state', () => updateState);
ipcMain.handle('update:install', async () => {
  if (updateJob) return updateJob;
  updateJob = (async () => {
    if (process.env.COUCHDECK_FAKE_UPDATE && !app.isPackaged) pendingUpdate = { label: '9.9.9', fake: true }; // test hook
    if (!pendingUpdate) pendingUpdate = await updater.check(settings.updateFolder);
    if (!pendingUpdate) throw new Error('No newer CouchDeck found');
    setUpdateState({ active: true, label: pendingUpdate.label, pct: 0, text: `Getting CouchDeck ${pendingUpdate.label} ready…` });
    if (pendingUpdate.fake) { for (let p = 0; p <= 100; p += 5) { setUpdateState({ text: 'Downloading CouchDeck 9.9.9…', pct: p }); await new Promise((r) => setTimeout(r, 300)); } throw new Error('Fake update finished'); }
    await updater.install(pendingUpdate, (text, pct) => setUpdateState(pct == null ? { text } : { text, pct }));
    return true;
  })();
  try { return await updateJob; } catch (e) {
    setUpdateState({ active: false, pct: 0, text: '' });
    updateJob = null;
    throw e;
  }
});
ipcMain.handle('lib:scanLog', () => [...library.scanLog]);
ipcMain.handle('lib:launch', async (_e, id) => {
  const g = games.find((x) => x.id === id);
  if (!g) throw new Error('Game not found');
  if (g.install) throw new Error(g.install.kind === 'uninstalling' ? 'Steam is removing it' : 'Steam is still installing it');
  endStartGuard();
  const child = await library.launch(g); // rejects with a readable message if the game can't start
  settings.recent[id] = Date.now();
  saveSettings();
  watchGame(g, child);
  if (settings.minimizeOnLaunch && win) setTimeout(() => { if (gameSession) win.minimize(); }, 1500);
  return true;
});

// ---------- coming back from a game ----------
// Windows often hands focus to Steam or the desktop when a game closes, and the controller only reaches the
// launcher while it has focus. So we watch the game and pull the launcher back to the front when it ends.
let gameSession = null;
const pollEvery = () => (extremeMode() ? 8000 : liteMode() ? 5000 : 3000);
function markRunning(s) {
  s.seenRunning = true;
  s.runningSince = Date.now();
  if (!s.firstSeen) s.firstSeen = s.runningSince; // for "Playing for 42 min" (runningSince restarts at each save)
}
// The game is over (or we stopped waiting for it): tell the launcher, which swaps Resume / Close game back to Play.
function endSession() {
  if (!gameSession) return;
  gameSession = null;
  syncPadMap();
  discord.setPlaying(null);
  sendUi('game:session', null);
}
function watchGame(game, child) {
  const s = { game, started: Date.now(), seenRunning: false, child: child || null };
  gameSession = s;
  bugreport.note('game', `started ${game.name} (${game.source || 'game'})`);
  discord.setPlaying(game, settings.discordPresence !== false); // "Playing <game> via CouchDeck" on Discord
  sendUi('game:session', { id: game.id, name: game.name });
  syncPadMap();
  if (child) {
    markRunning(s);
    child.once('exit', () => { s.childGone = true; if (gameSession === s) returnToLauncher(); });
    return;
  }
  // Games started through a launcher (Battle.net): watch for the game's own process instead.
  if (game.watchExe && game.watchExe.length && process.platform === 'win32') {
    const names = game.watchExe.map((n) => n.toLowerCase());
    const pollExe = () => {
      if (gameSession !== s) return;
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (gameSession !== s) return;
        const running = !err && String(out).toLowerCase().split(/\r?\n/).some((l) => names.includes((l.match(/^"([^"]+)"/) || [])[1]));
        if (running && !s.seenRunning) { markRunning(s); }
        if (s.seenRunning && !running) return returnToLauncher();
        if (!s.seenRunning && Date.now() - s.started > 600000) { endSession(); return; }
        setTimeout(pollExe, pollEvery());
      });
    };
    setTimeout(pollExe, pollEvery());
    return;
  }
  const steamId = game.id.startsWith('steam:') ? game.id.slice(6) : null;
  if (process.platform !== 'win32') return;
  if (!steamId) { watchByFolder(s); return; }
  // Steam sets HKCU\Software\Valve\Steam\RunningAppID while a game runs.
  const poll = () => {
    if (gameSession !== s) return;
    execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'RunningAppID'], { windowsHide: true }, (err, out) => {
      if (gameSession !== s) return;
      const m = !err && String(out).match(/RunningAppID\s+REG_DWORD\s+0x([0-9a-f]+)/i);
      const running = m ? parseInt(m[1], 16) : 0;
      if (running && !s.seenRunning) { markRunning(s); }
      if (s.seenRunning && !running) return returnToLauncher();
      // Gave up waiting for the game to start (cancelled, failed update...): stop watching after 10 minutes.
      if (!s.seenRunning && Date.now() - s.started > 600000) { endSession(); return; }
      setTimeout(poll, pollEvery());
    });
  };
  setTimeout(poll, pollEvery());
}
// Epic (without a known game program), Ubisoft, EA, Xbox, GOG and custom shortcuts: the game is running while a
// program from its install folder (or the shortcut's program) is. This is what counts their playtime and brings
// CouchDeck back when they close. The Windows helper does the looking, in one quick pass over the running programs.
function watchByFolder(s) {
  if (!gameproc.hasTargets(gameTargets(s))) return; // a web link or an unknown launcher: no way to tell when it ends
  let misses = 0;
  const poll = async () => {
    if (gameSession !== s) return;
    const list = winhelper.isReady() ? await gameProcs(s, { useHint: false }) : null;
    if (gameSession !== s) return;
    if (list) {
      const running = list.length > 0;
      if (running && !s.seenRunning) markRunning(s);
      misses = running ? 0 : misses + 1;
      // Two looks in a row, so a game that restarts itself (a launcher handing over to the game) isn't taken as closed.
      if (s.seenRunning && misses >= 2) return returnToLauncher();
    }
    if (!s.seenRunning && Date.now() - s.started > 600000) { endSession(); return; }
    setTimeout(poll, pollEvery());
  };
  setTimeout(poll, pollEvery());
}
// What to look for to find the game's programs (gameproc.js). Worked out once per game session.
function gameTargets(s) {
  if (s.targets) return s.targets;
  const l = s.game.launch || {};
  let shortcutTarget = '';
  if (l.type === 'exe' && /\.lnk$/i.test(l.path || '') && process.platform === 'win32') {
    try { shortcutTarget = shell.readShortcutLink(l.path).target || ''; } catch { /* not a readable shortcut */ }
  }
  s.targets = gameproc.targets(s.game, { childPath: s.child ? l.path : '', shortcutTarget });
  return s.targets;
}
// The game's running programs: [{ pid, path, window }], or null when that can't be told right now (the helper
// isn't running or didn't answer). useHint: also take the program whose window was in front when the quick menu
// opened, if nothing else is found (for games CouchDeck knows no folder for).
async function gameProcs(s, { useHint = true } = {}) {
  const t = gameTargets(s);
  if (process.platform === 'win32' && winhelper.isReady()) {
    const hint = useHint && s.window ? String(s.window) : '0';
    if (!gameproc.hasTargets(t) && hint === '0') return [];
    const r = await winhelper.request({ cmd: 'procs', dirs: t.dirs, paths: t.paths, names: t.names, hint });
    if (!r) return null;
    return gameproc.pick(r.list, t, { useHint });
  }
  // Without the helper (or away from Windows): only a game CouchDeck started itself.
  if (s.child && !s.childGone && s.child.pid) return [{ pid: s.child.pid, path: (s.game.launch || {}).path || '', window: true }];
  return process.platform === 'win32' ? null : [];
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// ---------- Close game ----------
// From the quick menu (or the game's page while it runs). First the polite way, like Alt+F4: the game's windows
// are asked to close, so it can save or ask "Quit?". If it's still open after a few seconds, the menu offers to
// force it closed (anything unsaved is lost) or go back to the game to answer it.
ipcMain.handle('game:closeCheck', async () => {
  const s = gameSession;
  if (!s) return { reason: 'nogame' };
  const list = await gameProcs(s);
  if (gameSession !== s) return { reason: 'nogame' };
  if (list === null) return { name: s.game.name, reason: 'helper' };
  return { name: s.game.name, what: gameproc.describe(list), reason: list.length ? '' : 'notfound' };
});
ipcMain.handle('game:close', (_e, how) => closeGame(['force', 'wait'].includes(how) ? how : 'polite'));
// Resolves with 'closed', 'stuck' (still open after the wait), 'notfound', 'helper' (can't look right now) or 'nogame'.
async function closeGame(how) {
  const s = gameSession;
  if (!s) return 'nogame';
  if (s.closeJob) return s.closeJob; // a second press while it's already closing waits for the same answer
  const done = () => {
    const mins = s.firstSeen ? Math.round((Date.now() - s.firstSeen) / 60000) : 0;
    if (gameSession === s) returnToLauncher();
    if (quickVisible()) { quickWin.webContents.send('quick:hide'); quickPrevWindow = null; hideQuickMenu(); }
    sendUi('toast', { text: mins >= 1 ? `Closed ${s.game.name}. You played ${playedText(mins)} this time` : `Closed ${s.game.name}`, ms: 5000 });
    return 'closed';
  };
  s.closeJob = (async () => {
    let pids = s.closePids || [];
    if (how !== 'wait' || !pids.length) {
      const list = await gameProcs(s);
      if (gameSession !== s) return done();
      if (list === null) return 'helper';
      if (!list.length) return 'notfound';
      // Programs with a window are the game itself; done once they're gone (a launcher stub or crash reporter
      // without a window can linger a moment longer).
      const windowed = list.filter((x) => x.window);
      pids = (windowed.length ? windowed : list).map((x) => Number(x.pid));
      s.closePids = pids;
      bugreport.note('game', `${how === 'force' ? 'force closing' : 'closing'} ${s.game.name} (${gameproc.describe(list)})`);
      const all = list.map((x) => Number(x.pid));
      if (process.platform !== 'win32') for (const pid of all) { try { process.kill(pid, how === 'force' ? 'SIGKILL' : 'SIGTERM'); } catch { /* gone */ } }
      else if (how === 'force') await new Promise((r) => execFile('taskkill', ['/F', '/T', ...all.flatMap((p) => ['/PID', String(p)])], { windowsHide: true }, () => r()));
      else await winhelper.request({ cmd: 'closewin', pids: all });
    }
    const until = Date.now() + (how === 'force' ? 5000 : 8000);
    while (Date.now() < until) {
      await wait(500);
      if (gameSession !== s) return done(); // the game's own watch saw it end
      if (!pids.some(pidAlive)) break;
    }
    if (gameSession === s && pids.some(pidAlive)) return 'stuck';
    return done();
  })().finally(() => { s.closeJob = null; });
  return s.closeJob;
}
function playedText(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
// While a game runs, performance mode makes CouchDeck nearly idle: web tabs are unloaded (they reopen the next
// time the browser is shown), the launcher page stops reading the controller and pauses its animations, and
// only the small "has the game closed?" check keeps running.
let gameMode = null; // { at, lite }
let suspendedTabs = null; // [{ url, ctlMode }] while unloaded
function enterGameMode() {
  if (gameMode) return;
  const lite = liteMode();
  gameMode = { at: Date.now(), lite };
  for (const t of [...tabs, discordTab]) popIn(t); // no mini player on top of the game
  if (win && !win.isDestroyed()) win.webContents.send('game:state', { running: true, lite });
  if (!lite) return;
  if (discordTab && win) { win.contentView.removeChildView(discordTab.view); if (activeTab === discordTab) activeTab = null; }
  if (tabs.length) {
    suspendedTabs = {
      list: tabs.map((t) => ({ url: t.view ? t.view.webContents.getURL() : (t.sleep && t.sleep.url), title: t.view ? t.view.webContents.getTitle() : (t.sleep && t.sleep.title), favicon: t.favicon, ctlMode: t.ctlMode })),
      active: tabs.indexOf(activeTab),
    };
    for (const t of [...tabs]) {
      if (!t.view) continue;
      if (win) win.contentView.removeChildView(t.view);
      t.view.webContents.close();
    }
    tabs.length = 0;
    activeTab = null;
    pushTabState();
  }
  // Discord is never unloaded, even in performance mode: voice chat has to keep working during games.
  if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
}
function exitGameMode() {
  if (!gameMode) return;
  gameMode = null;
  if (win && !win.isDestroyed()) {
    win.webContents.setBackgroundThrottling(false);
    win.webContents.send('game:state', { running: false });
  }
}
// Only the tab you were on loads again; the others come back asleep (title and icon kept) and load when you
// switch to them, instead of every page loading at once the moment the browser opens after a game.
// allAsleep: a link is about to open in a new tab in front, so none of them needs to load now.
function restoreTabs({ allAsleep = false } = {}) {
  if (!suspendedTabs) return false;
  const { list, active } = suspendedTabs;
  suspendedTabs = null;
  const keep = list.map((t, i) => ({ ...t, wasActive: i === active })).filter((t) => /^https?:/i.test(t.url || ''));
  if (!keep.length) return false;
  const front = keep.find((t) => t.wasActive) || keep[keep.length - 1];
  const base = tabs.length;
  for (const t of keep) {
    if (t === front && !allAsleep) continue;
    tabs.push({ id: nextTabId++, view: null, pinned: false, sleep: { url: t.url, title: t.title || '' }, favicon: t.favicon || null, ctlMode: t.ctlMode });
  }
  if (allAsleep) { pushTabState(); return true; }
  const tab = createTab(front.url);
  if (front.ctlMode) tab.ctlMode = front.ctlMode;
  // createTab adds the tab at the end; put it back where it was.
  const at = keep.indexOf(front);
  tabs.splice(tabs.indexOf(tab), 1);
  tabs.splice(base + at, 0, tab);
  pushTabState();
  return true;
}
// Time played is counted from when we saw the game running until it closed (only for games we can watch).
// quiet: a save partway through a game (see the 5-minute save below); the launcher hears about it at the end.
function recordPlaytime(s, { quiet = false } = {}) {
  if (!s || !s.runningSince) return;
  const secs = Math.round((Date.now() - s.runningSince) / 1000);
  if (secs < 20 || secs > 86400) return;
  const id = s.game.id;
  settings.playtime = settings.playtime || {};
  settings.playtime[id] = (settings.playtime[id] || 0) + secs;
  const g = games.find((x) => x.id === id);
  // Steam keeps its own total, but only writes it to disk now and then. Until it has caught up, the time
  // CouchDeck counted is added on top, so the game page doesn't show the total from before this session.
  if (g && g.storePlaytime) {
    settings.playtimeExtra = settings.playtimeExtra || {};
    const had = settings.playtimeExtra[id];
    const e = had && had.base === g.storePlaytime ? had : { base: g.storePlaytime, add: 0 };
    e.add += secs;
    settings.playtimeExtra[id] = e;
  }
  saveSettings();
  if (g) g.playtime = shownPlaytime(g);
  if (!quiet) sendUi('lib:playtime', { id, playtime: g ? g.playtime : settings.playtime[id] });
}
// The total shown for a game: the larger of the store's own count and CouchDeck's, plus, for Steam, what
// CouchDeck counted since Steam last saved its total.
function shownPlaytime(g) {
  let t = Math.max(g.storePlaytime || 0, (settings.playtime || {})[g.id] || 0);
  const extra = (settings.playtimeExtra || {})[g.id];
  if (extra) {
    if ((g.storePlaytime || 0) > extra.base) delete settings.playtimeExtra[g.id]; // Steam has saved a newer total
    else t = Math.max(t, extra.base + extra.add);
  }
  return t;
}
// ---------- Guide button quick menu ----------
// The Guide button comes from the Windows helper (Chromium doesn't report it), so it also works while a game is
// in front: CouchDeck comes forward with the quick menu open, and "Resume game" hands the screen back.
let lastGuide = 0;
function startHelper() {
  winhelper.on((msg) => {
    if (msg.type === 'guide') {
      if (Date.now() - lastGuide < 600) return;
      lastGuide = Date.now();
      openQuickMenu();
    } else if (msg.type === 'chord') {
      // View + Menu held: only while a game (or anything else) is in front; inside CouchDeck the Menu button has it.
      if (win && !win.isDestroyed() && !win.isFocused()) openQuickMenu();
    } else if (msg.type === 'guidehold') {
      // Guide held for a second: Power options with Sleep picked, like a console's power menu.
      bugreport.note('quick', 'Guide button held: power options');
      openPowerMenu();
    } else if (msg.type === 'appkeyboard') openDiscordKeyboard();
    else if (msg.type === 'ready') { syncDiscordDrive(); syncPadMap(); }
    else if (msg.type === 'shotcombo') { if (settings.screenshotCombo !== false && win && !win.isDestroyed() && !win.isFocused() && !quickVisible()) takeScreenshot('combo'); }
    else if (msg.type === 'boxwin' || msg.type === 'boxgone') steaminstall.helperEvent(msg);
    else if (msg.type === 'battery') sendUi('quick:battery', msg.value || '');
    else if (msg.type === 'audio') { sendUi('quick:audio', msg); if (bt && msg.outputs) bt.audio(msg.outputs); }
    else if (msg.type === 'buttons') quickButtons(Number(msg.value) || 0);
    else if (msg.type === 'focused') {
      if (msg.previous && msg.previous !== '0' && !quickPrevWindow && quickWin && !quickWin.isDestroyed() && msg.previous !== nativeHandle(quickWin) && msg.previous !== nativeHandle(win)) {
        quickPrevWindow = msg.previous;
        if (gameSession) gameSession.window = msg.previous; // the game's window, for "Resume game" later
      }
    }
    else if (msg.type === 'error' && DEV) console.warn('helper:', msg.message);
  });
  if (DEV && process.env.COUCHDECK_FAKE_HELPER) winhelper.startFake(); else winhelper.start(USER_DATA());
}

// ---------- Bluetooth pairing (quick menu > Pair a Bluetooth device) ----------
// Its own PowerShell process, started only for a quick "is there Bluetooth?" check and while the pairing screen is
// open (see bluetooth.js). Device names stay out of the log: bug reports can end up on GitHub.
let bt = null;
function startBluetooth() {
  if (bt) return;
  const fake = DEV && !!process.env.COUCHDECK_FAKE_HELPER;
  bt = bluetooth.create({
    transport: fake ? bluetooth.fakeTransport({ addOutput: winhelper.fakeAddOutput }) : bluetooth.powershellTransport(USER_DATA(), (t) => bugreport.note('bluetooth', t)),
    push: (snap) => sendUi('bt:update', snap),
    askAudio: () => winhelper.send({ cmd: 'audio' }),
    log: (t) => bugreport.note('bluetooth', t),
    throttleMs: () => (extremeMode() ? 1500 : 500),
  });
  // Extreme performance mode: no background check; the quick menu asks the first time it opens.
  if (!extremeMode()) setTimeout(() => { if (!gameSession) bt.check(); }, fake ? 500 : 45000);
}
ipcMain.handle('bt:state', () => (bt ? bt.snapshot() : null));
ipcMain.on('bt:open', () => { startBluetooth(); bugreport.note('bluetooth', 'pairing screen opened'); bt.open(); });
ipcMain.on('bt:close', () => { if (bt) bt.close(); });
ipcMain.on('bt:pair', (_e, id) => { if (bt) bt.pair(String(id)); });
ipcMain.on('bt:confirm', (_e, yes) => { if (bt) bt.confirm(!!yes); });
ipcMain.on('bt:cancel', () => { if (bt) bt.cancel(); });
ipcMain.on('bt:forget', (_e, id) => { if (bt) bt.forget(String(id)); });
ipcMain.on('bt:radioOn', () => { if (bt) bt.radioOn(); });
ipcMain.on('bt:dismiss', () => { if (bt) bt.dismiss(); });
// The quick menu is its own small see-through window that floats over the game (or CouchDeck), so opening it
// no longer pulls the whole launcher to the front.
let quickWin = null;
// The quick menu opens on the screen CouchDeck itself is on (a TV that isn't the main display, say), not always on
// the main display. While CouchDeck is minimized for a game, the last screen it was seen on is used.
let launcherDisplayId = null;
function noteLauncherDisplay() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  try { launcherDisplayId = require('electron').screen.getDisplayMatching(win.getBounds()).id; } catch { /* keep the last one */ }
}
function launcherDisplay() {
  const { screen } = require('electron');
  return (launcherDisplayId != null && screen.getAllDisplays().find((x) => x.id === launcherDisplayId)) || screen.getPrimaryDisplay();
}
function quickArea() { return launcherDisplay().bounds; }
function createQuickWin() {
  // Covers the whole screen, like Steam's overlay: the game stays visible, dimmed, behind the menu.
  const area = quickArea();
  quickWin = new BrowserWindow({
    x: area.x, y: area.y, width: area.width, height: area.height,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, show: false, hasShadow: false, title: 'CouchDeck quick menu',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  quickWin.setMenu(null);
  quickWin.setAlwaysOnTop(true, 'screen-saver');
  quickWin.webContents.on('will-navigate', (e) => e.preventDefault());
  quickWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  logLauncherConsole(quickWin.webContents, 'quick menu');
  quickWin.loadFile(path.join(__dirname, '..', 'renderer', 'quick.html'));
  if (FAKEPAD) setupFakePad(quickWin);
  // Clicked away / alt-tabbed. Not while a game runs: there the menu never takes focus (the controller reaches it
  // through the helper), and a game grabbing focus back used to hide it the moment it appeared.
  quickWin.on('blur', () => {
    if (!quickVisible() || DEV_KEEP_QUICK || gameSession || Date.now() - quickOpenedAt < 1500 || Date.now() < quickHoldUntil) return;
    quickWin.webContents.send('quick:hide'); quickWin.hide();
  });
  quickWin.on('closed', () => { quickWin = null; });
  quickWin.on('hide', () => winhelper.send({ cmd: 'stream', value: false }));
  return new Promise((r) => quickWin.webContents.once('did-finish-load', r));
}
const DEV_KEEP_QUICK = !!SCREENSHOT; // tests have no real focus to lose
function quickVisible() { return !!(quickWin && !quickWin.isDestroyed() && quickWin.isVisible()); }
let quickOpenedAt = 0;
let quickHoldUntil = 0; // Discord's Mute / Deafen keys briefly put Discord in front: the menu stays open meanwhile
let quickPrevWindow = null; // the window (usually the game) that had focus before the quick menu opened
function nativeHandle(w) {
  try { const b = w.getNativeWindowHandle(); return String(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0)); } catch { return '0'; }
}
let quickTopTimer = null;
let launcherQuick = false; // the quick menu is showing inside the launcher (Settings > Quick menu in games: Switch to CouchDeck)
async function openQuickMenu() {
  if (quickVisible()) { quickWin.webContents.send('quick:hide'); hideQuickMenu(); return; }
  // CouchDeck already in front (checked before it's brought forward): if its own quick menu is showing, the Guide
  // button closes it, the same as B. It used to open it again instead.
  const launcherInFront = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
  // For "Report a bug": was a game in front (rather than CouchDeck) when the quick menu was asked for?
  // (Pressing it again while the quick menu inside CouchDeck is up keeps the first answer: CouchDeck is in front by then.)
  const overNow = !!gameSession && !!win && !win.isDestroyed() && (win.isMinimized() || !win.isVisible() || !win.isFocused());
  quickOverGame = overNow || (launcherQuick && quickOverGame && !!gameSession);
  const closing = launcherQuick && launcherInFront && (settings.quickMenuMode === 'launcher' || extremeMode());
  bugreport.note('quick', closing ? 'Guide button: closing the quick menu' : `quick menu opened${quickOverGame ? ' over ' + gameSession.game.name : ''}`);
  // Extreme performance mode always uses this one: no second (see-through, full-screen) window to keep in memory.
  if (settings.quickMenuMode === 'launcher' || extremeMode()) {
    // 0.2.3 style: bring the whole launcher forward with its own quick menu. Works over any game, including
    // exclusive fullscreen ones that no overlay window can cover; the game may minimize while it's open.
    launcherQuick = true;
    bringLauncherForward();
    sendUi('quick:open-launcher', { toggle: launcherInFront });
    return;
  }
  if (!quickWin || quickWin.isDestroyed()) {
    const askedAt = Date.now();
    await createQuickWin();
    // Guide held while the menu window was still being made (first use on a slow PC): Power options won.
    if (powerAskedAt >= askedAt) return;
  }
  quickOpenedAt = Date.now();
  quickPrevWindow = null;
  quickWin.setBounds(quickArea()); // screens or resolution may have changed since it was made
  quickWin.setAlwaysOnTop(true, 'screen-saver');
  quickWin.show(); quickWin.moveTop(); quickWin.focus(); quickWin.webContents.focus();
  // Windows refuses focus to a background app, so the helper hands it over (and remembers the game's window
  // so it gets focus back on close). Over a game, keep the menu on top while it's open too.
  winhelper.send({ cmd: 'focus', value: nativeHandle(quickWin), force: !!gameSession });
  if (gameSession) {
    clearInterval(quickTopTimer);
    quickTopTimer = setInterval(() => {
      if (!quickVisible()) { clearInterval(quickTopTimer); quickTopTimer = null; return; }
      quickWin.setAlwaysOnTop(true, 'screen-saver'); quickWin.moveTop();
    }, 500);
  }
  quickWin.webContents.send('quick:open', { inGame: !!gameSession, theme: settings.theme });
  quickPrevBits = -1;
  winhelper.send({ cmd: 'stream', value: true });
}
// XInput button bits from the helper -> quick menu presses (Guide is handled separately).
const XBITS = [[0x1, 'up'], [0x2, 'down'], [0x4, 'left'], [0x8, 'right'], [0x10, 'start'], [0x20, 'select'], [0x1000, 'a'], [0x2000, 'b'], [0x4000, 'x'], [0x8000, 'y']];
let quickPrevBits = -1;
function quickButtons(bits) {
  if (!quickVisible()) return;
  if (quickPrevBits < 0) { quickPrevBits = bits; return; } // buttons already down when the menu opened don't count
  for (const [bit, name] of XBITS) {
    const now = !!(bits & bit), was = !!(quickPrevBits & bit);
    if (now !== was) quickWin.webContents.send('quick:pad', { name, down: now });
  }
  quickPrevBits = bits;
}
function hideQuickMenu() {
  if (!quickVisible()) return;
  quickWin.hide();
  // Opened over the Discord app (no game): back to Discord, not to CouchDeck.
  if (!gameSession && DEV && standinFront && fakeDiscordWin) { fakeDiscordShow(); quickPrevWindow = null; return; } // test hook
  if (!gameSession && quickPrevWindow && quickPrevWindow === dappLastWindow) {
    winhelper.send({ cmd: 'appfront', window: quickPrevWindow, force: false });
    quickPrevWindow = null;
    return;
  }
  // Give the game its focus back.
  if (gameSession && quickPrevWindow) winhelper.send({ cmd: 'focus', value: quickPrevWindow });
  quickPrevWindow = null;
  // Not in a game: hand the controller back to CouchDeck. In a game, Windows gives focus back to the game.
  if (!gameSession && win && !win.isDestroyed() && !win.isMinimized()) {
    win.focus();
    // Back to whatever had the controller: the web page when the browser or Discord is showing, else the menus.
    // (Focusing the menus while a page was on screen left the page without the controller.)
    if (browserVisible && activeTab) activeTab.view.webContents.focus(); else win.webContents.focus();
  }
}
function bringLauncherForward() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show(); win.moveTop(); win.focus(); focusCurrent();
  setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 800);
}
// Give keyboard/controller focus to what's on screen: the web page (browser or Discord) or the menus.
function focusCurrent() {
  if (!win || win.isDestroyed()) return;
  if (browserVisible && activeTab) activeTab.view.webContents.focus(); else win.webContents.focus();
}
ipcMain.on('quick:close', () => hideQuickMenu());
ipcMain.on('quick:goto', (_e, view) => {
  standinFront = false;
  if (quickVisible()) quickWin.hide();
  bringLauncherForward();
  sendUi('quick:goto', view === 'power' ? 'power' : 'home');
});
// Power options from the controller (Guide held), from anywhere: over a game, the quick menu or CouchDeck itself.
let powerAskedAt = 0;
function openPowerMenu() {
  powerAskedAt = Date.now();
  if (quickVisible()) { quickPrevWindow = null; quickWin.hide(); }
  launcherQuick = false;
  endStartGuard();
  bringLauncherForward();
  sendUi('quick:goto', 'power-sleep');
}
ipcMain.on('pad:guide', () => { if (Date.now() - lastGuide < 600) return; lastGuide = Date.now(); openQuickMenu(); });
// The helper and Discord status stop only once the uninstaller has really started (a failed uninstall used to leave
// the Guide button dead until CouchDeck was restarted).
ipcMain.handle('app:uninstall', async () => { await uninstaller.uninstall({ shortcut: settings.desktopShortcutMade && settings.desktopShortcutMade.file }); steaminstall.stop(); winhelper.stop(); discord.stop(); if (bt) bt.stop(); return true; });
ipcMain.handle('discord:available', () => discord.available());
ipcMain.handle('stream:status', () => ({ error: steamstream.lastError(), account: !!steamstream.steamAccount(library.steamRoots()) }));

// ---------- Wake my PC: Wake on LAN for the PC that Steam streams from (see wol.js) ----------
// Nothing here runs by itself: only while the launcher waits for a wake, looks for the PC in Settings, or once per
// run right after a Stream game starts (to learn the PC when none is saved), so Extreme performance mode is unaffected.
const wakePc = () => (settings.wakePc && wol.parseMac(settings.wakePc.mac) ? settings.wakePc : null);
function wakeView() {
  const p = wakePc();
  return p ? { name: p.name || p.ip || p.mac, ip: p.ip || null, mac: wol.parseMac(p.mac), auto: p.auto !== false } : null;
}
function saveWakePc(pc) { settings.wakePc = pc; saveSettings(); }
let wolFinding = null; // one look around the network at a time (Settings and the after-stream look can overlap)
function wolFind() {
  if (!wolFinding) wolFinding = wol.findSteamPcs().finally(() => { wolFinding = null; });
  return wolFinding;
}
ipcMain.handle('wol:status', () => wakeView());
ipcMain.handle('wol:set', (_e, pc) => {
  if (!pc) { saveWakePc(null); bugreport.note('wake', 'PC to wake forgotten'); return null; }
  const mac = wol.parseMac(pc.mac);
  if (!mac) throw new Error('That isn\'t a network card address. It looks like AA:BB:CC:DD:EE:FF (12 letters and numbers)');
  const old = wakePc();
  const same = !!old && wol.parseMac(old.mac) === mac;
  saveWakePc({
    mac,
    ip: wol.isIpv4(pc.ip) ? pc.ip : same ? old.ip || null : null,
    name: String(pc.name || '').trim().slice(0, 60) || (same ? old.name || '' : ''),
    auto: old ? old.auto !== false : true,
  });
  bugreport.note('wake', `PC to wake set${pc.ip ? '' : ' by hand'}`);
  return wakeView();
});
ipcMain.handle('wol:auto', (_e, on) => { const p = wakePc(); if (p) saveWakePc({ ...p, auto: !!on }); return wakeView(); });
ipcMain.handle('wol:wake', async () => {
  const p = wakePc();
  if (!p) throw new Error('No PC to wake is set up yet');
  const n = await wol.sendWake(p.mac, { ip: p.ip });
  bugreport.note('wake', `wake signal sent (${n} packets)`);
  return true;
});
// 'steam' (awake, Steam open), 'awake' (Steam not open yet) or 'asleep'. `look`: also look for the PC's card around the
// network, in case the router gave it a new address while it slept (and remember the new one).
ipcMain.handle('wol:check', async (_e, opts) => {
  const p = wakePc();
  if (!p) return 'asleep';
  const r = await wol.check(p, { look: !!(opts && opts.look) }, { findSteamPcs: wolFind });
  if (r.moved && wakePc() === p) saveWakePc({ ...p, ip: r.ip });
  return r.state;
});
ipcMain.handle('wol:find', async (_e, opts) => {
  const steam = (await wolFind()).filter((x) => x.mac);
  const all = opts && opts.all ? await wol.allDevices() : [];
  return { steam, all };
});
// Right after a Stream game starts with no PC saved: the PC streaming it is awake with Steam open now, so look for it
// once. Exactly one Steam PC on the network: that's the one, saved for next time. More than one: you pick in Settings.
let wolLearned = false;
ipcMain.on('wol:learn', () => {
  if (wolLearned || wakePc()) return;
  wolLearned = true;
  setTimeout(async () => {
    try {
      const pcs = (await wolFind()).filter((x) => x.mac);
      if (wakePc()) return;
      if (pcs.length === 1) {
        saveWakePc({ mac: pcs[0].mac, ip: pcs[0].ip, name: pcs[0].name || '', auto: true });
        bugreport.note('wake', 'learned the PC to wake after a stream started');
        sendUi('toast', { text: `CouchDeck will wake ${pcs[0].name || 'your streaming PC'} before streaming from now on (Settings > Steam games to stream)`, ms: 9000 });
      } else if (pcs.length > 1) {
        sendUi('toast', { text: 'Found more than one PC with Steam. To have CouchDeck wake yours before streaming, pick it in Settings > Steam games to stream > PC to wake', ms: 9000 });
      }
    } catch { /* no network: try again next run */ }
  }, 8000);
});
ipcMain.handle('lib:steamPage', (_e, id) => { const g = games.find((x) => x.id === id); if (g && g.steamPage) { endStartGuard(); shell.openExternal(g.steamPage); } return !!g; });
// Install / uninstall a Steam game: Steam's own box, driven with the controller (see steaminstall.js).
ipcMain.handle('steam:box', async (_e, kind, id) => {
  if (kind !== 'install' && kind !== 'uninstall') return 'nobox';
  const g = games.find((x) => x.id === id);
  if (!g || !steaminstall.appidOf(id)) return 'nobox';
  if (kind === 'install' && !g.stream) return 'nobox'; // only games Steam says you own and aren't on this PC
  if (kind === 'uninstall' && (g.source !== 'Steam' || g.stream || (g.install && g.install.kind === 'uninstalling'))) return 'nobox';
  endStartGuard();
  bugreport.note('steam', `${kind} ${g.name}`);
  return steaminstall.ask(kind, id, g.name);
});
steaminstall.init({
  helper: (cmd) => winhelper.send(cmd),
  openUrl: (url) => {
    if (DEV && process.env.COUCHDECK_FAKE_STEAM_URL) { console.log('STEAMURL', url); return; } // test hook: no real Steam
    shell.openExternal(url).catch(() => {});
  },
  stepAside: () => { if (win && !win.isDestroyed()) win.minimize(); },
  // The box closed: CouchDeck back in front (Steam may have opened its main window behind the box).
  comeBack: () => {
    if (!win || win.isDestroyed()) return;
    bringLauncherForward();
    if (winhelper.isReady()) winhelper.send({ cmd: 'focus', value: nativeHandle(win) });
  },
  onChange: (c) => { bugreport.note('steam', `${c.name || c.appid}: ${c.kind}${c.pct != null ? ' ' + c.pct + '%' : ''}`); sendUi('steam:change', c); },
  pollEvery: () => (gameSession ? 15000 : extremeMode() ? 8000 : liteMode() ? 5000 : 3000),
  log: (t) => bugreport.note('steam', t),
  // Is Steam running and signed in? (Test hook: COUCHDECK_FAKE_STEAM_UP=ms pretends Steam takes that long to start.)
  steamState: () => {
    if (DEV && process.env.COUCHDECK_FAKE_STEAM_UP) {
      const t0 = fakeSteamStart || (fakeSteamStart = Date.now());
      const up = Date.now() - t0 >= Number(process.env.COUCHDECK_FAKE_STEAM_UP);
      return Promise.resolve({ running: up, signedIn: up });
    }
    return library.steamActive();
  },
  notify: (text) => sendUi('toast', { text, ms: 20000, pulse: true }),
});
let fakeSteamStart = 0;
ipcMain.handle('quick:state', async () => {
  // A first answer, or a fresh look after a "no Bluetooth" (a USB adapter plugged in later). Extreme performance mode
  // starts nothing extra while you play: the entry shows, and Bluetooth is looked at only when you open it.
  let radio = bt ? bt.radio() : null;
  if (bt && !extremeMode()) bt.check();
  else if (bt && (radio === null || radio === 'error')) radio = 'unknown';
  const w = wakeView();
  const since = gameSession && gameSession.firstSeen;
  return { inGame: !!gameSession, game: gameSession ? gameSession.game.name : null, gameId: gameSession ? gameSession.game.id : null, playingMins: since ? Math.floor((Date.now() - since) / 60000) : null, helper: winhelper.isReady(), bt: radio, wake: w ? w.name : null, discordApp: await discordAppQuick(), sleepAt: sleepTimer ? sleepTimer.at : null };
});
ipcMain.handle('quick:helperLog', () => {
  const f = winhelper.logPath();
  try { return f ? require('fs').readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean) : []; } catch { return []; }
});
ipcMain.on('quick:audio', () => winhelper.send({ cmd: 'audio' }));
ipcMain.on('quick:battery', () => winhelper.send({ cmd: 'battery' }));
ipcMain.on('quick:volume', (_e, v) => winhelper.send({ cmd: 'volume', value: Math.max(0, Math.min(1, Number(v) || 0)) }));
ipcMain.on('quick:mute', (_e, v) => winhelper.send({ cmd: 'mute', value: !!v }));
ipcMain.on('quick:output', (_e, id) => winhelper.send({ cmd: 'output', value: String(id) }));
// Back to the game: step aside so Windows gives the game the screen again.
// "Resume game": put the running game back in front, even if CouchDeck was opened over it (to browse, Discord...).
ipcMain.on('quick:resume', () => {
  launcherQuick = false;
  const target = (gameSession && gameSession.window) || quickPrevWindow;
  if (quickVisible()) { quickPrevWindow = null; quickWin.hide(); }
  if (!gameSession) { hideQuickMenu(); return; }
  // Step the launcher aside (Windows then hands the screen to the window behind it, normally the game)...
  if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.minimize();
  // ...and if we know the game's window, bring that one back explicitly (restores it if it was minimized).
  if (target) setTimeout(() => winhelper.send({ cmd: 'focus', value: target }), 150);
});
ipcMain.on('quick:launcher-closed', () => { launcherQuick = false; });

// ---------- The Discord app ----------
// When the Discord desktop app is on this PC (today's app, PTB or Canary, or any Discord that Windows opens
// discord:// links with, like the coming Rust rebuild), Discord opens as that app instead of the web page: the Home
// tile and the quick menu start it or bring it to the front, the controller works its window (winhelper.js, CDApp:
// pointer, clicks, Discord's own shortcut keys), Y opens CouchDeck's keyboard to type into it, and the quick menu
// presses Discord's own Mute and Deafen keys. The Xbox button still opens the quick menu over it, as over a game.
// No login, token or Discord API: CouchDeck only starts the program, finds its window and presses keys.
// Settings > Discord opens: Web page goes back to the web page inside CouchDeck.
let dapp = null;        // where the app is (discordapp.js), or null
let dappLooked = 0;     // when it was last looked for
let dappLooking = null;
let dappLastWindow = null; // Discord's window, as last seen (the quick menu goes back to it when it was opened over it)
const discordAppMode = () => !!dapp && settings.discordOpens !== 'web';
function dappView() { return { found: !!dapp, name: dapp ? dapp.name : '', how: dapp ? dapp.how : '', mode: discordAppMode(), controller: settings.discordController !== false }; }
function findDiscordApp(force) {
  if (dappLooking) return dappLooking;
  if (!force && Date.now() - dappLooked < 60000) return Promise.resolve(dapp);
  dappLooking = discordApp.findOnPc({ custom: typeof settings.discordAppPath === 'string' ? settings.discordAppPath : '', fake: DEV && !!process.env.COUCHDECK_FAKE_DISCORD })
    .catch(() => null)
    .then((d) => {
      const was = JSON.stringify(dappView());
      dapp = d; dappLooked = Date.now(); dappLooking = null;
      if (JSON.stringify(dappView()) !== was) bugreport.note('discord', d ? `Discord app found (${d.name}, ${d.how})` : 'no Discord app found');
      syncDiscordDrive();
      if (!discordSectionOn() && discordTab) closeDiscord(); // the app took over: the web page stops running unseen
      sendUi('dapp:changed', dappView());
      return dapp;
    });
  return dappLooking;
}
function syncDiscordDrive() {
  winhelper.send({ cmd: 'app', names: dapp ? dapp.names : [], drive: discordAppMode() && settings.discordController !== false });
}
async function dappWindow(ms = 1500) {
  if (!winhelper.isReady()) return null;
  const w = await winhelper.request({ cmd: 'appwin' }, ms);
  if (w && w.window && w.window !== '0') dappLastWindow = w.window;
  return w;
}
// For the quick menu: null when Discord doesn't open as the app, else whether it's running (Mute and Deafen show then).
async function discordAppQuick() {
  if (!discordAppMode()) return null;
  const w = await dappWindow(800);
  return { running: !!(w && w.running) };
}
let dappOpening = null;
function openDiscordApp() {
  if (!dappOpening) dappOpening = doOpenDiscordApp().finally(() => { dappOpening = null; });
  return dappOpening;
}
async function doOpenDiscordApp() {
  const d = await findDiscordApp(true);
  if (!d) return 'notfound';
  endStartGuard(); // CouchDeck's start-up must not pull itself back in front of Discord
  bugreport.note('discord', 'opening the Discord app');
  if (d.fake) { fakeDiscordShow(); return 'opened'; }
  let w = await dappWindow();
  // Started again even when it runs: that's what brings it up from the tray, and it does nothing more.
  if (!w || w.window === '0') {
    if (!discordApp.launch(d)) return 'failed';
    if (!winhelper.isReady()) return 'opened'; // it shows itself; nothing to wait for
    // Discord checks for updates first (a small window), then its own window shows: wait up to 30 seconds.
    for (let i = 0; i < 60; i++) {
      await wait(500);
      w = await dappWindow();
      if (w && w.window !== '0') break;
    }
    if (!w || w.window === '0') return 'slow';
  }
  // Over a game, the game is stepped aside (like Alt+Tab) if it still covers Discord.
  const r = await winhelper.request({ cmd: 'appfront', window: w.window, max: true, force: !!gameSession }, 4000);
  return r && r.ok ? 'opened' : 'behind';
}
ipcMain.handle('dapp:state', async () => { await findDiscordApp(false); return dappView(); });
ipcMain.handle('dapp:look', async () => { await findDiscordApp(true); return dappView(); });
ipcMain.handle('dapp:open', () => openDiscordApp());
ipcMain.handle('dapp:pick', async () => {
  const { dialog } = require('electron');
  endStartGuard();
  const r = await dialog.showOpenDialog(win, { title: 'Choose the Discord program', properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe'] }] });
  if (win && !win.isDestroyed()) win.focus();
  if (r.canceled || !r.filePaths.length) return dappView();
  settings.discordAppPath = r.filePaths[0];
  saveSettings();
  await findDiscordApp(true);
  return dappView();
});
// Quick menu: open Discord (the menu goes away first), and Discord's Mute / Deafen keys.
ipcMain.on('quick:discord', () => {
  if (quickVisible()) { quickPrevWindow = null; quickWin.hide(); }
  launcherQuick = false;
  openDiscordApp().then((r) => { if (r !== 'opened') discordOpenProblem(r); });
});
function discordOpenProblem(r) {
  const text = { notfound: 'CouchDeck can\'t find the Discord app on this PC', slow: 'Discord is still starting. It shows up by itself when it\'s ready', failed: 'Windows didn\'t start Discord. Try once more', behind: 'Discord is open, behind CouchDeck' }[r];
  if (text) sendUi('toast', text);
}
ipcMain.handle('dapp:keys', async (_e, which) => {
  if (!['mute', 'deafen'].includes(which) || !discordAppMode()) return 'off';
  if (!winhelper.isReady()) return 'helper';
  const back = quickVisible() ? nativeHandle(quickWin) : (win && !win.isDestroyed() && win.isFocused() ? nativeHandle(win) : '0');
  quickHoldUntil = Date.now() + 2500;
  const r = await winhelper.request({ cmd: 'appkeys', keys: which, back }, 4000);
  // The see-through menu over a game: keep it on top once Discord has had its keypress.
  if (quickVisible()) { quickWin.setAlwaysOnTop(true, 'screen-saver'); quickWin.moveTop(); }
  bugreport.note('discord', `${which} pressed in Discord (${r ? r.how : 'no answer'})`);
  return r ? r.how : 'helper';
});
// Y in Discord: CouchDeck comes forward with its keyboard over a picture of Discord; the text is typed into Discord's
// chat bar and left there unsent (Menu in Discord sends it, as Discord's Enter).
let dappTyping = null;
// Test hook (demo videos, running from source with COUCHDECK_FAKE_DISCORD_WIN=<page.html>): a labelled stand-in
// window in place of the Discord app, which can't run in a Linux cloud machine.
let fakeDiscordWin = null;
let standinFront = false;
function fakeDiscordShow() {
  const page = DEV && process.env.COUCHDECK_FAKE_DISCORD_WIN;
  if (!page) return;
  standinFront = true;
  if (!fakeDiscordWin || fakeDiscordWin.isDestroyed()) {
    const b = win.getBounds();
    fakeDiscordWin = new BrowserWindow({ ...b, frame: false, show: false, backgroundColor: '#1e1f22', title: 'Discord stand-in' });
    fakeDiscordWin.loadFile(page);
    fakeDiscordWin.once('ready-to-show', () => { fakeDiscordWin.show(); fakeDiscordWin.focus(); });
  } else { fakeDiscordWin.show(); fakeDiscordWin.moveTop(); fakeDiscordWin.focus(); }
}
async function openDiscordKeyboard() {
  if ((dappTyping && Date.now() - dappTyping.at < 600000) || !win || win.isDestroyed() || (gameSession && quickVisible())) return;
  const w = await dappWindow();
  const front = w && (w.front || (DEV && standinFront));
  if (!front || w.window === '0') return;
  winhelper.send({ cmd: 'apppause', value: true });
  dappTyping = { window: w.window, at: Date.now() };
  let shot = null;
  if (!extremeMode()) { try { shot = 'data:image/jpeg;base64,' + (await captureScreen()).toString('base64'); } catch { /* plain backdrop */ } }
  standinFront = false;
  bringLauncherForward();
  win.webContents.focus(); // the keyboard is in the launcher page, not in a web tab
  sendUi('dapp:type', { shot });
}
ipcMain.on('dapp:typed', async (_e, text) => {
  const t = dappTyping;
  dappTyping = null;
  if (!t) return;
  const words = typeof text === 'string' ? text.slice(0, 4000) : '';
  if (!words) { winhelper.send({ cmd: 'apppause', value: false }); winhelper.send({ cmd: 'appfront', window: t.window, force: false }); if (fakeDiscordWin) fakeDiscordShow(); return; }
  const r = await winhelper.request({ cmd: 'apptype', window: t.window, text: words, enter: false }, 6000); // left unsent: Menu in Discord sends it
  if (fakeDiscordWin && !fakeDiscordWin.isDestroyed()) { fakeDiscordShow(); fakeDiscordWin.webContents.executeJavaScript(`standin.typed(${JSON.stringify(words)})`).catch(() => {}); } // test hook
  if (!r || !r.ok) { winhelper.send({ cmd: 'apppause', value: false }); sendUi('toast', 'Couldn\'t put Discord back in front to type there'); }
});

// ---------- bug reports ----------
// "Report a bug" in the quick menu. The screenshot shows what was on screen before the quick menu opened: the menu
// is put away first (over a game, the game comes back for a moment), then CouchDeck asks for an optional note and
// opens a filled-in GitHub issue (see "bug reports on GitHub" below), or, set in Settings > Bug reports, saves
// everything into "Couch Deck bug reports" (in Google Drive when Google Drive for desktop is installed).
// Nothing here runs until Report a bug is chosen, apart from the short in-memory log.
let quickOverGame = false; // the quick menu was opened while a game, not CouchDeck, was in front
let bugPending = null;     // what was captured, waiting for the note
let bugBusy = false;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(p, ms, what) {
  return Promise.race([p, new Promise((_r, reject) => setTimeout(() => reject(new Error(`${what} took too long`)), ms))]);
}
// The whole screen CouchDeck is on (so a game or a web page shows too), at most 1920 pixels wide.
async function captureScreen() {
  const { desktopCapturer } = require('electron');
  const d = launcherDisplay();
  const w = d.size.width * d.scaleFactor, h = d.size.height * d.scaleFactor;
  const k = Math.min(1, 1920 / w);
  const sources = await withTimeout(desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(w * k), height: Math.round(h * k) } }), 6000, 'The screenshot');
  const src = sources.find((x) => String(x.display_id) === String(d.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows gave an empty picture');
  return src.thumbnail.toJPEG(80);
}
// Where the next report goes (checked without blocking: an offline network drive can take a while to answer).
function bugDestination() {
  return bugreport.destination({ custom: typeof settings.bugReportFolder === 'string' ? settings.bugReportFolder : '', userData: USER_DATA() });
}
// Discord's page shows private messages: its own section, or discord.com opened in a normal tab (Extreme mode).
function discordOnScreen() {
  if (!browserVisible || !activeTab) return false;
  if (activeTab === discordTab) return true;
  try { return /(^|\.)discord(app)?\.com$/.test(siteOf(activeTab.view ? activeTab.view.webContents.getURL() : '')); } catch { return false; }
}
function bugTabs() {
  const rows = tabs.map((t, i) => `Tab ${i + 1}: ${siteOf(t.view ? t.view.webContents.getURL() : t.sleep && t.sleep.url)}`
    + `${t === activeTab ? ' (the one showing)' : ''}${t.view ? '' : ' (asleep)'}${t.ctlMode && t.ctlMode !== 'cursor' ? `, controller mode: ${t.ctlMode}` : ''}${t.fullscreen ? ', video full screen' : ''}${t.poppedOut ? ', in the mini player' : ''}`);
  if (suspendedTabs) rows.push(`${suspendedTabs.list.length} tab(s) put away for the game (performance mode)`);
  rows.push(`Discord: ${discordTab ? (activeTab === discordTab ? 'open, the one showing' : 'open in the background') : 'not open'}`);
  return rows;
}
async function startBugReport(from) {
  if (bugBusy || !win || win.isDestroyed()) return;
  bugBusy = true;
  try {
    const destP = bugDestination(); // found while the screen settles
    const overGame = !!gameSession && quickOverGame;
    bugreport.note('report', `Report a bug chosen${overGame ? ' over a game' : ''} (quick menu ${from === 'launcher' ? 'inside CouchDeck' : 'window'})`);
    if (from === 'overlay') {
      // The see-through quick menu window: hide it (over a game, the game gets its focus back) and let the screen redraw.
      if (quickVisible()) { quickWin.webContents.send('quick:hide'); hideQuickMenu(); }
      await wait(overGame ? 500 : 300);
    } else if (overGame) {
      // The quick menu inside CouchDeck (extreme performance mode, or "Switch to CouchDeck"): CouchDeck is covering
      // the game, so step aside like Resume game does, take the picture, then come back for the note.
      if (win.isVisible() && !win.isMinimized()) win.minimize();
      if (gameSession && gameSession.window) setTimeout(() => winhelper.send({ cmd: 'focus', value: gameSession.window }), 150);
      await wait(1300);
    } else await wait(300); // the quick menu's closing fade
    const p = { at: Date.now(), overGame, from, game: gameSession ? gameSession.game.name : null, shot: null, shotNote: '' };
    // Discord's page shows private messages, so no screenshot of it (the log still says Discord was showing).
    const discordShowing = !overGame && discordOnScreen();
    if (discordShowing) p.shotNote = 'skipped because Discord was on screen';
    else {
      try { p.shot = await captureScreen(); } catch (e) {
        p.shotNote = `the screen couldn't be captured: ${e.message}`;
        bugreport.note('report', p.shotNote);
        // CouchDeck's own menus at least (not a web page or a game).
        if (!overGame) { try { p.shot = (await win.webContents.capturePage()).toJPEG(80); p.shotNote = 'only CouchDeck\'s menus (the full screen couldn\'t be captured)'; } catch { /* no picture */ } }
      }
    }
    p.tabs = bugTabs();
    bugPending = p;
    if (overGame) bringLauncherForward();
    const dest = await destP;
    sendUi('bug:ask', { overGame, to: bugToGitHub() ? 'github' : 'folder', screenshot: !!p.shot, shotNote: p.shotNote, where: dest.kind === 'local' ? 'this PC' : 'Google Drive', place: dest.label, missing: dest.missing || null });
  } finally { bugBusy = false; }
}
ipcMain.on('quick:report', () => { startBugReport('overlay'); });
ipcMain.on('bug:start', () => { startBugReport('launcher'); });
ipcMain.on('bug:cancel', () => { if (bugPending) bugreport.note('report', 'bug report cancelled'); bugPending = null; });
ipcMain.handle('bug:save', async (_e, payload) => {
  const p = bugPending;
  if (!p) throw new Error('Nothing to save. Open the quick menu and choose Report a bug again.');
  bugPending = null;
  const ui = (payload && typeof payload === 'object') ? payload : {};
  const os = require('os');
  let mem = '';
  try {
    const kb = app.getAppMetrics().reduce((n, m) => n + ((m.memory && m.memory.workingSetSize) || 0), 0);
    mem = `CouchDeck uses ${Math.round(kb / 1024)} MB in ${app.getAppMetrics().length} processes; the PC has ${(os.freemem() / 1073741824).toFixed(1)} GB free of ${(os.totalmem() / 1073741824).toFixed(1)} GB`;
  } catch { mem = 'unknown'; }
  const d = launcherDisplay();
  let helper = [];
  try { const f = winhelper.logPath(); if (f) helper = bugreport.tail(fs.readFileSync(f, 'utf8'), 40); } catch { /* no helper log */ }
  const perf = extremeMode() ? 'Extreme' : liteMode() ? 'On' : 'Off';
  const report = {
    at: p.at,
    note: typeof ui.note === 'string' ? ui.note : '',
    shot: p.shot,
    shotNote: p.shotNote,
    screen: [
      `CouchDeck screen: ${String(ui.screen || 'unknown').slice(0, 200)}`,
      p.game ? `Game: ${p.game} was running, ${p.overGame ? 'and was in front' : 'but CouchDeck was in front'}` : 'Game: none running from CouchDeck',
      `Quick menu: ${p.from === 'launcher' ? 'inside CouchDeck' : 'see-through window'}`,
    ],
    app: [
      `Couch Deck ${app.getVersion()}${DEV ? ' (running from source)' : ''}`,
      `Performance mode: ${perf}${EXTREME_AT_START !== extremeMode() ? ' (changed since CouchDeck started; a few parts apply after a restart)' : ''}`,
      `Style ${settings.theme}; quick menu in games: ${settings.quickMenuMode === 'launcher' ? 'Switch to CouchDeck' : 'overlay'}; ad blocker ${settings.adBlock ? 'on' : 'off'}; Discord section ${discordSectionOn() ? 'on' : 'off'}; Discord app ${dapp ? (discordAppMode() ? 'used' : 'found, web page used') : 'not found'}; sounds ${settings.sounds ? 'on' : 'off'}`,
      `Controller: ${String(ui.pad || 'none seen by the menus').slice(0, 40)}; Xbox button helper ${winhelper.isReady() ? 'running' : 'not running'}`,
      `${process.platform === 'win32' ? 'Windows' : process.platform} ${os.release()} (${process.arch}); Electron ${process.versions.electron}, Chrome ${process.versions.chrome}`,
      `PC: ${(os.cpus()[0] || {}).model || 'unknown CPU'} (${os.cpus().length} threads)`,
      `Memory: ${mem}`,
      `Screen: ${d.size.width}x${d.size.height} at ${Math.round(d.scaleFactor * 100)}%${require('electron').screen.getAllDisplays().length > 1 ? ' (more than one display)' : ''}`,
      `CouchDeck running for ${bugreport.uptime(Date.now() - bugreport.startedAt)}; ${games.length} games in the Library`,
    ],
    tabs: p.tabs,
    steps: Array.isArray(ui.steps) ? ui.steps.slice(-60).map((x) => String(x).slice(0, 300)) : [],
    log: bugreport.lines(),
    helper,
    scan: library.scanLog.slice(-60),
  };
  const localDir = path.join(USER_DATA(), 'bug-reports');
  if (bugToGitHub(ui.to)) {
    // A full copy on this PC first (the issue page only has room for the last lines of each log), then the issue.
    let folder = null;
    try { folder = (await bugreport.write(report, { kind: 'local', dir: localDir, label: localDir }, null)).folder; } catch (e) { bugreport.note('report', `couldn't keep a copy on this PC: ${e.code || e.message}`); }
    const issue = bugreport.githubIssue({ ...report, version: app.getVersion() });
    bugreport.note('report', `bug report opened as a GitHub issue page${issue.trimmed ? ' (older log lines left out to fit)' : ''}`);
    endStartGuard();
    openInTab(issue.url, true);
    watchIssueTab(activeTab, report.shot);
    return { kind: 'github', folder, place: localDir, screenshot: !!(report.shot && report.shot.length), trimmed: issue.trimmed };
  }
  const dest = await bugDestination();
  const res = await bugreport.write(report, dest, localDir);
  bugreport.note('report', `bug report saved (${res.kind})`);
  return { kind: res.kind, folder: res.folder, place: res.label, failed: res.failed || dest.missing || null, reason: res.reason || (dest.missing ? 'not found' : null) };
});
// Where Report a bug sends reports: a GitHub issue (the default) or a folder (Settings > Bug reports).
// to: what the note question chose this time ('github' / 'folder'), else the setting.
function bugToGitHub(to) { return to === 'github' || (to !== 'folder' && settings.bugReportTo !== 'folder'); }
// ---------- bug reports on GitHub ----------
// Report a bug (the default way) opens CouchDeck's "new issue" page on GitHub in a browser tab here, already filled
// in. CouchDeck holds no GitHub key and posts nothing itself: you're signed in to GitHub in its browser, look the
// issue over and press Submit. The screenshot can't go in the page's address, so once the page is up CouchDeck puts
// it on the clipboard and pastes it into the issue's text box, where GitHub uploads it like any pasted picture.
// If GitHub asks you to sign in first, it sends you back to the filled-in page afterwards, and the paste happens then.
let issueShot = null; // { wc, jpeg, done, busy, stop }
function watchIssueTab(tab, jpeg) {
  if (issueShot) issueShot.stop();
  if (!jpeg || !jpeg.length || !tab || !tab.view) return;
  const wc = tab.view.webContents;
  const s = { wc, jpeg, done: false, busy: false, timers: [] };
  const onLoad = () => { if (!s.done && bugreport.isIssuePage(wc.getURL())) pasteIssueShot(s); };
  s.stop = () => {
    s.timers.forEach(clearTimeout);
    try { wc.off('did-finish-load', onLoad); wc.off('did-navigate-in-page', onLoad); } catch { /* page gone */ }
    if (issueShot === s) issueShot = null;
  };
  wc.on('did-finish-load', onLoad);
  wc.on('did-navigate-in-page', onLoad);
  wc.once('destroyed', s.stop);
  s.timers.push(setTimeout(s.stop, 20 * 60000)); // signing in can take a while, but not forever
  issueShot = s;
}
const ISSUE_FIND = (mark) => `(() => {
  const mark = ${JSON.stringify(mark)};
  const ta = [...document.querySelectorAll('textarea')].find((t) => t.value.includes(mark) && t.offsetParent !== null);
  if (!ta) return 'notyet';
  const i = ta.value.indexOf(mark) + mark.length;
  ta.focus();
  ta.setSelectionRange(i, i);
  return 'ready';
})()`;
const ISSUE_CHECK = (mark) => `(() => {
  const ta = [...document.querySelectorAll('textarea')].find((t) => t.value.includes(${JSON.stringify(mark)}));
  if (!ta) return false;
  const after = ta.value.slice(ta.value.indexOf(${JSON.stringify(mark)}), ta.value.indexOf('_If no picture'));
  return /!\\[|<img/i.test(after);
})()`;
// manual: chosen from the browser menu (Add the bug report screenshot), so say how it went either way.
async function pasteIssueShot(s, manual = false) {
  if (!s || s.busy || (s.done && !manual)) return false;
  s.busy = true;
  const { clipboard, nativeImage } = require('electron');
  const wc = s.wc;
  try {
    // GitHub draws the form a moment after the page loads: look for its text box for up to 20 seconds.
    let found = 'notyet';
    for (let i = 0; i < 28 && found !== 'ready'; i++) {
      if (wc.isDestroyed() || !bugreport.isIssuePage(wc.getURL())) break;
      found = await wc.executeJavaScript(ISSUE_FIND(bugreport.SHOT_MARK), true).catch(() => 'notyet');
      if (found !== 'ready') await wait(700);
    }
    if (found !== 'ready') {
      if (manual) sendUi('toast', 'Open the new GitHub issue page first (sign in to GitHub if it asks), then try again');
      return false;
    }
    const before = clipboard.readText();
    clipboard.writeImage(nativeImage.createFromBuffer(s.jpeg));
    if (browserVisible && activeTab && activeTab.view && activeTab.view.webContents === wc) wc.focus();
    wc.paste();
    // Your clipboard back afterwards (GitHub has taken the picture by then).
    setTimeout(() => { try { if (before) clipboard.writeText(before); else clipboard.clear(); } catch { /* ignore */ } }, 4000);
    await wait(2500);
    const ok = await wc.executeJavaScript(ISSUE_CHECK(bugreport.SHOT_MARK), true).catch(() => false);
    s.done = true;
    bugreport.note('report', ok ? 'screenshot pasted into the GitHub issue' : 'the screenshot paste into the GitHub issue did not show up');
    if (ok) { sendUi('toast', { text: 'Screenshot added. Look the issue over, then press Submit new issue', ms: 6000 }); sendUi('bug:shotDone'); s.stop(); }
    else sendUi('toast', { text: 'The screenshot didn\'t go in by itself. Press Start and choose Add the bug report screenshot, or find it in the bug reports folder', ms: 8000 });
    return ok;
  } finally { s.busy = false; }
}
ipcMain.handle('bug:pasteShot', async () => {
  if (!issueShot) { sendUi('toast', 'No bug report screenshot is waiting'); return 'none'; }
  return pasteIssueShot(issueShot, true);
});
ipcMain.handle('bug:where', async () => { const d = await bugDestination(); return { kind: d.kind, place: d.label, missing: d.missing || null, custom: typeof settings.bugReportFolder === 'string' ? settings.bugReportFolder : '', to: bugToGitHub() ? 'github' : 'folder', local: path.join(USER_DATA(), 'bug-reports') }; });
ipcMain.handle('bug:open', async () => { endStartGuard(); const d = bugToGitHub() ? { dir: path.join(USER_DATA(), 'bug-reports') } : await bugDestination(); try { await fs.promises.mkdir(d.dir, { recursive: true }); } catch { /* shown as an error below */ } return shell.openPath(d.dir); });
ipcMain.handle('bug:pickFolder', async () => {
  const { dialog } = require('electron');
  endStartGuard();
  const r = await dialog.showOpenDialog(win, { title: 'Where should bug reports go? (pick a folder in Google Drive)', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  settings.bugReportFolder = r.filePaths[0];
  saveSettings();
  return settings.bugReportFolder;
});
// Console warnings and errors from CouchDeck's own pages (never from web pages) go into the bug report log.
function logLauncherConsole(wc, label) {
  wc.on('console-message', (e, lvl, msg, line, src) => {
    const level = e && e.level !== undefined ? e.level : lvl; // newer Electron: one details object
    const text = e && e.message !== undefined ? e.message : msg;
    const at = e && e.lineNumber !== undefined ? e.lineNumber : line;
    const file = e && e.sourceId !== undefined ? e.sourceId : src;
    if (!(level === 'warning' || level === 'error' || level === 2 || level === 3)) return;
    bugreport.note(label, `${level === 'error' || level === 3 ? 'error' : 'warning'}: ${text} (${path.basename(String(file || ''))}:${at})`);
  });
}

// Exiting CouchDeck or turning the PC off while a game is still running: count the time played so far
// (it used to be lost). The clock restarts, so the same minutes are never counted twice.
function savePlaytimeNow({ quiet = false } = {}) {
  const s = gameSession;
  if (!s || !s.runningSince) return;
  if (Date.now() - s.runningSince < 20000) return; // too short to count yet: keep the clock running so it isn't lost
  recordPlaytime(s, { quiet });
  s.runningSince = Date.now();
}
// Every 5 minutes of a game, the time so far is saved, so a crash or a power cut costs at most those 5 minutes.
setInterval(() => { if (gameSession && gameSession.runningSince && Date.now() - gameSession.runningSince >= 290000) savePlaytimeNow({ quiet: true }); }, 300000);
function returnToLauncher() {
  if (gameSession) bugreport.note('game', `${gameSession.game.name} closed after ${bugreport.uptime(Date.now() - (gameSession.firstSeen || gameSession.started))}`);
  recordPlaytime(gameSession);
  endSession();
  exitGameMode();
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!WINDOWED && !win.isFullScreen()) win.setFullScreen(true);
  // Briefly going always-on-top is the reliable way past Windows' focus-stealing protection.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show();
  win.moveTop();
  win.focus();
  focusCurrent();
  setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 800);
}
ipcMain.handle('lib:openConfig', () => { endStartGuard(); return shell.openPath(library.manualGamesPath(USER_DATA())); });
ipcMain.handle('settings:set', (_e, patch) => {
  bugreport.note('settings', 'changed ' + Object.keys(patch || {}).map((k) => {
    const v = patch[k];
    return ['boolean', 'number'].includes(typeof v) || (typeof v === 'string' && v.length < 30 && !/folder|page/i.test(k)) ? `${k}=${v}` : k;
  }).join(', '));
  settings = { ...settings, ...patch };
  if ('screenshotCombo' in (patch || {})) setImmediate(syncPadMap); // a running game's mapping lets RB through again (or not)
  if ('theme' in patch) settings.theme = styles.valid(patch.theme);
  if ('webShortcuts' in patch) settings.webShortcuts = cleanShortcuts(patch.webShortcuts);
  if ('idle' in patch) settings.idle = idleLooks.clean(patch.idle);
  if ('shelves' in patch) settings.shelves = collections.cleanShelves(patch.shelves);
  if ('libSort' in patch) settings.libSort = collections.validSort(patch.libSort);
  if ('steamApiKey' in patch) settings.steamApiKey = steamfriends.validKey(patch.steamApiKey) ? String(patch.steamApiKey).trim() : '';
  // "Turn on and play" needs CouchDeck to start with Windows, so turning it on turns that on too.
  if (patch.consoleStart === true) settings.startWithWindows = true;
  // ...and turning "Start CouchDeck when the PC turns on" off turns it off too, so it can't come back on by itself later.
  if (patch.startWithWindows === false) settings.consoleStart = false;
  saveSettings();
  if ('adBlock' in patch) {
    adblock.setEnabled(settings.adBlock);
    // YouTube's own fix goes in when its page starts, so an open YouTube page loads again to take the change.
    let reloaded = 0;
    for (const t of [...tabs, discordTab]) {
      if (!t || !t.view || t.view.webContents.isDestroyed()) continue;
      if (adblock.youtubeSite(t.view.webContents.getURL())) { t.view.webContents.reload(); reloaded++; }
    }
    if (reloaded) sendUi('toast', reloaded > 1 ? 'Reloaded your YouTube tabs so the change takes effect' : 'Reloaded YouTube so the change takes effect');
  }
  if ('startWithWindows' in patch || patch.consoleStart === true) applyStartup(settings.startWithWindows);
  if ('desktopShortcut' in patch) syncShortcut();
  // The Discord section turned off (or extreme performance mode on): close the Discord page instead of keeping
  // it running unseen in the background.
  if (!discordSectionOn() && discordTab) closeDiscord();
  if ('discordAppPath' in patch) findDiscordApp(true);
  else if ('discordOpens' in patch || 'discordController' in patch) { syncDiscordDrive(); sendUi('dapp:changed', dappView()); }
  if (extremeMode()) {
    // Extreme performance mode: the overlay quick menu window isn't used, and tabs you aren't looking at sleep now.
    if (quickWin && !quickWin.isDestroyed() && !quickVisible()) quickWin.destroy();
    if (miniTab) popIn(miniTab); // no mini player in extreme performance mode
    for (const t of [...tabs]) if (t !== activeTab && t.view && !t.poppedOut && !t.view.webContents.isCurrentlyAudible()) sleepTab(t);
  }
  return settings;
});

// ---------- site permissions (microphone / camera) ----------
function originOf(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } }
function mediaKinds(types) {
  const t = Array.isArray(types) && types.length ? types : ['audio'];
  return [...new Set(t.map((x) => (x === 'video' ? 'camera' : 'microphone')))];
}
const permAsks = new Map();
let permSeq = 0;
function askPermission(origin, kinds, cb) {
  // One pop-up per site at a time: a site that asks again while we wait shares the same answer.
  for (const a of permAsks.values()) if (a.origin === origin && kinds.every((k) => a.kinds.includes(k))) { a.cbs.push(cb); return; }
  const id = ++permSeq;
  permAsks.set(id, { origin, kinds, cbs: [cb] });
  if (win) { if (win.isMinimized()) win.restore(); }
  sendUi('perm:ask', { id, origin, kinds });
  setTimeout(() => answerPermission(id, 'dismiss'), 120000); // nobody answered: treat as "not now"
}
function answerPermission(id, answer) {
  const a = permAsks.get(id);
  if (!a) return;
  permAsks.delete(id);
  if (answer === 'allow' || answer === 'block') {
    const all = { ...(settings.sitePermissions || {}) };
    all[a.origin] = { ...(all[a.origin] || {}) };
    for (const k of a.kinds) all[a.origin][k] = answer;
    settings.sitePermissions = all;
    saveSettings();
  }
  const ok = answer === 'allow' || answer === 'once';
  for (const cb of a.cbs) { try { cb(ok); } catch { /* page gone */ } }
}
ipcMain.on('perm:answer', (_e, id, answer) => answerPermission(id, answer));
ipcMain.handle('browser:clearData', async () => {
  const web = session.fromPartition('persist:web');
  await web.clearStorageData();
  await web.clearCache();
  return true;
});

let showSeq = 0;
ipcMain.on('browser:show', async (_e, visible, leaving) => {
  const seq = ++showSeq;
  // Pop the video out while the page is still on screen: a hidden page may pause its video first.
  if (!visible && leaving && activeTab && !gameMode && browserVisible) {
    await Promise.race([popOut(activeTab), new Promise((r) => setTimeout(r, 400))]);
    if (seq !== showSeq) return; // shown again in the meantime
  }
  browserVisible = !!visible;
  for (const t of tabs) t.keepUiFocus = 0; // back to the page (or away from the browser)
  if (visible && activeTab) popIn(activeTab);
  if (browserVisible && !tabs.length && !(activeTab && activeTab === discordTab) && !restoreTabs()) createTab(settings.homePage);
  // No tab in front (Discord was closed from Settings, or crashed, while it was showing): show the last web tab
  // instead of an empty browser.
  if (browserVisible && !activeTab && tabs.length) activate((tabs.includes(tabBeforeDiscord) ? tabBeforeDiscord : tabs[tabs.length - 1]).id);
  layoutBrowser();
  if (browserVisible && activeTab) activeTab.view.webContents.focus();
  else if (win) win.webContents.focus();
  pushTabState();
});
ipcMain.on('browser:bounds', (_e, b) => {
  browserBounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) };
  layoutBrowser();
});
ipcMain.on('browser:open', (_e, { url, newTab }) => { openInTab(url, newTab); });
ipcMain.on('browser:cmd', (_e, { cmd, id, value }) => {
  const wc = activeTab && activeTab.view.webContents;
  // Pressed in the toolbar (the launcher has focus): it keeps focus while the page loads (see the tab's 'focus').
  if (activeTab && ['back', 'forward', 'reload', 'home'].includes(cmd) && win.webContents.isFocused()) activeTab.keepUiFocus = Date.now() + 10000;
  if (['focusPage', 'cursorAt', 'switchTab', 'cycleTab'].includes(cmd)) for (const t of tabs) t.keepUiFocus = 0; // the page is wanted
  switch (cmd) {
    case 'back': if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
    case 'forward': if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
    case 'reload': if (wc) wc.reload(); break;
    case 'stop': if (wc) wc.stop(); break;
    case 'home': if (wc) wc.loadURL(settings.homePage); break;
    case 'newTab': createTab(value || settings.homePage); break;
    case 'closeTab': closeTab(id || (activeTab && activeTab.id)); if (!tabs.length) sendUi('browser:empty'); break;
    case 'switchTab': activate(id); if (browserVisible && activeTab) activeTab.view.webContents.focus(); break;
    case 'cycleTab': {
      // Tabs put away during a game come back on the tab you were on, rather than skipping past it.
      if (!tabs.length) { if (restoreTabs() && browserVisible && activeTab) activeTab.view.webContents.focus(); break; }
      const i = tabs.indexOf(activeTab);
      // From Discord (not in the tab strip): RT goes to the first tab, LT to the last, instead of skipping one.
      const next = i < 0 ? (value > 0 ? 0 : tabs.length - 1) : (i + value + tabs.length) % tabs.length;
      activate(tabs[next].id);
      if (browserVisible && activeTab) activeTab.view.webContents.focus();
      break;
    }
    case 'zoom': if (wc) wc.setZoomFactor(Math.min(3, Math.max(0.5, Math.round((wc.getZoomFactor() + value) * 10) / 10))); break;
    case 'exitFullscreen': if (wc && htmlFullscreen()) wc.executeJavaScript('document.exitFullscreen && document.exitFullscreen()', true).catch(() => {}); break;
    case 'padMode': if (wc) wc.send('pad:mode', value); break;
    case 'ctlMode': if (wc) { activeTab.ctlMode = value; wc.send('pad:ctlmode', value); } break;
    case 'focusPage': if (wc) wc.focus(); break;
    case 'cursorAt': if (wc) { wc.send('pad:cursor-at', { x: Number(value.x) || 0, y: Number(value.y) || 0 }); wc.focus(); } break;
    case 'focusUi': if (win) win.webContents.focus(); break;
    case 'discord': openDiscord(); break;
    case 'leaveDiscord': leaveDiscord(); break;
  }
  pushTabState();
});

// From the tab preload: controller input it doesn't handle itself goes to the launcher UI.
ipcMain.on('pad:forward', (e, ev) => { if (activeTab && e.sender === activeTab.view.webContents) sendUi('pad:event', ev); });
// A text field in a web page was activated: open the on-screen keyboard in the UI.
ipcMain.on('page:field', (e, info) => { if (tabFromSender(e.sender) === activeTab) sendUi('page:field', info); });
// UI finished typing: give the text to the page.
ipcMain.on('page:commit', (_e, payload) => {
  const wc = activeTab && activeTab.view.webContents;
  if (!wc) return;
  const frame = pendingFrame;
  pendingFrame = null;
  if (frame && !frame.isDestroyed()) {
    // The field is inside an embedded frame from another site: type into it from here.
    frame.executeJavaScript(`(${frameCommit})(${JSON.stringify(String(payload.text || ''))})`, true)
      .then(() => { if (payload.submit) pressReturn(wc); })
      .catch(() => {});
    return;
  }
  wc.send('osk:commit', payload);
});
function pressReturn(wc) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
}

// Frames from other sites (video embeds, embedded logins, chat boxes, captchas) are out of the page preload's
// reach, and injected clicks don't reliably land inside them. So the main process clicks inside the frame
// itself and, if that was a text field, opens the on-screen keyboard for it.
let pendingFrame = null;
function frameClick(x, y) {
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  if (!el) return null;
  const opts = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  if (typeof el.focus === 'function') el.focus();
  el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
  el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return null;
  const types = ['text', 'search', 'email', 'url', 'password', 'tel', 'number'];
  const input = el.tagName === 'INPUT' && types.includes((el.type || 'text').toLowerCase());
  const ok = (input || el.tagName === 'TEXTAREA') ? !el.readOnly && !el.disabled : el.isContentEditable;
  if (!ok) return null;
  const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  return {
    value: isInput ? el.value : el.innerText,
    inputType: isInput ? (el.type || 'text') : 'text',
    multiline: el.tagName === 'TEXTAREA' || el.isContentEditable,
    placeholder: el.getAttribute('placeholder') || el.getAttribute('aria-label') || '',
  };
}
function frameCommit(text) {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return;
  if (el.isContentEditable) { document.execCommand('selectAll'); document.execCommand('insertText', false, text); return; }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
ipcMain.on('page:frame-click', async (e, { x, y, src, index }) => {
  const tab = tabFromSender(e.sender);
  if (!tab || tab !== activeTab) return;
  const children = tab.view.webContents.mainFrame.frames;
  const frame = children.find((f) => f.url === src) || children[index];
  if (!frame) return;
  try {
    const info = await frame.executeJavaScript(`(${frameClick})(${Number(x)}, ${Number(y)})`, true);
    if (info) { pendingFrame = frame; sendUi('page:field', info); }
  } catch { /* frame went away */ }
});
// R3 (pressing the right stick in) on a link opens it in a new tab behind the one you're on, like a middle click.
// The page you're on stays in front; the tab strip shows the new one.
function openLinkInNewTab(url) {
  if (!url) { sendUi('toast', "There's no link under the cursor"); return; }
  if (!miniplayer.openableLink(url)) { sendUi('toast', "That link can't open in a new tab"); return; }
  if (tabs.length >= MAX_TABS) { sendUi('toast', `${MAX_TABS} tabs are already open. Close one to open another.`); return; }
  createTab(url, { background: true });
  sendUi('toast', 'Opened in a new tab');
  bugreport.note('web', `R3 opened ${siteOf(url)} in a new tab`);
}
ipcMain.on('page:open-link', (e, p) => { if (tabFromSender(e.sender) === activeTab) openLinkInNewTab(p && typeof p.url === 'string' ? p.url : ''); });
// The link at a spot of a frame from another site (runs inside that frame). The same search as tab-preload.js.
function frameLinkAt(x, y) {
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
    if (n.localName !== 'a') continue;
    if (n.namespaceURI === 'http://www.w3.org/2000/svg') {
      const h = n.getAttribute('href') || n.getAttribute('xlink:href');
      if (h) { try { return new URL(h, document.baseURI).href; } catch { return null; } }
    } else if (n.href) return String(n.href);
  }
  return null;
}
ipcMain.on('page:frame-link', async (e, { x, y, src, index } = {}) => {
  const tab = tabFromSender(e.sender);
  if (!tab || tab !== activeTab) return;
  const children = tab.view.webContents.mainFrame.frames;
  const frame = children.find((f) => f.url === src) || children[index];
  let url = null;
  try { if (frame) url = await frame.executeJavaScript(`(${frameLinkAt})(${Number(x)}, ${Number(y)})`); } catch { /* frame went away */ }
  if (tab === activeTab) openLinkInNewTab(typeof url === 'string' ? url : '');
});
// Right stick over a frame from another site (Google's apps menu, embedded panels): scroll inside that frame.
function frameScrollAt(x, y, dx, dy) {
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  while (el && el !== document.documentElement) {
    const cs = getComputedStyle(el);
    const canY = dy && /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const canX = dx && /(auto|scroll|overlay)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
    if (canY || canX) {
      const before = el.scrollTop + el.scrollLeft;
      el.scrollBy(dx, dy);
      if (el.scrollTop + el.scrollLeft !== before) return true;
    }
    el = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  }
  window.scrollBy(dx, dy);
  return true;
}
ipcMain.on('page:frame-scroll', async (e, { x, y, dx, dy, src, index }) => {
  const tab = tabFromSender(e.sender);
  if (!tab || tab !== activeTab) return;
  const children = tab.view.webContents.mainFrame.frames;
  const frame = children.find((f) => f.url === src) || children[index];
  if (!frame) return;
  try { await frame.executeJavaScript(`(${frameScrollAt})(${Number(x)}, ${Number(y)}, ${Number(dx) || 0}, ${Number(dy) || 0})`, true); } catch { /* frame went away */ }
});
// Windows only redraws the mouse pointer when it moves, so after hiding it we send one tiny move at the spot where
// it already is; otherwise the arrow would sit on screen until the mouse is touched.
function nudgePointer(wc, offset = { x: 0, y: 0 }) {
  try {
    if (!win || win.isDestroyed() || !win.isFocused()) return;
    const { screen } = require('electron');
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    const x = p.x - b.x - offset.x, y = p.y - b.y - offset.y;
    if (x < 0 || y < 0 || x > b.width || y > b.height) return;
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  } catch { /* nothing to nudge */ }
}
ipcMain.on('ui:pointer-hidden', () => { if (win && !win.isDestroyed()) nudgePointer(win.webContents); });
// Hide the Windows mouse pointer over a page while the controller is in use (the controller cursor shows instead).
const HIDE_POINTER_CSS = '*, *::before, *::after { cursor: none !important; }';
// Frames inside the page (an embedded video, a comment box, an ad) don't get the page's style, so the Windows
// pointer showed over them: they get the same rule, added and taken away the same way.
const FRAME_POINTER_JS = (hide) => `(() => { try {
  const d = document, k = '__couchdeckPointer';
  const sheets = d.adoptedStyleSheets.filter((s) => s !== d[k]);
  if (${hide ? 'true' : 'false'}) {
    if (!d[k]) { const s = new CSSStyleSheet(); s.replaceSync(${JSON.stringify(HIDE_POINTER_CSS)}); Object.defineProperty(d, k, { value: s, configurable: true }); }
    d.adoptedStyleSheets = [...sheets, d[k]];
  } else d.adoptedStyleSheets = sheets;
} catch { /* an odd frame */ } })()`;
function framesPointer(wc, hide, only) {
  let frames = [];
  try { frames = only ? [only] : wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame); } catch { return; }
  for (const f of frames) { try { f.executeJavaScript(FRAME_POINTER_JS(hide)).catch(() => {}); } catch { /* frame gone */ } }
}
ipcMain.on('page:hide-pointer', async (e, hide) => {
  const tab = tabFromSender(e.sender);
  if (!tab) return;
  const wc = tab.view.webContents;
  if (hide && !tab.pointerCss) {
    tab.pointerCss = 'pending';
    try { tab.pointerCss = await wc.insertCSS(HIDE_POINTER_CSS, { cssOrigin: 'user' }); framesPointer(wc, true); nudgePointer(wc, tab.view.getBounds()); } catch { tab.pointerCss = null; }
  } else if (!hide && tab.pointerCss && tab.pointerCss !== 'pending') {
    const key = tab.pointerCss;
    tab.pointerCss = null;
    framesPointer(wc, false);
    try { await wc.removeInsertedCSS(key); } catch { /* page changed */ }
  }
});
// A YouTube page starting: whether the ad blocker is on, so the tab's preload puts in Couch Deck's own YouTube ad
// fix before the page's own scripts (see tab-preload.js). { on }
ipcMain.on('page:adblock', (e, url) => {
  let reply = { on: false };
  try {
    if (tabFromSender(e.sender) && adblock.youtubeSite(String(url || ''))) reply = { on: adblock.isEnabled() };
  } catch (err) { console.error('page:adblock', err); }
  e.returnValue = reply;
});
// A drop-down (<select>) in a page: show its options as a launcher menu instead of the native pop-up.
ipcMain.on('page:cursor-exit', (e, { x }) => { if (tabFromSender(e.sender) === activeTab && browserVisible) sendUi('browser:cursor-exit', { x: browserBounds.x + Number(x || 0) }); });
ipcMain.on('page:select', (e, info) => { if (tabFromSender(e.sender) === activeTab) sendUi('page:select', info); });
ipcMain.on('page:pick', (_e, index) => { if (activeTab) activeTab.view.webContents.send('select:pick', index); });
// The page preload heard from the controller: lets the launcher know it doesn't need to step in.
ipcMain.on('pad:alive', (e) => { if (activeTab && e.sender === activeTab.view.webContents) sendUi('pad:alive'); });
// Trusted mouse/keyboard events into the page, so clicks work everywhere (including sites that ignore synthetic clicks).
ipcMain.on('page:input', (e, ev) => {
  const tab = tabFromSender(e.sender);
  if (!tab) return;
  const wc = tab.view.webContents;
  const x = Math.round(ev.x), y = Math.round(ev.y);
  if (ev.kind === 'move') wc.sendInputEvent({ type: 'mouseMove', x, y });
  else if (ev.kind === 'click') {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    const clickCount = ev.clickCount === 2 ? 2 : 1;
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: ev.button || 'left', clickCount });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: ev.button || 'left', clickCount });
    // Clicked on a scrollbar: the pointer then rests just beside it, so Windows' own arrow doesn't stay up.
    const hx = Math.round(Number(ev.hx)), hy = Math.round(Number(ev.hy));
    if (Number.isFinite(hx) && Number.isFinite(hy) && (hx !== x || hy !== y)) wc.sendInputEvent({ type: 'mouseMove', x: hx, y: hy });
  } else if (ev.kind === 'key') {
    wc.sendInputEvent({ type: 'keyDown', keyCode: ev.key });
    if (ev.key === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: ev.key });
  }
});

ipcMain.handle('sys:power', (_e, action) => powerCommand(action));
function powerCommand(action) {
  if (process.platform !== 'win32') return false;
  const cmds = {
    shutdown: 'shutdown /s /t 0',
    restart: 'shutdown /r /t 0',
    // rundll32 SetSuspendState hibernates when hibernation is on, so ask .NET for a real sleep instead.
    sleep: 'powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\'Suspend\', $false, $false)"',
  };
  if (action === 'shutdown' || action === 'restart' || action === 'sleep') savePlaytimeNow();
  if (cmds[action]) exec(cmds[action], { windowsHide: true });
  return true;
}
ipcMain.on('app:quit', () => { endStartGuard(); app.quit(); });
ipcMain.on('app:minimize', () => { endStartGuard(); minimizedByUser = true; if (win) win.minimize(); });

// Startup work that's heavy on a small PC (the Windows helper starts PowerShell and compiles C#, the ad blocker
// reads its lists, the update check) waits until the launcher page says Home is drawn, so it neither eats the intro
// video (it used to on an EliteDesk's integrated graphics) nor holds up Home. Runs once; a web tab opening first (it
// needs the ad blocker) also starts it.
let onStartupClear = null;
let startupCleared = false;
function startupClear() {
  if (startupCleared || !onStartupClear) return;
  startupCleared = true;
  onStartupClear();
}
ipcMain.on('app:startupClear', () => startupClear());


// ---------- 0.4.26: controller mapping for keyboard-only games ----------
// The running game's mapping goes to the Windows helper, which presses the keys only while that game's own window is
// in front (padmap.js, winhelper.js CDMap). It's taken away the moment the game session ends.
let padMapSent = '';
function syncPadMap() {
  const s = gameSession;
  const m = s && padmap.mappable(s.game) ? padmap.helperBinds((settings.padMaps || {})[s.game.id]) : null;
  const t = m ? gameTargets(s) : null;
  const cmd = m && gameproc.hasTargets(t)
    ? { cmd: 'map', on: true, dirs: t.dirs, paths: t.paths, names: t.names, bits: m.binds.map((b) => b[0]), codes: m.binds.map((b) => b[1]), mouseLeft: m.mouseLeft, mouseRight: m.mouseRight, diagLeft: m.diagLeft, diagRight: m.diagRight, shot: settings.screenshotCombo !== false }
    : { cmd: 'map', on: false };
  const sig = JSON.stringify(cmd);
  if (sig === padMapSent && winhelper.isReady()) return;
  if (cmd.on) bugreport.note('game', `controller mapping on for ${s.game.name} (${m.binds.length} buttons)`);
  else if (padMapSent && JSON.parse(padMapSent).on) bugreport.note('game', 'controller mapping off');
  padMapSent = winhelper.send(cmd) ? sig : '';
}
ipcMain.handle('padmap:info', () => ({ buttons: padmap.BUTTONS, keys: padmap.KEY_LIST, sticks: padmap.STICK_MODES, presets: Object.fromEntries(Object.entries(padmap.PRESETS).map(([k, v]) => [k, { name: v.name, desc: v.desc }])) }));
ipcMain.handle('padmap:get', (_e, id) => padmap.clean((settings.padMaps || {})[String(id)]));
// change: { preset } | { button, key } | { stick: 'left'|'right', mode } | { on } | { remove: true }
ipcMain.handle('padmap:set', (_e, id, change = {}) => {
  id = String(id);
  const g = games.find((x) => x.id === id);
  if (!padmap.mappable(g)) throw new Error('This game can\'t have a controller mapping');
  const cur = (settings.padMaps || {})[id];
  let next = null;
  if (change.remove) next = null;
  else if (change.preset) next = padmap.fromPreset(String(change.preset));
  else if (change.button) next = padmap.withButton(cur, String(change.button), String(change.key));
  else if (change.stick) next = padmap.withStick(cur, String(change.stick), String(change.mode));
  else if ('on' in change) next = { ...(padmap.clean(cur) || padmap.fromPreset('rpg')), on: !!change.on };
  settings.padMaps = { ...(settings.padMaps || {}) };
  if (next) settings.padMaps[id] = next; else delete settings.padMaps[id];
  saveSettings();
  if (gameSession && gameSession.game.id === id) syncPadMap();
  return next;
});

// ---------- 0.4.26: editing custom games with the controller ----------
ipcMain.handle('lib:manualEntry', (_e, id) => library.manualEntry(USER_DATA(), String(id)));
ipcMain.handle('lib:editManual', (_e, id, change = {}) => {
  id = String(id);
  const patch = {};
  if (typeof change.name === 'string') patch.name = change.name;
  if (typeof change.path === 'string') patch.path = change.path;
  if (typeof change.args === 'string') patch.args = change.args;
  const newId = library.editManual(USER_DATA(), id, patch);
  if (newId !== id) { collections.renameGame(settings, id, newId); saveSettings(); }
  bugreport.note('library', `custom game edited (${Object.keys(patch).join(', ')})`);
  return { id: newId, settings: { favorites: settings.favorites, shelves: settings.shelves, padMaps: settings.padMaps } };
});
// A file picker worked with the controller: drives, then folders, then programs (and, for launch options, any file).
const PROGRAM = /\.(exe|lnk|url|bat|cmd)$/i;
ipcMain.handle('files:list', async (_e, dir, { any = false } = {}) => {
  const list = [];
  if (!dir) {
    if (process.platform === 'win32') {
      for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { const d = `${c}:\\`; try { await fs.promises.access(d); list.push({ name: d, path: d, dir: true }); } catch { /* no drive */ } }
      const home = app.getPath('home');
      for (const k of ['desktop', 'downloads', 'documents']) { try { list.push({ name: path.basename(app.getPath(k)), path: app.getPath(k), dir: true }); } catch { /* none */ } }
      if (home) list.push({ name: path.basename(home), path: home, dir: true });
    } else list.push({ name: '/', path: '/', dir: true }, { name: 'Home', path: app.getPath('home'), dir: true });
    return { dir: '', parent: null, entries: list };
  }
  let names = [];
  try { names = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { throw new Error(`Can't open that folder (${e.code || e.message})`); }
  for (const d of names) {
    if (d.name.startsWith('.') || /^\$|^System Volume Information$/i.test(d.name)) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) list.push({ name: d.name, path: full, dir: true });
    else if (any || PROGRAM.test(d.name)) list.push({ name: d.name, path: full, dir: false });
  }
  list.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const parent = path.dirname(dir) === dir ? '' : path.dirname(dir);
  return { dir, parent, entries: list.slice(0, 2000) };
});

// ---------- 0.4.26: shelves and Library order ----------
ipcMain.handle('lib:shelves', (_e, list) => {
  settings.shelves = collections.cleanShelves(list);
  saveSettings();
  return settings.shelves;
});

// ---------- 0.4.26: sleep timer ----------
// From the quick menu: 30, 60 or 90 minutes. A minute before the end CouchDeck says so (with Keep watching), then
// every video and sound in the web tabs is paused and the PC goes to sleep.
let sleepTimer = null; // { at, warn, end }
function clearSleepTimer() {
  if (!sleepTimer) return;
  clearTimeout(sleepTimer.warn); clearTimeout(sleepTimer.end);
  sleepTimer = null;
}
function setSleepTimer(mins) {
  clearSleepTimer();
  mins = Number(mins) || 0;
  if (mins > 0) {
    const ms = (DEV && Number(process.env.COUCHDECK_SLEEP_TIMER_MS)) || mins * 60000; // test hook: a short timer
    const at = Date.now() + ms;
    sleepTimer = { at, mins };
    sleepTimer.warn = setTimeout(() => {
      bugreport.note('sleep', 'sleep timer: one minute left');
      // Over a video or the launcher, CouchDeck says so on screen; over a game it doesn't take the screen away.
      if (!gameSession && win && !win.isDestroyed() && !win.isFocused() && !quickVisible()) bringLauncherForward();
      sendUi('sleep:warn', { at });
    }, Math.max(0, ms - 60000));
    sleepTimer.end = setTimeout(() => { sleepTimer = null; sleepNow('timer'); }, ms);
    bugreport.note('sleep', `sleep timer set: ${mins} min`);
  } else bugreport.note('sleep', 'sleep timer off');
  sendUi('sleep:state', { at: sleepTimer ? sleepTimer.at : null });
  return sleepTimer ? sleepTimer.at : null;
}
// Every frame of every tab at once, and a page that doesn't answer within 3 s is passed over, so a frozen page can't
// keep the PC awake all night.
async function pauseAllMedia() {
  const js = 'document.querySelectorAll("video,audio").forEach((m) => { try { m.pause(); } catch (e) {} })';
  const jobs = [];
  for (const t of [...tabs, discordTab]) {
    if (!t || !t.view || t.view.webContents.isDestroyed()) continue;
    for (const f of t.view.webContents.mainFrame.framesInSubtree) jobs.push(Promise.resolve().then(() => f.executeJavaScript(js)).catch(() => {}));
  }
  await Promise.race([Promise.all(jobs), wait(3000)]);
}
async function sleepNow(why) {
  bugreport.note('sleep', `sleep timer ended (${why}): pausing videos, then sleep`);
  await pauseAllMedia().catch(() => {});
  sendUi('sleep:state', { at: null });
  if (DEV && process.env.COUCHDECK_SLEEP_TIMER_MS) { sendUi('toast', { text: '(Test) The PC would go to sleep now', ms: 4000 }); return; }
  powerCommand('sleep');
}
ipcMain.handle('sleep:set', (_e, mins) => setSleepTimer(mins));
ipcMain.handle('sleep:state', () => (sleepTimer ? sleepTimer.at : null));
ipcMain.on('sleep:now', () => { clearSleepTimer(); sleepNow('chosen'); });

// ---------- 0.4.26: screenshots ----------
// Quick menu > Take a screenshot (any time), or hold View and press RB while a game is in front. Full-size PNGs go
// to Pictures\CouchDeck Screenshots; small copies for the gallery go in CouchDeck's own folder.
const shotDir = () => path.join(app.getPath('pictures'), shots.FOLDER_NAME);
const shotThumbDir = () => path.join(USER_DATA(), 'shot-thumbs');
let shotBusy = false;
async function captureFull() {
  const { desktopCapturer } = require('electron');
  const d = launcherDisplay();
  const w = Math.round(d.size.width * d.scaleFactor), h = Math.round(d.size.height * d.scaleFactor);
  const sources = await withTimeout(desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } }), 8000, 'The screenshot');
  const src = sources.find((x) => String(x.display_id) === String(d.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows gave an empty picture');
  return src.thumbnail;
}
function shotLabel() {
  if (gameSession && (!win || !win.isFocused())) return gameSession.game.name;
  if (browserVisible && activeTab && activeTab.view) { try { return siteOf(activeTab.view.webContents.getURL()) || 'Web'; } catch { return 'Web'; } }
  return 'CouchDeck';
}
async function takeScreenshot(from) {
  if (shotBusy || !win || win.isDestroyed()) return;
  shotBusy = true;
  try {
    if (from === 'overlay' && quickVisible()) { quickWin.webContents.send('quick:hide'); hideQuickMenu(); await wait(gameSession && quickOverGame ? 500 : 350); }
    else if (from === 'launcher') await wait(350); // the quick menu's closing fade
    const label = shotLabel();
    let img;
    if (DEV && process.env.COUCHDECK_FAKE_SHOT) img = await win.webContents.capturePage(); // test hook: no screen capture in the cloud
    else img = await captureFull();
    const dir = shotDir();
    await fs.promises.mkdir(dir, { recursive: true });
    const file = path.join(dir, shots.freeName(dir, shots.fileName(label)));
    await fs.promises.writeFile(file, img.toPNG());
    await fs.promises.mkdir(shotThumbDir(), { recursive: true });
    const sz = img.getSize();
    await fs.promises.writeFile(shots.thumbFor(shotThumbDir(), file), img.resize({ width: Math.min(480, sz.width), quality: 'good' }).toJPEG(80));
    bugreport.note('shot', `screenshot saved (${from})`);
    sendUi('shot:saved', { name: path.basename(file), overGame: !!(gameSession && !win.isFocused()) });
  } catch (e) {
    bugreport.note('shot', `screenshot failed: ${e.message}`);
    sendUi('toast', { text: `Couldn't take the screenshot: ${e.message}`, ms: 4000 });
  } finally { shotBusy = false; }
}
ipcMain.on('shot:take', (_e, from) => takeScreenshot(from === 'overlay' ? 'overlay' : 'launcher'));
ipcMain.handle('shot:list', async () => {
  const list = shots.list(shotDir());
  const { pathToFileURL } = require('url');
  const out = [];
  let made = 0;
  for (const x of list) {
    const thumb = shots.thumbFor(shotThumbDir(), x.file);
    // Taken elsewhere, or before the copy was made: make it now. Reading a full-size picture holds CouchDeck up
    // for a moment, so only a few each time the gallery opens; the rest show by name until the next time.
    if (!fs.existsSync(thumb) && made++ < 12) {
      try { const { nativeImage } = require('electron'); const im = nativeImage.createFromPath(x.file); if (!im.isEmpty()) { await fs.promises.mkdir(shotThumbDir(), { recursive: true }); await fs.promises.writeFile(thumb, im.resize({ width: Math.min(480, im.getSize().width) }).toJPEG(80)); } } catch { /* shown without a picture */ }
    }
    out.push({ file: x.file, name: x.name, at: x.at, thumb: fs.existsSync(thumb) ? pathToFileURL(thumb).href : '', url: pathToFileURL(x.file).href });
  }
  // Small copies of pictures deleted outside CouchDeck (in File Explorer) go too.
  setImmediate(() => {
    try {
      const keep = new Set(fs.readdirSync(shotDir()).map((n) => path.basename(shots.thumbFor('', n))));
      for (const n of fs.readdirSync(shotThumbDir())) if (/\.jpg$/i.test(n) && !keep.has(n)) fs.unlink(path.join(shotThumbDir(), n), () => {});
    } catch { /* no folder yet */ }
  });
  return { folder: shotDir(), list: out };
});
ipcMain.handle('shot:delete', async (_e, file) => {
  if (!shots.inside(shotDir(), file)) return false;
  await shell.trashItem(file).catch(() => fs.promises.unlink(file));
  try { await fs.promises.unlink(shots.thumbFor(shotThumbDir(), file)); } catch { /* none */ }
  bugreport.note('shot', 'screenshot deleted');
  return true;
});
ipcMain.handle('shot:folder', () => { endStartGuard(); return shell.openPath(shotDir()); });

// ---------- 0.4.26: Steam friends online (Home) ----------
// Only while Home could show it: never during a game, never in Extreme performance mode, at most every 3 minutes.
let friendsCache = { at: 0, data: null, error: '' };
let friendsJob = null;
async function getJson(url) {
  const { net } = require('electron');
  const r = await withTimeout(net.fetch(url, { headers: { Accept: 'application/json' } }), 10000, 'Steam');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function friendsNow(force) {
  if (settings.friendsStrip === false || extremeMode() || gameSession) return { off: true };
  if (!steamfriends.validKey(settings.steamApiKey)) return { needKey: true };
  if (DEV && process.env.COUCHDECK_FAKE_FRIENDS) { try { return { friends: JSON.parse(fs.readFileSync(process.env.COUCHDECK_FAKE_FRIENDS, 'utf8')), at: Date.now() }; } catch (e) { return { error: e.message }; } }
  if (!force && friendsCache.at && Date.now() - friendsCache.at < 180000) return friendsCache.data ? { ...friendsCache.data, at: friendsCache.at } : { error: friendsCache.error };
  if (!friendsJob) {
    friendsJob = (async () => {
      try {
        const steamId = steamfriends.findSteamId(library.steamRoots(), library.parseVdf);
        const data = await steamfriends.fetchOnline({ key: settings.steamApiKey, steamId, getJson });
        friendsCache = { at: Date.now(), data, error: '' };
      } catch (e) {
        friendsCache = { at: Date.now(), data: null, error: e.message };
        bugreport.note('friends', `Steam friends: ${e.message}`);
      }
    })().finally(() => { friendsJob = null; });
  }
  await friendsJob;
  return friendsCache.data ? { ...friendsCache.data, at: friendsCache.at } : { error: friendsCache.error };
}
ipcMain.handle('friends:get', (_e, force) => friendsNow(!!force));
ipcMain.handle('friends:key', (_e, key) => {
  const k = String(key || '').trim();
  if (k && !steamfriends.validKey(k)) throw new Error('That doesn\'t look like a Steam Web API key (32 letters and numbers)');
  settings.steamApiKey = k;
  saveSettings();
  friendsCache = { at: 0, data: null, error: '' };
  bugreport.note('friends', k ? 'Steam Web API key saved' : 'Steam Web API key removed');
  return !!k;
});

app.on('will-quit', () => { savePlaytimeNow(); steaminstall.stop(); winhelper.stop(); discord.stop(); if (bt) bt.stop(); });
app.on('second-instance', (_e, argv) => { if (gamebar.isLinkStart(argv)) return; if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  if (!gotLock) return;
  loadSettings();
  // No Game Bar on this PC: become the app for its links, so turning a controller on stops showing Windows' pop-up.
  setTimeout(() => gamebar.sync().catch((e) => console.error('Game Bar links:', e.message)), 8000);
  bugreport.note('app', `CouchDeck ${app.getVersion()} started; performance mode ${settings.extremePerformance ? 'Extreme' : settings.performanceMode ? 'On' : 'Off'}`);
  app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') bugreport.note('app', `${d.type} process stopped: ${d.reason} (${d.exitCode})`); });
  app.on('render-process-gone', (_e, wc, d) => { if (!tabFromSender(wc) && d.reason !== 'clean-exit') bugreport.note('app', `a CouchDeck page crashed: ${d.reason} (${d.exitCode})`); });
  // Fullscreen and friends are always fine. Microphone and camera get a controller-friendly "Allow?" pop-up in the
  // launcher, and the answer is remembered per site (Browser settings > Site permissions). Everything else is blocked.
  const web = session.fromPartition('persist:web');
  try { web.setSpellCheckerEnabled(false); } catch { /* older Electron */ }
  web.setPermissionRequestHandler((wc, perm, cb, details = {}) => {
    if (['fullscreen', 'clipboard-sanitized-write', 'pointerLock'].includes(perm)) return cb(true);
    if (perm !== 'media') return cb(false);
    const kinds = mediaKinds(details.mediaTypes);
    const origin = originOf(details.requestingUrl || (wc && wc.getURL()));
    if (!origin || !kinds.length) return cb(false);
    const saved = (settings.sitePermissions || {})[origin] || {};
    if (kinds.some((k) => saved[k] === 'block')) return cb(false);
    if (kinds.every((k) => saved[k] === 'allow')) return cb(true);
    askPermission(origin, kinds, cb);
  });
  // Sites check first (navigator.permissions); only a remembered "Block" reports as denied, so they still ask.
  web.setPermissionCheckHandler((_wc, perm, requestingOrigin, details = {}) => {
    if (perm !== 'media') return ['fullscreen', 'clipboard-sanitized-write', 'pointerLock'].includes(perm);
    const k = details.mediaType === 'video' ? 'camera' : 'microphone';
    const saved = (settings.sitePermissions || {})[originOf(requestingOrigin || details.securityOrigin)] || {};
    return saved[k] !== 'block';
  });
  // Downloads go straight to the Downloads folder: the Windows "Save as" box can't be used with a controller.
  session.fromPartition('persist:web').on('will-download', (_e, item) => {
    const dir = app.getPath('downloads');
    const ext = path.extname(item.getFilename());
    const base = path.basename(item.getFilename(), ext) || 'download';
    let target = path.join(dir, base + ext);
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i})${ext}`);
    item.setSavePath(target);
    sendUi('toast', `Downloading ${path.basename(target)}…`);
    item.once('done', (_ev, state) => sendUi('toast', state === 'completed' ? `Saved to Downloads: ${path.basename(target)}` : `Download ${state}: ${path.basename(target)}`));
  });
  createWindow();
  if (consoleStartOn()) { bugreport.note('app', 'turn on and play is on'); startGuard(90000, 5); }
  // After sleep: back in front with the controller ready (unless a game is running or you minimized CouchDeck).
  const { powerMonitor } = require('electron');
  powerMonitor.on('suspend', () => { bugreport.note('app', 'PC going to sleep'); savePlaytimeNow(); });
  powerMonitor.on('resume', () => {
    bugreport.note('app', 'PC woke from sleep');
    if (!consoleStartOn() || gameSession || minimizedByUser || !win || win.isDestroyed()) return;
    setTimeout(() => {
      if (gameSession || minimizedByUser || !win || win.isDestroyed()) return;
      if (!WINDOWED && !win.isFullScreen()) win.setFullScreen(true);
      bringLauncherForward();
      if (winhelper.isReady()) winhelper.send({ cmd: 'focus', value: nativeHandle(win) });
      startGuard(30000, 3);
    }, 1500);
  });
  // Look for a newer build a little after start, when nothing else is loading.
  // ...and again every 6 hours while CouchDeck stays open (one small request; nothing while a game runs).
  let announced = null;
  const autoCheck = async () => {
    if (gameSession) return;
    if (updateJob) return; try { const u = await updater.check(settings.updateFolder); if (u && u.label !== announced) { announced = u.label; pendingUpdate = u; sendUi('update:available', u.label); } } catch { /* ignore */ }
  };
  // The heavy startup work waits until Home is drawn (see startupClear).
  onStartupClear = () => {
    adblock.start(session.fromPartition('persist:web'), USER_DATA(), {
      enabled: settings.adBlock,
      testFilters: DEV ? process.env.COUCHDECK_ADBLOCK_FILTERS : undefined,
      youtubeTest: DEV && !!process.env.COUCHDECK_YT_TEST,
    });
    startHelper();
    startBluetooth();
    findDiscordApp(true);
    syncShortcut();
    setTimeout(autoCheck, 3000); // the result waits on the renderer side until Home is showing
    setInterval(autoCheck, 6 * 3600 * 1000);
  };
  setTimeout(startupClear, 20000); // the launcher page never said so: start anyway
  if (FAKEPAD) setupFakePad();
});

// ---------- simulated controller (tests only) ----------
// Replaces navigator.getGamepads in the launcher and in web pages with a virtual standard-mapping pad whose
// buttons and sticks are driven from SHOT_KEYS (pad:a, hold:a:300, axis:0:0.8:400 ...). Everything after
// getGamepads() is the real input code.
const fakePad = { buttons: new Array(17).fill(0), axes: [0, 0, 0, 0] };
function pushFakePad() {
  const state = JSON.stringify(fakePad);
  for (const w of [win, quickWin]) if (w && !w.isDestroyed()) w.webContents.executeJavaScript(`window.__fakePad && window.__fakePad(${state})`).catch(() => {});
  for (const t of tabs) if (t.view) t.view.webContents.send('fakepad:state', fakePad);
}
function setupFakePad(w = win) {
  w.webContents.on('dom-ready', () => w.webContents.executeJavaScript(`(() => {
    let st = { buttons: [], axes: [0,0,0,0] };
    window.__fakePad = (s) => { st = s; };
    navigator.getGamepads = () => [{ id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', connected: true, mapping: 'standard', index: 0,
      buttons: st.buttons.map((v) => ({ pressed: v > 0.5, value: v })), axes: st.axes.slice() }];
  })()`));
}

app.on('window-all-closed', () => app.quit());
