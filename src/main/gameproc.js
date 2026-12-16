// Which running programs belong to a game, so "Close game" closes the game and nothing else, and games started
// through a store's launcher (Epic, Ubisoft, EA...) can be watched to tell when they end.
// A game's programs are the ones inside its own install folder, or the exact program a custom game points at.
// Store launchers, Windows itself and CouchDeck are never counted, even if they turn up in a game's folder.
// Everything here is plain string work on what the Windows helper reports, so it can be tested anywhere.
const win = require('path').win32;

// Never closed, wherever they are: Windows, the stores' own apps, overlays and CouchDeck itself.
const NEVER = new Set([
  'explorer.exe', 'dwm.exe', 'csrss.exe', 'winlogon.exe', 'svchost.exe', 'conhost.exe', 'taskmgr.exe', 'sihost.exe',
  'cmd.exe', 'powershell.exe', 'pwsh.exe', 'rundll32.exe', 'dllhost.exe', 'runtimebroker.exe', 'applicationframehost.exe',
  'steam.exe', 'steamwebhelper.exe', 'steamservice.exe', 'gameoverlayui.exe', 'gameoverlayui64.exe', 'steamerrorreporter.exe', 'steamerrorreporter64.exe',
  'epicgameslauncher.exe', 'epicwebhelper.exe', 'eosoverlayrenderer-win64-shipping.exe', 'eosoverlayrenderer-win32-shipping.exe',
  'battle.net.exe', 'agent.exe', 'eadesktop.exe', 'eabackgroundservice.exe', 'galaxyclient.exe', 'galaxyclient helper.exe',
  'upc.exe', 'uplaywebcore.exe', 'ubisoftconnect.exe', 'xboxpcapp.exe', 'gamingservices.exe', 'gamebar.exe',
  'couchdeck.exe', 'electron.exe', 'discord.exe',
]);

// A folder like C:\Program Files or ...\steamapps\common holds many games, so it can never stand for one game.
const TOO_WIDE = [
  /^[a-z]:$/, /^[a-z]:\\(program files|program files \(x86\)|programdata|windows|users|games|steam|steamlibrary|epic games|xboxgames)$/,
  /^[a-z]:\\users\\[^\\]+$/, /\\steamapps$/, /\\steamapps\\common$/, /\\windowsapps$/, /\\epic games$/, /\\gog galaxy\\games$/,
  /^[a-z]:\\windows\\/, /\\appdata(\\(local|roaming|locallow))?$/,
];
function clean(p) {
  let s = String(p || '').trim().replace(/\//g, '\\');
  if (!/^[a-z]:\\/i.test(s)) return '';
  s = win.normalize(s).replace(/\\+$/, '');
  return s.toLowerCase();
}
function safeDir(dir) {
  const d = clean(dir);
  if (!d || TOO_WIDE.some((re) => re.test(d))) return '';
  return d;
}
function underWindows(p) { return /^[a-z]:\\windows\\/.test(p); }

// What to look for: { dirs, paths, names }, all lower case. names are bare program names (Battle.net's known games,
// Epic's launch program); paths are exact programs (a custom game, a shortcut's target, the program CouchDeck started).
function targets(game, { childPath, shortcutTarget } = {}) {
  const dirs = [], paths = [], names = [];
  const dir = safeDir(game && game.installDir);
  if (dir) dirs.push(dir);
  for (const p of [childPath, shortcutTarget, game && game.launch && game.launch.type === 'exe' && !game.launch.viaLauncher ? game.launch.path : '']) {
    const c = clean(p);
    if (c && /\.exe$/.test(c) && !NEVER.has(win.basename(c)) && !underWindows(c) && !paths.includes(c)) paths.push(c);
  }
  for (const n of (game && game.watchExe) || []) {
    const b = String(n || '').toLowerCase().trim();
    if (b && /\.exe$/.test(b) && !NEVER.has(b) && !names.includes(b)) names.push(b);
  }
  return { dirs, paths, names };
}
function hasTargets(t) { return !!(t && (t.dirs.length || t.paths.length || t.names.length)); }

// Does this running program belong to the game?
function belongs(proc, t) {
  const p = clean(proc && proc.path);
  if (!p || underWindows(p)) return false;
  const base = win.basename(p);
  if (NEVER.has(base)) return false;
  return t.dirs.some((d) => p.startsWith(d + '\\')) || t.paths.includes(p) || t.names.includes(base);
}
// The helper's list -> the game's programs. hint: the window that was in front when the quick menu opened (the
// game, most likely). It only counts when nothing else was found (a game CouchDeck knows no folder for), and never
// if it's Windows, a store app or CouchDeck.
function pick(list, t, { useHint = true } = {}) {
  const procs = [].concat(list || []).filter((x) => x && Number(x.pid) > 0);
  const mine = procs.filter((x) => belongs(x, t));
  if (mine.length || !useHint) return mine;
  const h = procs.find((x) => x.hint);
  if (!h) return [];
  const p = clean(h.path);
  if (!p || underWindows(p) || NEVER.has(win.basename(p))) return [];
  return [h];
}
// "Hades.exe", or "Hades.exe and 2 more" for the confirm message.
function describe(procs) {
  const names = [...new Set(procs.map((x) => win.basename(String(x.path || '')) || `process ${x.pid}`))];
  if (!names.length) return '';
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}

module.exports = { targets, hasTargets, belongs, pick, describe, safeDir, NEVER };
