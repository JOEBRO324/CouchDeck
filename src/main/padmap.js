// Controller mapping for games that only know the keyboard (and mouse): each controller button can press a key or
// click a mouse button, and each stick can act as the D-pad, the arrow keys, W A S D or the mouse pointer. While
// the game's own window is in front, the Windows helper turns the controller into those key presses (held for as
// long as the button is held, so walking and running work). The Xbox button is never mapped: it still opens the
// quick menu, and nothing is sent to any other window.
// Everything here is plain data work, so it can be tested anywhere; winhelper.js (CDMap) does the pressing.

// XInput's button bits, plus the triggers and stick directions the helper adds above them.
const BITS = {
  up: 0x1, down: 0x2, left: 0x4, right: 0x8, menu: 0x10, view: 0x20, ls: 0x40, rs: 0x80, lb: 0x100, rb: 0x200,
  a: 0x1000, b: 0x2000, x: 0x4000, y: 0x8000, lt: 0x10000, rt: 0x20000,
  lsUp: 0x40000, lsDown: 0x80000, lsLeft: 0x100000, lsRight: 0x200000,
  rsUp: 0x400000, rsDown: 0x800000, rsLeft: 0x1000000, rsRight: 0x2000000,
};
// The buttons a person can map, in the order the mapping page lists them, with their names on screen.
const BUTTONS = [
  ['a', 'A'], ['b', 'B'], ['x', 'X'], ['y', 'Y'],
  ['up', 'D-pad up'], ['down', 'D-pad down'], ['left', 'D-pad left'], ['right', 'D-pad right'],
  ['lb', 'LB'], ['rb', 'RB'], ['lt', 'LT'], ['rt', 'RT'],
  ['menu', 'Menu'], ['view', 'View'], ['ls', 'Left stick press'], ['rs', 'Right stick press'],
];
const DPAD = ['up', 'down', 'left', 'right'];
// What a stick can do.
const STICK_MODES = {
  dpad: 'Same as the D-pad',
  arrows: 'Arrow keys',
  wasd: 'W A S D',
  mouse: 'Mouse pointer',
  off: 'Nothing',
};

// Keys by name: Windows' virtual-key code. The helper sends the key's scan code too (games that read the keyboard
// with DirectInput only see those), and marks arrows and the like as "extended" keys.
const KEYS = {};
const add = (name, vk) => { KEYS[name] = vk; };
[['Enter', 0x0D], ['Escape', 0x1B], ['Space', 0x20], ['Tab', 0x09], ['Backspace', 0x08], ['Shift', 0xA0], ['Ctrl', 0xA2], ['Alt', 0xA4],
  ['Up', 0x26], ['Down', 0x28], ['Left', 0x25], ['Right', 0x27], ['Page Up', 0x21], ['Page Down', 0x22], ['Home', 0x24], ['End', 0x23],
  ['Insert', 0x2D], ['Delete', 0x2E]].forEach(([n, v]) => add(n, v));
for (let c = 65; c <= 90; c++) add(String.fromCharCode(c), c);
for (let d = 0; d <= 9; d++) add(String(d), 0x30 + d);
for (let f = 1; f <= 12; f++) add(`F${f}`, 0x6F + f);
// Mouse buttons and the wheel ride along as made-up codes the helper knows.
const MOUSE = { 'Left click': 0x10001, 'Right click': 0x10002, 'Middle click': 0x10003, 'Wheel up': 0x10004, 'Wheel down': 0x10005 };
Object.assign(KEYS, MOUSE);
const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E]);
// The order keys are offered in when you pick one for a button.
const KEY_LIST = ['None', 'Enter', 'Escape', 'Space', 'Up', 'Down', 'Left', 'Right', 'Shift', 'Ctrl', 'Alt', 'Tab', 'Backspace',
  ...Object.keys(MOUSE), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), ...'0123456789'.split(''),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`), 'Page Up', 'Page Down', 'Home', 'End', 'Insert', 'Delete'];

// Ready-made layouts. RPG Maker XP / VX games (Pokémon Essentials fan games like Fire Ash): Enter confirms, Escape
// goes back and opens the menu, Z runs (held), F5 uses the registered item, Page Up / Down scroll lists.
const PRESETS = {
  rpg: {
    name: 'RPG Maker and Pokémon fan games',
    desc: 'Arrows to move, A confirms (Enter), B goes back (Escape), X runs (Z), Y registered item (F5)',
    buttons: { a: 'Enter', b: 'Escape', x: 'Z', y: 'F5', up: 'Up', down: 'Down', left: 'Left', right: 'Right', lb: 'Page Up', rb: 'Page Down', menu: 'Escape', view: 'None', lt: 'None', rt: 'None', ls: 'None', rs: 'None' },
    left: 'dpad', right: 'off',
  },
  classic: {
    name: 'Classic PC games',
    desc: 'Arrows to move, A Space, B Escape, X Ctrl, Y Shift, Menu Enter',
    buttons: { a: 'Space', b: 'Escape', x: 'Ctrl', y: 'Shift', up: 'Up', down: 'Down', left: 'Left', right: 'Right', lb: 'Q', rb: 'E', menu: 'Enter', view: 'Tab', lt: 'None', rt: 'None', ls: 'None', rs: 'None' },
    left: 'dpad', right: 'off',
  },
  wasd: {
    name: 'Keyboard and mouse games',
    desc: 'Left stick W A S D, right stick the mouse, RT left click, LT right click, A Space',
    buttons: { a: 'Space', b: 'Ctrl', x: 'R', y: 'E', up: '1', down: '3', left: '2', right: '4', lb: 'Q', rb: 'F', menu: 'Escape', view: 'Tab', lt: 'Right click', rt: 'Left click', ls: 'Shift', rs: 'Middle click' },
    left: 'wasd', right: 'mouse',
  },
  blank: {
    name: 'Start from nothing',
    desc: 'Every button does nothing until you pick a key for it',
    buttons: {},
    left: 'dpad', right: 'off',
  },
};

// A saved mapping, cleaned up: only known buttons, keys and stick modes. null when there's nothing usable.
function clean(m) {
  if (!m || typeof m !== 'object') return null;
  const buttons = {};
  for (const [b] of BUTTONS) {
    const k = m.buttons && m.buttons[b];
    buttons[b] = typeof k === 'string' && (k in KEYS) ? k : 'None';
  }
  const stick = (v, d) => (typeof v === 'string' && v in STICK_MODES ? v : d);
  return { on: m.on !== false, preset: typeof m.preset === 'string' && m.preset in PRESETS ? m.preset : 'custom', buttons, left: stick(m.left, 'dpad'), right: stick(m.right, 'off') };
}
function fromPreset(id) {
  const p = PRESETS[id] || PRESETS.blank;
  return clean({ on: true, preset: PRESETS[id] ? id : 'blank', buttons: p.buttons, left: p.left, right: p.right });
}
// One button's new key (or a stick's new mode): the mapping becomes "custom".
function withButton(m, button, key) {
  const c = clean(m) || fromPreset('blank');
  if (!BUTTONS.some(([b]) => b === button) || !(key in KEYS || key === 'None')) return c;
  return { ...c, preset: 'custom', buttons: { ...c.buttons, [button]: key } };
}
function withStick(m, which, mode) {
  const c = clean(m) || fromPreset('blank');
  if (!['left', 'right'].includes(which) || !(mode in STICK_MODES)) return c;
  return { ...c, preset: 'custom', [which]: mode };
}

// What the helper needs: [bit, code] pairs and which sticks drive the mouse. A stick as the D-pad presses whatever
// the D-pad presses; as arrows or W A S D it presses those keys (W A S D can be pressed two at a time, diagonally).
function helperBinds(m) {
  const c = clean(m);
  if (!c || !c.on) return null;
  const binds = [];
  const push = (bit, key) => { if (key && key !== 'None' && KEYS[key]) binds.push([bit, KEYS[key]]); };
  for (const [b] of BUTTONS) push(BITS[b], c.buttons[b]);
  const dirs = ['Up', 'Down', 'Left', 'Right'];
  const stickKeys = (mode) => (mode === 'dpad' ? DPAD.map((d) => c.buttons[d]) : mode === 'arrows' ? dirs : mode === 'wasd' ? ['W', 'S', 'A', 'D'] : null);
  for (const [which, prefix] of [['left', 'ls'], ['right', 'rs']]) {
    const keys = stickKeys(c[which]);
    if (keys) dirs.forEach((d, i) => push(BITS[prefix + d], keys[i]));
  }
  if (!binds.length && c.left !== 'mouse' && c.right !== 'mouse') return null;
  return {
    binds,
    mouseLeft: c.left === 'mouse', mouseRight: c.right === 'mouse',
    // Grid games (RPG Maker) move one way at a time: a stick standing in for the D-pad or the arrows only ever
    // presses one direction. W A S D games want diagonals.
    diagLeft: c.left === 'wasd', diagRight: c.right === 'wasd',
  };
}
// Can this game have a mapping? Steam games have Steam Input for this, and streamed games run on the other PC.
function mappable(game) {
  if (!game || game.stream) return false;
  if (/^steam:/.test(game.id || '') || /^stream:/.test(game.id || '')) return false;
  return game.source !== 'Demo';
}
function isExtended(vk) { return EXTENDED.has(vk); }
// "A: Enter · B: Escape · X: Z" for the game's page and the README.
function summary(m) {
  const c = clean(m);
  if (!c) return '';
  return BUTTONS.filter(([b]) => c.buttons[b] !== 'None').slice(0, 4).map(([b, label]) => `${label}: ${c.buttons[b]}`).join(' · ');
}

module.exports = { BITS, BUTTONS, STICK_MODES, KEYS, KEY_LIST, PRESETS, clean, fromPreset, withButton, withStick, helperBinds, mappable, isExtended, summary };
