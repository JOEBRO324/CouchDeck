// Turning a controller on can make Windows open an ms-gamebar: link (it asks Xbox Game Bar to show its controller
// pop-up). On a PC without Game Bar, Windows has no app for that link and shows "Get an app to open this
// 'ms-gamebar' link" on top of everything, which blocks CouchDeck until it's closed with a mouse.
// So when Game Bar isn't installed, CouchDeck registers itself, for this Windows user only, as the app for those
// links, and quietly ignores them: a start with such a link closes straight away without showing anything, and a
// running CouchDeck isn't touched. When Game Bar is installed, the links are left to it (and CouchDeck's own
// registration, if an earlier start made one, is removed). Uninstalling CouchDeck removes the registration.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const winhelper = require('./winhelper');

const SCHEMES = ['ms-gamebar', 'ms-gamebarservices'];
const FLAG = '--gamebar-link';
const GAMEBAR_PACKAGE = 'Microsoft.XboxGamingOverlay';
const GAMEBAR_FAMILY = `${GAMEBAR_PACKAGE}_8wekyb3d8bbwe`;

// True when CouchDeck was started by Windows for one of those links (the link is the last argument).
function isLinkStart(argv = process.argv) {
  return argv.some((a) => a === FLAG || SCHEMES.some((s) => String(a).toLowerCase().startsWith(`${s}:`)));
}

// Is Game Bar installed for this user? Its data folder is the quick answer: no folder, not installed. With the
// folder there, Windows' own package list decides (the folder can outlive an uninstall). Any doubt counts as
// installed, so CouchDeck never takes the links from a Game Bar that might be there.
function gamebarInstalled({ localAppData = process.env.LOCALAPPDATA, exists = fs.existsSync, askWindows = askPackageList } = {}) {
  if (!localAppData) return Promise.resolve(true);
  if (!exists(path.join(localAppData, 'Packages', GAMEBAR_FAMILY))) return Promise.resolve(false);
  return askWindows().then((n) => n !== 0, () => true);
}
async function askPackageList() {
  const r = await winhelper.ask({ cmd: 'package', family: GAMEBAR_FAMILY });
  if (r && Number.isInteger(r.count)) return r.count;
  return new Promise((resolve, reject) => {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `@(Get-AppxPackage -Name ${GAMEBAR_PACKAGE}).Count`],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }, (err, out) => {
        const n = parseInt(String(out).trim(), 10);
        if (err || !Number.isFinite(n)) reject(err || new Error('no answer')); else resolve(n);
      });
  });
}

// Runs once, a little after startup (a few registry reads, plus a look at Windows' package list only when Game Bar's folder exists).
async function sync({ platform = process.platform, packaged = app.isPackaged, installed = gamebarInstalled, protocols = app, log = console.log } = {}) {
  if (platform !== 'win32' || !packaged) return 'skipped';
  const args = [FLAG];
  const ours = (s) => protocols.isDefaultProtocolClient(s, process.execPath, args);
  if (await installed()) {
    for (const s of SCHEMES) if (ours(s)) protocols.removeAsDefaultProtocolClient(s, process.execPath, args);
    return 'gamebar';
  }
  let made = 0;
  for (const s of SCHEMES) if (!ours(s) && protocols.setAsDefaultProtocolClient(s, process.execPath, args)) made++;
  if (made) log(`CouchDeck: now the app for Game Bar links, so Windows stops asking for one (${made})`);
  return 'registered';
}

// For the uninstaller: take the registration away (only if it's CouchDeck's).
function remove({ protocols = app } = {}) {
  for (const s of SCHEMES) {
    try { if (protocols.isDefaultProtocolClient(s, process.execPath, [FLAG])) protocols.removeAsDefaultProtocolClient(s, process.execPath, [FLAG]); } catch { /* not there */ }
  }
}

module.exports = { isLinkStart, gamebarInstalled, sync, remove, SCHEMES, FLAG };
