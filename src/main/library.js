// Game library: scans Steam and Epic installs, merges manual entries, and launches games.
// Everything here is plain file reading, no native modules, so it stays light and portable.
const fs = require('fs');
const path = require('path');
const { shell } = require('electron');
const { spawn } = require('child_process');
const winhelper = require('./winhelper');
const winask = require('./winask');

// ---- tiny VDF (Valve KeyValues) parser, enough for libraryfolders.vdf and appmanifest_*.acf
function parseVdf(text) {
  const tokens = [];
  const re = /"((?:\\.|[^"\\])*)"|([{}])/g;
  let m;
  while ((m = re.exec(text))) tokens.push(m[1] !== undefined ? { s: m[1].replace(/\\\\/g, '\\') } : { b: m[2] });
  let i = 0;
  function obj() {
    const out = {};
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t.b === '}') return out;
      const key = t.s;
      const next = tokens[i++];
      if (!next) break;
      out[key] = next.b === '{' ? obj() : next.s;
    }
    return out;
  }
  return obj();
}

function readSafe(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

// GUESS: default Steam location. We also check a few common alternates and the registry via `reg query`.
// ---- Registry reads. Each one starts reg.exe and waits for it, which also holds up the rest of the app while it
// runs. A library scan needs about ten of them, so scanAll() gets them all at once from the Windows helper (or, without
// it, starts all ten together), without waiting on any, and the store scanners below then read the answers from memory.
// Outside a scan (or for a key not read ahead) reg() still asks Windows right away, as before.
const REG_TREE_OPTS = { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 };
let regAhead = null; // Map of 'arg\0arg...' -> output, or null when reg failed (key missing)
function reg(args) {
  const k = args.join('\0');
  if (regAhead && regAhead.has(k)) {
    const out = regAhead.get(k);
    if (out === null) throw new Error('reg failed');
    return out;
  }
  return require('child_process').execFileSync('reg', args, REG_TREE_OPTS);
}
const STEAM_KEY = ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'];
const EPIC_KEYS = ['HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher', 'HKLM\\SOFTWARE\\Epic Games\\EpicGamesLauncher', 'HKCU\\SOFTWARE\\Epic Games\\EpicGamesLauncher'];
const UNINSTALL_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];
const GOG_KEYS = ['HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', 'HKLM\\SOFTWARE\\GOG.com\\Games'];
const UBISOFT_KEY = 'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs';
const SCAN_REG_READS = [
  STEAM_KEY,
  ...EPIC_KEYS.map((k) => ['query', k, '/v', 'AppDataPath']),
  ...[...UNINSTALL_KEYS, ...GOG_KEYS, UBISOFT_KEY].map((k) => ['query', k, '/s']),
];
async function readRegistryAhead() {
  const said = await winhelper.ask({ cmd: 'reg', list: SCAN_REG_READS }, 10000);
  if (said && Array.isArray(said.list) && said.list.length === SCAN_REG_READS.length) {
    return new Map(SCAN_REG_READS.map((args, i) => [args.join('\0'), said.list[i]]));
  }
  const { execFile } = require('child_process');
  const ahead = new Map();
  return Promise.all(SCAN_REG_READS.map((args) => new Promise((resolve) => {
    execFile('reg', args, REG_TREE_OPTS, (err, out) => { ahead.set(args.join('\0'), err ? null : String(out)); resolve(); });
  }))).then(() => ahead);
}

// recent: the registry answer from the last scan will do (Steam doesn't move, and asking again holds up the app).
let steamSaid = null; // { at, out }: what the last scan was told
function steamRoots({ recent = false } = {}) {
  const candidates = [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    path.join(process.env.HOME || '', '.steam/steam'),
    path.join(process.env.HOME || '', '.local/share/Steam'),
  ];
  if (process.platform === 'win32') {
    try {
      const out = recent && steamSaid && Date.now() - steamSaid.at < 30 * 60000 ? steamSaid.out : reg(STEAM_KEY);
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
      if (m) candidates.unshift(m[1].trim().replace(/\//g, '\\'));
    } catch { /* Steam not installed */ }
  }
  return [...new Set(candidates)].filter((p) => fs.existsSync(path.join(p, 'steamapps')));
}

// Is Steam running and signed in right now? Steam keeps its process id and the signed-in account under
// HKCU\Software\Valve\Steam\ActiveProcess while it runs (both 0 once it has quit). The pid can be left behind
// after a crash, so it also has to be a live process. Resolves to { running, signedIn }, or null when it can't
// tell (not Windows, or reg failed): callers then behave as if Steam were up.
function parseSteamActive(out) {
  const num = (name) => { const m = new RegExp(`\\b${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(String(out || '')); return m ? parseInt(m[1], 16) : 0; };
  return { pid: num('pid'), user: num('ActiveUser') };
}
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
async function steamActive() {
  if (process.platform !== 'win32') return null;
  const r = await winask.regQuery(['query', 'HKCU\\Software\\Valve\\Steam\\ActiveProcess']);
  if (!r) return null;
  if (r.missing) return { running: false, signedIn: false }; // key not there yet
  const a = parseSteamActive(r.out);
  const running = pidAlive(a.pid);
  return { running, signedIn: running && a.user > 0 };
}

// Steam's own app state bits, as it writes them in each appmanifest's StateFlags (Steamworks EAppState).
const STEAM_STATE = { UPDATE_REQUIRED: 2, FULLY_INSTALLED: 4, UPDATE_PAUSED: 512, UPDATE_STARTED: 1024, UNINSTALLING: 2048 };
// A Steam game that is still downloading for the first time, paused, or being removed, from its appmanifest.
// null = a normal installed game (also for odd or missing StateFlags, so those behave exactly as before).
// Steam only rewrites the download counters now and then, so pct is the best it has said so far, or null.
function steamInstallState(st) {
  const flags = Number(st && st.StateFlags);
  if (!Number.isFinite(flags) || flags <= 0) return null;
  if (flags & STEAM_STATE.UNINSTALLING) return { kind: 'uninstalling', pct: null };
  if (flags & STEAM_STATE.FULLY_INSTALLED) return null; // installed (an update may be due, Steam handles that on Play)
  if (!(flags & (STEAM_STATE.UPDATE_REQUIRED | STEAM_STATE.UPDATE_STARTED))) return null;
  // An installed game getting an update can lose the "fully installed" bit while Steam downloads it. Its buildid is
  // the build already on the PC (a first install has 0 until it's done), so it stays a normal installed game: no
  // "Installing" card, and no "Stop installing…", which would have removed the whole game.
  if (Number(st.buildid) > 0) return null;
  const frac = (a, b) => (Number(b) > 0 && Number(a) > 0 ? Math.min(1, Number(a) / Number(b)) : 0);
  const f = Math.max(frac(st.BytesDownloaded, st.BytesToDownload), frac(st.BytesStaged, st.BytesToStage));
  return {
    kind: flags & STEAM_STATE.UPDATE_PAUSED ? 'paused' : 'installing',
    pct: f > 0 ? Math.min(99, Math.floor(f * 100)) : null, // 100 only once Steam says it's installed
  };
}

// Tools/runtimes that show up as "apps" but aren't games.
const STEAM_SKIP = /^(Steamworks Common Redistributables|Steam Linux Runtime|Proton|SteamVR|Steam Controller Configs)/i;

// Steam keeps minutes played per game in each account's localconfig.vdf.
function steamPlaytime(root) {
  const out = {};
  let users = [];
  try { users = fs.readdirSync(path.join(root, 'userdata')); } catch { return out; }
  const pick = (o, k) => o && Object.keys(o).find((x) => x.toLowerCase() === k) && o[Object.keys(o).find((x) => x.toLowerCase() === k)];
  for (const u of users) {
    const txt = readSafe(path.join(root, 'userdata', u, 'config', 'localconfig.vdf'));
    if (!txt) continue;
    try {
      const apps = pick(pick(pick(pick(pick(parseVdf(txt), 'userlocalconfigstore'), 'software'), 'valve'), 'steam'), 'apps') || {};
      for (const [id, a] of Object.entries(apps)) {
        const min = Number(pick(a, 'playtime') || 0);
        if (min) out[id] = Math.max(out[id] || 0, min * 60);
      }
    } catch { /* odd file */ }
  }
  return out;
}
function scanSteam() {
  const games = [];
  for (const root of steamRoots()) {
    const played = steamPlaytime(root);
    const libs = new Set([root]);
    const lf = readSafe(path.join(root, 'steamapps', 'libraryfolders.vdf'));
    if (lf) {
      const data = parseVdf(lf).libraryfolders || {};
      for (const k of Object.keys(data)) if (data[k] && data[k].path) libs.add(data[k].path);
    }
    for (const lib of libs) {
      const dir = path.join(lib, 'steamapps');
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
      for (const f of files) {
        const st = parseVdf(readSafe(path.join(dir, f)) || '').AppState;
        if (!st || !st.appid || !st.name || STEAM_SKIP.test(st.name)) continue;
        const id = st.appid;
        const install = steamInstallState(st);
        const cache = path.join(root, 'appcache', 'librarycache', id);
        games.push({
          id: `steam:${id}`,
          name: st.name,
          source: 'Steam',
          lastPlayed: Number(st.LastPlayed || 0) * 1000, // 0 = never played (LastUpdated is the patch date, not play time)
          sizeBytes: Number(st.SizeOnDisk || 0),
          storePlaytime: played[id] || 0, // seconds, from Steam
          // The game's own folder: its programs are the ones "Close game" closes (see gameproc.js).
          installDir: st.installdir ? path.join(lib, 'steamapps', 'common', st.installdir) : '',
          // Local cache first (works offline), Steam CDN as fallback.
          cover: firstExisting([path.join(cache, 'library_600x900.jpg'), ...findInDir(cache, /library_600x900/)]) ||
            `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`,
          hero: firstExisting([path.join(cache, 'library_hero.jpg'), ...findInDir(cache, /library_hero\./)]) ||
            `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_hero.jpg`,
          logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/logo.png`,
          launch: { type: 'url', url: `steam://rungameid/${id}` },
          ...(install ? { install } : {}),
        });
      }
    }
  }
  return games;
}

function findInDir(dir, re) {
  try {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...findInDir(p, re));
      else if (re.test(e.name)) out.push(p);
    }
    return out;
  } catch { return []; }
}

function firstExisting(list) {
  for (const p of list) if (p && fs.existsSync(p)) return fileUrl(p);
  return null;
}

function fileUrl(p) {
  return 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
}

// GUESS: Epic stores one JSON .item per installed game here.
// Epic keeps one .item manifest per installed game. The folder is normally under ProgramData, but the launcher
// records its real location in the registry (AppDataPath), and ProgramData itself can be on another drive.
// LauncherInstalled.dat is a second list of installs, used for anything the manifests miss.
function epicDataDirs() {
  const dirs = [];
  const jsonl = [];
  const addJsonl = (f) => { if (!jsonl.some((x) => x.toLowerCase() === f.toLowerCase())) jsonl.push(f); };
  // Epic Games Launcher v2 (per-user, 2025+): no manifests, one installations.jsonl in Local AppData.
  if (process.env.LOCALAPPDATA) addJsonl(path.join(process.env.LOCALAPPDATA, 'com.epicgames.eglv2', 'installations.jsonl'));
  if (process.env.COUCHDECK_EPIC_JSONL) addJsonl(process.env.COUCHDECK_EPIC_JSONL); // test hook
  const add = (d) => { if (d && !dirs.some((x) => x.toLowerCase() === d.toLowerCase())) dirs.push(d); };
  if (process.platform === 'win32') {
    for (const key of EPIC_KEYS) {
      try {
        const out = reg(['query', key, '/v', 'AppDataPath']);
        const m = out.match(/AppDataPath\s+REG_\w+\s+(.+)/i);
        if (m) { add(path.join(m[1].trim(), 'Manifests')); addJsonl(path.join(m[1].trim(), 'installations.jsonl')); }
      } catch { /* key missing */ }
    }
  }
  const pd = process.env.ProgramData || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
  add(path.join(pd, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'));
  add('C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests');
  if (process.env.COUCHDECK_EPIC_DIR) add(process.env.COUCHDECK_EPIC_DIR); // test hook
  return { manifests: dirs, jsonl, installedDat: path.join(pd, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat') };
}
function parseJson(text) {
  if (!text) return null;
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
}
function epicGame({ appName, name, namespace, itemId, installLocation, exe, size }) {
  const id = namespace && itemId ? `${namespace}:${itemId}:${appName}` : appName;
  return {
    id: `epic:${appName}`,
    name,
    source: 'Epic',
    lastPlayed: 0,
    sizeBytes: Number(size || 0),
    cover: null,
    hero: null,
    iconPath: installLocation && exe ? path.join(installLocation, exe) : '',
    installDir: installLocation || '',
    watchExe: exe ? [path.basename(exe)] : undefined, // lets CouchDeck come back to the front when the game closes
    launch: { type: 'url', url: `com.epicgames.launcher://apps/${encodeURIComponent(id)}?action=launch&silent=true` },
  };
}
const scanLog = [];
function log(line) { scanLog.push(line); }
function scanEpic() {
  const games = [];
  const seen = new Set();
  const { manifests, jsonl, installedDat } = epicDataDirs();
  const uninstall = process.platform === 'win32' ? uninstallEntries().filter((e) => /\\EpicGames-[^\\]+$/i.test(e.key)) : [];
  const uninstallName = (artifactId) => {
    const e = uninstall.find((x) => x.key.toLowerCase().endsWith(`\\epicgames-${String(artifactId).toLowerCase()}`));
    return e && e.DisplayName;
  };
  for (const dir of manifests) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.item')); } catch (e) { log(`Epic: can't read ${dir} (${e.code || e.message})`); continue; }
    log(`Epic: ${dir}: ${files.length} manifest(s)`);
    for (const f of files) {
      const raw = readSafe(path.join(dir, f));
      const j = parseJson(raw);
      if (!j) { log(`  ${f}: ${raw === null ? "can't read" : 'not valid JSON'}`); continue; }
      if (!j.AppName || seen.has(j.AppName)) continue;
      const label = `${f} (${j.DisplayName || j.AppName})`;
      if ((j.AppCategories || []).includes('plugins') || (j.AppCategories || []).includes('engines')) { log(`  ${label}: skipped, plugin/engine`); continue; }
      // DLC and add-ons have their own manifest pointing at the main game; only list the game itself.
      if (j.MainGameAppName && j.MainGameAppName !== j.AppName) { log(`  ${label}: skipped, DLC of ${j.MainGameAppName}`); continue; }
      if (j.bIsIncompleteInstall) { log(`  ${label}: skipped, install not finished`); continue; }
      log(`  ${label}: added`);
      seen.add(j.AppName);
      games.push(epicGame({
        appName: j.AppName, name: j.DisplayName || j.AppName, namespace: j.CatalogNamespace || j.MainGameCatalogNamespace,
        itemId: j.CatalogItemId || j.MainGameCatalogItemId, installLocation: j.InstallLocation, exe: j.LaunchExecutable, size: j.InstallSize,
      }));
    }
  }
  // Epic Games Launcher v2: installations.jsonl = a header line, then one JSON record per line, appended over
  // time; the last record for an installationId wins. No display name in it: that comes from Windows' list of
  // installed programs (EpicGames-<artifactId>), or the folder name.
  for (const file of jsonl) {
    const raw = readSafe(file);
    if (raw === null) { log(`Epic v2: ${file}: not found`); continue; }
    const latest = new Map();
    for (const line of raw.split(/\r?\n/)) {
      const j = parseJson(line.trim());
      if (j && j.installationId) latest.set(j.installationId, j);
    }
    log(`Epic v2: ${file}: ${latest.size} install(s)`);
    for (const j of latest.values()) {
      const app = j.artifactId || j.appName;
      if (!app || seen.has(app)) continue;
      const name = uninstallName(app) || (j.dir ? prettyFolder(path.basename(j.dir)) : app);
      if (j.complete === false) { log(`  ${name}: skipped, install not finished`); continue; }
      if (!j.dir || !fs.existsSync(j.dir)) { log(`  ${name}: skipped, folder missing (${j.dir || 'none'})`); continue; }
      if (j.platform && !/win/i.test(j.platform)) { log(`  ${name}: skipped, platform ${j.platform}`); continue; }
      seen.add(app);
      log(`  ${name}: added`);
      games.push(epicGame({ appName: app, name, namespace: j.namespace, itemId: j.itemId, installLocation: j.dir, exe: j.launchExecutable, size: 0 }));
    }
  }

  // Fallback 1: installs listed by the launcher that had no readable manifest.
  const dat = parseJson(readSafe(installedDat));
  log(`Epic: ${installedDat}: ${dat ? ((dat.InstallationList || []).length + ' install(s)') : 'missing or unreadable'}`);
  const folders = [];
  for (const it of (dat && dat.InstallationList) || []) {
    if (it.InstallLocation) folders.push(it.InstallLocation);
    if (!it.AppName || seen.has(it.AppName) || /^UE_/i.test(it.AppName)) continue;
    if (it.InstallLocation && !fs.existsSync(it.InstallLocation)) continue;
    seen.add(it.AppName);
    log(`  ${it.AppName}: added from LauncherInstalled.dat`);
    games.push(epicGame({
      appName: it.AppName, name: it.InstallLocation ? prettyFolder(path.basename(it.InstallLocation)) : it.AppName,
      namespace: it.NamespaceId, itemId: it.ItemId, installLocation: it.InstallLocation, exe: '', size: 0,
    }));
  }
  // Fallback 2: Epic registers each game with Windows as EpicGames-<AppName>.
  for (const e of uninstall) {
    const app = e.key.split('\\').pop().replace(/^EpicGames-/i, '');
    if (!app || seen.has(app) || !e.DisplayName) continue;
    if (e.InstallLocation && !fs.existsSync(e.InstallLocation)) { log(`  ${e.DisplayName}: in Windows' program list but folder missing`); continue; }
    seen.add(app);
    log(`  ${e.DisplayName}: added from Windows' program list`);
    games.push(epicGame({ appName: app, name: e.DisplayName, installLocation: e.InstallLocation, exe: '', size: 0 }));
  }
  if (process.platform === 'win32') log(`Epic: ${uninstall.length} entr${uninstall.length === 1 ? 'y' : 'ies'} in Windows' program list`);

  // Fallback 3: every Epic game folder has a .egstore folder with a small .mancpn file naming the game.
  // Look in the usual "Epic Games" folders on every drive.
  if (process.platform === 'win32' || process.env.COUCHDECK_EPIC_GAMES_DIR) {
    const roots = [];
    if (process.env.COUCHDECK_EPIC_GAMES_DIR) roots.push(process.env.COUCHDECK_EPIC_GAMES_DIR); // test hook
    if (process.env.USERPROFILE) roots.push(path.join(process.env.USERPROFILE, 'Epic Games')); // launcher v2 default
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) if (pf) roots.push(path.join(pf, 'Epic Games'));
    for (const d of 'CDEFGHIJ') { roots.push(`${d}:\\Epic Games`, `${d}:\\Games\\Epic Games`, `${d}:\\Program Files\\Epic Games`); }
    for (const root of [...new Set(roots)]) {
      let subs = [];
      try { subs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name)); } catch { continue; }
      log(`Epic: ${root}: ${subs.length} folder(s)`);
      folders.push(...subs);
    }
    for (const folder of [...new Set(folders)]) {
      let mancpn = [];
      try { mancpn = fs.readdirSync(path.join(folder, '.egstore')).filter((f) => f.toLowerCase().endsWith('.mancpn')); } catch { continue; }
      if (!mancpn.length) log(`  ${path.basename(folder)}: Epic game folder, but no .mancpn file (found through the lists above if listed)`);
      for (const f of mancpn) {
        const j = parseJson(readSafe(path.join(folder, '.egstore', f)));
        if (!j || !j.AppName || seen.has(j.AppName)) continue;
        seen.add(j.AppName);
        log(`  ${path.basename(folder)}: added from ${path.join('.egstore', f)}`);
        games.push(epicGame({
          appName: j.AppName, name: prettyFolder(path.basename(folder)),
          namespace: j.CatalogNamespace, itemId: j.CatalogItemId, installLocation: folder, exe: '', size: 0,
        }));
      }
    }
  }
  log(`Epic: ${games.length} game(s) found`);
  return games;
}
// "FallGuys" -> "Fall Guys", "rocketleague" stays as is
function prettyFolder(n) { return n.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim(); }

// ---- Battle.net
// Battle.net games register a normal Windows uninstall entry whose uninstaller is Blizzard's, with --uid=<product>.
// Launch codes and game executables come from bnetlauncher's game list (github.com/dafzor/bnetlauncher).
const BNET = [
  // [uid prefix, name pattern, launch code, game executables (to tell when the game closes)]
  ['wow_classic', /world of warcraft classic/i, null, ['WowClassic.exe']], // no reliable launch code: opens its page
  ['wow', /world of warcraft/i, 'WoW', ['Wow.exe']],
  ['d3', /diablo iii|diablo 3/i, 'D3', ['Diablo III64.exe', 'Diablo III.exe']],
  ['fenris', /diablo iv|diablo 4/i, 'Fen', ['Diablo IV.exe']],
  ['osi', /diablo ii|diablo 2/i, 'OSI', ['D2R.exe']],
  ['anbs', /diablo immortal/i, 'ANBS', ['DiabloImmortal.exe']],
  ['s2', /starcraft ii|starcraft 2/i, 'S2', ['SC2_x64.exe', 'SC2.exe']],
  ['s1', /starcraft/i, 'S1', ['StarCraft.exe']],
  ['hs', /hearthstone/i, 'WTCG', ['Hearthstone.exe']],
  ['heroes', /heroes of the storm/i, 'Hero', ['HeroesOfTheStorm_x64.exe', 'HeroesOfTheStorm.exe']],
  ['prometheus', /overwatch/i, 'Pro', ['Overwatch.exe']],
  ['w3', /warcraft iii|warcraft 3/i, 'W3', ['Warcraft III.exe']],
  ['viper', /black ops 4/i, 'VIPR', ['BlackOps4.exe']],
  ['zeus', /cold war/i, 'ZEUS', ['BlackOpsColdWar.exe']],
  ['odin', /modern warfare$/i, 'ODIN', ['ModernWarfare.exe']],
  ['lazarus', /campaign remastered/i, 'LAZR', ['MW2CR.exe']],
  ['fore', /vanguard/i, 'FORE', ['Vanguard.exe']],
  ['auks', /call of duty/i, 'AUKS', ['cod.exe', 'cod22-cod.exe', 'cod23-cod.exe', 'cod24-cod.exe']],
  ['wlby', /crash bandicoot/i, 'WLBY', ['CrashBandicoot4.exe']],
];

// Reads every value under the uninstall keys in one go per hive (reg query /s), so no native modules are needed.
// Every value under a registry key and its subkeys, one object per subkey: { key, Value: data, ... }.
function regTree(key, { wow = false } = {}) {
  if (process.platform !== 'win32') return [];
  let out = '';
  try { out = reg(['query', key, '/s', ...(wow ? ['/reg:32'] : [])]); } catch { return []; }
  const entries = [];
  let cur = null;
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { cur = { key: line.trim() }; entries.push(cur); continue; }
    const m = cur && line.match(/^\s{4}(\S.*?)\s{4}REG_\w+\s{4}(.*)$/);
    if (m) cur[m[1]] = m[2].trim();
  }
  return entries;
}

let uninstallCache = null;
function uninstallEntries() { if (!uninstallCache) uninstallCache = readUninstallEntries(); return uninstallCache; }
function readUninstallEntries() { return UNINSTALL_KEYS.flatMap((key) => regTree(key)); }

function scanBattleNet() {
  if (process.platform !== 'win32') return [];
  const entries = uninstallEntries();
  const client = entries.find((e) => e.DisplayName === 'Battle.net' && e.InstallLocation);
  const clientExe = [
    client && path.join(client.InstallLocation, 'Battle.net.exe'),
    'C:\\Program Files (x86)\\Battle.net\\Battle.net.exe',
    'C:\\Program Files\\Battle.net\\Battle.net.exe',
  ].find((p) => p && fs.existsSync(p));
  if (!clientExe) return [];
  const games = [];
  for (const e of entries) {
    const uninst = e.UninstallString || '';
    if (!/Battle\.net|Blizzard Uninstaller/i.test(uninst) || !e.DisplayName || e.DisplayName === 'Battle.net') continue;
    const uid = ((uninst.match(/--uid=([^\s"]+)/i) || [])[1] || '').toLowerCase();
    const known = BNET.find(([prefix]) => uid && uid.startsWith(prefix)) || BNET.find(([, re]) => re.test(e.DisplayName));
    games.push({
      id: `bnet:${uid || e.DisplayName}`,
      name: e.DisplayName,
      source: 'Battle.net',
      lastPlayed: 0,
      cover: null,
      hero: null,
      // Known games start straight away; unknown ones open on their page in Battle.net, ready to press Play.
      launch: { type: 'exe', path: clientExe, args: [known && known[2] ? `--exec=launch ${known[2]}` : `--game=${uid}`], viaLauncher: true },
      watchExe: known ? known[3] : [],
      artKey: known ? known[0] : '', // used to find cover art (see artwork.js)
      installDir: e.InstallLocation || '',
      iconPath: (e.DisplayIcon || '').replace(/^"|"?,-?\d+$|"$/g, ''),
    });
  }
  return games;
}

// Manual entries live in <userData>/games.json so any .exe or emulator can be added.
// ---- GOG Galaxy: HKLM\SOFTWARE\WOW6432Node\GOG.com\Games\<id> has gameName, exe, workingDir.
function scanGog() {
  const games = [];
  const seen = new Set();
  for (const key of GOG_KEYS) {
    for (const e of regTree(key)) {
      const id = e.gameID || e.key.split('\\').pop();
      if (!e.gameName || !e.exe || seen.has(id) || !/^\d+$/.test(id)) continue;
      if (e.dependsOn && e.dependsOn.trim()) continue; // DLC
      if (!fs.existsSync(e.exe)) { log(`GOG: ${e.gameName}: game file missing (${e.exe})`); continue; }
      seen.add(id);
      log(`GOG: ${e.gameName}: added`);
      games.push({
        id: `gog:${id}`, name: e.gameName, source: 'GOG', lastPlayed: 0, sizeBytes: 0, cover: null, hero: null,
        iconPath: e.exe,
        installDir: e.path || path.dirname(e.exe),
        launch: { type: 'exe', path: e.exe, args: (e.launchParam || '').trim() ? splitArgs(e.launchParam) : [], cwd: e.workingDir || undefined },
      });
    }
  }
  if (process.platform === 'win32') log(`GOG: ${games.length} game(s) found`);
  return games;
}

// ---- Ubisoft Connect: HKLM\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs\<id>\InstallDir; the name is in
// Windows' program list as "Uplay Install <id>".
function scanUbisoft() {
  const games = [];
  const names = {};
  for (const e of uninstallEntries()) { const m = e.key.match(/Uplay Install (\d+)$/i); if (m && e.DisplayName) names[m[1]] = e.DisplayName; }
  for (const e of regTree(UBISOFT_KEY)) {
    const id = e.key.split('\\').pop();
    if (!/^\d+$/.test(id) || !e.InstallDir) continue;
    const dir = e.InstallDir.replace(/\//g, '\\');
    if (!fs.existsSync(dir)) { log(`Ubisoft: ${id}: folder missing (${dir})`); continue; }
    const name = names[id] || prettyFolder(path.basename(dir.replace(/\\+$/, '')));
    log(`Ubisoft: ${name}: added`);
    games.push({ id: `ubisoft:${id}`, name, source: 'Ubisoft', lastPlayed: 0, sizeBytes: 0, cover: null, hero: null, installDir: dir, launch: { type: 'url', url: `uplay://launch/${id}/0` } });
  }
  if (process.platform === 'win32') log(`Ubisoft: ${games.length} game(s) found`);
  return games;
}

// ---- EA app: games are in Windows' program list with an EA uninstaller; each game folder has
// __Installer\installerdata.xml listing its offer IDs, which the EA app launches with origin2://.
function scanEA() {
  const games = [];
  for (const e of uninstallEntries()) {
    const u = `${e.UninstallString || ''} ${e.Publisher || ''}`;
    if (!e.DisplayName || !e.InstallLocation || !/Electronic Arts|EAInstaller|__Installer/i.test(u)) continue;
    if (/^(EA app|EA Desktop|Origin)$/i.test(e.DisplayName)) continue;
    const xml = readSafe(path.join(e.InstallLocation, '__Installer', 'installerdata.xml'));
    const ids = xml ? [...xml.matchAll(/<contentID>\s*([^<\s]+)\s*<\/contentID>/gi)].map((m) => m[1]) : [];
    if (!ids.length) { log(`EA: ${e.DisplayName}: no installerdata.xml with offer IDs`); continue; }
    log(`EA: ${e.DisplayName}: added`);
    games.push({
      id: `ea:${ids[0]}`, name: e.DisplayName, source: 'EA', lastPlayed: 0, sizeBytes: 0, cover: null, hero: null,
      iconPath: (e.DisplayIcon || '').replace(/^"|"?,\s*-?\d+$|"$/g, ''),
      installDir: e.InstallLocation,
      launch: { type: 'url', url: `origin2://game/launch?offerIds=${encodeURIComponent(ids.join(','))}&autoDownload=1` },
    });
  }
  if (process.platform === 'win32') log(`EA: ${games.length} game(s) found`);
  return games;
}

// ---- Xbox app / Game Pass: Store packages that are games carry a MicrosoftGame.config. Read by the
// Windows helper, or with PowerShell (one call, in the background), started through the Start menu entry (shell:AppsFolder).
const XBOX_PS = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
foreach ($p in Get-AppxPackage) {
  if ($p.IsFramework -or -not $p.InstallLocation) { continue }
  $cfgPath = Join-Path $p.InstallLocation 'MicrosoftGame.config'
  if (-not (Test-Path -LiteralPath $cfgPath)) { continue }
  $cfg = [xml](Get-Content -LiteralPath $cfgPath -Raw)
  $man = [xml](Get-Content -LiteralPath (Join-Path $p.InstallLocation 'AppxManifest.xml') -Raw)
  $app = @($man.Package.Applications.Application)[0].Id
  $exe = @($cfg.Game.ExecutableList.Executable)[0].Name
  $out += [pscustomobject]@{ name = [string]$cfg.Game.ShellVisuals.DefaultDisplayName; pkg = $p.Name; pfn = $p.PackageFamilyName; app = $app; dir = $p.InstallLocation; exe = [string]$exe }
}
ConvertTo-Json -Compress -InputObject @($out)
`;
// The list the script above makes, from the Windows helper when it's there. Listing Store apps is slow, CPU-heavy work
// that nobody watches: on a small PC it gives way to the screen (the end of the startup intro, the launcher itself).
async function listStoreGames() {
  const said = await winhelper.once({ cmd: 'storegames' }, { ms: 30000, low: true });
  if (said && Array.isArray(said.list)) return said.list;
  return new Promise((resolve, reject) => {
    const child = require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', XBOX_PS],
      { windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err && !out) return reject(err);
        let list = [];
        try { list = JSON.parse(String(out).trim() || '[]'); } catch { log('Xbox: unexpected PowerShell output'); }
        resolve([].concat(list));
      });
    winhelper.lowPriority(child);
  });
}
async function scanXbox() {
  if (process.platform !== 'win32') return [];
  let list;
  try { list = await listStoreGames(); } catch (e) { log(`Xbox: couldn't list Store apps (${e.message.split('\n')[0]})`); return []; }
  const games = [];
  for (const x of list) {
    if (!x || !x.pfn || !x.app) continue;
    const name = x.name && !/^ms-resource:/i.test(x.name) ? x.name : prettyFolder(String(x.pkg || '').replace(/^[^.]+\./, ''));
    log(`Xbox: ${name}: added`);
    games.push({
      id: `xbox:${x.pfn}`, name, source: 'Xbox', lastPlayed: 0, sizeBytes: 0, cover: null, hero: null,
      iconPath: x.exe && x.dir ? path.join(x.dir, x.exe) : '',
      installDir: x.dir || '',
      watchExe: x.exe ? [path.basename(x.exe)] : undefined,
      launch: { type: 'appsfolder', target: `shell:AppsFolder\\${x.pfn}!${x.app}` },
    });
  }
  log(`Xbox: ${games.length} game(s) found`);
  return games;
}

// "-fullscreen "D:\ROMs\My Game.iso"" -> ['-fullscreen', 'D:\ROMs\My Game.iso']
function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || '')))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

// Add a game or emulator from the launcher (saved in games.json next to hand-written entries).
function addManual(userData, { name, path: target, args }) {
  const p = manualGamesPath(userData);
  loadManual(userData); // creates the file if needed
  // A hand edit with a typo must not cost the person every game they added: refuse rather than overwrite the file.
  let j = null;
  try { j = JSON.parse(readSafe(p)); } catch { j = null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || ('games' in j && !Array.isArray(j.games))) {
    throw new Error('Your custom games list (games.json) has a mistake in it, so nothing was added. Fix it with Edit custom games list in Settings.');
  }
  j.games = Array.isArray(j.games) ? j.games : [];
  const clean = String(name || '').trim().slice(0, 80) || path.basename(target, path.extname(target));
  if (j.games.some((g) => g && g.name === clean)) throw new Error(`There is already a game called ${clean}`);
  j.games.push({ name: clean, path: target, args: splitArgs(args) });
  fs.writeFileSync(p, JSON.stringify(j, null, 2));
  return `manual:${clean}`;
}
function removeManual(userData, id) {
  const p = manualGamesPath(userData);
  let j = null;
  try { j = JSON.parse(readSafe(p)); } catch { return false; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.games)) return false;
  const before = j.games.length;
  j.games = j.games.filter((g) => !g || `manual:${g.name}` !== id);
  if (j.games.length === before) return false;
  fs.writeFileSync(p, JSON.stringify(j, null, 2));
  return true;
}

// Change a game added from the launcher (or by hand in games.json): its name, program and launch options, in place,
// keeping anything else written for it (cover, hero). Returns the game's id, which follows the name.
function editManual(userData, id, { name, path: target, args } = {}) {
  const p = manualGamesPath(userData);
  let j = null;
  try { j = JSON.parse(readSafe(p)); } catch { j = null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.games)) {
    throw new Error('Your custom games list (games.json) has a mistake in it, so nothing was changed. Fix it with Edit custom games list in Settings.');
  }
  const g = j.games.find((x) => x && `manual:${x.name}` === id);
  if (!g) throw new Error('That game is no longer in your custom games list');
  if (name !== undefined) {
    const clean = String(name || '').trim().slice(0, 80);
    if (!clean) throw new Error('The name can\'t be empty');
    if (clean !== String(g.name) && j.games.some((x) => x && x !== g && String(x.name) === clean)) throw new Error(`There is already a game called ${clean}`);
    g.name = clean;
  }
  if (target !== undefined) {
    if (typeof target !== 'string' || !target.trim()) throw new Error('No program chosen');
    g.path = target.trim();
  }
  if (args !== undefined) g.args = splitArgs(args);
  fs.writeFileSync(p, JSON.stringify(j, null, 2));
  return `manual:${g.name}`;
}
// A custom game's entry as written (for the Edit menu): { name, path, args } or null.
function manualEntry(userData, id) {
  try {
    const j = JSON.parse(readSafe(manualGamesPath(userData)));
    const g = (Array.isArray(j.games) ? j.games : []).find((x) => x && `manual:${x.name}` === id);
    if (!g) return null;
    const args = Array.isArray(g.args) ? g.args.map(String) : splitArgs(g.args);
    return { name: String(g.name), path: String(g.path || ''), args: args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ') };
  } catch { return null; }
}

function manualGamesPath(userData) { return path.join(userData, 'games.json'); }

function loadManual(userData) {
  const p = manualGamesPath(userData);
  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, JSON.stringify({
      _help: 'Add your own games here. Each needs name and path (an .exe, a shortcut, or a URL). cover and hero are optional image paths or URLs.',
      games: [
        // { "name": "My Game", "path": "C:\\Games\\MyGame\\game.exe", "args": [], "cover": "", "hero": "" }
      ],
    }, null, 2));
  }
  try {
    const j = JSON.parse(readSafe(p));
    // Hand-written entries are taken as written where possible: a number as a name ("name": 1943) used to stop the
    // whole Library from loading, and launch options written as one line ("args": "-fullscreen") were dropped.
    return (Array.isArray(j.games) ? j.games : []).filter((g) => g && (typeof g.name === 'string' || typeof g.name === 'number') && String(g.name).trim() && typeof g.path === 'string' && g.path).map((g) => ({
      id: `manual:${g.name}`, // by name, so reordering games.json keeps play history
      name: String(g.name),
      source: 'Custom',
      lastPlayed: 0,
      cover: typeof g.cover === 'string' && g.cover ? toImg(g.cover) : null,
      hero: typeof g.hero === 'string' && g.hero ? toImg(g.hero) : null,
      iconPath: /\.exe$/i.test(g.path) ? g.path : '',
      launch: /^[a-z][\w+.-]*:\/\//i.test(g.path) ? { type: 'url', url: g.path } : { type: 'exe', path: g.path, args: Array.isArray(g.args) ? g.args.map(String) : splitArgs(g.args) },
    }));
  } catch (e) {
    console.error('games.json is not valid JSON:', e.message);
    return [];
  }
}

function toImg(s) { return /^(https?|file):/i.test(s) ? s : fileUrl(s); }

// Demo entries so the UI is usable on a machine with no launchers (and in screenshots).
function demoGames() {
  const demo = [
    [1245620, 'ELDEN RING'], [1091500, 'Cyberpunk 2077'], [1086940, "Baldur's Gate 3"], [413150, 'Stardew Valley'],
    [1145360, 'Hades'], [367520, 'Hollow Knight'], [620, 'Portal 2'], [292030, 'The Witcher 3: Wild Hunt'],
    [1174180, 'Red Dead Redemption 2'], [504230, 'Celeste'], [588650, 'Dead Cells'], [814380, 'Sekiro: Shadows Die Twice'],
  ];
  return demo.map(([id, name], i) => ({
    id: `demo:${id}`,
    name,
    source: 'Demo',
    lastPlayed: Date.now() - i * 86400000,
    cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`,
    hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_hero.jpg`,
    launch: { type: 'url', url: `steam://store/${id}` },
  }));
}

async function scanAll(userData, { includeDemo } = {}) {
  scanLog.length = 0;
  uninstallCache = null;
  const xbox = scanXbox(); // starts now, collected below
  const ahead = process.platform === 'win32' ? await readRegistryAhead() : null;
  const safe = (fn, label) => { try { return fn(); } catch (e) { log(`${label}: scan failed (${e.message})`); return []; } };
  regAhead = ahead;
  if (ahead) steamSaid = { at: Date.now(), out: ahead.get(STEAM_KEY.join('\0')) || '' };
  let games;
  try {
    games = [
      ...safe(scanSteam, 'Steam'), ...safe(scanEpic, 'Epic'), ...safe(scanBattleNet, 'Battle.net'), ...safe(scanGog, 'GOG'),
      ...safe(scanUbisoft, 'Ubisoft'), ...safe(scanEA, 'EA'),
    ];
  } finally { if (regAhead === ahead) regAhead = null; } // the store scanners above run without a pause, so no other scan overlaps them
  games = [...games, ...(await xbox), ...safe(() => loadManual(userData), 'Custom')];
  if (!games.length && includeDemo) games = demoGames();
  const seen = new Set();
  games = games.filter((g) => (seen.has(g.id) ? false : seen.add(g.id)));
  games.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  try { fs.writeFileSync(path.join(userData, 'scan-log.txt'), `${new Date().toISOString()}\r\n${scanLog.join('\r\n')}\r\n`); } catch { /* not important */ }
  return games;
}

// Resolves with the game's process when we started it directly (so the launcher can tell when it closes),
// or null for games started through Steam/Epic/shortcuts. Rejects with a message the UI can show.
async function launch(game) {
  const l = game.launch || {};
  if (l.type === 'url') { await shell.openExternal(l.url); return null; }
  if (l.type === 'appsfolder') {
    // Store / Game Pass games start through their Start menu entry.
    const child = spawn('explorer.exe', [l.target], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return null;
  }
  if (l.type !== 'exe') throw new Error('Unknown launch type');
  if (!fs.existsSync(l.path)) throw new Error(`File not found: ${l.path}`);
  const viaShell = async () => {
    // Shortcuts, scripts, and games that need admin rights (Windows asks with UAC) go through the shell.
    const err = await shell.openPath(l.path);
    if (err) throw new Error(err);
    return null;
  };
  if (/\.(lnk|url|bat|cmd)$/i.test(l.path)) return viaShell();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(l.path, l.args || [], { cwd: l.cwd && fs.existsSync(l.cwd) ? l.cwd : path.dirname(l.path), detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) { return viaShell().then(resolve, reject); }
    child.once('spawn', () => { child.unref(); resolve(l.viaLauncher ? null : child); });
    child.once('error', (e) => {
      // EACCES / error 740: the game must run as administrator. The shell can ask for that; spawn can't.
      if (/EACCES|EPERM|UNKNOWN|740/.test(String(e.code || e.message))) {
        if ((l.args || []).length) console.warn('Relaunching as admin without arguments:', l.path);
        return viaShell().then(resolve, reject);
      }
      reject(new Error(e.code === 'ENOENT' ? `File not found: ${l.path}` : e.message));
    });
  });
}

module.exports = { scanAll, scanEpic, scanLog, launch, parseVdf, manualGamesPath, addManual, removeManual, editManual, manualEntry, splitArgs, steamRoots, steamInstallState, steamActive, parseSteamActive, XBOX_PS };
