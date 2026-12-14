// Cover art and backgrounds for games whose launcher doesn't give us any (Epic, GOG, EA, Ubisoft, Xbox, Battle.net).
// Order of sources:
//   1. Steam's artwork for Battle.net games that are also sold on Steam (proper portrait covers and backgrounds).
//   2. Steam's store search by name: most PC games are also on Steam, which has a portrait cover and a wide
//      background for each. Only an exact name match counts, and the cover must really exist.
//   3. The game's Wikipedia article image, which is its box art (no account or API key needed).
//   4. The game's own program icon, shown on the generated card, so a card is never blank.
// Results (including misses) are cached in <userData>/art-cache.json so lookups happen once, not on every scan.
const fs = require('fs');
const path = require('path');
const { app, net } = require('electron');

const STEAM = { fenris: 2344520, prometheus: 2357570, auks: 1938090, wlby: 1378990 };
const WIKI = {
  wow: 'World_of_Warcraft',
  wow_classic: 'World_of_Warcraft_Classic',
  d3: 'Diablo_III',
  osi: 'Diablo_II:_Resurrected',
  anbs: 'Diablo_Immortal',
  s2: 'StarCraft_II:_Wings_of_Liberty',
  s1: 'StarCraft:_Remastered',
  hs: 'Hearthstone',
  heroes: 'Heroes_of_the_Storm',
  w3: 'Warcraft_III:_Reforged',
  viper: 'Call_of_Duty:_Black_Ops_4',
  zeus: 'Call_of_Duty:_Black_Ops_Cold_War',
  odin: 'Call_of_Duty:_Modern_Warfare_(2019_video_game)',
  fore: 'Call_of_Duty:_Vanguard',
  lazarus: 'Call_of_Duty:_Modern_Warfare_2_Campaign_Remastered',
};
const steamArt = (id) => ({
  cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`,
  hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_hero.jpg`,
});
const RETRY_MISSES_AFTER = 7 * 24 * 3600 * 1000;
const CACHE_VERSION = 2; // 2: Steam store search added, so older entries are looked up once more

let cache = null;
let cacheFile = null;
const pending = new Set();

function loadCache(userData) {
  if (cache) return;
  cacheFile = path.join(userData, 'art-cache.json');
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = null; }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
}
function saveCache() { try { fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch { /* not important */ } }

async function wikiImage(title) {
  const res = await net.fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title).replace(/%3A/g, ':')}`);
  if (!res.ok) return null;
  const d = await res.json();
  if (d.type === 'disambiguation') return null;
  if (!/game/i.test(`${d.description || ''} ${d.extract || ''}`.slice(0, 400))) return null; // make sure it's the game
  const img = (d.originalimage && d.originalimage.source) || (d.thumbnail && d.thumbnail.source);
  return img ? { cover: img, hero: img } : null;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[®™©]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
async function steamSearch(name) {
  const res = await net.fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(name.replace(/[®™©]/g, ''))}&l=english&cc=US`);
  if (!res.ok) return null;
  const d = await res.json();
  const want = norm(name);
  const hit = (d.items || []).find((it) => norm(it.name) === want);
  if (!hit) return null;
  const art = steamArt(hit.id);
  const head = await net.fetch(art.cover, { method: 'HEAD' });
  return head.ok ? art : null;
}

async function iconOf(file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return (await app.getFileIcon(file, { size: 'large' })).toDataURL(); } catch { return null; }
}

async function resolve(g) {
  const key = g.artKey || '';
  if (STEAM[key]) return steamArt(STEAM[key]);
  if (g.source === 'Custom') return null; // your own programs and emulators: just their icon (a name like "Dolphin" would find the animal)
  let failed = 0;
  try { const s = await steamSearch(g.name); if (s) return s; } catch { failed += 1; /* offline or blocked: try Wikipedia */ }
  const title = WIKI[key] || g.name.replace(/[®™]/g, '').trim().replace(/\s+/g, '_');
  try { const w = await wikiImage(title); if (w) return w; } catch { failed += 1; }
  // Both lookups failed to connect (no internet yet, e.g. at Windows startup): not a real miss, so don't remember it.
  return failed === 2 ? { offline: true } : null;
}

// Fills in art we already know right away; looks up the rest in the background and reports each find via onFound.
function apply(games, userData, onFound) {
  loadCache(userData);
  for (const g of games) {
    if (g.cover || g.source === 'Steam' || g.source === 'Demo') continue; // every store without its own art
    const c = cache[g.id];
    if (c && (c.cover || c.icon)) { Object.assign(g, { cover: c.cover || null, hero: c.hero || null, icon: c.icon || null }); }
    const stale = !c || c.v !== CACHE_VERSION || (!c.cover && Date.now() - (c.at || 0) > RETRY_MISSES_AFTER);
    if (!stale || pending.has(g.id)) continue;
    pending.add(g.id);
    (async () => {
      try {
        const found = (await resolve(g)) || {};
        const icon = found.cover ? null : await iconOf(g.iconPath);
        // Offline: show the icon for now but look again next time, instead of caching a miss for a week.
        if (!found.offline) {
          cache[g.id] = { cover: found.cover || null, hero: found.hero || null, icon, at: Date.now(), v: CACHE_VERSION };
          saveCache();
        }
        if (found.cover || icon) onFound({ id: g.id, cover: found.cover || null, hero: found.hero || null, icon });
      } catch (e) { console.error('artwork', e); } finally { pending.delete(g.id); }
    })();
  }
}

module.exports = { apply };
