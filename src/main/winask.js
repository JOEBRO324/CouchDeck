// Small questions to Windows: a registry value, is a program running, go to sleep. The native helper (winhelper.js)
// answers them without starting a program each time, which matters most while a game runs and one is asked every few
// seconds. When it can't, the answer comes from Windows' own reg, tasklist or PowerShell, as it always did.
const cp = require('child_process');
const winhelper = require('./winhelper');

// `reg query ...` -> { out, missing }: its text, or missing when the key or value isn't there. null: no telling.
// ms: how long reg may take (0: no limit).
async function regQuery(args, ms = 4000) {
  const r = await winhelper.ask({ cmd: 'reg', args });
  if (r && (typeof r.out === 'string' || r.out === null)) return { out: r.out || '', missing: r.out === null };
  return new Promise((resolve) => {
    cp.execFile('reg', args, { encoding: 'utf8', windowsHide: true, timeout: ms }, (err, out) => {
      if (err && !out) resolve(err.code === 1 ? { out: '', missing: true } : null);
      else resolve({ out: String(out), missing: false });
    });
  });
}

// Is one of these programs running? names: lower case, "game.exe".
async function anyRunning(names) {
  const r = await winhelper.ask({ cmd: 'running', names });
  if (r && typeof r.running === 'boolean') return r.running;
  return new Promise((resolve) => {
    cp.execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      resolve(!err && String(out).toLowerCase().split(/\r?\n/).some((l) => names.includes((l.match(/^"([^"]+)"/) || [])[1])));
    });
  });
}

// The Steam game running right now, as Steam keeps it in the registry while one runs (0: none).
async function steamRunningApp() {
  const r = await regQuery(['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'RunningAppID'], 0);
  const m = r && /RunningAppID\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.out);
  return m ? parseInt(m[1], 16) : 0;
}

// rundll32 SetSuspendState hibernates when hibernation is on, so ask .NET for a real sleep instead.
const SLEEP_PS = 'powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\'Suspend\', $false, $false)"';
// The answer comes only once the PC is awake again. PowerShell gets its turn only when the helper failed right away:
// after that the PC may have slept already, and asking again would put it back to sleep just as someone wakes it.
async function sleepPc({ now = Date.now } = {}) {
  const t0 = now();
  const r = await winhelper.once({ cmd: 'sleep' }, { ms: 0 });
  if ((r && r.ok) || now() - t0 > 10000) return;
  cp.exec(SLEEP_PS, { windowsHide: true });
}

module.exports = { regQuery, anyRunning, steamRunningApp, sleepPc };
