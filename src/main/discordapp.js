// The Discord desktop app (not the web page): is it on this PC, how to start it, and which programs are it.
// Today's app installs for your Windows account under %LOCALAPPDATA%\Discord (PTB and Canary beside it) and is
// started through its Update.exe, the same way its own Start menu shortcut does, so a Discord update (a new
// app-x.y.z folder) never breaks it. Any other Discord (an install somewhere else, or the coming Rust rebuild) is
// found through the discord:// link Windows has on record for it, and its program name is taken from that path.
// Nothing here depends on how the app is built inside: CouchDeck only starts it, finds its window and presses keys.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

// Folder under %LOCALAPPDATA% and program inside its app-x.y.z folder, stable first.
const FLAVORS = [['Discord', 'Discord.exe'], ['DiscordPTB', 'DiscordPTB.exe'], ['DiscordCanary', 'DiscordCanary.exe']];
const KNOWN_NAMES = ['discord.exe', 'discordptb.exe', 'discordcanary.exe'];

// "app-1.0.9175" -> [1, 0, 9175]; anything else -> null.
function versionOf(dirName) {
  const m = /^app-(\d+(?:\.\d+)*)$/i.exec(dirName || '');
  return m ? m[1].split('.').map(Number) : null;
}
function newer(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; }
  return false;
}
// The newest app-x.y.z folder in a Discord folder that holds the program (Discord keeps the old one for a while).
function newestApp(root, exeName, fsx) {
  let best = null, bestV = null;
  let list = [];
  try { list = fsx.readdir(root); } catch { return null; }
  for (const d of list) {
    const v = versionOf(d);
    if (!v || !fsx.exists(path.win32.join(root, d, exeName))) continue;
    if (!bestV || newer(v, bestV)) { best = d; bestV = v; }
  }
  return best ? path.win32.join(root, best, exeName) : null;
}

// The program path in a command line from the registry: "C:\x\Discord.exe" --url -- "%1" -> C:\x\Discord.exe
function exeFromCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return null;
  const q = /^"([^"]+\.exe)"/i.exec(s);
  if (q) return q[1];
  const p = /^(.+?\.exe)(?:\s|$)/i.exec(s);
  return p ? p[1] : null;
}
// The (Default) value out of `reg query <key> /ve` output.
function regDefault(out) {
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = /^\s*\((?:Default|Standard|Par défaut|Predeterminado|[^)]*)\)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/i.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

// How to start a program: through Discord's Update.exe when it sits in an app-x.y.z folder next to one (that also
// brings an already running Discord up from the tray), else the program itself.
function launchFor(exe, fsx) {
  const dir = path.win32.dirname(exe);
  const update = path.win32.join(path.win32.dirname(dir), 'Update.exe');
  if (versionOf(path.win32.basename(dir)) && fsx.exists(update)) return { file: update, args: ['--processStart', path.win32.basename(exe)] };
  return { file: exe, args: [] };
}
function found(exe, how, fsx) {
  const base = path.win32.basename(exe).toLowerCase();
  return { exe, how, name: path.win32.basename(exe), launch: launchFor(exe, fsx), names: [...new Set([...KNOWN_NAMES, base])] };
}

// Where Discord is, or null. custom: a program picked in Settings. protocolCommand: what Windows runs for discord://
// links. fsx: { exists(p), readdir(p) } (stand-ins in tests).
function find({ env = process.env, custom = '', protocolCommand = '', fsx = realFs } = {}) {
  if (custom && /\.exe$/i.test(custom) && fsx.exists(custom)) return found(custom, 'picked', fsx);
  const local = env.LOCALAPPDATA || (env.USERPROFILE ? path.win32.join(env.USERPROFILE, 'AppData', 'Local') : '');
  if (local) {
    for (const [folder, exeName] of FLAVORS) {
      const exe = newestApp(path.win32.join(local, folder), exeName, fsx);
      if (exe) return found(exe, 'installed', fsx);
    }
  }
  const linked = exeFromCommand(protocolCommand);
  if (linked && fsx.exists(linked)) {
    // Today's app records its app-x.y.z folder, which a Discord update replaces: use the newest one beside it.
    const dir = path.win32.dirname(linked);
    if (versionOf(path.win32.basename(dir))) {
      const exe = newestApp(path.win32.dirname(dir), path.win32.basename(linked), fsx);
      if (exe) return found(exe, 'link', fsx);
    }
    return found(linked, 'link', fsx);
  }
  return null;
}
const realFs = {
  exists: (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } },
  readdir: (p) => fs.readdirSync(p),
};

function readProtocol() {
  return new Promise((resolve) => {
    const ask = (key, next) => execFile('reg', ['query', key, '/ve'], { windowsHide: true, timeout: 4000 }, (err, out) => {
      const v = err ? null : regDefault(out);
      if (v || !next) resolve(v || ''); else next();
    });
    ask('HKCU\\Software\\Classes\\discord\\shell\\open\\command', () => ask('HKLM\\Software\\Classes\\discord\\shell\\open\\command', null));
  });
}

// The real check, on Windows only. fake (running from source): a pretend Discord, for tests and screenshots.
async function findOnPc({ custom = '', fake = false } = {}) {
  if (fake) return { ...found('C:\\Users\\you\\AppData\\Local\\Discord\\app-1.0.9999\\Discord.exe', 'installed', { exists: () => false }), fake: true };
  if (process.platform !== 'win32') return null;
  const cheap = find({ custom });
  if (cheap) return cheap;
  return find({ custom, protocolCommand: await readProtocol() });
}

function launch(d) {
  if (!d || d.fake) return false;
  try {
    const p = spawn(d.launch.file, d.launch.args, { detached: true, stdio: 'ignore', windowsHide: false, cwd: path.dirname(d.launch.file) });
    p.on('error', () => {});
    p.unref();
    return true;
  } catch { return false; }
}

module.exports = { find, findOnPc, launch, exeFromCommand, regDefault, versionOf, KNOWN_NAMES };
