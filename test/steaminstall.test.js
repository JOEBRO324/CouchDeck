// node --test: Steam's install box when Steam is closed or slow to start (src/main/steaminstall.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./_electron-stub');
const library = require('../src/main/library');
const steaminstall = require('../src/main/steaminstall');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-steam-'));
fs.mkdirSync(path.join(root, 'steamapps'));
library.steamRoots = () => [root]; // steaminstall reads appmanifest files from here
const manifest = (appid) => path.join(root, 'steamapps', `appmanifest_${appid}.acf`);
const writeManifest = (appid) => fs.writeFileSync(manifest(appid), `"AppState"\n{\n"appid" "${appid}"\n"name" "Test Game"\n"StateFlags" "1026"\n}\n`);

function setup({ steamUpAfter = 0, unknown = false } = {}) {
  const log = [];
  const urls = [];
  const helper = [];
  const t0 = Date.now();
  steaminstall.init({
    helper: (cmd) => { helper.push(cmd); return true; },
    openUrl: (u) => urls.push({ u, at: Date.now() - t0 }),
    stepAside: () => {},
    comeBack: () => {},
    onChange: () => {},
    pollEvery: () => 3000,
    log: (t) => log.push(t),
    notify: (t) => log.push(`notify: ${t}`),
    steamState: () => Promise.resolve(unknown ? null : (Date.now() - t0 >= steamUpAfter ? { running: true, signedIn: true } : { running: false, signedIn: false })),
  });
  return { log, urls, helper, t0 };
}
test.afterEach(() => steaminstall.stop()); // a failed test mustn't leave a box open for the next one
async function advance(t, ms) {
  for (let done = 0; done < ms; done += 100) {
    t.mock.timers.tick(100);
    await new Promise((r) => setImmediate(r));
  }
}

test('Steam closed and slow to start: the 45 seconds count from when it is up, and it asks once more', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const s = setup({ steamUpAfter: 70000 });
  let result = null;
  steaminstall.ask('install', 'stream:111', 'Test Game').then((r) => { result = r; });
  await advance(t, 60000); // past the old 45-second limit
  assert.strictEqual(result, null, 'still waiting while Steam starts');
  assert.ok(s.log.some((l) => /not running; waiting for it to start/.test(l)));
  assert.ok(s.log.some((l) => l.startsWith('notify: Steam is starting')));
  assert.deepStrictEqual(s.helper[0], { cmd: 'steambox', value: true, kind: 'install', name: 'Test Game' });
  await advance(t, 25000); // Steam up at 70 s; 12 s later still no box: asked once more
  assert.ok(s.log.some((l) => /Steam is up after 7\d s/.test(l)));
  assert.strictEqual(s.urls.length, 2);
  assert.strictEqual(s.urls[1].u, 'steam://install/111');
  // The box shows, Install is pressed (manifest written), the box closes.
  steaminstall.helperEvent({ type: 'boxwin', title: 'Install - Test Game', match: 'title matches' });
  writeManifest(111);
  steaminstall.helperEvent({ type: 'boxgone' });
  await advance(t, 1000);
  assert.strictEqual(result, 'started');
  assert.strictEqual(s.urls.length, 2, 'asked again only once');
  steaminstall.stop();
  fs.unlinkSync(manifest(111));
});

test('Steam closed and never comes up: nosteam after the start limit, not nobox at 45 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  setup({ steamUpAfter: Infinity });
  let result = null;
  steaminstall.ask('install', 'stream:222', 'Other').then((r) => { result = r; });
  await advance(t, steaminstall.STEAM_START_MAX - 2000);
  assert.strictEqual(result, null);
  await advance(t, 3000);
  assert.strictEqual(result, 'nosteam');
});

test('Steam already up and no box: nobox after 45 seconds, as before, and no second request', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const s = setup({ steamUpAfter: 0 });
  let result = null;
  steaminstall.ask('install', 'stream:333', 'Up').then((r) => { result = r; });
  await advance(t, steaminstall.BOX_WAIT - 1000);
  assert.strictEqual(result, null);
  await advance(t, 2000);
  assert.strictEqual(result, 'nobox');
  assert.strictEqual(s.urls.length, 1);
  assert.ok(!s.log.some((l) => l.startsWith('notify:')));
});

test('Steam state unknown (reg failed): behaves as before', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const s = setup({ unknown: true });
  let result = null;
  steaminstall.ask('install', 'stream:444', 'Unknown').then((r) => { result = r; });
  await advance(t, steaminstall.BOX_WAIT + 1000);
  assert.strictEqual(result, 'nobox');
  assert.strictEqual(s.urls.length, 1);
});

test('A Steam window while Steam was starting counts as Steam being up (sign-in box)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  setup({ steamUpAfter: Infinity });
  let result = null;
  steaminstall.ask('install', 'stream:555', 'Sign').then((r) => { result = r; });
  await advance(t, 20000);
  steaminstall.helperEvent({ type: 'boxwin', title: 'Sign in to Steam', match: 'title matches' });
  await advance(t, steaminstall.STEAM_START_MAX); // well past the start limit: the window is up, so keep waiting
  assert.strictEqual(result, null);
  steaminstall.helperEvent({ type: 'boxgone' });
  await advance(t, 4000);
  assert.strictEqual(result, 'cancelled');
});

test('parseSteamActive reads reg output', () => {
  const out = 'HKEY_CURRENT_USER\\Software\\Valve\\Steam\\ActiveProcess\n    pid    REG_DWORD    0x1a2c\n    SteamClientDll    REG_SZ    C:\\x\n    ActiveUser    REG_DWORD    0x12345\n';
  assert.deepStrictEqual(library.parseSteamActive(out), { pid: 0x1a2c, user: 0x12345 });
  assert.deepStrictEqual(library.parseSteamActive('    pid    REG_DWORD    0x0\n    ActiveUser    REG_DWORD    0x0'), { pid: 0, user: 0 });
});
