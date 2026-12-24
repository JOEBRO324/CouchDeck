// Controller mapping for keyboard-only games: presets, changes, and what goes to the Windows helper.
const test = require('node:test');
const assert = require('node:assert');
const pm = require('../src/main/padmap');

test('the RPG Maker preset: arrows, Enter, Escape, Z to run, F5', () => {
  const m = pm.fromPreset('rpg');
  assert.strictEqual(m.buttons.a, 'Enter');
  assert.strictEqual(m.buttons.b, 'Escape');
  assert.strictEqual(m.buttons.x, 'Z');
  const h = pm.helperBinds(m);
  const code = (bit) => (h.binds.find((b) => b[0] === bit) || [])[1];
  assert.strictEqual(code(pm.BITS.a), 0x0D);
  assert.strictEqual(code(pm.BITS.up), 0x26);
  // The left stick stands in for the D-pad: it presses the same arrows, one direction at a time.
  assert.strictEqual(code(pm.BITS.lsLeft), 0x25);
  assert.strictEqual(h.diagLeft, false);
  assert.strictEqual(h.mouseRight, false);
});

test('the Xbox button can never be mapped', () => {
  const h = pm.helperBinds(pm.fromPreset('wasd'));
  assert.ok(!h.binds.some((b) => b[0] === 0x400));
  assert.ok(!pm.BUTTONS.some(([b]) => b === 'guide'));
});

test('keyboard and mouse preset: W A S D with diagonals, right stick as the mouse, triggers click', () => {
  const h = pm.helperBinds(pm.fromPreset('wasd'));
  const code = (bit) => (h.binds.find((b) => b[0] === bit) || [])[1];
  assert.strictEqual(code(pm.BITS.lsUp), 0x57);
  assert.strictEqual(code(pm.BITS.rt), pm.KEYS['Left click']);
  assert.strictEqual(h.diagLeft, true);
  assert.strictEqual(h.mouseRight, true);
  assert.ok(!h.binds.some((b) => b[0] >= pm.BITS.rsUp)); // a mouse stick presses no keys
});

test('changing a button makes the mapping your own; unknown keys and buttons are ignored', () => {
  let m = pm.fromPreset('rpg');
  m = pm.withButton(m, 'y', 'Shift');
  assert.strictEqual(m.preset, 'custom');
  assert.strictEqual(m.buttons.y, 'Shift');
  assert.deepStrictEqual(pm.withButton(m, 'y', 'Launch missiles').buttons.y, 'Shift');
  assert.strictEqual(pm.withButton(m, 'guide', 'A').buttons.guide, undefined);
  m = pm.withStick(m, 'right', 'mouse');
  assert.strictEqual(pm.helperBinds(m).mouseRight, true);
});

test('a hand-edited mapping is cleaned; off or empty sends nothing', () => {
  const c = pm.clean({ buttons: { a: 'Enter', b: 42, zz: 'Q' }, left: 'banana' });
  assert.strictEqual(c.buttons.a, 'Enter');
  assert.strictEqual(c.buttons.b, 'None');
  assert.strictEqual(c.left, 'dpad');
  assert.strictEqual(pm.helperBinds({ ...pm.fromPreset('rpg'), on: false }), null);
  assert.strictEqual(pm.helperBinds({ ...pm.fromPreset('blank'), left: 'off' }), null);
  assert.strictEqual(pm.clean(null), null);
});

test('only games without Steam Input can have a mapping', () => {
  assert.ok(pm.mappable({ id: 'manual:Pokémon Fire Ash', source: 'Custom' }));
  assert.ok(pm.mappable({ id: 'epic:abc', source: 'Epic' }));
  assert.ok(!pm.mappable({ id: 'steam:620', source: 'Steam' }));
  assert.ok(!pm.mappable({ id: 'stream:620', source: 'Stream', stream: true }));
  assert.ok(!pm.mappable({ id: 'demo:620', source: 'Demo' }));
});

test('every key offered has a code, and arrows are extended keys', () => {
  for (const k of pm.KEY_LIST) if (k !== 'None') assert.ok(pm.KEYS[k], k);
  assert.ok(pm.isExtended(0x26));
  assert.ok(!pm.isExtended(0x0D));
});
