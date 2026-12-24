// Friends online, from Steam: who's on and what they're playing, for the strip on Home.
// Steam only tells this to programs through its Web API, which needs a free Web API key from your own Steam account
// (steamcommunity.com/dev/apikey). Your Steam ID is read from the Steam app on this PC (the account signed in last).
// Your Steam friends list must be visible to Steam's Web API (Steam profile > Privacy: Friends list "Public") for
// the list of friends to come back. Discord can't be shown: its app only shares your friends with programs Discord
// itself has approved.
const fs = require('fs');
const path = require('path');

const KEY = /^[0-9a-f]{32}$/i;
const STATES = ['Offline', 'Online', 'Busy', 'Away', 'Snooze', 'Looking to trade', 'Looking to play'];

function validKey(k) { return KEY.test(String(k || '').trim()); }
// The Steam ID (64-bit, as text) of the account in loginusers.vdf that signed in last, or ''.
function steamIdFrom(loginusers, parseVdf) {
  let users = {};
  try { users = (parseVdf(String(loginusers || '')) || {}).users || {}; } catch { return ''; }
  const ids = Object.keys(users).filter((id) => /^\d{17}$/.test(id));
  const recent = ids.find((id) => String((users[id] || {}).MostRecent || (users[id] || {}).mostrecent) === '1');
  return recent || ids[0] || '';
}
function findSteamId(roots, parseVdf, fsx = fs) {
  for (const r of roots || []) {
    try { const id = steamIdFrom(fsx.readFileSync(path.join(r, 'config', 'loginusers.vdf'), 'utf8'), parseVdf); if (id) return id; } catch { /* not this one */ }
  }
  return '';
}
// Online friends, playing first, then by name: [{ id, name, avatar, state, game }].
function summarize(players, max = 20) {
  const list = (Array.isArray(players) ? players : []).filter((p) => p && Number(p.personastate) > 0).map((p) => ({
    id: String(p.steamid || ''),
    name: String(p.personaname || 'Friend').slice(0, 32),
    avatar: /^https:\/\/[a-z0-9.-]*(steamstatic|steampowered|akamaihd)\.(com|net)\//i.test(p.avatarmedium || '') ? p.avatarmedium : '',
    state: STATES[Number(p.personastate)] || 'Online',
    game: p.gameextrainfo ? String(p.gameextrainfo).slice(0, 60) : '',
  }));
  list.sort((a, b) => (!!b.game - !!a.game) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return list.slice(0, max);
}
// Asks Steam. getJson(url) -> parsed JSON (throws on a network error or a bad answer).
// Resolves { friends, total } or rejects with a message for Settings. The message never holds the key (a network
// error can quote the address it was asking, and the key is in it).
async function fetchOnline({ key, steamId, getJson }) {
  try { return await askSteam({ key, steamId, getJson }); }
  catch (e) { throw new Error(hideKey(e.message, key)); }
}
function hideKey(text, key) {
  const k = String(key || '').trim();
  let s = String(text || '');
  if (k) s = s.split(k).join('[key]').split(encodeURIComponent(k)).join('[key]');
  return s.replace(/key=[^&\s)]+/gi, 'key=[key]');
}
async function askSteam({ key, steamId, getJson }) {
  if (!validKey(key)) throw new Error('No Steam Web API key');
  if (!/^\d{17}$/.test(steamId || '')) throw new Error('No Steam account found on this PC');
  const base = 'https://api.steampowered.com/ISteamUser';
  let fl;
  try { fl = await getJson(`${base}/GetFriendList/v1/?key=${encodeURIComponent(key.trim())}&steamid=${steamId}&relationship=friend`); }
  catch (e) { throw new Error(/401|403/.test(String(e.message)) ? 'Steam turned the key down, or your friends list is private' : `Steam didn't answer (${e.message})`); }
  const ids = ((fl && fl.friendslist && fl.friendslist.friends) || []).map((f) => String(f.steamid)).filter((id) => /^\d{17}$/.test(id));
  if (!ids.length) return { friends: [], total: 0 };
  const players = [];
  for (let i = 0; i < ids.length && i < 500; i += 100) {
    let r;
    try { r = await getJson(`${base}/GetPlayerSummaries/v2/?key=${encodeURIComponent(key.trim())}&steamids=${ids.slice(i, i + 100).join(',')}`); }
    catch (e) { throw new Error(/401|403/.test(String(e.message)) ? 'Steam turned the key down' : `Steam didn't answer (${e.message})`); }
    players.push(...((r && r.response && r.response.players) || []));
  }
  return { friends: summarize(players), total: ids.length };
}

module.exports = { validKey, steamIdFrom, findSteamId, summarize, fetchOnline, hideKey };
