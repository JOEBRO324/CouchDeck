// node --test: the desktop shortcut each new version remakes (src/main/shortcut.js) and its icon (scripts/make-icon.js).
const electron = require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const shortcut = require('../src/main/shortcut');
const icon = require('../scripts/make-icon');

const D = '/home/me/Desktop';
const lnk = path.join(D, 'CouchDeck.lnk');
const base = { enabled: true, version: '0.4.14', exe: 'C:/Games/CouchDeck/CouchDeck.exe', desktop: D };

test('the first run of a version makes the shortcut', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, made: null }), { remove: [], create: lnk });
});

test('nothing happens while the same version runs from the same place', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, made: { version: '0.4.14', target: base.exe, file: lnk } }), { remove: [], create: null });
  // Windows paths don't care about upper and lower case
  assert.deepStrictEqual(shortcut.plan({ ...base, made: { version: '0.4.14', target: base.exe.toUpperCase(), file: lnk } }), { remove: [], create: null });
});

test('a new version deletes the old shortcut and makes a new one', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, made: { version: '0.4.13', target: base.exe, file: lnk } }), { remove: [lnk], create: lnk });
});

test('a copy unzipped somewhere else takes the shortcut over', () => {
  const r = shortcut.plan({ ...base, made: { version: '0.4.14', target: 'C:/Users/me/Downloads/CouchDeck/CouchDeck.exe', file: lnk } });
  assert.deepStrictEqual(r, { remove: [lnk], create: lnk });
});

test('a desktop that moved (into OneDrive) loses the old shortcut and gets the new one', () => {
  const old = '/home/me/OldDesktop/CouchDeck.lnk';
  assert.deepStrictEqual(shortcut.plan({ ...base, made: { version: '0.4.14', target: base.exe, file: old } }), { remove: [old], create: lnk });
});

test('turned off: the shortcut CouchDeck made goes, nothing new is made', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, enabled: false, made: { version: '0.4.13', target: base.exe, file: lnk } }), { remove: [lnk], create: null });
  assert.deepStrictEqual(shortcut.plan({ ...base, enabled: false, made: null }), { remove: [], create: null });
});

test('only a CouchDeck.lnk is ever deleted, whatever the settings file says', () => {
  for (const file of ['C:/Users/me/Desktop/Steam.lnk', 'C:/Users/me/Documents/notes.txt', 'C:/Users/me/Desktop', '', null, 42]) {
    assert.deepStrictEqual(shortcut.plan({ ...base, made: { version: '0.4.13', target: base.exe, file } }).remove, [], String(file));
  }
  assert.ok(shortcut.ours('C:\\Users\\me\\Desktop\\CouchDeck.lnk'));
  assert.ok(!shortcut.ours('C:\\Users\\me\\Desktop\\CouchDeck.exe'));
});

test('sync: an update swaps the shortcut and copies the couch icon out of the app', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-shortcut-'));
  const desktop = path.join(tmp, 'Desktop'), data = path.join(tmp, 'AppData');
  fs.mkdirSync(desktop); fs.mkdirSync(data);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  let version = '0.4.13';
  const made = [];
  Object.assign(electron.app, { isPackaged: true, getVersion: () => version, getPath: (n) => (n === 'desktop' ? desktop : data) });
  electron.shell.writeShortcutLink = (file, op, opts) => { made.push({ file, op, opts }); fs.writeFileSync(file, `link ${version}`); return true; };
  t.after(() => { Object.defineProperty(process, 'platform', platform); electron.app.isPackaged = false; fs.rmSync(tmp, { recursive: true, force: true }); });

  const settings = { desktopShortcut: true, desktopShortcutMade: null };
  settings.desktopShortcutMade = shortcut.sync(settings);
  const file = path.join(desktop, 'CouchDeck.lnk');
  assert.deepStrictEqual(settings.desktopShortcutMade, { version: '0.4.13', target: process.execPath, file });
  assert.strictEqual(made[0].op, 'create');
  assert.strictEqual(made[0].opts.target, process.execPath);
  assert.strictEqual(made[0].opts.icon, path.join(data, 'CouchDeck.ico'));
  assert.ok(fs.readFileSync(path.join(data, 'CouchDeck.ico')).equals(fs.readFileSync(shortcut.ICON_SRC)));

  assert.strictEqual(shortcut.sync(settings), undefined, 'same version again: nothing to do');
  assert.strictEqual(made.length, 1);

  version = '0.4.14';
  settings.desktopShortcutMade = shortcut.sync(settings);
  assert.strictEqual(made.length, 2);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'link 0.4.14');
  assert.strictEqual(settings.desktopShortcutMade.version, '0.4.14');

  settings.desktopShortcut = false;
  assert.strictEqual(shortcut.sync(settings), null);
  assert.ok(!fs.existsSync(file), 'turned off: the shortcut is gone');
});

test('sync does nothing when running from source', () => {
  assert.strictEqual(shortcut.sync({ desktopShortcut: true }), undefined);
});

test('the icon is the couch logo at every Windows size, and up to date with scripts/make-icon.js', () => {
  const buf = fs.readFileSync(shortcut.ICON_SRC);
  assert.strictEqual(buf.readUInt16LE(2), 1, 'an icon file');
  const n = buf.readUInt16LE(4);
  assert.strictEqual(n, icon.SIZES.length);
  for (let i = 0; i < n; i++) {
    const e = 6 + i * 16;
    const size = buf[e] || 256;
    assert.strictEqual(size, icon.SIZES[i]);
    const at = buf.readUInt32LE(e + 12);
    assert.strictEqual(buf.readUInt32BE(at), 0x89504e47, 'a PNG inside');
    assert.strictEqual(buf.readUInt32BE(at + 16), size, 'PNG width');
  }
  assert.ok(buf.equals(icon.ico()), 'run `node scripts/make-icon.js` after changing the couch or its colours');
});

test('a shortcut the installer already made for this CouchDeck is taken over, not made twice', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, made: null, existing: lnk }), { remove: [], create: null, adopt: lnk });
  // an install for everyone puts it on the shared Public desktop: that one is kept and none is added
  const pub = 'C:/Users/Public/Desktop/CouchDeck.lnk';
  assert.deepStrictEqual(shortcut.plan({ ...base, made: null, existing: pub }), { remove: [], create: null, adopt: pub });
  // the old one from an unzipped copy elsewhere goes
  const r = shortcut.plan({ ...base, made: { version: '0.4.13', target: 'C:/Old/CouchDeck.exe', file: '/home/me/OldDesktop/CouchDeck.lnk' }, existing: lnk });
  assert.deepStrictEqual(r, { remove: ['/home/me/OldDesktop/CouchDeck.lnk'], create: null, adopt: lnk });
});

test('turned off, the installer\'s shortcut it never took over is left alone', () => {
  assert.deepStrictEqual(shortcut.plan({ ...base, enabled: false, made: null, existing: lnk }), { remove: [], create: null });
});
