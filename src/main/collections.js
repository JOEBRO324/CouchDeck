// Your own shelves of games (like "Emulators" or "Couch co-op"), and moving everything CouchDeck remembers about a
// game to its new id when a custom game is renamed (its id follows its name). Plain data work, tested anywhere.

const MAX_SHELVES = 30;
const MAX_NAME = 40;

// Shelves as saved in settings, cleaned up: [{ id, name, games: [gameId] }], no empty names, no repeats.
function cleanShelves(list) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || typeof s !== 'object') continue;
    const name = String(s.name || '').trim().slice(0, MAX_NAME);
    const id = String(s.id || '').trim();
    if (!name || !id || seen.has(id)) continue;
    seen.add(id);
    const games = [...new Set((Array.isArray(s.games) ? s.games : []).filter((g) => typeof g === 'string' && g))];
    out.push({ id, name, games });
    if (out.length >= MAX_SHELVES) break;
  }
  return out;
}
function newShelfId(shelves, now = Date.now()) {
  let id = `shelf-${now.toString(36)}`;
  let n = 1;
  while (shelves.some((s) => s.id === id)) id = `shelf-${now.toString(36)}-${n++}`;
  return id;
}
// Everything kept per game in settings follows a rename: last played, playtime, favorites, shelves, controller mapping.
function renameGame(settings, oldId, newId) {
  if (!settings || !oldId || !newId || oldId === newId) return settings;
  for (const k of ['recent', 'playtime', 'playtimeExtra', 'padMaps']) {
    const o = settings[k];
    if (!o || typeof o !== 'object' || Array.isArray(o) || !(oldId in o)) continue;
    o[newId] = o[oldId];
    delete o[oldId];
  }
  if (Array.isArray(settings.favorites)) settings.favorites = [...new Set(settings.favorites.map((g) => (g === oldId ? newId : g)))];
  if (Array.isArray(settings.shelves)) {
    settings.shelves = settings.shelves.map((s) => (s && Array.isArray(s.games) ? { ...s, games: [...new Set(s.games.map((g) => (g === oldId ? newId : g)))] } : s));
  }
  return settings;
}
// A removed game leaves the shelves and its mapping goes (its playtime stays, as before, in case it comes back).
function forgetGame(settings, id) {
  if (Array.isArray(settings.shelves)) settings.shelves = settings.shelves.map((s) => (s && Array.isArray(s.games) ? { ...s, games: s.games.filter((g) => g !== id) } : s));
  if (settings.padMaps && typeof settings.padMaps === 'object') delete settings.padMaps[id];
  return settings;
}
// Library order: 'name' (A–Z), 'recent' (last played first), 'played' (most played first).
const SORTS = ['name', 'recent', 'played'];
function validSort(s) { return SORTS.includes(s) ? s : 'name'; }

module.exports = { cleanShelves, newShelfId, renameGame, forgetGame, validSort, SORTS, MAX_SHELVES, MAX_NAME };
