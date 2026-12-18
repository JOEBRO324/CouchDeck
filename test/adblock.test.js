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
let lastEngine = null;
// Shaped like the library's compiled list scripts: helpers, then the call "(function name(...){...})(...[`arg`,...])".
const listScript = (name, arg, host) => `function safeSelf(){}(function ${name}(...e){x(e)})(...[\`${encodeURIComponent(arg)}\`,\`${host}\`])`;
const PRUNE = (h) => listScript('jsonPrune', 'playerResponse.adPlacements playerAds', h);
const RESPONSE = (h) => listScript('trustedReplaceFetchResponse', '"adSlots"', h);
const AD_FIELD = (h) => listScript('setConstant', 'ytInitialPlayerResponse.adPlacements', h);
const FLAG = (h) => listScript('setConstant', 'ytcfg.data_.EXPERIMENT_FLAGS.all_web_enable_network_machine', h);
const REQUEST = (h) => listScript('trustedJsonEditXhrRequest', '[?..userAgent*="channel"]..client+={"clientScreen":"CHANNEL"}', h);
const SCRIPT_EDIT = (h) => listScript('replaceNodeText', 'script', h);
const listScripts = (h) => [PRUNE(h), RESPONSE(h), AD_FIELD(h), FLAG(h), REQUEST(h), SCRIPT_EDIT(h)];
const fakeEngine = () => {
  const on = new Set();
  return lastEngine = {
    isBlockingEnabled: (s) => on.has(s),
    enableBlockingInSession: (s) => { on.add(s); calls.push('enable'); },
    disableBlockingInSession: (s) => { on.delete(s); calls.push('disable'); },
    match: () => ({ match: true }),
    serialize: () => new Uint8Array([1]),
    getCosmeticsFilters: ({ hostname }) => ({ active: true, styles: '', scripts: listScripts(hostname) }),
    // like the library: an arrow function property, looked up on each call
    onInjectCosmeticFilters: (event, url) => {
      event.sender.insertCSS('css');
      for (const code of listScripts(new URL(url).hostname)) event.sender.executeJavaScript(code);
    },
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

test('YouTube pages get the list\'s ad-removing scripts up front, one by one, and only while the blocker is on', async () => {
  const { adblock, dir } = freshAdblock(1);
  await adblock.start({}, dir, { enabled: true });
  assert.strictEqual(adblock.earlyScripts('https://example.com/'), null, 'other sites keep the usual way');
  assert.deepStrictEqual(calls, [], 'and do not read the list for this');
  const h = 'www.youtube.com';
  assert.deepStrictEqual(adblock.earlyScripts('https://www.youtube.com/watch?v=x'), [PRUNE(h), RESPONSE(h), AD_FIELD(h)],
    'only the ones that take ads out of what YouTube sends back; not its settings, requests or scripts (0.4.20 broke YouTube)');
  assert.ok(adblock.earlyScripts('https://m.youtube.com/'), 'any YouTube address');
  assert.strictEqual(adblock.earlyScripts('file:///youtube.com'), null);
  adblock.setEnabled(false);
  assert.strictEqual(adblock.earlyScripts('https://www.youtube.com/'), null, 'turned off: nothing runs');
});

test('the library\'s late copy of the early scripts is skipped on YouTube, the rest and its styles still go in', async () => {
  const { adblock, dir } = freshAdblock(1);
  await adblock.start({}, dir, { enabled: true });
  adblock.ensure();
  const engineDone = [];
  const sender = { insertCSS: (c) => engineDone.push(c), executeJavaScript: (j) => { engineDone.push(j); return Promise.resolve(); } };
  const main = { parent: null }; const sub = { parent: main };
  const eng = lastEngine; // the stand-in read in ensure(), with the wrapped handler in place
  const y = 'www.youtube.com', e = 'example.com';
  eng.onInjectCosmeticFilters({ sender, senderFrame: main }, 'https://www.youtube.com/watch?v=x', undefined);
  assert.deepStrictEqual(engineDone, ['css', FLAG(y), REQUEST(y), SCRIPT_EDIT(y)], 'YouTube page: styles and the scripts not already run early');
  engineDone.length = 0;
  eng.onInjectCosmeticFilters({ sender, senderFrame: sub }, 'https://www.youtube.com/embed/x', undefined);
  assert.deepStrictEqual(engineDone, ['css', ...listScripts(y)], 'frames inside a page: as before');
  engineDone.length = 0;
  eng.onInjectCosmeticFilters({ sender, senderFrame: main }, 'https://example.com/', undefined);
  assert.deepStrictEqual(engineDone, ['css', ...listScripts(e)], 'other sites: as before');
});
