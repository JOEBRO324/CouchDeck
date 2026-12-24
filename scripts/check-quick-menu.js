// Opens both quick menus of the real app with every row they can have, on small and big screens, and walks through
// them with a pretend controller: the focused row must always be fully on screen, down to the last row and around.
// Run: npx electron scripts/check-quick-menu.js --windowed <folder for screenshots>
// ("Installer test" runs it on Windows.) Not part of the app itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');

const OUT = path.resolve(process.argv[process.argv.length - 1]);
fs.mkdirSync(OUT, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'couchdeck-check-'));
app.setPath('userData', data);
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ setupDone: true, introAnimation: false }));
process.env.COUCHDECK_FAKE_HELPER = '1';
process.env.COUCHDECK_FAKEPAD = '1';
const { STYLES } = require('../src/renderer/stylelist');
require('../src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = [];
const say = (t) => { lines.push(t); console.log(t); };
let failed = 0;
const fail = (t) => { failed++; say(`FAIL ${t}`); };

// Everything the quick menu can list at once: a game running, sound, Bluetooth, Wake on LAN and the Discord app.
const FULL = { inGame: true, game: 'Pokemon Fire Ash', gameId: 'x', playingMins: 75, helper: true, bt: 'on', wake: 'Gaming PC', discordApp: { running: true }, sleepAt: null };

const PAD = `(() => {
  let st = { buttons: new Array(17).fill(0), axes: [0, 0, 0, 0] };
  navigator.getGamepads = () => [{ id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', connected: true, mapping: 'standard', index: 0,
    buttons: st.buttons.map((v) => ({ pressed: v > 0.5, value: v })), axes: st.axes.slice() }];
  window.__tap = async (i, ms = 50) => { st.buttons[i] = 1; await new Promise((r) => setTimeout(r, ms)); st.buttons[i] = 0; await new Promise((r) => setTimeout(r, 50)); };
})()`;
const UP = 12, DOWN = 13;

async function check(w, m, name, box, row, panel) {
  const run = (js) => w.webContents.executeJavaScript(js);
  const look = () => run(`(() => {
    const box = document.querySelector('${box}'), rows = [...box.querySelectorAll('${row}')], f = box.querySelector('${row}.focused');
    if (!f) return { none: true };
    const r = f.getBoundingClientRect(), b = box.getBoundingClientRect(), p = document.querySelector('${panel}').getBoundingClientRect();
    const hints = document.querySelector('#hints').getBoundingClientRect();
    return { i: rows.indexOf(f), n: rows.length, label: f.textContent, ok: r.top >= b.top - 1 && r.bottom <= b.bottom + 1 && r.top >= 0 && r.bottom <= Math.min(innerHeight, hints.top) + 1 && p.bottom <= innerHeight + 1,
      hidden: box.scrollHeight - box.clientHeight, end: box.scrollHeight - box.clientHeight - box.scrollTop, top: box.scrollTop, cls: box.className, rowH: r.height };
  })()`);
  let s = await look();
  if (s.none) return fail(`${name}: nothing focused`);
  const n = s.n, extra = s.hidden;
  if (s.i !== 0 || s.top > 1) fail(`${name}: opens on row ${s.i}, scrolled ${s.top}`);
  if (m.shots) await shot(w, `${m.shots}-top`);
  // Down through every row and around to the first, then up around to the last and back to the first.
  for (const [btn, step] of [[DOWN, 1], [UP, -1]]) {
    let want = 0;
    for (let k = 0; k < n; k++) {
      await run(`window.__tap(${btn})`);
      want = (want + step + n) % n;
      s = await look();
      if (s.none || s.i !== want) { fail(`${name}: ${step > 0 ? 'down' : 'up'} went to row ${s.i} (${s.label}), expected ${want}`); return; }
      if (!s.ok) fail(`${name}: row ${want} (${s.label}) isn't fully on screen`);
      if (want === n - 1 && s.end > 1) fail(`${name}: the last row is focused but the list isn't at its end (${s.end})`);
      if (want === 0 && s.top > 1) fail(`${name}: the first row is focused but the list isn't at its top (${s.top})`);
      if (want === n - 1 && step > 0) {
        await sleep(300);
        if (m.shots) await shot(w, `${m.shots}-last`);
        // The menu draws itself again whenever the volume or a value changes: it must stay where it is.
        w.webContents.send('quick:audio', { volume: 0.55 });
        await sleep(80);
        const again = await look();
        if (again.i !== n - 1 || Math.abs(again.top - s.top) > 1 || !again.ok) fail(`${name}: jumped when the volume changed (row ${again.i}, scrolled ${again.top} from ${s.top})`);
      }
      if (m.shots && want === Math.floor(n / 2) && step > 0) { await sleep(300); await shot(w, `${m.shots}-middle`); }
    }
  }
  // Held down: it repeats, and what's focused stays on screen.
  await run(`window.__tap(${DOWN}, 1200)`);
  s = await look();
  if (!s.ok || s.i < 3) fail(`${name}: holding down ended on row ${s.i}, on screen: ${s.ok}`);
  say(`ok   ${name}: ${n} rows, ${extra > 1 ? `${Math.round(extra / s.rowH * 10) / 10} rows' worth below the edge, all reachable` : 'all fit'}`);
}
async function shot(w, name) {
  const r = await w.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
  fs.writeFileSync(path.join(OUT, `${name}.jpg`), Buffer.from(r.data, 'base64'));
}
async function size(w, [width, height, deviceScaleFactor]) {
  await w.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
  await sleep(150);
}
async function attach(w) {
  w.webContents.debugger.attach('1.3');
  await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await w.webContents.debugger.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 40, g: 60, b: 80, a: 255 } });
  await w.webContents.executeJavaScript(PAD);
}
const MODES = [['off', ''], ['on', 'perf'], ['extreme', 'perf extreme']];
// Width, height and Windows scaling: a 4K TV at 300% (or 1080p at 150%) leaves 1280x720, at 100% 1920x1080.
const SIZES = [[1280, 720, 1], [1920, 1080, 1], [1366, 768, 1], [1024, 768, 1]];

app.whenReady().then(async () => {
  const guard = setTimeout(() => { fail('took longer than 8 minutes'); done(); }, 480000);
  const done = () => { clearTimeout(guard); say(failed ? `${failed} FAILED` : 'ALL OK'); fs.writeFileSync(path.join(OUT, 'result.txt'), lines.join('\n')); app.exit(failed ? 1 : 0); };
  try {
    await sleep(8000);
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'));
    let state = { ...FULL };
    ipcMain.removeHandler('quick:state');
    ipcMain.handle('quick:state', () => state);

    // 1. The see-through menu over games, web pages and the desktop
    const over = new BrowserWindow({ width: 1280, height: 720, frame: false, webPreferences: { preload: path.join(__dirname, '../src/main/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    await over.loadFile(path.join(__dirname, '../src/renderer/quick.html'));
    await attach(over);
    const openOver = async (theme) => { over.webContents.send('quick:hide'); await sleep(60); over.webContents.send('quick:open', { theme }); await sleep(450); };
    for (const sz of SIZES) for (const [kind, st] of [['game', FULL], ['no game', { ...FULL, inGame: false, game: null }]]) {
      state = st;
      await size(over, sz); await openOver('midnight');
      await check(over, { shots: sz[0] === 1280 && kind === 'game' ? 'over-game-1280x720' : sz[0] === 1920 && kind === 'game' ? 'over-game-1920x1080' : '' }, `over a game or page, ${sz[0]}x${sz[1]}, ${kind}`, '#items', '.item', '#panel');
    }
    state = FULL;
    await size(over, SIZES[0]);
    for (const t of STYLES) { await openOver(t.id); await check(over, { shots: ['crimson', 'daylight', 'terminal'].includes(t.id) ? `over-game-${t.id}` : '' }, `over a game or page, ${t.id}`, '#items', '.item', '#panel'); }
    over.webContents.send('quick:hide');
    over.hide();

    // 2. The one inside CouchDeck (Extreme mode, or "Switch to CouchDeck" in Settings)
    win.show(); win.focus();
    await attach(win);
    const openIn = async () => { win.webContents.send('quick:goto', 'home'); await sleep(350); win.webContents.send('quick:open-launcher', {}); await sleep(500); };
    const looks = async (theme, cls) => win.webContents.executeJavaScript(`document.documentElement.dataset.theme = '${theme}'; for (const c of ['perf', 'extreme']) document.body.classList.toggle(c, '${cls}'.split(' ').includes(c));`);
    for (const sz of SIZES) {
      await size(win, sz); await looks('midnight', ''); await openIn();
      await check(win, { shots: sz[0] === 1920 ? 'inside-1920x1080' : '' }, `inside CouchDeck, ${sz[0]}x${sz[1]}`, '#quick-items', '.quick-item', '#quick .quick-panel');
    }
    await size(win, SIZES[1]);
    for (const t of STYLES) for (const [mode, cls] of MODES) {
      await looks(t.id, cls); await openIn();
      await check(win, { shots: mode === 'extreme' && ['crimson', 'arcade', 'daylight'].includes(t.id) ? `inside-${t.id}-extreme` : t.id === 'arcade' && mode === 'off' ? 'inside-arcade-off' : '' }, `inside CouchDeck, ${t.id}, ${mode}`, '#quick-items', '.quick-item', '#quick .quick-panel');
    }
  } catch (e) { fail(e && e.stack || String(e)); }
  done();
});
