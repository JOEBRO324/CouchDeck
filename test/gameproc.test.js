// Close game and the folder watch only ever touch the game's own programs.
const test = require('node:test');
const assert = require('node:assert');
const gp = require('../src/main/gameproc');

const steamGame = { id: 'steam:1145360', installDir: 'D:\\SteamLibrary\\steamapps\\common\\Hades', launch: { type: 'url', url: 'steam://rungameid/1145360' } };

test('a Steam game: programs inside its folder, nothing else', () => {
  const t = gp.targets(steamGame);
  assert.deepStrictEqual(t.dirs, ['d:\\steamlibrary\\steamapps\\common\\hades']);
  const list = [
    { pid: 10, path: 'D:\\SteamLibrary\\steamapps\\common\\Hades\\x64\\Hades.exe', window: true },
    { pid: 11, path: 'D:\\SteamLibrary\\steamapps\\common\\Hades II\\Hades2.exe', window: true }, // another game, same start
    { pid: 12, path: 'C:\\Program Files (x86)\\Steam\\steam.exe', window: true },
    { pid: 13, path: 'D:\\SteamLibrary\\steamapps\\common\\Hades\\UnityCrashHandler64.exe', window: false },
  ];
  assert.deepStrictEqual(gp.pick(list, t).map((x) => x.pid), [10, 13]);
});

test('folders that hold many games never count as one game', () => {
  for (const d of ['C:\\', 'C:\\Program Files', 'C:\\Program Files (x86)\\', 'D:\\SteamLibrary\\steamapps\\common', 'C:\\Program Files\\Epic Games',
    'C:\\Program Files\\WindowsApps', 'C:\\Users\\Josef', 'C:\\Windows\\System32', 'D:\\Games', 'relative\\folder', '']) {
    assert.strictEqual(gp.safeDir(d), '', d);
  }
  assert.strictEqual(gp.safeDir('C:/Program Files/Epic Games/Fortnite/'), 'c:\\program files\\epic games\\fortnite');
});

test('store apps, Windows and CouchDeck are never picked, even inside a game folder', () => {
  const t = gp.targets({ installDir: 'C:\\Games\\Odd' });
  const list = [
    { pid: 1, path: 'C:\\Games\\Odd\\steam.exe' },
    { pid: 2, path: 'C:\\Games\\Odd\\CouchDeck.exe' },
    { pid: 3, path: 'C:\\Games\\Odd\\Odd.exe' },
  ];
  assert.deepStrictEqual(gp.pick(list, t).map((x) => x.pid), [3]);
});

test('a custom game: its exact program (or the shortcut target), not its whole folder', () => {
  const g = { source: 'Custom', launch: { type: 'exe', path: 'C:\\Emu\\RetroArch\\retroarch.exe', args: [] } };
  const t = gp.targets(g);
  assert.deepStrictEqual(t, { dirs: [], paths: ['c:\\emu\\retroarch\\retroarch.exe'], names: [] });
  const list = [{ pid: 5, path: 'C:\\Emu\\RetroArch\\retroarch.exe' }, { pid: 6, path: 'C:\\Emu\\RetroArch\\other.exe' }];
  assert.deepStrictEqual(gp.pick(list, t).map((x) => x.pid), [5]);
  const lnk = gp.targets({ launch: { type: 'exe', path: 'C:\\Users\\J\\Desktop\\Fire Ash.lnk' } }, { shortcutTarget: 'C:\\Games\\FireAsh\\Game.exe' });
  assert.deepStrictEqual(lnk.paths, ['c:\\games\\fireash\\game.exe']);
});

test('Battle.net: the game program names, never the Battle.net app it starts through', () => {
  const g = { installDir: 'C:\\Program Files (x86)\\Overwatch', watchExe: ['Overwatch.exe'], launch: { type: 'exe', path: 'C:\\Program Files (x86)\\Battle.net\\Battle.net.exe', viaLauncher: true } };
  const t = gp.targets(g);
  assert.deepStrictEqual(t.paths, []);
  assert.deepStrictEqual(t.names, ['overwatch.exe']);
});

test('the window in front counts only when nothing else is found, and never if it is Windows or a store app', () => {
  const t = gp.targets({ launch: { type: 'url', url: 'steam://rungameid/123' } });
  assert.strictEqual(gp.hasTargets(t), false);
  assert.deepStrictEqual(gp.pick([{ pid: 7, path: 'C:\\Emu\\dolphin.exe', hint: true }], t).map((x) => x.pid), [7]);
  assert.deepStrictEqual(gp.pick([{ pid: 7, path: 'C:\\Emu\\dolphin.exe', hint: true }], t, { useHint: false }), []);
  assert.deepStrictEqual(gp.pick([{ pid: 8, path: 'C:\\Windows\\explorer.exe', hint: true }], t), []);
  assert.deepStrictEqual(gp.pick([{ pid: 9, path: 'C:\\Program Files (x86)\\Steam\\steam.exe', hint: true }], t), []);
  // Found by folder: the hint isn't added on top.
  const t2 = gp.targets(steamGame);
  const list = [{ pid: 10, path: 'D:\\SteamLibrary\\steamapps\\common\\Hades\\Hades.exe' }, { pid: 11, path: 'C:\\Tools\\obs64.exe', hint: true }];
  assert.deepStrictEqual(gp.pick(list, t2).map((x) => x.pid), [10]);
});

test('describe names the programs for the confirm message', () => {
  assert.strictEqual(gp.describe([{ pid: 1, path: 'C:\\G\\Hades.exe' }]), 'Hades.exe');
  assert.strictEqual(gp.describe([{ pid: 1, path: 'C:\\G\\Hades.exe' }, { pid: 2, path: 'C:\\G\\Crash.exe' }]), 'Hades.exe and 1 more');
  assert.strictEqual(gp.describe([]), '');
});
