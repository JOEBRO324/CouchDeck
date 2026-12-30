// node --test: a library scan reads the registry all at once and without waiting on each read (src/main/library.js).
// Windows is pretended: reg.exe is a stand-in that answers from a small fake registry after a short delay.
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

Object.defineProperty(process, 'platform', { value: 'win32' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-reg-'));
const gogExe = path.join(dir, 'witcher.exe');
fs.writeFileSync(gogExe, '');
const ubiDir = 'D:\\Games\\Far Cry 5';

const val = (name, data) => `    ${name}    REG_SZ    ${data}`;
const REG = {
  'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games': ['HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1207664643',
    val('gameID', '1207664643'), val('gameName', 'The Witcher'), val('exe', gogExe), ''].join('\r\n'),
  'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs': ['HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\420',
    val('InstallDir', ubiDir), ''].join('\r\n'),
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall': ['HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay Install 420',
    val('DisplayName', 'Far Cry 5'), ''].join('\r\n'),
};
const DELAY = 50;
let running = 0;
let most = 0;
let syncRegCalls = 0;
cp.execFile = (file, args, opts, cb) => {
  if (file === 'powershell.exe') { setTimeout(() => cb(null, '[]'), DELAY); return {}; }
  running++; most = Math.max(most, running);
  setTimeout(() => {
    running--;
    const out = REG[args[1]];
    if (out) cb(null, out); else cb(Object.assign(new Error('ERROR: The system was unable to find the specified registry key or value.'), { code: 1 }), '');
  }, DELAY);
  return {};
};
const realSync = cp.execFileSync;
cp.execFileSync = (file, ...rest) => { if (file === 'reg') { syncRegCalls++; throw new Error('key missing'); } return realSync(file, ...rest); };

require('../src/main/winhelper')._useExe(null); // reg.exe, also on a PC where the native helper has been built
const library = require('../src/main/library');

test('a scan reads every registry key at once, and the stores find their games from those answers', async () => {
  const t0 = Date.now();
  const games = await library.scanAll(dir);
  const ms = Date.now() - t0;
  assert.deepStrictEqual(games.map((g) => g.id), ['gog:1207664643']);
  // Ubisoft turns the folder into a Windows path, which isn't there on the computer running the tests, but the
  // install was read from the registry.
  assert.ok(library.scanLog.some((l) => l.startsWith('Ubisoft: 420: folder missing')), library.scanLog.join('\n'));
  assert.strictEqual(syncRegCalls, 0, 'no registry read held up the app');
  assert.ok(most >= 10, `all reads ran together (${most} at once)`);
  assert.ok(ms < DELAY * 4, `the scan took about one read's time, not ten (${ms} ms)`);
});

test('outside a scan, a registry read still asks Windows right away', () => {
  syncRegCalls = 0;
  library.steamRoots();
  assert.strictEqual(syncRegCalls, 1);
});

// 0.4.26: editing a custom game from the launcher.
test('a custom game can be renamed and pointed at another program, keeping its art', () => {
  const lib = require('../src/main/library');
  const fs2 = require('fs'), os2 = require('os'), path2 = require('path');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'edit-'));
  fs2.writeFileSync(path2.join(dir, 'games.json'), JSON.stringify({ games: [{ name: 'Fire Ash', path: 'C:\\Games\\Game.exe', args: [], cover: 'c.jpg' }, { name: 'Other', path: 'x.exe' }] }));
  const id = lib.editManual(dir, 'manual:Fire Ash', { name: 'Pokémon Fire Ash', path: 'D:\\Fire Ash\\Game.exe', args: '-windowed "a b"' });
  assert.strictEqual(id, 'manual:Pokémon Fire Ash');
  const g = JSON.parse(fs2.readFileSync(path2.join(dir, 'games.json'), 'utf8')).games[0];
  assert.deepStrictEqual(g, { name: 'Pokémon Fire Ash', path: 'D:\\Fire Ash\\Game.exe', args: ['-windowed', 'a b'], cover: 'c.jpg' });
  assert.deepStrictEqual(lib.manualEntry(dir, id), { name: 'Pokémon Fire Ash', path: 'D:\\Fire Ash\\Game.exe', args: '-windowed "a b"' });
  assert.throws(() => lib.editManual(dir, id, { name: 'Other' }), /already/);
  assert.throws(() => lib.editManual(dir, id, { name: '  ' }), /empty/);
});
