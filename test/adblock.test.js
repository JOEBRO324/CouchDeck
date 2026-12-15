// node --test: the ad blocker waits until a web page needs it (src/main/adblock.js).
// The real blocking library is swapped for a small stand-in that records what was asked of it.
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const calls = [];
let libLoads = 0;
const fakeEngine = () => {
  const on = new Set();
  return {
    isBlockingEnabled: (s) => on.has(s),
    enableBlockingInSession: (s) => { on.add(s); calls.push('enable'); },
    disableBlockingInSession: (s) => { on.delete(s); calls.push('disable'); },
    match: () => ({ match: true }),
    serialize: () => new Uint8Array([1]),
  };
};
const fakeLib = {
  ElectronBlocker: { deserialize: () => { calls.push('read list'); return fakeEngine(); }, parse: fakeEngine, fromLists: async () => fakeEngine() },
  Request: { fromRawDetails: (d) => d },
  adsAndTrackingLists: [],
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@ghostery/adblocker-electron') { libLoads++; return fakeLib; }
  return load.call(this, request, ...rest);
};

const ENGINE = require('@ghostery/adblocker/package.json').version;
function freshAdblock(cacheAgeDays, { tag = ENGINE } = {}) {
  delete require.cache[require.resolve('../src/main/adblock')];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-adblock-'));
  const bin = path.join(dir, 'adblock-engine.bin');
  fs.writeFileSync(bin, 'x');
  if (tag !== null) fs.writeFileSync(path.join(dir, 'adblock-engine.ver'), tag);
  const t = new Date(Date.now() - cacheAgeDays * 24 * 3600 * 1000);
  fs.utimesSync(bin, t, t);
  calls.length = 0; libLoads = 0;
  return { adblock: require('../src/main/adblock'), dir };
}

test('a fresh saved list is not read at startup, only when the first web page opens', async () => {
  const { adblock, dir } = freshAdblock(1);
  const session = {};
  await adblock.start(session, dir, { enabled: true });
  assert.strictEqual(libLoads, 0, 'the blocking library is not loaded at startup');
  assert.deepStrictEqual(calls, []);
  adblock.ensure();
  assert.deepStrictEqual(calls, ['read list', 'enable'], 'blocking is on before the page is made');
  adblock.ensure();
  assert.deepStrictEqual(calls, ['read list', 'enable'], 'the list is read once');
});

test('turning the blocker off or on before any page opens is kept for when the list is read', async () => {
  const { adblock, dir } = freshAdblock(1);
  await adblock.start({}, dir, { enabled: true });
  adblock.setEnabled(false);
  adblock.ensure();
  assert.deepStrictEqual(calls, ['read list'], 'turned off: the list is read, but blocking stays off');
  adblock.setEnabled(true);
  assert.deepStrictEqual(calls, ['read list', 'enable']);
});

test('a pop-up check reads the waiting list first', async () => {
  const { adblock, dir } = freshAdblock(1);
  await adblock.start({}, dir, { enabled: true });
  assert.strictEqual(adblock.isBlockedPopup('http://ad.example/', 'http://site.example/'), true);
  assert.deepStrictEqual(calls, ['read list', 'enable']);
});

test('an old saved list is still read at startup, so a new one can be downloaded then', async () => {
  const { adblock, dir } = freshAdblock(5);
  const done = adblock.start({}, dir, { enabled: true });
  assert.deepStrictEqual(calls.slice(0, 2), ['read list', 'enable']);
  await done;
});

test('a list saved by another engine version (after an update) is read at startup, as before', async () => {
  for (const tag of [null, '0.0.1']) {
    const { adblock, dir } = freshAdblock(1, { tag });
    await adblock.start({}, dir, { enabled: true });
    assert.deepStrictEqual(calls.slice(0, 2), ['read list', 'enable'], `tag ${tag}`);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'adblock-engine.ver'), 'utf8'), ENGINE, 'next start can wait again');
  }
});
