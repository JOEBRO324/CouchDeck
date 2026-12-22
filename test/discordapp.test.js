// Finding the Discord desktop app: today's install (with its Update.exe), PTB and Canary, a program picked in
// Settings, and any other Discord (an install elsewhere, the coming Rust rebuild) through its discord:// link.
const test = require('node:test');
const assert = require('node:assert');
const dapp = require('../src/main/discordapp');

const L = 'C:\\Users\\jo\\AppData\\Local';
// A pretend disk: a list of files; folders are whatever those paths pass through.
function disk(files) {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    exists: (p) => set.has(String(p).toLowerCase()),
    readdir: (p) => {
      const pre = String(p).toLowerCase().replace(/\\+$/, '') + '\\';
      const out = new Set();
      for (const f of files) if (f.toLowerCase().startsWith(pre)) out.add(f.slice(pre.length).split('\\')[0]);
      if (!out.size) throw new Error('ENOENT');
      return [...out];
    },
  };
}
const env = { LOCALAPPDATA: L };

test('today\'s Discord: the newest app folder, started through Update.exe', () => {
  const fsx = disk([`${L}\\Discord\\Update.exe`, `${L}\\Discord\\app-1.0.9175\\Discord.exe`, `${L}\\Discord\\app-1.0.10010\\Discord.exe`, `${L}\\Discord\\app-1.0.9999\\other.txt`]);
  const d = dapp.find({ env, fsx });
  assert.strictEqual(d.exe, `${L}\\Discord\\app-1.0.10010\\Discord.exe`);
  assert.strictEqual(d.how, 'installed');
  assert.deepStrictEqual(d.launch, { file: `${L}\\Discord\\Update.exe`, args: ['--processStart', 'Discord.exe'] });
  assert.ok(d.names.includes('discord.exe'));
});

test('PTB when stable isn\'t there', () => {
  const fsx = disk([`${L}\\DiscordPTB\\Update.exe`, `${L}\\DiscordPTB\\app-1.0.1100\\DiscordPTB.exe`]);
  const d = dapp.find({ env, fsx });
  assert.strictEqual(d.name, 'DiscordPTB.exe');
  assert.deepStrictEqual(d.launch.args, ['--processStart', 'DiscordPTB.exe']);
});

test('another Discord through its discord:// link: started as is, its program name is watched', () => {
  const exe = 'C:\\Program Files\\Discord\\discord-desktop.exe';
  const d = dapp.find({ env, fsx: disk([exe]), protocolCommand: `"${exe}" --url -- "%1"` });
  assert.strictEqual(d.exe, exe);
  assert.strictEqual(d.how, 'link');
  assert.deepStrictEqual(d.launch, { file: exe, args: [] });
  assert.ok(d.names.includes('discord-desktop.exe'));
  assert.ok(d.names.includes('discord.exe'));
});

test('a link to an old app folder moves on to the newest one beside it', () => {
  const root = 'D:\\Apps\\Discord';
  const fsx = disk([`${root}\\Update.exe`, `${root}\\app-1.0.1\\Discord.exe`, `${root}\\app-1.0.2\\Discord.exe`]);
  const d = dapp.find({ env: {}, fsx, protocolCommand: `"${root}\\app-1.0.1\\Discord.exe" --url -- "%1"` });
  assert.strictEqual(d.exe, `${root}\\app-1.0.2\\Discord.exe`);
  assert.strictEqual(d.launch.file, `${root}\\Update.exe`);
});

test('a program picked in Settings comes first', () => {
  const picked = 'E:\\Portable\\Discord.exe';
  const fsx = disk([picked, `${L}\\Discord\\Update.exe`, `${L}\\Discord\\app-1.0.1\\Discord.exe`]);
  const d = dapp.find({ env, fsx, custom: picked });
  assert.strictEqual(d.exe, picked);
  assert.strictEqual(d.how, 'picked');
});

test('nothing installed: null (Discord stays on the web)', () => {
  assert.strictEqual(dapp.find({ env, fsx: disk([]) }), null);
  assert.strictEqual(dapp.find({ env, fsx: disk([]), protocolCommand: '"C:\\gone\\Discord.exe" --url -- "%1"' }), null);
});

test('registry output and command lines', () => {
  const out = '\r\nHKEY_CURRENT_USER\\Software\\Classes\\discord\\shell\\open\\command\r\n    (Default)    REG_SZ    "C:\\x\\Discord.exe" --url -- "%1"\r\n\r\n';
  assert.strictEqual(dapp.regDefault(out), '"C:\\x\\Discord.exe" --url -- "%1"');
  assert.strictEqual(dapp.exeFromCommand('"C:\\x y\\Discord.exe" --url -- "%1"'), 'C:\\x y\\Discord.exe');
  assert.strictEqual(dapp.exeFromCommand('C:\\x\\Discord.exe --url'), 'C:\\x\\Discord.exe');
  assert.strictEqual(dapp.exeFromCommand(''), null);
  assert.deepStrictEqual(dapp.versionOf('app-1.0.9175'), [1, 0, 9175]);
  assert.strictEqual(dapp.versionOf('packages'), null);
});

test('the fake Discord (tests and screenshots) never starts anything', async () => {
  const d = await dapp.findOnPc({ fake: true });
  assert.ok(d && d.fake);
  assert.strictEqual(dapp.launch(d), false);
});
