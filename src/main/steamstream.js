// Steam games you own but haven't installed on this PC, shown in the library with a "Stream" button so they can be
// played through Steam Remote Play from another PC (the one they're installed on). CouchDeck asks Steam's community
// site for the account's game list (works when the profile's game details are public, or after signing in to Steam
// in CouchDeck's browser) and keeps a copy so the list also shows offline. Starting one hands it to the Steam client,
// which streams it when another PC on the network has it installed and Steam open.
const fs = require('fs');
const path = require('path');
const { session } = require('electron');
const library = require('./library');

let lastError = '';
let cacheFile = null;

// The signed-in Steam account (SteamID64) from loginusers.vdf: the one marked MostRecent, else the first.
function steamAccount(roots) {
  for (const root of roots) {
    let txt = null;
    try { txt = fs.readFileSync(path.join(root, 'config', 'loginusers.vdf'), 'utf8'); } catch { continue; }
    const users = (library.parseVdf(txt) || {}).users || {};
    const ids = Object.keys(users).filter((k) => /^\d{17}$/.test(k));
    const recent = ids.find((k) => String((users[k] || {}).MostRecent || (users[k] || {}).mostrecent) === '1');
    if (recent || ids[0]) return recent || ids[0];
  }
  return process.env.COUCHDECK_STEAMID || null; // test hook
}

const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function parseXml(txt) {
  const out = [];
  const re = /<game>[\s\S]*?<appID>(\d+)<\/appID>[\s\S]*?<name><!\[CDATA\[([\s\S]*?)\]\]><\/name>[\s\S]*?<\/game>/g;
  let m;
  while ((m = re.exec(txt))) out.push({ appid: m[1], name: m[2].trim() });
  return out;
}
function parseHtml(txt) {
  const m = txt.match(/data-profile-gameslist="([^"]+)"/);
  if (m) {
    try { return (JSON.parse(unescapeHtml(m[1])).rgGames || []).map((g) => ({ appid: String(g.appid), name: String(g.name || '') })); } catch { /* changed */ }
  }
  const j = txt.match(/var rgGames = (\[[\s\S]*?\]);/);
  if (j) { try { return JSON.parse(j[1]).map((g) => ({ appid: String(g.appid), name: String(g.name || '') })); } catch { /* changed */ } }
  return [];
}

async function fetchOwned(steamId) {
  const ses = session.fromPartition('persist:web'); // signed in there? Then private profiles work too.
  const get = async (url) => {
    const res = await ses.fetch(url, { headers: { 'Accept-Language': 'en' } });
    if (!res.ok) throw new Error(`Steam answered ${res.status}`);
    return res.text();
  };
  const base = `https://steamcommunity.com/profiles/${steamId}/games/?tab=all`;
  let list = [];
  try { list = parseXml(await get(base + '&xml=1')); } catch (e) { lastError = e.message; }
  if (!list.length) { try { list = parseHtml(await get(base)); } catch (e) { lastError = e.message; } }
  return list.filter((g) => g.appid && g.name);
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return { at: 0, games: [] }; }
}

// Owned Steam games as library entries, minus the ones installed here. Uses the saved list when Steam can't be
// reached, and refreshes it at most every 6 hours unless `force`.
async function streamableGames(userData, installedIds, { force = false } = {}) {
  cacheFile = path.join(userData, 'steam-owned.json');
  lastError = '';
  const steamId = steamAccount(library.steamRoots({ recent: true }));
  let cache = readCache();
  if (!steamId) { lastError = 'No Steam account found on this PC'; return []; }
  const refresh = async () => {
    try {
      const list = await Promise.race([fetchOwned(steamId), new Promise((_, rej) => setTimeout(() => rej(new Error('Steam took too long to answer')), 12000))]);
      if (list.length) { cache = { at: Date.now(), steamId, games: list }; fs.writeFileSync(cacheFile, JSON.stringify(cache)); lastError = ''; }
      else lastError = 'Steam showed no games. Your profile\'s game details may be private';
    } catch (e) { lastError = e.message; }
  };
  const stale = cache.steamId !== steamId || Date.now() - (cache.at || 0) > 6 * 3600 * 1000;
  // With a saved list, a stale one is refreshed in the background (used from the next scan) so startup isn't held up.
  if (force || (stale && !(cache.games || []).length) || cache.steamId !== steamId) await refresh();
  else if (stale) refresh();
  // A list saved for a different Steam account (someone else signed in to Steam, and Steam couldn't be reached
  // to fetch theirs) isn't this account's games: show none rather than the wrong ones.
  if (cache.steamId && cache.steamId !== steamId) return [];
  const installed = new Set(installedIds);
  return (cache.games || []).filter((g) => !installed.has(`steam:${g.appid}`)).map((g) => ({
    id: `stream:${g.appid}`,
    name: g.name,
    source: 'Stream',
    stream: true,
    lastPlayed: 0,
    cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/library_600x900.jpg`,
    hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/library_hero.jpg`,
    logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/logo.png`,
    // Steam's own "Play" for a game that isn't installed here but is on another PC on the network is "Stream".
    launch: { type: 'url', url: `steam://rungameid/${g.appid}` },
    steamPage: `steam://nav/games/details/${g.appid}`,
  }));
}

module.exports = { streamableGames, lastError: () => lastError, steamAccount };
