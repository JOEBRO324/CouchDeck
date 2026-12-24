// Screenshot file names, the gallery list, and what the gallery may delete.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const shots = require('../src/main/shots');

test('names: the game or site and the time, nothing Windows forbids', () => {
  const d = new Date(2026, 11, 24, 20, 5, 9);
  assert.strictEqual(shots.fileName('Pokémon: Fire Ash?', d), 'Pokémon Fire Ash 2026-12-24 20-05-09.png');
  assert.strictEqual(shots.fileName('', d), 'CouchDeck 2026-12-24 20-05-09.png');
  assert.strictEqual(shots.freeName('X', 'a.png', (f) => f.endsWith('a.png')), 'a (2).png');
});

test('the gallery lists pictures newest first, and deletes only inside its folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'));
  fs.writeFileSync(path.join(dir, 'old.png'), 'x');
  fs.utimesSync(path.join(dir, 'old.png'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  fs.writeFileSync(path.join(dir, 'new.png'), 'x');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.deepStrictEqual(shots.list(dir).map((s) => s.name), ['new', 'old']);
  assert.ok(shots.inside(dir, path.join(dir, 'new.png')));
  assert.ok(!shots.inside(dir, path.join(dir, '..', 'evil.png')));
  assert.ok(!shots.inside(dir, path.join(dir, 'notes.txt')));
  assert.ok(!shots.inside(dir, path.join(dir, 'sub', 'a.png')));
  assert.deepStrictEqual(shots.list(path.join(dir, 'missing')), []);
});
