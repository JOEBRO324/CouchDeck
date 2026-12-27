// node --test: the ambient screen's looks (src/renderer/idle.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const looks = require('../src/renderer/idle');
const oled = require('../src/renderer/idleoled');
const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
const at = (h, m) => looks.words(new Date(2026, 11, 24, h, m)).filter(Boolean).join(' ');

test('a look that no longer exists lands on the black clock, and old options are dropped', () => {
  for (const style of ['art', 'wall', 'clock', 'slideshow', undefined, 'constructor', 5]) {
    assert.deepStrictEqual(looks.clean({ style, clock: false, name: true, source: 'shelf:x', every: 45, date: true }), { style: 'night', date: true });
  }
  for (const bad of [null, undefined, [], 'flip', 3]) assert.deepStrictEqual(looks.clean(bad), { style: 'night', date: true });
  for (const style of Object.keys(looks.LOOKS)) assert.deepStrictEqual(looks.clean({ style, date: false }), { style, date: false });
});

test('the time in words', () => {
  assert.strictEqual(at(21, 15), 'It’s quarter past nine');
  assert.strictEqual(at(21, 0), 'It’s nine o’clock');
  assert.strictEqual(at(21, 2), 'It’s just after nine o’clock');
  assert.strictEqual(at(21, 28), 'It’s almost half past nine');
  assert.strictEqual(at(21, 30), 'It’s half past nine');
  assert.strictEqual(at(21, 32), 'It’s just after half past nine');
  assert.strictEqual(at(21, 33), 'It’s almost twenty-five to ten');
  assert.strictEqual(at(21, 45), 'It’s quarter to ten');
  assert.strictEqual(at(21, 58), 'It’s almost ten o’clock');
  assert.strictEqual(at(23, 58), 'It’s almost midnight');
  assert.strictEqual(at(0, 0), 'It’s midnight');
  assert.strictEqual(at(0, 20), 'It’s twenty past midnight');
  assert.strictEqual(at(11, 50), 'It’s ten to noon');
  assert.strictEqual(at(12, 40), 'It’s twenty to one');
  for (let m = 0; m < 1440; m++) assert.doesNotMatch(looks.words(new Date(2026, 5, 1, Math.floor(m / 60), m % 60)).join('|'), /undefined|^\||\|\|/, `minute ${m}`);
});

test('the hands point the right way', () => {
  assert.deepStrictEqual(looks.angles(new Date(2026, 0, 1, 21, 30, 15)), { hour: 285, minute: 180, second: 90 });
  assert.deepStrictEqual(looks.angles(new Date(2026, 0, 1, 0, 0, 0)), { hour: 0, minute: 0, second: 0 });
});

test('the launcher loads the looks before app.js, and nothing of the old ones is left', () => {
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('idle.js') > 0 && html.indexOf('idle.js') < html.indexOf('app.js'));
  for (const f of ['idleroom.js', 'idleoled.js']) assert.ok(!html.includes(f) && read('renderer/idle.js').includes(`'${f}'`) && fs.existsSync(path.join(__dirname, '../src/renderer', f)), `${f} is loaded only when it is shown`);
  for (const f of ['renderer/index.html', 'renderer/styles.css', 'renderer/app.js']) assert.doesNotMatch(read(f), /idle-art|idle-wall|idle-game|slideshow/i, f);
});

test('OLED screen saver: every time can be written, and there are always enough fireflies', () => {
  for (let m = 0; m < 1440; m++) {
    const { dots, w, h } = oled.dotsFor(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    assert.ok(dots.length <= 90 && w === 24 && h === 6 && dots.every(([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h), `minute ${m}`);
  }
});

test('OLED screen saver: almost everything is black, and no pixel stays lit', () => {
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const W = 1920, H = 1080, FPS = 10, R = oled.DOT, s = oled.swarm(W, H, { rand, below: 90 });
  const run = new Uint16Array(W * H), seen = new Int32Array(W * H).fill(-9), total = new Uint32Array(W * H);
  let longest = 0, most = 0, brightest = 0, formed = 0;
  const steps = 30 * 60 * FPS; // half an hour, the time changing every minute
  for (let n = 0; n < steps; n++) {
    if (n % (60 * FPS) === 0) s.time(`20:${String(n / 60 / FPS).padStart(2, '0')}`);
    s.step(1 / FPS);
    let lit = 0;
    for (const f of s.flies) {
      brightest = Math.max(brightest, f.glow);
      if (f.glow < 0.05) continue;
      for (let y = Math.max(0, Math.ceil(f.y - R)); y <= Math.min(H - 1, f.y + R); y++) for (let x = Math.max(0, Math.ceil(f.x - R)); x <= Math.min(W - 1, f.x + R); x++) {
        if ((x - f.x) ** 2 + (y - f.y) ** 2 > R * R) continue;
        const i = y * W + x;
        if (seen[i] === n) continue;
        run[i] = seen[i] === n - 1 ? run[i] + 1 : 1;
        seen[i] = n; total[i]++; lit++;
        if (run[i] > longest) longest = run[i];
      }
    }
    most = Math.max(most, lit / (W * H));
    const placed = s.flies.filter((f) => f.to);
    if (placed.length && placed.every((f) => Math.hypot(f.x - s.at.x - f.to[0], f.y - s.at.y - f.to[1]) < 5)) formed++;
    if (s.up) assert.ok(s.at.x >= 40 && s.at.y >= 40 && s.at.x + s.at.w <= W - 40 && s.at.y + s.at.h + 90 <= H - 40, 'the time stays on the screen');
  }
  const worst = Math.max(...Array.from({ length: H }, (_, y) => total.subarray(y * W, (y + 1) * W).reduce((a, b) => Math.max(a, b), 0))) / steps;
  if (process.env.SHOW) console.log({ longest: longest / FPS, most, brightest, worst, formed: formed / steps });
  assert.ok(longest / FPS <= 5, `a pixel was lit for ${longest / FPS} s on end`);
  assert.ok(most < 0.006, `${most} of the screen was lit at once`);
  assert.ok(worst < 0.03, `a pixel was lit ${worst} of the time`);
  assert.ok(brightest <= 0.61, `a firefly glowed at ${brightest}`);
  assert.ok(formed / steps > 0.45, `the time could be read only ${formed / steps} of the time`);
});

test('OLED screen saver in Extreme: nothing moves, and the time is somewhere else each minute', () => {
  const s = oled.swarm(1920, 1080, { still: true, below: 90 });
  for (let m = 0, was = null; m < 60; m++) {
    s.time(`9:${String(m).padStart(2, '0')}`);
    assert.strictEqual(s.flies.filter((f) => f.to).length, oled.dotsFor(s.text).dots.length);
    if (was) assert.ok(Math.hypot(s.at.x - was.x, s.at.y - was.y) > 50, 'moved');
    was = { x: s.at.x, y: s.at.y };
  }
});
