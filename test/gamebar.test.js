// node --test: CouchDeck takes Game Bar's links only on PCs without Game Bar (src/main/gamebar.js).
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const gamebar = require('../src/main/gamebar');

const fakeProtocols = (registered = []) => {
  const on = new Set(registered);
  return {
    on,
    isDefaultProtocolClient: (s, exe, args) => on.has(s) && args[0] === gamebar.FLAG,
    setAsDefaultProtocolClient: (s) => { on.add(s); return true; },
    removeAsDefaultProtocolClient: (s) => { on.delete(s); return true; },
  };
};
const quiet = () => {};

test('a start for a Game Bar link is recognised, an ordinary start is not', () => {
  assert.strictEqual(gamebar.isLinkStart(['CouchDeck.exe', '--gamebar-link', 'ms-gamebar://launchforeground']), true);
  assert.strictEqual(gamebar.isLinkStart(['CouchDeck.exe', 'ms-gamebarservices://x']), true);
  assert.strictEqual(gamebar.isLinkStart(['CouchDeck.exe', 'MS-GAMEBAR:anything']), true);
  assert.strictEqual(gamebar.isLinkStart(['CouchDeck.exe']), false);
  assert.strictEqual(gamebar.isLinkStart(['CouchDeck.exe', '--windowed', 'https://ms-gamebar.example/']), false);
});

test('no Game Bar: CouchDeck becomes the app for both links, once', async () => {
  const p = fakeProtocols();
  assert.strictEqual(await gamebar.sync({ platform: 'win32', packaged: true, installed: async () => false, protocols: p, log: quiet }), 'registered');
  assert.deepStrictEqual([...p.on].sort(), ['ms-gamebar', 'ms-gamebarservices']);
  let writes = 0; p.setAsDefaultProtocolClient = () => { writes++; return true; };
  await gamebar.sync({ platform: 'win32', packaged: true, installed: async () => false, protocols: p, log: quiet });
  assert.strictEqual(writes, 0, 'nothing written again on the next start');
});

test('Game Bar installed (or maybe installed): its links are left to it, and an earlier CouchDeck registration goes', async () => {
  const p = fakeProtocols(['ms-gamebar', 'ms-gamebarservices']);
  assert.strictEqual(await gamebar.sync({ platform: 'win32', packaged: true, installed: async () => true, protocols: p, log: quiet }), 'gamebar');
  assert.deepStrictEqual([...p.on], []);
  // Doubt counts as installed: folder there and Windows' package list can't be read.
  assert.strictEqual(await gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => true, askWindows: () => Promise.reject(new Error('no')) }), true);
  assert.strictEqual(await gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => true, askWindows: async () => 0 }), false, 'folder left behind after an uninstall');
  assert.strictEqual(await gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => true, askWindows: async () => 1 }), true);
  assert.strictEqual(await gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => false, askWindows: async () => { throw new Error('not asked'); } }), false);
});

test('running from source or not on Windows: nothing is registered', async () => {
  const p = fakeProtocols();
  assert.strictEqual(await gamebar.sync({ platform: 'win32', packaged: false, installed: async () => false, protocols: p }), 'skipped');
  assert.strictEqual(await gamebar.sync({ platform: 'linux', packaged: true, installed: async () => false, protocols: p }), 'skipped');
  assert.strictEqual(p.on.size, 0);
});

test('uninstalling removes only CouchDeck\'s own registration', () => {
  const p = fakeProtocols(['ms-gamebar']);
  gamebar.remove({ protocols: p });
  assert.strictEqual(p.on.size, 0);
});
