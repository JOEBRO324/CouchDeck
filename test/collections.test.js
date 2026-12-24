// Shelves, Library order, and everything following a custom game when it's renamed.
const test = require('node:test');
const assert = require('node:assert');
const c = require('../src/main/collections');

test('shelves are cleaned: names, repeats, bad entries', () => {
  const list = c.cleanShelves([
    { id: 'a', name: ' Emulators ', games: ['x', 'x', 3, 'y'] },
    { id: 'a', name: 'Same id again', games: [] },
    { id: 'b', name: '', games: [] },
    null,
    { id: 'c', name: 'Couch co-op', games: 'nope' },
  ]);
  assert.deepStrictEqual(list, [{ id: 'a', name: 'Emulators', games: ['x', 'y'] }, { id: 'c', name: 'Couch co-op', games: [] }]);
  assert.deepStrictEqual(c.cleanShelves('junk'), []);
});

test('a renamed custom game keeps its playtime, favorite, shelves and mapping', () => {
  const s = {
    recent: { 'manual:Old': 5 }, playtime: { 'manual:Old': 3600 }, playtimeExtra: {}, padMaps: { 'manual:Old': { on: true } },
    favorites: ['manual:Old', 'steam:1'], shelves: [{ id: 'a', name: 'RPGs', games: ['manual:Old'] }],
  };
  c.renameGame(s, 'manual:Old', 'manual:New');
  assert.deepStrictEqual(s.recent, { 'manual:New': 5 });
  assert.deepStrictEqual(s.playtime, { 'manual:New': 3600 });
  assert.deepStrictEqual(s.padMaps, { 'manual:New': { on: true } });
  assert.deepStrictEqual(s.favorites, ['manual:New', 'steam:1']);
  assert.deepStrictEqual(s.shelves[0].games, ['manual:New']);
});

test('a removed game leaves its shelves and its mapping', () => {
  const s = { padMaps: { g: {} }, shelves: [{ id: 'a', name: 'A', games: ['g', 'h'] }] };
  c.forgetGame(s, 'g');
  assert.deepStrictEqual(s.padMaps, {});
  assert.deepStrictEqual(s.shelves[0].games, ['h']);
});

test('Library order falls back to A–Z', () => {
  assert.strictEqual(c.validSort('played'), 'played');
  assert.strictEqual(c.validSort('random'), 'name');
});
