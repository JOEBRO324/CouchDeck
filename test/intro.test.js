// node --test: the startup intro (src/renderer/intro.js) handing over to Home, run against a small fake page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const R = path.join(__dirname, '..', 'src', 'renderer');
const SRC = fs.readFileSync(path.join(R, 'intro.js'), 'utf8');

// A fake page with just what intro.js touches. The video's clock is moved by hand with video.at(seconds).
function page() {
  const classes = (list) => ({ add: (c) => list.add(c), remove: (c) => list.delete(c), contains: (c) => list.has(c) });
  const listeners = {};
  const on = (o) => { o.addEventListener = (ev, fn, opts) => (o._l[ev] = o._l[ev] || []).push({ fn, once: opts && opts.once }); o._l = {};
    o.emit = (ev, arg) => { const l = o._l[ev] || []; o._l[ev] = l.filter((x) => !x.once); for (const x of l) x.fn(arg); }; return o; };
  const bodyClasses = new Set();
  const introClasses = new Set();
  const children = [];
  const el = { children, style: {}, removed: false, classList: classes(introClasses),
    appendChild: (c) => children.push(c), insertBefore: (c, before) => children.splice(children.indexOf(before), 0, c),
    remove() { this.removed = true; } };
  let frameCbs = [];
  const video = on({ currentTime: 0, duration: 11.136, paused: true, ended: false, muted: true, videoWidth: 1280, videoHeight: 720,
    play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; },
    requestVideoFrameCallback(cb) { frameCbs.push(cb); },
    at(t) { this.currentTime = t; const cbs = frameCbs; frameCbs = []; for (const cb of cbs) cb(); this.emit('timeupdate'); },
    end() { this.currentTime = this.duration; this.ended = true; this.paused = true; this.emit('ended'); } });
  let drawn = 0;
  const document = on({ visibilityState: 'visible', body: { classList: classes(bodyClasses) },
    getElementById: (id) => (id === 'intro' ? el : null),
    createElement: (tag) => (tag === 'video' ? video : tag === 'canvas'
      ? { tag, getContext: () => ({ drawImage: () => { drawn++; } }) } : { tag }) });
  const window = on({});
  window.addEventListener = (ev, fn) => (listeners[ev] = fn);
  // The intro's long safety timers (2.5 s to 30 s) mustn't keep the test run waiting.
  const later = (f, ms) => { const h = setTimeout(f, ms); if (ms > 1000) h.unref(); return h; };
  const ctx = { document, window, requestAnimationFrame: (f) => setImmediate(f), setTimeout: later, clearTimeout, Promise };
  vm.runInNewContext(SRC, ctx);
  return { window, video, el, bodyClasses, introClasses, children, listeners, drawn: () => drawn };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
async function started(p) { p.window.Intro.configure(true, true); await tick(); await tick(); assert.strictEqual(p.video.paused, false, 'playing'); }

test('the game scan may start once the couch has faded out, not during the couch', async () => {
  const p = page();
  await started(p);
  let clear = false;
  p.window.Intro.clear().then(() => { clear = true; });
  p.video.at(5.5); await tick();
  assert.strictEqual(clear, false, 'not while the couch is on screen');
  p.video.at(6.95); await tick();
  assert.strictEqual(clear, true, 'once the couch is gone');
  p.window.Intro.skip();
});

test('Home drawn early: the intro hands over at the title, and the logo sound plays on under Home', async () => {
  const p = page();
  await started(p);
  p.video.at(7.2);
  p.window.Intro.loaded();
  p.video.at(9.0);
  assert.strictEqual(p.window.Intro.active, true, 'still the intro before the title is fully up');
  p.video.at(9.55);
  assert.strictEqual(p.window.Intro.active, false, 'Home takes over at the title');
  assert.ok(p.introClasses.has('gone') && !p.bodyClasses.has('intro-on'), 'the intro fades into Home');
  await new Promise((r) => setTimeout(r, 600));
  assert.strictEqual(p.video.paused, false, 'the sound is not cut off');
  assert.strictEqual(p.el.removed, false, 'still there until the sound ends');
  p.video.end();
  assert.strictEqual(p.el.removed, true, 'gone once the sound has ended');
});

test('Home drawn late: the title stays as a still picture while the sound finishes, then fades into Home', async () => {
  const p = page();
  await started(p);
  p.video.at(9.55);
  assert.strictEqual(p.window.Intro.active, true, 'held');
  assert.strictEqual(p.video.paused, false, 'the video (and its sound) keeps going');
  assert.strictEqual(p.drawn(), 1, 'the title frame was copied');
  assert.ok(p.children.some((c) => c.tag === 'canvas' && c.className === 'still'), 'the still title covers the video');
  p.video.end();
  assert.strictEqual(p.window.Intro.active, true, 'the sound ending does not drop the title before Home is drawn');
  p.window.Intro.loaded();
  assert.strictEqual(p.window.Intro.active, false, 'Home is drawn: the title fades into it');
  await new Promise((r) => setTimeout(r, 600));
  assert.strictEqual(p.el.removed, true);
});

test('a button skips the intro and stops its sound', async () => {
  const p = page();
  await started(p);
  p.video.at(3);
  p.listeners.keydown({ preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(p.window.Intro.active, false);
  await new Promise((r) => setTimeout(r, 600));
  assert.strictEqual(p.video.paused, true, 'no sound after a skip');
  assert.strictEqual(p.el.removed, true);
});

test('Home tells the main process to start the heavy work only once it is drawn', () => {
  const app = fs.readFileSync(path.join(R, 'app.js'), 'utf8');
  const boot = app.slice(app.indexOf('(async function boot()'));
  assert.ok(boot.indexOf('deck.startupClear()') > boot.indexOf("classList.add('ready')"), 'after Home is drawn');
  assert.strictEqual((app.match(/deck\.startupClear\(\)/g) || []).length, 1, 'and nowhere earlier');
});

test('the logo next to the CouchDeck name is a couch, not a square', () => {
  const css = fs.readFileSync(path.join(R, 'styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
  assert.match(html, /<span class="brand-mark"><\/span>CouchDeck/);
  const rule = css.match(/\.brand-mark \{([^}]*)\}/)[1];
  assert.doesNotMatch(rule, /border-radius|box-shadow/, 'no rounded square');
  assert.match(css, /\.brand-mark::before \{[^}]*mask: var\(--couch\)/, 'a couch-shaped mask in the style\'s colours');
  const uri = decodeURIComponent(css.match(/--couch: url\("data:image\/svg\+xml,([^"]+)"\)/)[1]);
  assert.match(uri, /^<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg' viewBox='0 0 40 26'>.*<\/svg>$/);
  assert.match(css, /body\.extreme \.brand-mark \{ filter: none !important; \}/, 'no glow in Extreme performance mode');
});

test('the intro video fills a 16:9 box and stays off the video overlay (green side bars on Intel graphics)', () => {
  const css = fs.readFileSync(path.join(R, 'intro.css'), 'utf8');
  const rule = css.match(/#intro video, #intro canvas\.still \{([^}]*)\}/)[1];
  assert.match(rule, /width: min\(100vw, 177\.78vh\); height: min\(56\.25vw, 100vh\)/, 'exactly 16:9, as big as fits');
  assert.match(rule, /object-fit: fill/, 'no bars drawn inside the video itself');
  assert.match(rule, /inset: 0; margin: auto/, 'centred without a transform');
  assert.match(css, /#intro video \{ opacity: \.999; \}/, 'just short of opaque');
});
