// node --test: how the updater tells an unzipped CouchDeck from an installed one, and the script that swaps versions.
const electron = require('./_electron-stub');
electron.app.getVersion = () => '0.4.24';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const updater = require('../src/main/updater');

test('an install made by the setup program is told apart by its uninstaller', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-kind-'));
  const exe = path.join(dir, 'CouchDeck.exe');
  assert.strictEqual(updater.installKind(exe), 'zip');
  fs.writeFileSync(path.join(dir, 'Uninstall CouchDeck.exe'), '');
  assert.strictEqual(updater.installKind(exe), 'setup');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('file names: zips for unzipped copies, setups for installed ones', () => {
  assert.deepStrictEqual(updater.versionOf('CouchDeck-0.4.24-win.zip', 'zip'), [0, 4, 24]);
  assert.deepStrictEqual(updater.versionOf('CouchDeck-0.4.24-setup.exe', 'setup'), [0, 4, 24]);
  assert.deepStrictEqual(updater.versionOf('CouchDeck-0.4.24-setup (1).exe', 'setup'), [0, 4, 24]);
  assert.strictEqual(updater.versionOf('CouchDeck-0.4.24-setup.exe', 'zip'), null);
  assert.strictEqual(updater.versionOf('CouchDeck-0.4.24-win.zip', 'setup'), null);
});

test('a newer setup in a folder is found only for an installed copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-find-'));
  const f = path.join(dir, 'CouchDeck-99.0.0-setup.exe');
  fs.writeFileSync(f, Buffer.alloc(41 * 1024 * 1024));
  assert.strictEqual(updater.findUpdate(dir, 'zip'), null);
  const u = updater.findUpdate(dir, 'setup');
  assert.strictEqual(u.file, f);
  assert.strictEqual(u.kind, 'setup');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an installed copy updates by running the setup silently into its own folder, then starts again', () => {
  const s = updater.swapScript({ kind: 'setup', pid: 4242, setup: 'C:\\T\\CouchDeck-1.0.0-setup.exe', installDir: 'C:\\My Games\\CouchDeck', exe: 'C:\\My Games\\CouchDeck\\CouchDeck.exe', log: 'C:\\T\\u.log' });
  const lines = s.split('\r\n');
  assert.ok(lines.includes('start "" /wait "C:\\T\\CouchDeck-1.0.0-setup.exe" --updated /S /D=C:\\My Games\\CouchDeck'));
  assert.ok(!/robocopy/.test(s));
  assert.ok(lines.indexOf('start "" "C:\\My Games\\CouchDeck\\CouchDeck.exe"') > lines.findIndex((l) => l.includes('--updated')));
});

test('an unzipped copy still copies the new files over itself', () => {
  const s = updater.swapScript({ kind: 'zip', pid: 4242, src: 'C:\\T\\x', installDir: 'C:\\CouchDeck', exe: 'C:\\CouchDeck\\CouchDeck.exe', tmp: 'C:\\T\\x', log: 'C:\\T\\u.log' });
  assert.ok(/robocopy "C:\\T\\x" "C:\\CouchDeck"/.test(s));
  assert.ok(!/--updated/.test(s));
});
