// The smallest Electron program that does exactly what the Rust prototype does (same page, same stand-in answers, one
// web tab), to tell "a different engine" apart from "a program that does less". Only for the measurements.
const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
require('../hook.js');
const src = process.env.CD_SRC;
const data = process.env.CD_DATA;
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(path.join(data, f), 'utf8')); } catch { return {}; } };
const settings = { searchEngine: 'google', theme: 'midnight', animatedBackground: true, hiddenSources: [], sounds: true, adBlock: true, homePage: 'about:blank',
  webShortcuts: [['YouTube', 'https://www.youtube.com/tv', '#ff3d3d'], ['Twitch', 'https://www.twitch.tv', '#9147ff'], ['Reddit', 'https://www.reddit.com', '#ff5700'], ['Discord', 'https://discord.com/app', '#5865f2']].map(([name, url, color]) => ({ name, url, color })),
  recent: {}, playtime: {}, playtimeExtra: {}, favorites: [], padMaps: {}, shelves: [], libSort: 'name', idleMinutes: 5, idle: { style: 'night', date: true }, friendsStrip: true, steamApiKey: '', screenshotCombo: true, setupDone: true, ...readJson('settings.json') };
const img = (s) => (!s ? null : /^(https?|file):/.test(s) ? s : pathToFileURL(s).href);
let win = null, tab = null, bounds = { x: 0, y: 0, width: 800, height: 600 }, showing = false;
const layout = () => { if (!tab) return; if (showing) { win.contentView.addChildView(tab); tab.setBounds(bounds); } else win.contentView.removeChildView(tab); };
function open(url) {
  if (!tab) tab = new WebContentsView({ webPreferences: { preload: path.join(src, 'src/browser/tab-preload.js'), sandbox: true, contextIsolation: true, partition: 'persist:web', spellcheck: false } });
  layout();
  tab.webContents.loadURL(url);
  tab.webContents.focus();
  win.webContents.send('browser:state', { tabs: [{ id: 1, title: url, url, loading: false, favicon: null }], active: 1, canGoBack: false, canGoForward: false, zoom: 1, fullscreen: false, ctlMode: 'cursor', discord: false });
}
const answers = {
  'app:init': () => ({ settings, platform: 'win32', version: '0.4.30', devIdleMs: 0 }),
  'lib:scan': () => readJson('games.json').games.map((g) => ({ id: `manual:${g.name}`, name: g.name, source: 'Custom', lastPlayed: 0, cover: img(g.cover), hero: img(g.hero), iconPath: g.path, launch: { type: 'exe', path: g.path, args: g.args }, playtime: 0, favorite: false })).sort((a, b) => a.name.localeCompare(b.name)),
  'art:thumbs': (srcs) => {
    const by = {};
    for (const v of Object.values(readJson('thumbs/index.json'))) if (v.n !== '-') by[v.s] = pathToFileURL(path.join(data, 'thumbs', v.n)).href;
    return Object.fromEntries(srcs.filter((s) => by[s]).map((s) => [s, by[s]]));
  },
  'lib:sources': () => ({ Custom: 200 }),
  'settings:set': (p) => Object.assign(settings, p),
  'discord:available': () => false,
  'bug:where': () => ({ kind: 'local', place: '', missing: null, custom: '', to: 'folder', local: '' }),
  'stream:status': () => ({ error: null, account: false }),
  'shot:list': () => [], 'files:list': () => [],
};
// Every invoke in preload.js gets an answer.
for (const [, ch] of fs.readFileSync(path.join(src, 'src/main/preload.js'), 'utf8').matchAll(/invoke\('([^']+)'/g)) { try { ipcMain.handle(ch, (_e, ...a) => (answers[ch] ? answers[ch](...a) : null)); } catch { /* listed twice */ } }
ipcMain.on('browser:bounds', (_e, b) => { bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) }; layout(); });
ipcMain.on('browser:show', (_e, v) => { showing = !!v; if (showing && !tab) open(settings.homePage); layout(); });
ipcMain.on('browser:open', (_e, { url }) => open(url));
app.whenReady().then(() => {
  win = new BrowserWindow({ width: 1600, height: 900, fullscreen: true, backgroundColor: '#0b0d12', show: false, autoHideMenuBar: true, webPreferences: { preload: path.join(src, 'src/main/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.setMenu(null);
  win.on('focus', () => win.webContents.send('window:focus', true));
  win.loadFile(path.join(src, 'src/renderer/index.html'));
  win.once('ready-to-show', () => win.show());
});
