// Steam friends online: the account on this PC, and Steam's answers turned into the Home strip.
const test = require('node:test');
const assert = require('node:assert');
require('./_electron-stub');
const sf = require('../src/main/steamfriends');
const { parseVdf } = require('../src/main/library');

const LOGINUSERS = `"users"
{
  "76561198000000001" { "AccountName" "old" "MostRecent" "0" }
  "76561198000000002" { "AccountName" "me" "MostRecent" "1" }
}`;

test('the account that signed in last', () => {
  assert.strictEqual(sf.steamIdFrom(LOGINUSERS, parseVdf), '76561198000000002');
  assert.strictEqual(sf.steamIdFrom('', parseVdf), '');
});

test('keys look like 32 hex characters', () => {
  assert.ok(sf.validKey('0123456789ABCDEF0123456789abcdef'));
  assert.ok(!sf.validKey('hello'));
});

test('online friends, playing first; offline left out; odd avatar links dropped', () => {
  const list = sf.summarize([
    { steamid: '1', personaname: 'Zed', personastate: 1 },
    { steamid: '2', personaname: 'Amy', personastate: 1, gameextrainfo: 'Hades', avatarmedium: 'https://avatars.steamstatic.com/x_medium.jpg' },
    { steamid: '3', personaname: 'Off', personastate: 0 },
    { steamid: '4', personaname: 'Bob', personastate: 3, avatarmedium: 'https://evil.example/x.jpg' },
  ]);
  assert.deepStrictEqual(list.map((f) => f.name), ['Amy', 'Bob', 'Zed']);
  assert.strictEqual(list[0].game, 'Hades');
  assert.strictEqual(list[1].state, 'Away');
  assert.strictEqual(list[1].avatar, '');
});

test('asks Steam for the friends list, then their status in hundreds', async () => {
  const asked = [];
  const ids = Array.from({ length: 150 }, (_, i) => String(76561198000001000 + i));
  const getJson = async (url) => {
    asked.push(url);
    if (url.includes('GetFriendList')) return { friendslist: { friends: ids.map((steamid) => ({ steamid })) } };
    const want = new URL(url).searchParams.get('steamids').split(',');
    return { response: { players: want.map((steamid, i) => ({ steamid, personaname: 'F' + steamid.slice(-3), personastate: i % 2 })) } };
  };
  const r = await sf.fetchOnline({ key: '0123456789abcdef0123456789abcdef', steamId: '76561198000000002', getJson });
  assert.strictEqual(r.total, 150);
  assert.strictEqual(asked.length, 3);
  assert.strictEqual(r.friends.length, 20);
  await assert.rejects(sf.fetchOnline({ key: 'x', steamId: '76561198000000002', getJson }), /key/);
});
