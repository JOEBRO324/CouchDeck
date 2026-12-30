// node --test: the native helper, really run on Windows, gives CouchDeck the same answers as the programs it replaces
// (reg, tasklist, PowerShell). Skipped anywhere else, and until the helper has been built (npm run helper).
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const winhelper = require('../src/main/winhelper');
const winask = require('../src/main/winask');
const library = require('../src/main/library');
const gamebar = require('../src/main/gamebar');
const discordapp = require('../src/main/discordapp');

const exe = winhelper.nativeExe();
const live = exe ? test : test.skip;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-live-'));
async function timed(fn) { const t = performance.now(); const v = await fn(); return [v, Math.round(performance.now() - t)]; }
// The same question three ways: a helper started for it, the running helper, and the old programs.
async function threeWays(t, name, ask) {
  winhelper._useExe(exe);
  const [once, a] = await timed(ask);
  winhelper.start(dir);
  for (let i = 0; i < 200 && !winhelper.isReady(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(winhelper.isReady(), 'the helper got ready');
  const [running, b] = await timed(ask);
  winhelper.stop();
  winhelper._useExe(null);
  const [old, c] = await timed(ask);
  t.diagnostic(`${name}: own helper ${a} ms, running helper ${b} ms, before ${c} ms`);
  assert.deepStrictEqual(once, old, `${name}: helper started for it`);
  assert.deepStrictEqual(running, old, `${name}: running helper`);
  return old;
}

live('registry reads: a value, a default value, a missing one, a whole tree', async (t) => {
  const key = 'HKCU\\Software\\CouchDeckTest';
  const reg = (...a) => execFileSync('reg', a, { stdio: 'pipe' });
  t.after(() => { try { reg('delete', key, '/f'); } catch { /* not there */ } });
  reg('add', key, '/v', 'RunningAppID', '/t', 'REG_DWORD', '/d', '620', '/f');
  reg('add', key, '/ve', '/d', '"C:\\Some Dir\\Discord.exe" --url -- "%1"', '/f');
  const id = await threeWays(t, 'value', async () => /RunningAppID\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec((await winask.regQuery(['query', key, '/v', 'RunningAppID'])).out)[1]);
  assert.strictEqual(parseInt(id, 16), 620);
  const cmd = await threeWays(t, 'default value', async () => discordapp.regDefault((await winask.regQuery(['query', key, '/ve'])).out));
  assert.strictEqual(cmd, '"C:\\Some Dir\\Discord.exe" --url -- "%1"');
  assert.strictEqual(await threeWays(t, 'missing', async () => (await winask.regQuery(['query', `${key}\\Nope`])).missing), true);
});

live('the questions CouchDeck asks: running programs, Steam, Game Bar, Discord', async (t) => {
  assert.strictEqual(await threeWays(t, 'running program', () => winask.anyRunning(['nothing.exe', path.basename(process.execPath).toLowerCase()])), true);
  assert.strictEqual(await threeWays(t, 'program not running', () => winask.anyRunning(['nothing.exe'])), false);
  await threeWays(t, 'Steam game', () => winask.steamRunningApp());
  await threeWays(t, 'Steam', () => library.steamActive());
  await threeWays(t, 'Game Bar', () => gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => true }));
  await threeWays(t, 'Discord', () => discordapp.findOnPc());
});

live('a library scan finds the same games, with a pretend GOG game and program list entries', async (t) => {
  const exeFile = path.join(dir, 'game.exe');
  fs.writeFileSync(exeFile, '');
  const uninstall = 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CouchDeckTest';
  const gog = 'HKLM\\SOFTWARE\\GOG.com\\Games\\1207664643';
  const add = (key, name, value) => execFileSync('reg', ['add', key, '/v', name, '/d', value, '/reg:64', '/f'], { stdio: 'pipe' });
  t.after(() => { for (const k of [uninstall, gog]) try { execFileSync('reg', ['delete', k, '/reg:64', '/f'], { stdio: 'pipe' }); } catch { /* not there */ } });
  add(gog, 'gameID', '1207664643'); add(gog, 'gameName', 'Zażółć: Ōkami 大神'); add(gog, 'exe', exeFile);
  add(uninstall, 'DisplayName', 'Some EA Game'); add(uninstall, 'InstallLocation', dir); add(uninstall, 'UninstallString', '"C:\\x\\__Installer\\y.exe"');
  fs.mkdirSync(path.join(dir, '__Installer'), { recursive: true });
  fs.writeFileSync(path.join(dir, '__Installer', 'installerdata.xml'), '<a><contentID>1234</contentID></a>');
  // reg.exe writes other alphabets in the console's code page, which the old way misread; everything else is the same.
  const plain = (games) => games.map((g) => ({ ...g, name: g.source === 'GOG' ? 'GOG' : g.name }));
  const games = await threeWays(t, 'library scan', async () => plain(await library.scanAll(dir)));
  assert.deepStrictEqual(games.map((g) => g.id).sort(), ['ea:1234', 'gog:1207664643']);
  winhelper._useExe(exe);
  assert.strictEqual((await library.scanAll(dir)).find((g) => g.source === 'GOG').name, 'Zażółć: Ōkami 大神');
  await threeWays(t, 'store list', async () => (await library.scanAll(dir)).filter((g) => g.source === 'Xbox'));
});
