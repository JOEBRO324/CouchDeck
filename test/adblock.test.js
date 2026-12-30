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

test('YouTube pages get none of the list\'s scripts, from a YouTube page or a YouTube frame; styles still go in', async () => {
  const { adblock, dir } = freshAdblock(1);
  await adblock.start({}, dir, { enabled: true });
  adblock.ensure();
  const engineDone = [];
  const sender = (page) => ({ getURL: () => page, insertCSS: (c) => engineDone.push(c), executeJavaScript: (j) => { engineDone.push(j); return Promise.resolve(); } });
  const main = { parent: null }; const sub = { parent: main };
  const eng = lastEngine; // the stand-in read in ensure(), with the wrapped handler in place
  const e = 'example.com';
  eng.onInjectCosmeticFilters({ sender: sender('https://www.youtube.com/watch?v=x'), senderFrame: main }, 'https://www.youtube.com/watch?v=x', undefined);
  assert.deepStrictEqual(engineDone, ['css'], 'YouTube page: styles only (the list scripts stopped YouTube loading, 0.4.20 to 0.4.22)');
  engineDone.length = 0;
  eng.onInjectCosmeticFilters({ sender: sender('https://www.youtube.com/watch?v=x'), senderFrame: sub }, 'https://accounts.google.com/frame', undefined);
  assert.deepStrictEqual(engineDone, ['css'], 'a frame inside a YouTube page: its scripts would run in the YouTube page, so none');
  engineDone.length = 0;
  eng.onInjectCosmeticFilters({ sender: sender('https://example.com/'), senderFrame: sub }, 'https://www.youtube.com/embed/x', undefined);
  assert.deepStrictEqual(engineDone, ['css'], 'a YouTube video inside another site: none either');
  engineDone.length = 0;
  eng.onInjectCosmeticFilters({ sender: sender('https://example.com/'), senderFrame: main }, 'https://example.com/', undefined);
  assert.deepStrictEqual(engineDone, ['css', ...listScripts(e)], 'other sites: as before');
});

test('YouTube addresses', () => {
  const { adblock } = freshAdblock(1);
  for (const u of ['https://www.youtube.com/watch?v=x', 'https://m.youtube.com/', 'https://music.youtube.com/', 'https://www.youtube-nocookie.com/embed/x', 'https://www.youtubekids.com/']) assert.ok(adblock.youtubeSite(u), u);
  for (const u of ['https://example.com/', 'file:///youtube.com', 'https://notyoutube.com/', 'not a url']) assert.ok(!adblock.youtubeSite(u), u);
});

test('the saved list: sealed and checked, damage is found, a list from before still opens', async () => {
  const real = load.call(Module, '@ghostery/adblocker', module, false);
  const engine = real.FiltersEngine.parse(['||ads.example^', 'example.com##.ad', '@@||quiet.example^$generichide'].join('\n'), { integrityCheck: false });
  const { adblock, dir } = freshAdblock(1);
  const { seal, unseal } = adblock.forTests;
  const plain = Buffer.from(engine.serialize());
  const sealed = seal(plain);
  assert.ok(plain.equals(unseal(sealed)), 'the same bytes come back');
  const back = real.FiltersEngine.deserialize(new Uint8Array(unseal(sealed)));
  assert.ok(back.match(real.Request.fromRawDetails({ url: 'https://ads.example/x.js', type: 'script', sourceUrl: 'https://example.com/' })).match);
  assert.ok(real.FiltersEngine.deserialize(new Uint8Array(sealed)), 'an older Couch Deck, which knows no seal, can still read it');
  const hurt = Buffer.from(sealed); hurt[40] ^= 1;
  assert.throws(() => unseal(hurt), /damaged/);
  const before = Buffer.from(real.FiltersEngine.parse('||ads.example^').serialize()); // the engine's own check at the end
  assert.ok(unseal(before).equals(before), 'no seal: handed over whole, the engine checks it');
  // A damaged saved list isn't used: a new one is fetched, as for one that can't be read.
  const file = path.join(dir, 'adblock-engine.bin');
  fs.writeFileSync(file, hurt);
  await adblock.start({}, dir, { enabled: true });
  adblock.ensure();
  assert.ok(!calls.includes('read list'));
  // Nor one whose saving was cut off (a power cut): no mark at the end, and the engine wasn't asked to check it.
  const { ElectronBlocker } = fakeLib;
  for (const [bytes, ok] of [[sealed, true], [sealed.subarray(0, plain.length), false], [before, true]]) {
    const next = freshAdblock(1);
    fs.writeFileSync(path.join(next.dir, 'adblock-engine.bin'), bytes);
    fakeLib.ElectronBlocker = { ...ElectronBlocker, deserialize: (d) => ({ ...fakeEngine(), config: real.FiltersEngine.deserialize(d).config }) };
    try { await next.adblock.start({}, next.dir, { enabled: true }); next.adblock.ensure(); } finally { fakeLib.ElectronBlocker = ElectronBlocker; }
    assert.strictEqual(calls.includes('enable'), ok);
  }
});

test('only a page\'s own answer is looked at, with the engine that is in use', async () => {
  const { adblock, dir } = freshAdblock(1);
  let asked = null; const seen = [];
  const session = { webRequest: { onHeadersReceived: (filter, fn) => { asked = { filter, fn }; } } };
  await adblock.start(session, dir, { enabled: true });
  adblock.ensure();
  lastEngine.onHeadersReceived = () => {};
  adblock.setEnabled(false);
  adblock.setEnabled(true);
  assert.deepStrictEqual(asked.filter, { urls: ['<all_urls>'], types: ['mainFrame'] });
  lastEngine.onHeadersReceived = (d, cb) => { seen.push(d); cb({ from: 'engine' }); };
  let answer; asked.fn('details', (a) => { answer = a; });
  assert.deepStrictEqual([seen, answer], [['details'], { from: 'engine' }]);
});

test('a page is only watched for names to hide where the list hides by name', async () => {
  const real = load.call(Module, '@ghostery/adblocker', module, false);
  const { adblock } = freshAdblock(1);
  const watched = async (rules, url) => {
    const engine = real.FiltersEngine.parse(rules.join('\n'));
    engine.onIsMutationObserverEnabled = async () => engine.config.enableMutationObserver;
    const old = fakeLib.Request; fakeLib.Request = real.Request;
    try { adblock.forTests.watchOnlyWhereUseful(engine); return await engine.onIsMutationObserverEnabled({ senderFrame: url && { url } }); } finally { fakeLib.Request = old; }
  };
  const rules = ['##.ad-box', '@@||www.youtube.com^$generichide', '@@||shop.example/cart$generichide', '@@||news.example^$elemhide', '@@||plain.example^$specifichide'];
  assert.strictEqual(await watched(rules, 'https://www.youtube.com/watch?v=x'), false);
  assert.strictEqual(await watched(rules, 'https://news.example/a'), false, 'elemhide switches both kinds off');
  for (const u of ['https://m.youtube.com/', 'https://example.com/', 'https://shop.example/cart', 'https://plain.example/', 'about:blank', 'not a url', null]) assert.strictEqual(await watched(rules, u), true, String(u));
  assert.strictEqual(await watched([...rules, '||www.youtube.com/shorts$generichide,important'], 'https://www.youtube.com/'), true, 'a rule that switches it back on for some addresses: watch');
});
