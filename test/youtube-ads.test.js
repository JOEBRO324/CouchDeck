// node --test: Couch Deck's own YouTube ad fix (src/browser/tab-preload.js, youtubeAdFix), run in a stand-in page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'browser', 'tab-preload.js'), 'utf8');
const code = src.slice(src.indexOf('// youtubeAdFix:start'), src.indexOf('// youtubeAdFix:end'));

function page({ player = null } = {}) {
  const timers = [];
  const ctx = { JSON, Reflect, Proxy, Object, Array, Promise, Response: class { constructor(t) { this.t = t; } json() { return Promise.resolve(JSON.parse(this.t)); } },
    document: { querySelector: (sel) => (player && player.adShowing && sel.includes('ad-showing') ? player : null) },
    setInterval: (fn) => timers.push(fn) };
  ctx.JSON = { parse: JSON.parse, stringify: JSON.stringify };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(`${code}; youtubeAdFix();`, ctx);
  return { ctx, tick: () => timers.forEach((f) => f()) };
}
const AD = '{"playabilityStatus":{"status":"OK"},"streamingData":{"formats":[1]},"adPlacements":[{"a":1}],"adSlots":[2],"playerAds":[3],"videoDetails":{"videoId":"x"}}';

test('the ad lists come out of the video details in the page itself, and nothing else changes', () => {
  const { ctx } = page();
  vm.runInContext(`var ytInitialPlayerResponse = ${AD};`, ctx);
  const r = ctx.ytInitialPlayerResponse;
  assert.deepStrictEqual(Object.keys(r), ['playabilityStatus', 'streamingData', 'videoDetails']);
  assert.strictEqual(r.videoDetails.videoId, 'x');
});

test('...and in what the page fetches while you browse (text read with JSON.parse, or response.json())', async () => {
  const { ctx } = page();
  const a = vm.runInContext(`JSON.parse(${JSON.stringify(AD)})`, ctx);
  assert.ok(!('adPlacements' in a) && !('playerAds' in a) && !('adSlots' in a) && a.streamingData);
  const watch = vm.runInContext(`JSON.parse('[{"playerResponse":${AD.replace(/'/g, "\\'")}},{"response":{"contents":1}}]')`, ctx);
  assert.ok(!('adPlacements' in watch[0].playerResponse) && watch[0].playerResponse.videoDetails && watch[1].response.contents === 1);
  const b = await vm.runInContext(`new Response(${JSON.stringify(AD)}).json()`, ctx);
  assert.ok(!('adSlots' in b) && b.videoDetails);
  // Everything else parses exactly as before, including numbers, strings and a reviver.
  assert.strictEqual(vm.runInContext('JSON.parse("5")', ctx), 5);
  assert.strictEqual(vm.runInContext('JSON.parse(\'"adPlacements"\')', ctx), 'adPlacements');
  assert.deepStrictEqual(vm.runInContext('JSON.parse(\'{"a":1}\', (k, v) => (k === "a" ? 2 : v))', ctx), { a: 2 });
  assert.throws(() => vm.runInContext('JSON.parse("{bad")', ctx), 'a broken answer still throws, as before');
});

test('Shorts: an ad between videos is taken out of the list, the videos stay', () => {
  const { ctx } = page();
  const r = vm.runInContext(`JSON.parse('{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"a"}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":true}}}},{"command":{"reelWatchEndpoint":{"videoId":"b"}}}]}')`, ctx);
  assert.deepStrictEqual(r.entries.map((e) => e.command.reelWatchEndpoint.videoId), ['a', 'b']);
});

test('an ad that plays anyway is muted, sped up and skipped; sound and speed come back after it', () => {
  const video = { muted: false, playbackRate: 1.25, isConnected: true };
  let skipped = 0;
  const player = { adShowing: true, querySelector: (sel) => (sel === 'video' ? video : (player.skip ? { click: () => { skipped++; } } : null)) };
  const { tick } = page({ player });
  tick();
  assert.deepStrictEqual({ muted: video.muted, rate: video.playbackRate }, { muted: true, rate: 16 });
  player.skip = true; tick();
  assert.strictEqual(skipped, 1, 'the Skip button is pressed when it shows');
  player.adShowing = false; tick();
  assert.deepStrictEqual({ muted: video.muted, rate: video.playbackRate }, { muted: false, rate: 1.25 }, 'your sound and speed are back');
  tick();
  assert.deepStrictEqual({ muted: video.muted, rate: video.playbackRate }, { muted: false, rate: 1.25 }, 'and left alone when no ad plays');
});
