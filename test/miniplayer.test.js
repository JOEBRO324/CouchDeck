// node --test: where the mini player sits and how big it is, and which links R3 opens (src/main/miniplayer.js).
const test = require('node:test');
const assert = require('node:assert');
const mp = require('../src/main/miniplayer');

test('the mini player has about 25% more area than in 0.4.16 (22.4% of the width), so about 56% more than the old 20%-wide picture-in-picture window', () => {
  for (const [w, h] of [[1920, 1080], [1600, 900], [2560, 1440], [3840, 2160]]) {
    const box = mp.miniBox(w, h, 16 / 9);
    const area = (fw) => fw * fw * 9 / 16;
    const vs0416 = (box.width * box.height) / area(w * 0.2 * Math.sqrt(1.25));
    const vsOld = (box.width * box.height) / area(w * 0.2);
    assert.ok(vs0416 > 1.23 && vs0416 < 1.27, `${w}x${h}: ${vs0416}`);
    assert.ok(vsOld > 1.54 && vsOld < 1.58, `${w}x${h}: ${vsOld}`);
  }
});

test('it sits in the bottom-right corner, above the button hints, inside the window', () => {
  const box = mp.miniBox(1920, 1080, 16 / 9);
  assert.deepStrictEqual(box, { x: 1414, y: 740, width: 480, height: 270 });
  assert.ok(box.x + box.width <= 1920 && box.y + box.height <= 1080 - 3.6 * 16);
});

test('with a pop-up open it moves to the top-right corner, under the top bar', () => {
  const low = mp.miniBox(1920, 1080, 16 / 9);
  const top = mp.miniBox(1920, 1080, 16 / 9, { top: true });
  assert.strictEqual(top.y, 80);
  assert.strictEqual(top.x, low.x);
  assert.strictEqual(top.width, low.width);
});

test('odd video shapes and small windows stay sensible', () => {
  const square = mp.miniBox(1920, 1080, 1);
  assert.strictEqual(square.width, square.height);
  const wide = mp.miniBox(1920, 1080, 10);
  assert.strictEqual(wide.height, Math.round(wide.width / 2.4));
  const bad = mp.miniBox(1920, 1080, NaN);
  assert.strictEqual(bad.height, Math.round(bad.width * 9 / 16));
  const tiny = mp.miniBox(400, 300, 16 / 9);
  assert.ok(tiny.height <= 120 && tiny.width <= 400 && tiny.x >= 0 && tiny.y >= 0, JSON.stringify(tiny));
});

test('boxInView gives the mini player relative to the page you are on', () => {
  assert.deepStrictEqual(mp.boxInView({ x: 1465, y: 769, width: 429, height: 241 }, { x: 16, y: 120, width: 1888, height: 900 }),
    { x: 1449, y: 649, w: 429, h: 241 });
  assert.strictEqual(mp.boxInView(null, { x: 0, y: 0 }), null);
});

test('R3 opens only ordinary web links', () => {
  for (const u of ['https://www.youtube.com/watch?v=x', 'http://localhost:8765/c.html']) assert.ok(mp.openableLink(u), u);
  for (const u of ['javascript:alert(1)', 'file:///C:/Windows', 'data:text/html,hi', 'chrome://settings', '', null, 'not a url',
    'https://x.com/' + 'a'.repeat(9000)]) assert.ok(!mp.openableLink(u), String(u).slice(0, 40));
});
