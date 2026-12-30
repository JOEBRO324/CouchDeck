// Built-in updater. CouchDeck asks GitHub for the newest release (github.com/JOEBRO324/CouchDeck/releases).
// How it updates depends on how CouchDeck was put on the PC:
//   - unzipped (CouchDeck-x.y.z-win.zip): it downloads the newest zip, unpacks it and swaps its own files after it
//     closes, with no window showing.
//   - installed with the setup program (CouchDeck-x.y.z-setup.exe, which leaves "Uninstall CouchDeck.exe" next to
//     CouchDeck.exe): it downloads the newest setup and runs it silently once CouchDeck has closed, so Windows' Apps
//     list shows the new version and the shortcuts stay as they are. An install for everyone (in Program Files)
//     makes Windows ask once for permission.
// Without internet (or before the first release) it falls back to a newer zip or setup in Downloads (or a folder
// you pick).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, net } = require('electron');
const { EXE: HELPER } = require('./winhelper');

const REPO = process.env.COUCHDECK_UPDATE_REPO || 'JOEBRO324/CouchDeck';
const { execFile, spawn } = require('child_process');

const NAMES = {
  zip: /^CouchDeck-(\d+)\.(\d+)\.(\d+)-win(?: ?\(\d+\))?\.zip$/i,
  setup: /^CouchDeck-(\d+)\.(\d+)\.(\d+)-setup(?: ?\(\d+\))?\.exe$/i,
};
const UNINSTALLER = 'Uninstall CouchDeck.exe';
const MIN_SIZE = { zip: 50 * 1024 * 1024, setup: 40 * 1024 * 1024 }; // full builds are ~140 and ~110 MB

// 'setup' when the setup program installed this CouchDeck (its uninstaller sits next to the exe), else 'zip'.
function installKind(exe = process.execPath) {
  return fs.existsSync(path.join(path.dirname(exe), UNINSTALLER)) ? 'setup' : 'zip';
}

function versionOf(file, kind = 'zip') {
  const m = path.basename(file).match(NAMES[kind]);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function newer(a, b) { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return false; }

function searchFolders(extra) {
  const home = os.homedir();
  const dirs = [];
  if (extra) dirs.push(extra);
  if (process.env.COUCHDECK_UPDATE_DIR) dirs.push(process.env.COUCHDECK_UPDATE_DIR); // test hook
  try { dirs.push(app.getPath('downloads')); } catch { /* none */ }
  dirs.push(path.join(home, 'Downloads'));
  return [...new Set(dirs)];
}

// The newest build that is newer than the running one, or null.
function findUpdate(extraFolder, kind = installKind()) {
  const current = (app.getVersion() || '0.0.0').split('.').map(Number);
  let best = null;
  for (const dir of searchFolders(extraFolder)) {
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      const v = versionOf(f, kind);
      if (!v || !newer(v, current)) continue;
      const full = path.join(dir, f);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { continue; }
      if (size < MIN_SIZE[kind]) continue; // skip partial downloads and old patch packs
      if (!best || newer(v, best.version)) best = { file: full, version: v, label: v.join('.'), kind };
    }
  }
  return best;
}

// The answer to a small web request, as JSON (null unless it's a plain 200). This runs at every start, so it uses Electron's
// own request: net.fetch would first load a whole fetch library into the main process for this one question.
function getJson(url, headers, ms = 30000) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url });
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    const timer = setTimeout(() => { req.abort(); reject(new Error('no answer')); }, ms);
    const end = (fn) => (v) => { clearTimeout(timer); fn(v); };
    req.on('error', end(reject));
    req.on('response', (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('error', end(reject));
      res.on('aborted', end(() => reject(new Error('cut off'))));
      res.on('end', end(() => {
        if (res.statusCode !== 200) return resolve(null);
        try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { reject(e); }
      }));
    });
    req.end();
  });
}
// The newest GitHub release, if it is newer than this one and has the right Windows file attached. Never throws.
async function findOnline(kind = installKind()) {
  try {
    const current = (app.getVersion() || '0.0.0').split('.').map(Number);
    const rel = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`, { 'User-Agent': 'CouchDeck-updater', Accept: 'application/vnd.github+json' });
    if (!rel) return null;
    const asset = (rel.assets || []).find((a) => NAMES[kind].test(a.name));
    if (!asset) return null;
    const v = versionOf(asset.name, kind);
    if (!v || !newer(v, current) || asset.size < MIN_SIZE[kind]) return null;
    return { url: asset.browser_download_url, size: asset.size, version: v, label: v.join('.'), online: true, kind, notes: String(rel.body || '').slice(0, 2000) };
  } catch { return null; }
}
// Online first, then local zips; the newer of the two wins.
async function check(extraFolder) {
  const kind = installKind();
  const [online, local] = [await findOnline(kind), (() => { try { return findUpdate(extraFolder, kind); } catch { return null; } })()];
  if (online && local) return newer(local.version, online.version) ? local : online;
  return online || local;
}

async function download(update, onStatus) {
  const file = path.join(os.tmpdir(), update.kind === 'setup' ? `CouchDeck-${update.label}-setup.exe` : `CouchDeck-${update.label}-win.zip`);
  try { if (fs.statSync(file).size === update.size) return file; } catch { /* not downloaded yet */ }
  const res = await net.fetch(update.url, { headers: { 'User-Agent': 'CouchDeck-updater' } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}). Check the internet connection and try again.`);
  const part = file + '.part';
  const out = fs.createWriteStream(part);
  // A full disk (easy on a 32 GB compute stick) makes the file stream fail. Without a listener that error crashed
  // the main process and the download sat at the same percentage for good, because the stream never drained.
  let writeError = null;
  const failed = new Promise((_r, reject) => out.on('error', (e) => { writeError = e; reject(e); }));
  failed.catch(() => {});
  const reader = res.body.getReader();
  let got = 0, shown = -1;
  try {
    for (;;) {
      if (writeError) throw writeError;
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await Promise.race([new Promise((r) => out.once('drain', r)), failed]);
      const pct = update.size ? Math.floor((got / update.size) * 100) : 0;
      if (pct > shown) { shown = pct; onStatus(`Downloading CouchDeck ${update.label}…`, pct); }
    }
    await Promise.race([new Promise((r) => out.end(r)), failed]);
  } catch (e) {
    out.destroy();
    try { reader.cancel().catch(() => {}); } catch { /* already closed */ }
    try { fs.rmSync(part, { force: true }); } catch { /* still open on Windows; overwritten next time */ }
    if (writeError) throw new Error(e && e.code === 'ENOSPC' ? 'There isn\'t enough free space to download the update. Free up some space and try again.' : `Couldn't save the update (${(e && (e.code || e.message)) || 'write error'}).`);
    throw e;
  }
  if (update.size && got !== update.size) { fs.rmSync(part, { force: true }); throw new Error('The download was cut off. Try again.'); }
  fs.renameSync(part, file);
  return file;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out))));
}

// The lines that wait for CouchDeck (process pid) to close, then put the new version in place and start it again.
// zip: copy the unpacked files (src) over the install folder. setup: run the setup silently into the same folder
// (--updated keeps the shortcuts and the settings; /D= must come last and without quotes).
// The Windows helper ends by itself when CouchDeck closes; one that hangs would keep its own file from being replaced,
// so it's ended first.
function swapScript({ kind, pid, src, setup, installDir, exe, tmp, log }) {
  const lines = [
    '@echo off',
    'set n=0',
    ':wait',
    `tasklist /FI "PID eq ${pid}" /NH 2>nul | find "${pid}" >nul || goto copy`,
    'set /a n+=1',
    'if %n% GEQ 60 goto copy',
    'ping -n 2 127.0.0.1 >nul',
    'goto wait',
    ':copy',
    `taskkill /F /IM ${HELPER} >nul 2>&1`,
  ];
  if (kind === 'setup') {
    lines.push(`start "" /wait "${setup}" --updated /S /D=${installDir}`, `echo setup exit %errorlevel% > "${log}"`);
  } else {
    lines.push(`robocopy "${src}" "${installDir}" /E /R:5 /W:1 /NFL /NDL /NJH /NJS /NP > "${log}" 2>&1`);
  }
  lines.push(`start "" "${exe}"`);
  if (tmp) lines.push(`rmdir /S /Q "${tmp}"`);
  lines.push('exit /b 0', '');
  return lines.join('\r\n');
}

// Unpack (zip) or just download (setup), then hand over to a small hidden script that waits for CouchDeck to close,
// puts the new version in place and starts it again. Settings, favorites and playtime live in AppData and are untouched.
async function install(update, onStatus) {
  if (process.platform !== 'win32' || !app.isPackaged) throw new Error('Updates install only in the Windows app');
  const installDir = path.dirname(process.execPath);
  const kind = update.kind || 'zip';
  if (kind === 'zip') {
    try { fs.writeFileSync(path.join(installDir, '.couchdeck-write-test'), 'ok'); fs.unlinkSync(path.join(installDir, '.couchdeck-write-test')); } catch {
      throw new Error(`CouchDeck can't write to ${installDir}. Move the CouchDeck folder somewhere like Documents and try again.`);
    }
  }
  if (update.online && !update.file) update.file = await download(update, onStatus);
  let src = null, tmp = null;
  if (kind === 'zip') {
    tmp = path.join(os.tmpdir(), `couchdeck-update-${update.label}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    onStatus(`Unpacking CouchDeck ${update.label}…`, 100);
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    try { await run(tar, ['-xf', update.file, '-C', tmp]); } catch {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${update.file.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force`]);
    }
    // Some zips have everything inside one folder.
    src = tmp;
    if (!fs.existsSync(path.join(src, 'CouchDeck.exe'))) {
      const sub = fs.readdirSync(tmp).map((n) => path.join(tmp, n)).find((p) => fs.existsSync(path.join(p, 'CouchDeck.exe')));
      if (!sub) throw new Error('That zip doesn\'t contain CouchDeck.exe');
      src = sub;
    }
  }
  // The swap runs as a hidden script: wscript (no console of its own) starts cmd with its window hidden.
  // 0.2.0-0.2.5 used a detached cmd, which on Windows opens a visible console that Node can't hide, and its
  // `timeout` command fails without a keyboard, which left that window hanging.
  const script = path.join(os.tmpdir(), 'couchdeck-update.cmd');
  const vbs = path.join(os.tmpdir(), 'couchdeck-update.vbs');
  const log = path.join(os.tmpdir(), 'couchdeck-update.log');
  const exe = path.join(installDir, path.basename(process.execPath));
  fs.writeFileSync(script, swapScript({ kind, pid: process.pid, src, setup: update.file, installDir, exe, tmp, log }));
  fs.writeFileSync(vbs, `CreateObject("WScript.Shell").Run "cmd.exe /c ""${script}""", 0, False\r\n`);
  const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'), ['//B', '//Nologo', vbs], { detached: true, stdio: 'ignore', windowsHide: true });
  // If the swap script can't start, stay open and say so instead of closing into nothing.
  await new Promise((resolve, reject) => {
    child.once('error', (e) => reject(new Error(`Couldn't start the update (${e.code || e.message})`)));
    child.once('spawn', resolve);
  });
  child.unref();
  onStatus(`Restarting into CouchDeck ${update.label}…`, 100);
  setTimeout(() => app.quit(), 600);
}

module.exports = { check, findOnline, findUpdate, install, searchFolders, installKind, swapScript, versionOf, NAMES, UNINSTALLER };
