// Settings > Uninstall CouchDeck. After CouchDeck closes, a hidden script removes:
//   (for a CouchDeck put on the PC with the setup program, its own uninstaller removes the program files, its
//   shortcuts and its entry in Windows' Apps list; build/installer.nsh has the rest of what it cleans up)
//   - CouchDeck's own program files (only the files an install contains, by name, so a CouchDeck that was
//     unzipped straight into a busy folder like Downloads never takes anything else with it; the folder itself
//     is removed only if it ends up empty),
//   - CouchDeck's data folder in AppData (settings, favorites, playtime, cover cache, browser data, logs),
//   - leftovers in Temp (update downloads),
//   - the "start when the PC turns on" entry,
//   - the desktop shortcut CouchDeck made (shortcut.js),
//   - CouchDeck's registration as the app for Game Bar links (gamebar.js).
// Games, launchers (Steam, Epic, ...) and anything else are never touched.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');
const { spawn } = require('child_process');
const { ours } = require('./shortcut');
const { installKind, UNINSTALLER } = require('./updater');
const { EXE: HELPER } = require('./winhelper');
const gamebar = require('./gamebar');

const APP_FILES = ['CouchDeck.exe', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
  'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'electron_wer.dll', 'ffmpeg.dll', 'icudtl.dat', 'libEGL.dll', 'libGLESv2.dll',
  'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'];
const APP_DIRS = ['locales', 'resources'];

function uninstall({ shortcut } = {}) {
  if (process.platform !== 'win32' || !app.isPackaged) throw new Error('Uninstall only works in the installed Windows app');
  const installDir = path.dirname(process.execPath);
  const userData = app.getPath('userData');
  try { app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: [] }); } catch { /* not registered */ }
  gamebar.remove();

  const q = (p) => `"${p}"`;
  const lines = ['@echo off', 'set n=0', ':wait',
    `tasklist /FI "PID eq ${process.pid}" /NH 2>nul | find "${process.pid}" >nul || goto clean`,
    'set /a n+=1', 'if %n% GEQ 60 goto clean', 'ping -n 2 127.0.0.1 >nul', 'goto wait', ':clean',
    `taskkill /F /IM ${HELPER} >nul 2>&1`]; // normally gone by now; a hung one would keep its file from being removed
  if (installKind(process.execPath) === 'setup') {
    // Silent, and it also deletes the data folder; Windows asks for permission first for an install in Program Files.
    lines.push(`start "" /wait ${q(path.join(installDir, UNINSTALLER))} /S --delete-app-data`);
  } else {
    for (const f of APP_FILES) if (fs.existsSync(path.join(installDir, f))) lines.push(`del /f /q ${q(path.join(installDir, f))} >nul 2>&1`);
    for (const d of APP_DIRS) if (fs.existsSync(path.join(installDir, d))) lines.push(`rmdir /s /q ${q(path.join(installDir, d))} >nul 2>&1`);
    lines.push(`rmdir ${q(installDir)} >nul 2>&1`); // only succeeds if nothing else is in the folder
  }
  if (ours(shortcut) && fs.existsSync(shortcut)) lines.push(`del /f /q ${q(shortcut)} >nul 2>&1`);
  // The data folder is CouchDeck's own (…\AppData\Roaming\couchdeck); refuse anything that doesn't look like it.
  if (/couchdeck$/i.test(path.basename(userData)) && userData.length > 12) lines.push(`rmdir /s /q ${q(userData)} >nul 2>&1`);
  const tmp = os.tmpdir();
  lines.push(`del /f /q ${q(path.join(tmp, 'CouchDeck-*-win.zip*'))} >nul 2>&1`);
  lines.push(`del /f /q ${q(path.join(tmp, 'CouchDeck-*-setup.exe*'))} >nul 2>&1`);
  lines.push(`for /d %%D in (${q(path.join(tmp, 'couchdeck-update-*'))}) do rmdir /s /q "%%D" >nul 2>&1`);
  lines.push(`del /f /q ${q(path.join(tmp, 'couchdeck-update.*'))} >nul 2>&1`);
  const script = path.join(tmp, `couchdeck-uninstall-${Date.now()}.cmd`);
  const vbs = script.replace(/\.cmd$/, '.vbs');
  lines.push(`del /f /q ${q(vbs)} >nul 2>&1`, '(goto) 2>nul & del /f /q "%~f0"', '');
  fs.writeFileSync(script, lines.join('\r\n'));
  fs.writeFileSync(vbs, `CreateObject("WScript.Shell").Run "cmd.exe /c ""${script}""", 0, False\r\n`);
  const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'), ['//B', '//Nologo', vbs], { detached: true, stdio: 'ignore', windowsHide: true });
  // Only close CouchDeck once the clean-up script has really started; otherwise say so and stay open.
  return new Promise((resolve, reject) => {
    child.once('error', (e) => reject(new Error(`Couldn't start the uninstaller (${e.code || e.message})`)));
    child.once('spawn', () => { child.unref(); resolve(); setTimeout(() => app.quit(), 400); });
  });
}

module.exports = { uninstall, APP_FILES, APP_DIRS };
