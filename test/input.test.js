// The controller reader (src/renderer/input.js), run against a pretend page: presses, holds and which controller.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'input.js'), 'utf8');
const NAMES = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'guide'];
const XBOX = 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)';

function page(pads) {
  const world = { now: 0, focus: true, pads, got: [], timer: null, on: {} };
  const window = { addEventListener: (n, fn) => { world.on[n] = fn; } };
  const document = { hidden: false, hasFocus: () => world.focus, addEventListener: () => {} };
  vm.runInNewContext(SRC, {
    window, document, console,
    navigator: { getGamepads: () => world.pads },
    performance: { now: () => world.now },
    setTimeout: (fn, ms) => { world.timer = { fn, at: world.now + ms }; return world.timer; },
    clearTimeout: (t) => { if (t && world.timer === t) world.timer = null; },
  });
  world.input = window.Input;
  window.Input.onButton((ev) => world.got.push(ev.repeat ? ev.name + '*' : ev.name));
  world.run = (ms) => { const end = world.now + ms; while (world.timer && world.timer.at <= end) { const t = world.timer; world.timer = null; world.now = Math.max(world.now, t.at); t.fn(); } world.now = end; };
  world.take = () => world.got.splice(0);
  return world;
}
function pad(id = XBOX, over = {}) {
  const p = { id, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: NAMES.map(() => ({ pressed: false, value: 0 })), ...over };
  p.press = (n, on = true) => { p.buttons[NAMES.indexOf(n)] = { pressed: on, value: on ? 1 : 0 }; };
  return p;
}

test('one press is one event, however long it is held, and again after letting go', () => {
  const p = pad(); const w = page([null, p]);
  w.run(100); p.press('a'); w.run(1000); assert.deepStrictEqual(w.take(), ['a']);
  p.press('a', false); w.run(50); p.press('a'); w.run(50); assert.deepStrictEqual(w.take(), ['a']);
  p.press('b'); w.run(50); assert.deepStrictEqual(w.take(), ['b']); // with A still down
  p.press('a', false); w.run(50); p.press('a'); p.press('b', false); w.run(50); assert.deepStrictEqual(w.take(), ['a']);
});

test('a direction repeats after a short wait, and other buttons only when asked', () => {
  const p = pad(); const w = page([p]);
  w.run(100); p.press('down'); p.press('x'); w.run(370); assert.deepStrictEqual(w.take(), ['x', 'down']);
  w.run(400); const got = w.take(); assert.ok(got.length >= 4 && got.length <= 5 && got.every((n) => n === 'down*'), got.join());
  w.input.repeatButtons = ['x']; w.run(200); assert.ok(w.take().includes('x*'));
  p.press('down', false); p.press('x', false); w.run(500); assert.deepStrictEqual(w.take(), []);
});

test('the left stick counts as a direction, and its position can be read', () => {
  const p = pad(); const w = page([p]);
  w.run(100); p.axes = [0.9, 0.1, 0, 0]; w.run(50); assert.deepStrictEqual(w.take(), ['right']);
  assert.deepStrictEqual({ ...w.input.stick }, { x: 0.9, y: 0.1 });
  p.axes = [0, -0.9, 0, 0]; w.run(50); assert.deepStrictEqual(w.take(), ['up']);
  w.input.stickFree = true; p.axes = [-0.9, 0, 0, 0]; w.run(600); assert.deepStrictEqual(w.take(), []);
});

test('buttons already down when the window gets the controller back do nothing until pressed again', () => {
  const p = pad(); const w = page([p]);
  w.run(100); w.focus = false; w.run(300); p.press('a'); p.press('down'); w.run(300); assert.deepStrictEqual(w.take(), []);
  w.focus = true; w.run(300); assert.deepStrictEqual(w.take(), []);
  p.press('a', false); w.run(50); p.press('a'); w.run(50); assert.deepStrictEqual(w.take().filter((n) => n !== 'down*'), ['a']);
});

test('which controller: the one with the standard layout, and its kind', () => {
  const odd = pad('USB Gamepad', { mapping: '' }); const ps = pad('DualSense Wireless Controller (Vendor: 054c)');
  const w = page([odd, null, ps]); const kinds = []; w.input.onPadType((t) => kinds.push(t));
  w.run(100); odd.press('b'); ps.press('a'); w.run(50); assert.deepStrictEqual(w.take(), ['a']);
  w.pads = [odd]; w.run(100); w.pads = [pad(XBOX)]; w.run(100);
  w.pads = [pad(XBOX, { connected: false })]; w.run(300); // still listed: keeps its kind
  w.pads = [null, null]; w.run(300);
  assert.deepStrictEqual(kinds, [null, 'playstation', 'generic', 'xbox', null]);
});

test('a handler that throws does not stop the controller', () => {
  const p = pad(); const w = page([p]); let n = 0; const quiet = console.error; console.error = () => {};
  w.input.onButton(() => { n++; throw new Error('x'); });
  try { w.run(100); p.press('a'); w.run(200); p.press('a', false); w.run(50); p.press('a'); w.run(200); } finally { console.error = quiet; }
  assert.strictEqual(n, 2);
});

test('a controller swapped or unplugged in the middle of a press', () => {
  const a = pad(XBOX), b = pad('DualSense Wireless Controller (Vendor: 054c)'); const w = page([a]); const kinds = []; w.input.onPadType((t) => kinds.push(t));
  w.run(100); a.press('down'); w.run(50); assert.deepStrictEqual(w.take(), ['down']);
  w.pads = [null, b]; w.run(600); assert.deepStrictEqual(w.take(), []); // the hold ended with the first one
  b.press('a'); w.run(50); assert.deepStrictEqual(w.take(), ['a']);
  w.pads = [null, null]; w.run(500); w.pads = [null, b]; w.run(500); assert.deepStrictEqual(w.take(), []); // A was still down when it came back
  b.press('a', false); w.run(50); b.press('a'); w.run(50); assert.deepStrictEqual(w.take(), ['a']);
  assert.deepStrictEqual(kinds, [null, 'xbox', 'playstation', null, 'playstation']);
});

test('a second controller: the first in the list with the standard layout stays in charge, and one with fewer buttons works', () => {
  const a = pad(), b = pad(); const w = page([a]);
  w.run(100); a.press('x'); w.run(50); w.pads = [a, b]; w.run(200); b.press('a'); w.run(200); assert.deepStrictEqual(w.take(), ['x']);
  const small = pad('Pad', { mapping: '' }); small.buttons = small.buttons.slice(0, 4); w.pads = [small]; w.run(100); small.press('b'); w.run(50); assert.deepStrictEqual(w.take(), ['b']);
  w.pads = [a]; w.run(100); assert.deepStrictEqual(w.take(), ['x']); // X still down on the first one: a press nobody had seen on the small one
});

test('a stick that drifts at rest does nothing, and one held over repeats', () => {
  const p = pad(); const w = page([p]); w.run(100);
  for (let i = 0; i < 40; i++) { p.axes = [0.1 + (i % 5) * 0.08, -0.3, 0.05, -0.2]; w.run(50); }
  assert.deepStrictEqual(w.take(), []);
  p.axes = [0, 0.8, 0, 0]; w.run(700); const got = w.take(); assert.strictEqual(got[0], 'down'); assert.ok(got.length > 2 && got.slice(1).every((n) => n === 'down*'));
});
