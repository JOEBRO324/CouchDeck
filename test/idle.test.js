// node --test: the ambient screen's looks (src/renderer/idle.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const looks = require('../src/renderer/idle');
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
  assert.ok(!html.includes('idleroom.js') && fs.existsSync(path.join(__dirname, '../src/renderer/idleroom.js')), 'the room is loaded only when it is shown');
  for (const f of ['renderer/index.html', 'renderer/styles.css', 'renderer/app.js']) assert.doesNotMatch(read(f), /idle-art|idle-wall|idle-game|slideshow/i, f);
});
