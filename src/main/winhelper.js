// The Windows helper, for things Chromium can't do: the Xbox Guide button (also while a game is in front), controller
// battery, system volume, the default audio output (TV vs headset), and quick questions to Windows (registry, running
// programs, Store games) that would otherwise each start a program of their own.
// It's couchdeck-helper.exe (native/helper), one small program that talks JSON lines over stdin/stdout. Where it can't
// run, the same thing as a PowerShell process takes over (winhelper-ps.js) and the quick questions go back to the
// programs Couch Deck used to start. Everything here fails soft: with neither, the quick menu just hides those controls.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const EXE = 'couchdeck-helper.exe';
let proc = null;
let native = false; // is the running one the native helper?
let listeners = [];
let ready = false;
// The helper (Guide button, volume, battery) used to stay gone for the rest of the session if PowerShell stopped,
// for example after the PC woke from sleep. It now restarts by itself, a few times at most.
let stopping = false;
let helperDir = null;
let restarts = [];

// Where the native helper is, or null. Next to the app's own files when installed; where cargo puts it from source.
let exeFile; // undefined: not looked for yet
let nativeBad = false; // it didn't work on this PC (blocked, or it kept stopping): not tried again until the next start
function nativeExe() {
  if (process.platform !== 'win32' || nativeBad) return null;
  if (exeFile === undefined) {
    exeFile = [process.resourcesPath, path.join(__dirname, '..', '..', 'native', 'helper', 'target', 'release')]
      .filter(Boolean).map((d) => path.join(d, EXE)).find((f) => fs.existsSync(f)) || null;
  }
  return exeFile;
}

const READY_MS = 20000; // a native helper that says nothing for this long isn't going to
function start(dir) {
  if (process.platform !== 'win32' || proc) return;
  stopping = false;
  const again = helperDir === dir && logFile;
  helperDir = dir;
  logFile = path.join(dir, 'helper-log.txt');
  if (again) log(`restarting ${new Date().toISOString()}`);
  else try { fs.writeFileSync(logFile, `CouchDeck helper log ${new Date().toISOString()}\n`); } catch { logFile = null; }
  const exe = nativeExe();
  if (exe) startProgram(exe, [], true); else startPowershell();
}
function startPowershell() {
  const file = path.join(helperDir, 'couchdeck-helper.ps1');
  try { fs.writeFileSync(file, '\ufeff' + require('./winhelper-ps').PS, 'utf8'); } catch { return; } // BOM: PowerShell 5 reads it as UTF-8
  startProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], false);
}
// The native helper doesn't work here: the PowerShell one for the rest of the session.
function giveUpNative(why) {
  nativeBad = true;
  restarts = [];
  log(`the native helper ${why}; using the PowerShell one`);
  if (!stopping && !proc) startPowershell();
}
function startProgram(file, args, isNative) {
  let me;
  let buffer = '';
  try { me = cp.spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) {
    if (isNative) giveUpNative(`didn't start (${e.code || e.message})`);
    return;
  }
  proc = me; native = isNative; ready = false;
  const silent = isNative && setTimeout(() => {
    if (proc !== me || ready) return;
    proc = null;
    try { me.kill(); } catch { /* gone */ }
    giveUpNative('never got ready');
  }, READY_MS);
  me.on('error', (e) => {
    clearTimeout(silent);
    if (proc !== me) return;
    proc = null; ready = false;
    if (isNative) giveUpNative(`didn't start (${e.code || e.message})`);
  });
  me.on('exit', (code) => {
    clearTimeout(silent);
    log('helper exited with code ' + code);
    if (proc !== me) return;
    const worked = ready;
    proc = null; ready = false; emit({ type: 'stopped' });
    if (stopping) return;
    if (isNative && !worked) { giveUpNative('stopped before it was ready'); return; }
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10 * 60000);
    if (isNative && restarts.length >= 3) { giveUpNative('keeps stopping'); return; }
    if (restarts.length >= 5) { log('helper keeps stopping; not restarting until CouchDeck restarts'); return; }
    restarts.push(now);
    setTimeout(() => { if (!stopping && !proc) start(helperDir); }, 3000);
  });
  // Writing to a helper that just stopped must not take CouchDeck down with an error box.
  me.stdin.on('error', () => {});
  me.stdout.setEncoding('utf8');
  me.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'ready' && proc === me) ready = true;
        if (!NOT_LOGGED.has(msg.type)) log(line);
        emit(msg);
      } catch { /* partial or odd line */ }
    }
  });
  me.stderr.setEncoding('utf8');
  me.stderr.on('data', (d) => log('stderr: ' + d));
}
// Said often, or lists of programs and registry values: neither belongs in the log (it goes into bug reports).
const NOT_LOGGED = new Set(['audio', 'battery', 'buttons', 'procs', 'reg', 'running', 'storegames']);
// A plain text log next to settings.json, so a failure on a real PC can be read back (Settings > Show helper log).
let logFile = null;
function log(text) { if (!logFile) return; try { fs.appendFileSync(logFile, String(text).slice(0, 2000) + '\n'); } catch { /* ignore */ } }
function logPath() { return logFile; }
function emit(msg) { for (const fn of listeners) { try { fn(msg); } catch { /* listener error */ } } }
function on(fn) { listeners.push(fn); }
// Test hook (running from source only): pretend to be the helper, with two sound outputs and a half-full pad.
let fakeState = null;
function startFake() {
  fakeState = { volume: 0.4, mute: false, out: 'tv', outputs: [{ id: 'tv', name: 'LG TV (HDMI)' }, { id: 'hs', name: 'Headset (Xbox Wireless)' }] };
  ready = true;
  setTimeout(() => emit({ type: 'battery', value: '2:2' }), 200);
}
function fakeReply(cmd) {
  const f = fakeState;
  if (cmd.cmd === 'volume') f.volume = cmd.value;
  if (cmd.cmd === 'mute') f.mute = cmd.value;
  if (cmd.cmd === 'output') f.out = cmd.value;
  if (cmd.cmd === 'battery') return setTimeout(() => emit({ type: 'battery', value: '2:2' }), 30);
  if (cmd.cmd === 'procs') return setTimeout(() => emit({ type: 'procs', id: cmd.id, list: [] }), 30);
  if (cmd.cmd === 'closewin') return setTimeout(() => emit({ type: 'closewin', id: cmd.id, count: 0 }), 30);
  if (cmd.cmd === 'focus') return setTimeout(() => emit({ type: 'focused', ok: true, previous: '0' }), 30);
  // The Discord app: pretend it runs with its window open (screenshots and tests of the quick menu and keyboard).
  if (cmd.cmd === 'app' || cmd.cmd === 'apppause') return;
  if (cmd.cmd === 'map') { fakeState.map = cmd.on ? cmd : null; return; }
  if (cmd.cmd === 'appwin') return setTimeout(() => emit({ type: 'appwin', id: cmd.id, window: '7', front: false, running: true }), 30);
  if (cmd.cmd === 'appfront') return setTimeout(() => emit({ type: 'appfront', id: cmd.id, ok: true, window: '7' }), 30);
  if (cmd.cmd === 'appkeys') return setTimeout(() => emit({ type: 'appkeys', id: cmd.id, how: 'window', sent: true }), 30);
  if (cmd.cmd === 'apptype') return setTimeout(() => emit({ type: 'apptype', id: cmd.id, ok: true }), 30);
  if (cmd.cmd === 'steambox') { // test hook: Steam's box shows, then closes (COUCHDECK_FAKE_BOX=ms it stays up)
    if (cmd.value) { const ms = Number(process.env.COUCHDECK_FAKE_BOX || 1500); fakeState.boxWin = setTimeout(() => emit({ type: 'boxwin', title: `Install - ${cmd.name || 'game'}`, match: 'title matches' }), 300); fakeState.box = setTimeout(() => emit({ type: 'boxgone' }), 300 + ms); }
    else { clearTimeout(fakeState.boxWin); clearTimeout(fakeState.box); }
    return;
  }
  setTimeout(() => emit({ type: 'audio', volume: f.volume, mute: f.mute, outputs: f.outputs.map((o) => ({ ...o, isDefault: o.id === f.out })) }), 30);
}
// Test hook: a new sound output appears (the fake Bluetooth headphones were just paired).
function fakeAddOutput(o) {
  if (!fakeState || fakeState.outputs.some((x) => x.id === o.id)) return;
  fakeState.outputs.push(o);
  emit({ type: 'audio', volume: fakeState.volume, mute: fakeState.mute, outputs: fakeState.outputs.map((x) => ({ ...x, isDefault: x.id === fakeState.out })) });
}
function send(cmd) {
  if (fakeState) { fakeReply(cmd); return true; }
  if (!proc || !ready) return false;
  try { proc.stdin.write(JSON.stringify(cmd) + '\n'); return true; } catch { return false; }
}
// A command that answers: resolves with the helper's reply (same type and id), or null if it didn't come in time,
// the helper isn't running, or it stopped meanwhile.
let nextId = 0;
function request(cmd, ms = 4000) {
  return new Promise((resolve) => {
    const id = ++nextId;
    let timer = null;
    const done = (v) => { clearTimeout(timer); listeners = listeners.filter((f) => f !== hear); resolve(v); };
    const hear = (msg) => {
      if (msg && msg.type === cmd.cmd && Number(msg.id) === id) done(msg);
      else if (msg && (msg.type === 'stopped' || (msg.type === 'error' && Number(msg.id) === id))) done(null);
    };
    listeners.push(hear);
    timer = setTimeout(() => done(null), ms);
    if (!send({ ...cmd, id })) done(null);
  });
}
// Questions only the native helper answers (its README has the list). null: no native helper, or no answer; the caller
// then finds out the way it did before.
// ask: from the running helper if there is one, else a helper started just for this.
function ask(cmd, ms = 4000) {
  if (fakeState) return Promise.resolve(null);
  if (proc && ready && native) return request(cmd, ms);
  return once(cmd, { ms });
}
// once: always a helper of its own, so a slow answer (Store games, Bluetooth) never holds up the controller.
// low: give way to everything else on the PC. ms 0: wait as long as it takes.
function once(cmd, { ms = 10000, low = false } = {}) {
  const exe = fakeState ? null : nativeExe();
  if (!exe) return Promise.resolve(null);
  return new Promise((resolve) => {
    const failed = (e) => { if (/^spawn/.test(e.syscall || '')) nativeBad = true; }; // Windows wouldn't start it
    let p = null;
    try {
      p = cp.execFile(exe, ['--once', JSON.stringify(cmd)], { encoding: 'utf8', windowsHide: true, timeout: ms, maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
        if (err) failed(err);
        for (const line of String(out || '').split('\n')) {
          try { const m = JSON.parse(line); if (m && m.type === cmd.cmd) return resolve(m); } catch { /* cut off or empty */ }
        }
        resolve(null);
      });
    } catch (e) { failed(e); resolve(null); }
    if (low) lowPriority(p);
  });
}
// Work nobody watches gives way to the screen. Never without a pid: that would lower CouchDeck itself.
function lowPriority(p) {
  if (!p || !p.pid) return;
  const os = require('os');
  try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* already gone */ }
}

// The native helper ends by itself when its stdin closes, letting go of any key it holds down for a game; it's stopped
// the hard way only if it's still there a second later. (When CouchDeck itself is closing, that closes the stdin too.)
function stop() {
  stopping = true;
  const p = proc;
  proc = null; ready = false;
  if (!p) return;
  if (!native) { try { p.kill(); } catch { /* gone */ } return; }
  let gone = false;
  p.once('exit', () => { gone = true; });
  try { p.stdin.end(); } catch { /* gone */ }
  setTimeout(() => { if (!gone) try { p.kill(); } catch { /* gone */ } }, 1000).unref();
}
function isReady() { return ready; }
// Tests: use this helper program (null: none), and forget what earlier ones did.
function _useExe(file) { exeFile = file; nativeBad = false; restarts = []; }

module.exports = {
  get PS() { return require('./winhelper-ps').PS; },
  logPath, start, startFake, fakeAddOutput, stop, on, send, request, ask, once, lowPriority, isReady, nativeExe, EXE, _useExe,
};
